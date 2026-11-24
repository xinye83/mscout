use std::path::PathBuf;

use crate::profile::Profile;
use crate::settings::{Region, UiMode};

/// Name/job boxes that earlier presets shipped, with the width that replaced
/// them. The old boxes were measured on one character and only fit "Page" and
/// "Euroblood": a longer job such as "Beginner", or a longer name, was clipped
/// and reported unrecognised. The new widths run to just short of the divider
/// that closes the level panel, measured on every `testdata/` HUD frame.
///
/// (client width, client height, old box, new width). The 1366×768 boxes are
/// shared by all three UI Sizes. 1920×1080 Default and Filtered keep their boxes
/// for now: their anti-aliased name/job reader is sensitive to how much empty
/// panel follows the text, and the corpus has one name and one job to check a
/// wider box against.
const NARROW_IDENTITY_BOXES: &[(u32, u32, Region, i32)] = &[
    (
        1366,
        768,
        Region {
            x: 366,
            y: 737,
            w: 34,
            h: 12,
        },
        120,
    ),
    (
        1366,
        768,
        Region {
            x: 366,
            y: 751,
            w: 60,
            h: 13,
        },
        120,
    ),
    (
        1920,
        1080,
        Region {
            x: 645,
            y: 1050,
            w: 27,
            h: 11,
        },
        118,
    ),
    (
        1920,
        1080,
        Region {
            x: 645,
            y: 1064,
            w: 55,
            h: 9,
        },
        118,
    ),
];

/// Widen a saved profile's name/job box that is still exactly an old shipped
/// one. A box the player drew is left alone, and so is a box with a taught
/// fingerprint, because the fingerprint is cropped to the box and would stop
/// matching. Returns whether anything changed.
/// The EXP box earlier presets shipped at 1366x768, before it covered the
/// whole readout field: 88 px wide, ending where a 15-character readout ends,
/// so a longer number was clipped. The new box runs to the end of the field
/// and starts four rows lower, below the bevel at the field's top-right corner,
/// which a full-width box would read as a `]`. Profiles of every size carry it moved with
/// the HUD bar.
const NARROW_EXP_BOX: Region = Region {
    x: 747,
    y: 733,
    w: 88,
    h: 16,
};

/// A full-width box that kept the old top, which a development build saved
/// into profiles for a few minutes: it reaches the bevel and reads a `]`.
const FULL_HEIGHT_EXP_BOX: Region = Region {
    x: 747,
    y: 733,
    w: 104,
    h: 16,
};

/// The measured 1920x1080 Ideal EXP box the 0.6.0 preset shipped, before every
/// size took its boxes from 1366x768.
const OLD_1080_IDEAL_EXP_BOX: Region = Region {
    x: 1023,
    y: 1050,
    w: 90,
    h: 11,
};

/// Give a profile still on an old shipped EXP box the box that covers the
/// whole readout field: from just after "EXP." to the end of the field, at the
/// profile's picture size. A box the player drew is left alone. Whether the
/// profile changed.
pub fn widen_exp_box(profile: &mut Profile) -> bool {
    let (w, h) = (profile.client_w, profile.client_h);
    let Some(current) = profile.calibration.exp else {
        return false;
    };
    let (dx, dy) = ((w as i32 - 1366) / 2, h as i32 - 768);
    let shifted = |old: Region| Region {
        x: old.x + dx,
        y: old.y + dy,
        ..old
    };
    let old_box = current == shifted(NARROW_EXP_BOX)
        || current == shifted(FULL_HEIGHT_EXP_BOX)
        || ((w, h, profile.ui_mode) == (1920, 1080, UiMode::Ideal)
            && current == OLD_1080_IDEAL_EXP_BOX);
    if !old_box {
        return false;
    }
    let Some(wide) = shipped(1366, 768, profile.ui_mode)
        .and_then(|preset| preset.calibration.exp)
        .map(|exp| Region {
            x: exp.x + dx,
            y: exp.y + dy,
            ..exp
        })
    else {
        return false;
    };
    if wide == current {
        return false;
    }
    profile.calibration.exp = Some(wide);
    true
}

pub fn widen_identity_boxes(profile: &mut Profile) -> bool {
    let (w, h) = (profile.client_w, profile.client_h);
    let widen = |region: &mut Option<Region>, taught: bool| -> bool {
        let Some(current) = region.as_mut() else {
            return false;
        };
        if taught {
            return false;
        }
        match NARROW_IDENTITY_BOXES
            .iter()
            .find(|(cw, ch, old, _)| (*cw, *ch) == (w, h) && old == current)
        {
            Some((_, _, _, new_w)) => {
                current.w = *new_w;
                true
            }
            None => false,
        }
    };
    let name = widen(
        &mut profile.calibration.name,
        profile.identities.name.is_some(),
    );
    let job = widen(
        &mut profile.calibration.job,
        profile.identities.job.is_some(),
    );
    name || job
}

/// Where presets are looked up, in order. A `data/presets/` file wins so a
/// preset can be corrected or added without rebuilding; otherwise the copy that
/// ships with the app is used.
fn dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();

    if let Ok(data) = crate::data_dir() {
        dirs.push(data.join("presets"));
    }

    if cfg!(debug_assertions) {
        dirs.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("presets"));
    } else if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            dirs.push(parent.join("presets"));
        }
    }

    dirs
}

/// The preset for a client size and UI Size, if one ships (or was dropped in). A
/// preset carries the boxes only: the digit atlases are seeded from the installed
/// client (or taught), and the map/name/job fingerprints stay per-player. A pair
/// with no preset falls back to drawing its own boxes.
pub fn for_size(client_w: u32, client_h: u32, ui_mode: UiMode) -> Option<Profile> {
    if let Some(profile) = shipped(client_w, client_h, ui_mode) {
        return Some(profile);
    }
    derived(client_w, client_h, ui_mode)
}

/// A preset file for exactly this size and UI Size.
fn shipped(client_w: u32, client_h: u32, ui_mode: UiMode) -> Option<Profile> {
    let name = format!("{client_w}x{client_h}{}.json", ui_mode.suffix());

    for dir in dirs() {
        let Ok(text) = std::fs::read_to_string(dir.join(&name)) else {
            continue;
        };
        let text = text.strip_prefix('\u{feff}').unwrap_or(&text);
        let Ok(mut profile) = serde_json::from_str::<Profile>(text) else {
            continue;
        };
        if profile.client_w == client_w && profile.client_h == client_h {
            // The filename carries the mode, so a preset written before UI Size
            // was tracked still lands on its own mode.
            profile.ui_mode = ui_mode;
            return Some(profile);
        }
    }

    None
}

/// The 1x picture the readers see ([`crate::native::prepare`]) puts the HUD
/// bar centred on its bottom edge at every size, so the 1366x768 boxes, moved
/// with the bar, fit any picture: a 1228x768 Default picture at 1920x1200, a
/// 1280x720 Ideal one at 2560x1440, or a 1920x1200 Ideal client. The
/// derivation reproduces the measured 1920x1080 Ideal preset to within its
/// padding.
fn derived(width: u32, height: u32, ui_mode: UiMode) -> Option<Profile> {
    if width < BAR_WIDTH || height < BAR_ROWS {
        return None;
    }
    let mut profile = shipped(1366, 768, ui_mode)?;
    let dx = (width as i32 - 1366) / 2;
    let dy = height as i32 - 768;
    let calibration = &mut profile.calibration;
    for region in [
        &mut calibration.exp,
        &mut calibration.level,
        &mut calibration.name,
        &mut calibration.job,
    ]
    .into_iter()
    .flatten()
    {
        region.x += dx;
        region.y += dy;
    }
    calibration.client_w = Some(width);
    calibration.client_h = Some(height);
    profile.client_w = width;
    profile.client_h = height;
    Some(profile)
}

/// The HUD bar's size in the 1x picture; a smaller picture cannot hold it.
const BAR_WIDTH: u32 = 800;
const BAR_ROWS: u32 = 64;

#[cfg(test)]
mod tests {
    use super::*;

    fn old_ideal_profile() -> Profile {
        let mut profile = Profile::new_for_mode(1920, 1080, UiMode::Ideal);
        profile.calibration.job = Some(Region {
            x: 645,
            y: 1050,
            w: 27,
            h: 11,
        });
        profile.calibration.name = Some(Region {
            x: 645,
            y: 1064,
            w: 55,
            h: 9,
        });
        profile
    }

    #[test]
    fn old_exp_boxes_are_widened_at_every_size() {
        for (w, h, mode) in [
            (1366, 768, UiMode::Default),
            (1228, 768, UiMode::Default),
            (1280, 720, UiMode::Ideal),
        ] {
            let mut profile = Profile::new_for_mode(w, h, mode);
            let (dx, dy) = ((w as i32 - 1366) / 2, h as i32 - 768);
            profile.calibration.exp = Some(Region {
                x: 747 + dx,
                y: 733 + dy,
                w: 88,
                h: 16,
            });
            assert!(widen_exp_box(&mut profile), "{w}x{h}");
            let exp = profile.calibration.exp.expect("exp");
            assert_eq!((exp.x, exp.y, exp.w, exp.h), (747 + dx, 737 + dy, 104, 12));
            assert!(!widen_exp_box(&mut profile), "once");
        }
        let mut ideal = Profile::new_for_mode(1920, 1080, UiMode::Ideal);
        ideal.calibration.exp = Some(OLD_1080_IDEAL_EXP_BOX);
        assert!(widen_exp_box(&mut ideal));
        assert_eq!(
            ideal.calibration.exp.map(|r| (r.x, r.y, r.w, r.h)),
            Some((1024, 1049, 104, 12))
        );
        let mut interim = Profile::new_for_mode(1228, 768, UiMode::Default);
        interim.calibration.exp = Some(Region {
            x: 678,
            y: 733,
            w: 104,
            h: 16,
        });
        assert!(widen_exp_box(&mut interim), "the interim full-height box");
        assert_eq!(interim.calibration.exp.map(|r| (r.y, r.h)), Some((737, 12)));
        let mut drawn = Profile::new_for_mode(1366, 768, UiMode::Default);
        drawn.calibration.exp = Some(Region {
            x: 740,
            y: 731,
            w: 120,
            h: 18,
        });
        assert!(!widen_exp_box(&mut drawn), "a drawn box is the player's");
    }

    #[test]
    fn old_shipped_identity_boxes_are_widened() {
        let mut profile = old_ideal_profile();
        assert!(widen_identity_boxes(&mut profile));
        assert_eq!(profile.calibration.job.map(|r| r.w), Some(118));
        assert_eq!(profile.calibration.name.map(|r| r.w), Some(118));
        assert!(!widen_identity_boxes(&mut profile), "widening runs once");
    }

    #[test]
    fn drawn_or_taught_identity_boxes_are_left_alone() {
        let mut drawn = old_ideal_profile();
        drawn.calibration.job = Some(Region {
            x: 640,
            y: 1048,
            w: 60,
            h: 14,
        });
        drawn.identities.name = Some(crate::settings::Template {
            label: "Euroblood".into(),
            w: 55,
            h: 9,
            pixels: String::new(),
        });
        assert!(!widen_identity_boxes(&mut drawn));
        assert_eq!(drawn.calibration.job.map(|r| r.w), Some(60));
        assert_eq!(drawn.calibration.name.map(|r| r.w), Some(55));
    }

    #[test]
    fn shipped_presets_use_the_wide_identity_boxes() {
        for (w, h, mode) in [
            (1366, 768, UiMode::Default),
            (1366, 768, UiMode::Ideal),
            (1366, 768, UiMode::Filtered),
            (1920, 1080, UiMode::Ideal),
        ] {
            let mut profile = for_size(w, h, mode).expect("shipped preset");
            assert!(
                !widen_identity_boxes(&mut profile),
                "{} still ships a narrow name/job box",
                profile.key()
            );
        }
    }

    #[test]
    fn known_size_ships_with_boxes() {
        // Presets ship geometry only. Glyphs are seeded from the installed
        // client's bitmap atlas (or taught) at runtime, so no game-derived art
        // is committed to the repository.
        let profile = for_size(1920, 1080, UiMode::Ideal).expect("preset for 1920x1080");
        assert_eq!(profile.key(), "1920x1080@ideal");
        assert!(profile.is_calibrated(), "preset must carry usable boxes");
    }

    #[test]
    fn shipped_presets_contain_no_game_art() {
        // D24: presets ship geometry only. No Nexon glyph atlases, map
        // fingerprints or identity templates may enter the repository.
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("presets");
        let mut checked = 0;
        for entry in std::fs::read_dir(&dir).expect("presets dir") {
            let path = entry.expect("preset entry").path();
            if path.extension().and_then(|ext| ext.to_str()) != Some("json") {
                continue;
            }
            let text = std::fs::read_to_string(&path).expect("preset text");
            let profile: Profile = serde_json::from_str(&text).expect("preset json");
            assert!(
                profile.atlas.glyphs.is_empty(),
                "{} ships EXP glyph art",
                path.display()
            );
            assert!(
                profile.level_atlas.glyphs.is_empty(),
                "{} ships level glyph art",
                path.display()
            );
            assert!(
                profile.map_atlas.glyphs.is_empty(),
                "{} ships map glyph art",
                path.display()
            );
            assert!(
                profile.maps.is_empty() && profile.streets.is_empty(),
                "{} ships taught map fingerprints",
                path.display()
            );
            assert!(
                profile.identities.name.is_none() && profile.identities.job.is_none(),
                "{} ships identity fingerprints",
                path.display()
            );
            checked += 1;
        }
        assert!(
            checked >= 3,
            "expected the shipped preset set, found {checked}"
        );
    }

    #[test]
    fn ideal_presets_cover_the_two_supported_resolutions() {
        for (w, h) in [(1366, 768), (1920, 1080)] {
            let profile =
                for_size(w, h, UiMode::Ideal).unwrap_or_else(|| panic!("Ideal preset for {w}x{h}"));
            assert!(profile.is_calibrated(), "{w}x{h} has no usable boxes");
            assert!(
                profile.calibration.level.is_some(),
                "{w}x{h} Ideal preset has no level box"
            );
            assert!(
                profile.calibration.name.is_some() && profile.calibration.job.is_some(),
                "{w}x{h} Ideal preset has no name/job boxes"
            );
        }
        // 1920x1200 ships no file; its boxes are derived from 1366x768.
        assert!(shipped(1920, 1200, UiMode::Ideal).is_none());
    }

    #[test]
    fn a_picture_too_small_for_the_hud_has_none() {
        assert!(for_size(640, 480, UiMode::Default).is_none());
    }

    #[test]
    fn other_sizes_move_the_1366x768_boxes_with_the_bar() {
        let base = for_size(1366, 768, UiMode::Default).expect("1366x768");
        for (w, h) in [(1228, 768), (1280, 720), (1920, 1200)] {
            let profile = for_size(w, h, UiMode::Default).expect("derived");
            let (dx, dy) = ((w as i32 - 1366) / 2, h as i32 - 768);
            let moved = |r: Option<Region>| r.map(|r| (r.x - dx, r.y - dy, r.w, r.h));
            let base_box = |r: Option<Region>| r.map(|r| (r.x, r.y, r.w, r.h));
            assert_eq!(
                moved(profile.calibration.exp),
                base_box(base.calibration.exp)
            );
            assert_eq!(
                moved(profile.calibration.name),
                base_box(base.calibration.name)
            );
            assert_eq!((profile.client_w, profile.client_h), (w, h));
        }
    }

    #[test]
    fn verified_modes_ship_presets_and_the_rest_fall_back() {
        // 1366x768 is verified in all three UI modes. The modes share the same
        // HUD geometry, and the saved-frame corpus reads every mode and minimap
        // state with the shipped boxes.
        for mode in UiMode::ALL {
            let profile =
                for_size(1366, 768, mode).unwrap_or_else(|| panic!("1366x768 preset for {mode:?}"));
            assert!(
                profile.is_calibrated(),
                "1366x768 {mode:?} has no usable boxes"
            );
            assert!(profile.calibration.level.is_some());
            assert!(
                profile.calibration.name.is_some() && profile.calibration.job.is_some(),
                "1366x768 {mode:?} has no name/job boxes"
            );
        }

        // 1920x1080 ships all three UI modes from 0.6.0. Ideal has its own
        // geometry; Default and Filtered share the measured set.
        for mode in UiMode::ALL {
            let profile = for_size(1920, 1080, mode)
                .unwrap_or_else(|| panic!("1920x1080 preset for {mode:?}"));
            assert!(
                profile.is_calibrated(),
                "1920x1080 {mode:?} has no usable boxes"
            );
            assert!(profile.calibration.level.is_some());
            assert!(
                profile.calibration.name.is_some() && profile.calibration.job.is_some(),
                "1920x1080 {mode:?} has no name/job boxes"
            );
        }

        // Other sizes ship no file; their boxes are derived from 1366x768.
        for mode in UiMode::ALL {
            assert!(shipped(1920, 1200, mode).is_none());
            assert!(for_size(1920, 1200, mode).is_some_and(|p| p.is_calibrated()));
        }
    }
}
