use std::sync::{Mutex, PoisonError};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, Runtime, State};
use windows_sys::Win32::Foundation::{CloseHandle, BOOL, HWND, LPARAM, POINT, RECT};
use windows_sys::Win32::Graphics::Gdi::ClientToScreen;
use windows_sys::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetClientRect, GetWindowLongW, GetWindowTextLengthW, GetWindowTextW,
    GetWindowThreadProcessId, IsIconic, IsWindowVisible, GWL_EXSTYLE, WS_EX_TOOLWINDOW,
};

pub use crate::settings::WindowSelector;

const MAX_PROCESS_PATH: usize = 1024;

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowInfo {
    pub hwnd: i64,
    pub title: String,
    pub process: String,
    pub pid: u32,
    pub minimized: bool,
    pub client: Rect,
    pub screen: Rect,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TargetStatus {
    pub selector: Option<WindowSelector>,
    pub configured: bool,
    pub found: bool,
    pub title: Option<String>,
    pub process: Option<String>,
    pub pid: Option<u32>,
    pub hwnd: Option<i64>,
    pub minimized: bool,
    pub client: Option<Rect>,
    pub screen: Option<Rect>,
}

pub struct TargetState {
    selector: Mutex<Option<WindowSelector>>,
    published: Mutex<Option<TargetStatus>>,
}

impl TargetState {
    pub fn new(selector: Option<WindowSelector>) -> Self {
        Self {
            selector: Mutex::new(selector),
            published: Mutex::new(None),
        }
    }

    pub fn selector(&self) -> Option<WindowSelector> {
        lock(&self.selector).clone()
    }
}

fn lock<'a, T>(mutex: &'a Mutex<T>) -> std::sync::MutexGuard<'a, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

fn window_title(hwnd: HWND) -> String {
    unsafe {
        let len = GetWindowTextLengthW(hwnd);
        if len <= 0 {
            return String::new();
        }

        let mut buffer = vec![0u16; len as usize + 1];
        let copied = GetWindowTextW(hwnd, buffer.as_mut_ptr(), buffer.len() as i32);
        if copied <= 0 {
            return String::new();
        }

        String::from_utf16_lossy(&buffer[..copied as usize])
    }
}

/// The full path of a process's executable, when Windows will say.
fn process_path(pid: u32) -> Option<String> {
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return None;
        }

        let mut buffer = vec![0u16; MAX_PROCESS_PATH];
        let mut size = buffer.len() as u32;
        let ok =
            QueryFullProcessImageNameW(handle, PROCESS_NAME_WIN32, buffer.as_mut_ptr(), &mut size);
        let _ = CloseHandle(handle);

        (ok != 0 && size != 0).then(|| String::from_utf16_lossy(&buffer[..size as usize]))
    }
}

fn process_name(pid: u32) -> String {
    let Some(path) = process_path(pid) else {
        return String::new();
    };
    path.rsplit(['\\', '/'])
        .next()
        .unwrap_or(path.as_str())
        .to_string()
}

/// The game's process, matched without regard to case.
const GAME_PROCESS: &str = "MapleStory.exe";

/// Attach to the game by itself: when no window has been chosen, the player
/// hasn't detached on purpose, and a MapleStory.exe window is open (the
/// largest, if several). Returns whether it attached.
pub(crate) fn auto_attach<R: Runtime>(app: &AppHandle<R>, state: &TargetState) -> bool {
    if state.selector().is_some() || crate::settings::target_detached() {
        return false;
    }
    let Some(game) = enumerate_windows()
        .into_iter()
        .filter(|window| window.process.eq_ignore_ascii_case(GAME_PROCESS))
        .max_by_key(|window| i64::from(window.client.w) * i64::from(window.client.h))
    else {
        return false;
    };
    let selector = WindowSelector {
        title: game.title.clone(),
        process: game.process.clone(),
    };
    if crate::settings::save_target(Some(&selector)).is_err() {
        return false;
    }
    *lock(&state.selector) = Some(selector.clone());
    crate::calibration::log(&format!(
        "attached to {} ({}) automatically",
        game.process, game.title
    ));
    publish_status(app, state, found_status(selector, game));
    true
}

/// The game folder MScout reads digits and map names from, found from the
/// running game's executable: the nearest folder at or above it that holds
/// the client data. Saved only when no folder has been chosen.
pub(crate) fn auto_find_client(pid: u32) {
    if crate::settings::mscw_dir().is_some() {
        return;
    }
    let Some(exe) = process_path(pid) else {
        return;
    };
    let Some(dir) = client_dir_for(std::path::Path::new(&exe)) else {
        return;
    };
    let dir = dir.to_string_lossy().to_string();
    if crate::settings::save_mscw_dir(Some(&dir)).is_ok() {
        crate::calibration::log(&format!("found the game folder at {dir}"));
    }
}

/// The nearest folder at or above `exe`'s (three levels up at most) that holds
/// the client data, as `canvas_wz` looks for it.
fn client_dir_for(exe: &std::path::Path) -> Option<std::path::PathBuf> {
    exe.ancestors()
        .skip(1)
        .take(4)
        .find(|dir| crate::game_font::canvas_wz(dir).is_some())
        .map(std::path::Path::to_path_buf)
}

fn inspect(hwnd: HWND, own_pid: u32) -> Option<WindowInfo> {
    if hwnd.is_null() {
        return None;
    }

    unsafe {
        if IsWindowVisible(hwnd) == 0 {
            return None;
        }

        let ex_style = GetWindowLongW(hwnd, GWL_EXSTYLE) as u32;
        if ex_style & WS_EX_TOOLWINDOW != 0 {
            return None;
        }

        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, &mut pid);
        if pid == 0 || pid == own_pid {
            return None;
        }

        let title = window_title(hwnd);
        if title.trim().is_empty() {
            return None;
        }

        let mut client = RECT {
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
        };
        if GetClientRect(hwnd, &mut client) == 0 {
            return None;
        }

        let w = client.right - client.left;
        let h = client.bottom - client.top;
        if w <= 0 || h <= 0 {
            return None;
        }

        let mut origin = POINT { x: 0, y: 0 };
        if ClientToScreen(hwnd, &mut origin) == 0 {
            origin.x = 0;
            origin.y = 0;
        }

        Some(WindowInfo {
            hwnd: hwnd as usize as i64,
            title,
            process: process_name(pid),
            pid,
            minimized: IsIconic(hwnd) != 0,
            client: Rect { x: 0, y: 0, w, h },
            screen: Rect {
                x: origin.x,
                y: origin.y,
                w,
                h,
            },
        })
    }
}

struct EnumContext {
    own_pid: u32,
    windows: Vec<WindowInfo>,
}

unsafe extern "system" fn enum_window(hwnd: HWND, lparam: LPARAM) -> BOOL {
    let context = &mut *(lparam as *mut EnumContext);
    if let Some(info) = inspect(hwnd, context.own_pid) {
        context.windows.push(info);
    }
    1
}

fn enumerate_windows() -> Vec<WindowInfo> {
    let mut context = EnumContext {
        own_pid: std::process::id(),
        windows: Vec::new(),
    };

    unsafe {
        EnumWindows(
            Some(enum_window),
            &mut context as *mut EnumContext as LPARAM,
        );
    }

    context
        .windows
        .sort_by_key(|window| window.title.to_lowercase());
    context.windows
}

pub(crate) fn resolve_selector(selector: &WindowSelector) -> Option<WindowInfo> {
    let wanted_title = selector.title.to_lowercase();
    let wanted_process = selector.process.to_lowercase();
    if wanted_title.is_empty() && wanted_process.is_empty() {
        return None;
    }

    let mut best: Option<(u8, WindowInfo)> = None;
    for window in enumerate_windows() {
        let title_match = !wanted_title.is_empty() && window.title.to_lowercase() == wanted_title;
        let process_match =
            !wanted_process.is_empty() && window.process.to_lowercase() == wanted_process;

        let score = match (title_match, process_match) {
            (true, true) => 3,
            (false, true) => 2,
            (true, false) => 1,
            (false, false) => 0,
        };
        if score == 0 {
            continue;
        }

        let better = match &best {
            None => true,
            Some((best_score, best_window)) => {
                score > *best_score
                    || (score == *best_score
                        && window.client.w * window.client.h
                            > best_window.client.w * best_window.client.h)
            }
        };
        if better {
            best = Some((score, window));
        }
    }

    best.map(|(_, window)| window)
}

fn found_status(selector: WindowSelector, window: WindowInfo) -> TargetStatus {
    TargetStatus {
        selector: Some(selector),
        configured: true,
        found: true,
        title: Some(window.title),
        process: Some(window.process),
        pid: Some(window.pid),
        hwnd: Some(window.hwnd),
        minimized: window.minimized,
        client: Some(window.client),
        screen: Some(window.screen),
    }
}

pub(crate) fn status_for(selector: &Option<WindowSelector>) -> TargetStatus {
    match selector {
        Some(selector) => match resolve_selector(selector) {
            Some(window) => found_status(selector.clone(), window),
            None => TargetStatus {
                selector: Some(selector.clone()),
                configured: true,
                found: false,
                title: None,
                process: None,
                pid: None,
                hwnd: None,
                minimized: false,
                client: None,
                screen: None,
            },
        },
        None => TargetStatus {
            selector: None,
            configured: false,
            found: false,
            title: None,
            process: None,
            pid: None,
            hwnd: None,
            minimized: false,
            client: None,
            screen: None,
        },
    }
}

pub(crate) fn publish_status<R: Runtime>(
    app: &AppHandle<R>,
    state: &TargetState,
    status: TargetStatus,
) {
    let changed = {
        let mut published = lock(&state.published);
        if published.as_ref() == Some(&status) {
            false
        } else {
            *published = Some(status.clone());
            true
        }
    };

    if changed {
        let _ = app.emit("target-status", status);
    }
}

#[tauri::command]
pub fn list_windows() -> Vec<WindowInfo> {
    enumerate_windows()
}

#[tauri::command]
pub fn get_target_status(state: State<'_, TargetState>) -> TargetStatus {
    let selector = lock(&state.selector).clone();
    status_for(&selector)
}

#[tauri::command]
pub fn set_target<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, TargetState>,
    title: String,
    process: String,
) -> Result<TargetStatus, String> {
    let selector = WindowSelector {
        title: title.trim().to_string(),
        process: process.trim().to_string(),
    };

    if selector.title.is_empty() && selector.process.is_empty() {
        return Err("a window title or process name is required".into());
    }

    let window =
        resolve_selector(&selector).ok_or_else(|| "that window is not open".to_string())?;
    crate::settings::save_target(Some(&selector))?;

    *lock(&state.selector) = Some(selector.clone());

    let status = found_status(selector, window);
    publish_status(&app, &state, status.clone());
    Ok(status)
}

#[tauri::command]
pub fn clear_target<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, TargetState>,
) -> Result<TargetStatus, String> {
    crate::settings::save_target(None)?;
    *lock(&state.selector) = None;

    let status = status_for(&None);
    publish_status(&app, &state, status.clone());
    Ok(status)
}

#[tauri::command]
pub fn open_target_window<R: Runtime>(app: AppHandle<R>) {
    open_target_picker(&app);
}

/// Open (or reveal) the target picker.
///
/// The window must be built from the event loop, never synchronously inside the
/// IPC message handler: a webview created there comes up blank. Calling
/// `run_on_main_thread` directly is not enough because from the main thread it
/// runs the closure inline, still inside the handler — so hop through a thread
/// first, which guarantees the build is queued to the loop.
pub fn open_target_picker<R: Runtime>(app: &AppHandle<R>) {
    let handle = app.clone();
    std::thread::spawn(move || {
        let inner = handle.clone();
        let _ = handle.run_on_main_thread(move || open_target_picker_on_main(&inner));
    });
}

fn open_target_picker_on_main<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window("target") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        return;
    }

    let _ = tauri::WebviewWindowBuilder::new(
        app,
        "target",
        tauri::WebviewUrl::App("index.html".into()),
    )
    .title("MScout — Target window")
    .inner_size(640.0, 560.0)
    .min_inner_size(480.0, 360.0)
    .build();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_game_folder_is_the_nearest_one_holding_the_client_data() {
        let root = std::env::temp_dir().join(format!("mscout-client-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let mscw = root.join("MapleStory").join("MSCW");
        let canvas = mscw.join("Data/UI/_Canvas");
        std::fs::create_dir_all(&canvas).expect("dirs");
        std::fs::write(canvas.join("_Canvas_000.wz"), b"").expect("file");
        let bin = mscw.join("bin");
        std::fs::create_dir_all(&bin).expect("bin");

        // The exe beside the data, one folder below it, or in the parent that
        // holds MSCW/ all resolve; a folder with no data does not.
        assert_eq!(
            client_dir_for(&mscw.join("MapleStory.exe")),
            Some(mscw.clone())
        );
        assert_eq!(
            client_dir_for(&bin.join("MapleStory.exe")),
            Some(mscw.clone())
        );
        assert_eq!(
            client_dir_for(&root.join("MapleStory").join("MapleStory.exe")),
            Some(root.join("MapleStory"))
        );
        assert_eq!(client_dir_for(&root.join("Other").join("game.exe")), None);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn enumerates_visible_windows() {
        let windows = enumerate_windows();
        println!("enumerated {} windows", windows.len());
        for window in windows.iter().take(5) {
            println!(
                "  {} [{}] {}x{}",
                window.title, window.process, window.client.w, window.client.h
            );
        }
        assert!(!windows.is_empty(), "expected at least one titled window");
    }

    #[test]
    fn resolves_a_listed_window() {
        let windows = enumerate_windows();
        // A selector names a window by title and process, so it can only pick out
        // a window that no other listed window shares both with (two copies of
        // one app, or two of its windows with one title, are not resolvable).
        let first = windows
            .iter()
            .find(|window| {
                windows
                    .iter()
                    .filter(|other| other.title == window.title && other.process == window.process)
                    .count()
                    == 1
            })
            .expect("no uniquely named window to resolve");
        let selector = WindowSelector {
            title: first.title.clone(),
            process: first.process.clone(),
        };

        let found = resolve_selector(&selector).expect("listed window did not resolve");
        assert_eq!(found.hwnd, first.hwnd);
    }
}
