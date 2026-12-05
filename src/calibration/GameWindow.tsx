// The game window, at the top of Setup: what MScout is attached to, and the
// window list to change it, folded away until it is needed. MScout attaches to
// MapleStory by itself, so most players never open the list.

import { useCallback, useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import * as api from "../api";
import type { TargetStatus, WindowInfo } from "../types";

const SCAN_MS = 1500;
const GAME_PROCESS = "maplestory.exe";

function statusLine(status: TargetStatus | null): string {
  if (!status) return "Checking…";
  if (!status.configured) return "No game window chosen. Start the game, or choose its window below.";
  if (status.found && status.minimized) {
    return "Attached, but the game is minimized. Restore it to read.";
  }
  if (status.found) {
    const client = status.client;
    return client ? `Attached · ${client.w}×${client.h}` : "Attached";
  }
  const wanted = status.selector;
  if (!wanted) return "Waiting for the game.";
  return `Waiting for ${wanted.process || wanted.title} to start. It reattaches when the game is back.`;
}

type Props = {
  /** Show the window list from the start (opened from "Choose the game window"). */
  openAtStart: boolean;
};

export default function GameWindow({ openAtStart }: Props) {
  const [open, setOpen] = useState(openAtStart);
  const [windows, setWindows] = useState<WindowInfo[] | null>(null);
  const [status, setStatus] = useState<TargetStatus | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refreshStatus = useCallback(() => {
    api.getTargetStatus().then(setStatus).catch(() => undefined);
  }, []);

  const scan = useCallback(() => {
    api
      .listWindows()
      .then(setWindows)
      .catch((cause) => {
        setWindows([]);
        setError(String(cause));
      });
  }, []);

  useEffect(() => {
    refreshStatus();
    const status = listen<TargetStatus>("target-status", (event) => setStatus(event.payload));
    // Ctrl+Alt+T, the tray or the overlay asked for the list while Setup was open.
    const picker = listen("open-picker", () => setOpen(true));
    return () => {
      void status.then((fn) => fn());
      void picker.then((fn) => fn());
    };
  }, [refreshStatus]);

  // The list is only scanned while it is shown.
  useEffect(() => {
    if (!open) return;
    scan();
    const id = window.setInterval(scan, SCAN_MS);
    return () => window.clearInterval(id);
  }, [open, scan]);

  const attach = (target: WindowInfo) => {
    setError(null);
    api
      .setTarget({ title: target.title, process: target.process })
      .then((next) => {
        setStatus(next);
        setOpen(false);
      })
      .catch((cause) => setError(String(cause)));
  };

  const detach = () => {
    setError(null);
    api.clearTarget().then(setStatus).catch((cause) => setError(String(cause)));
  };

  const selector = status?.selector ?? null;
  const dotClass = !status?.configured
    ? "off"
    : status.found
      ? status.minimized
        ? "degraded"
        : "reading"
      : "lost";
  const isSelected = (target: WindowInfo) =>
    selector !== null && selector.title === target.title && selector.process === target.process;
  const games = (windows ?? []).filter((w) => w.process.toLowerCase() === GAME_PROCESS);
  const others = (windows ?? []).filter((w) => w.process.toLowerCase() !== GAME_PROCESS);

  const row = (target: WindowInfo) => (
    <button
      key={target.hwnd}
      className={`win-row ${isSelected(target) ? "on" : ""}`}
      onClick={() => attach(target)}
    >
      <span className="win-title">{target.title}</span>
      <span className="win-proc">
        {target.process || "unknown program"} · {target.client.w}×{target.client.h}
        {target.minimized ? " · minimized" : ""}
      </span>
    </button>
  );

  return (
    <section className="game-window">
      <div className="target-card">
        <span className={`dot ${dotClass}`} />
        <div className="target-meta">
          <strong>
            {status?.configured
              ? status.found
                ? status.title
                : selector?.title || selector?.process || "Game window"
              : "No game window"}
          </strong>
          <span className="muted small">{statusLine(status)}</span>
        </div>
        <button className={`ghost ${open ? "on" : ""}`} onClick={() => setOpen(!open)}>
          {open ? "Done" : "Change…"}
        </button>
        {status?.configured && (
          <button
            className="ghost"
            title="Stop reading this window. MScout won't attach by itself until you choose one again."
            onClick={detach}
          >
            Detach
          </button>
        )}
      </div>

      {open && (
        <div className="win-picker">
          <p className="muted small">
            The game must run windowed or borderless; exclusive fullscreen can't be captured.
          </p>
          <h2>Game</h2>
          {windows === null && <div className="empty">Looking for windows…</div>}
          {windows !== null && games.length === 0 && (
            <p className="muted small">MapleStory isn't running. Start it and it appears here.</p>
          )}
          <div className="win-list">{games.map(row)}</div>
          {others.length > 0 && (
            <>
              <h2>Other windows</h2>
              <div className="win-list">{others.map(row)}</div>
            </>
          )}
          {error && <p className="error small">{error}</p>}
        </div>
      )}
    </section>
  );
}
