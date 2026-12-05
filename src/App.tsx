import { useEffect, useMemo, useRef, useState } from "react";
import * as api from "./api";
import { listen } from "@tauri-apps/api/event";
import type { CaptureStatus, Profile, Sample, TargetStatus } from "./types";
import { currentCharacterRun, formatDuration, formatRate, total } from "./rates";
import {
  percentRate,
  rateSeries,
  rateSpread,
  secondsToLevel,
  sessions,
  SESSION_BREAK,
  slicesFromSamples,
  typicalGain,
  windowRate,
} from "./stats";
import { expRequired } from "./expTable";
import RateChart, { type Marker } from "./RateChart";
import { dotState } from "./overlayState";

/** Six hours of 1 Hz rows: enough for a long session's summary and bests. */
const MAX_SAMPLES = 21_600;
/** The extra figures the collapsed overlay can show, picked in the expanded view. */
const FIELDS = {
  pct: "%/h",
  session: "Session",
  // Stored as "breaks" since the with-breaks rate it replaced, so a saved
  // choice carries over.
  breaks: "Session rate",
  kills: "Kills",
} as const;
type Field = keyof typeof FIELDS;
const FIELDS_KEY = "mscout.overlayFields";

function loadFields(): Field[] {
  try {
    const stored = JSON.parse(localStorage.getItem(FIELDS_KEY) ?? "[]");
    return Array.isArray(stored) ? stored.filter((f): f is Field => f in FIELDS) : [];
  } catch {
    return [];
  }
}

function saveFields(fields: Field[]) {
  try {
    localStorage.setItem(FIELDS_KEY, JSON.stringify(fields));
  } catch {
    // Storage can be unavailable; the choice then lasts until the window closes.
  }
}

function lastLine(map: string): string {
  const lines = map.split("\n");
  return lines[lines.length - 1];
}
/** Solid dash placeholders, sized to the element they stand in for. */
const PLACEHOLDER = {
  map: "———",
  street: "———",
  name: "———",
  job: "——",
  level: "—",
  pct: "—%",
  rate: "—/h",
  eta: "—",
  next: "—",
};

function joinWords(words: string[]): string {
  if (words.length <= 1) return words[0] ?? "";
  return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

function lastGainAt(samples: Sample[]): number | null {
  for (let i = samples.length - 1; i > 0; i -= 1) {
    if (total(samples[i]) > total(samples[i - 1])) {
      return samples[i].t;
    }
  }
  return null;
}

export default function App() {
  const [samples, setSamples] = useState<Sample[]>([]);
  const [expanded, setExpanded] = useState(false);
  const [interactive, setInteractive] = useState(false);
  const [target, setTarget] = useState<TargetStatus | null>(null);
  const [capture, setCapture] = useState<CaptureStatus | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [sessionStart] = useState(() => Math.floor(Date.now() / 1000));

  useEffect(() => {
    const now = Math.floor(Date.now() / 1000);
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    void api.readSamples({
      from: Math.floor(start.getTime() / 1000),
      to: now,
    })
      .then(setSamples)
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    const unlisten = listen<Sample>("live-sample", (event) => {
      setSamples((current) => {
        const last = current[current.length - 1];
        if (last && last.t === event.payload.t) return current;
        const next = [...current, event.payload];
        return next.length > MAX_SAMPLES ? next.slice(next.length - MAX_SAMPLES) : next;
      });
    });
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, []);

  useEffect(() => {
    const unlisten = listen<boolean>("interactive", (event) => setInteractive(event.payload));
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, []);

  useEffect(() => {
    const unlisten = listen<CaptureStatus>("capture-status", (event) =>
      setCapture(event.payload),
    );
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, []);

  useEffect(() => {
    void api.getProfile().then(setProfile).catch(() => undefined);
    const unlisten = listen<Profile>("profile", (event) => setProfile(event.payload));
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, []);

  useEffect(() => {
    void api.getTargetStatus()
      .then(setTarget)
      .catch(() => undefined);
    const unlisten = listen<TargetStatus>("target-status", (event) =>
      setTarget(event.payload),
    );
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, []);

  useEffect(() => {
    // Send the panel's height with the new width: this effect runs after the
    // panel re-rendered, so it is the height the new mode needs.
    const panel = document.querySelector<HTMLElement>(".panel");
    const height = panel ? Math.ceil(panel.getBoundingClientRect().height) : undefined;
    void api.setMode({ expanded, height }).catch(() => undefined);
  }, [expanded]);

  // Only a reading captured during this run counts as live. On-disk history is
  // loaded for the chart and rates, but must never be shown as the current
  // value: with no game attached the overlay holds placeholders instead.
  const current =
    capture?.state === "lost"
      ? undefined
      : samples.filter((sample) => sample.t >= sessionStart).at(-1);

  // Rows whose level was never recognised are shown live but kept out of the
  // chart and the rates: with level 0 the cumulative total has no meaning, and the
  // curve would bend towards the origin. Only the character now on screen is
  // charted: a rate across a character switch compares two unrelated totals.
  // Live reads the history did not record (not yet verified, or held by the
  // guard) are shown but not charted, so the overlay's rates match the history's.
  const charted = useMemo(
    () =>
      currentCharacterRun(
        samples.filter((sample) => sample.lv > 0 && sample.recorded !== false),
      ),
    [samples],
  );

  const slices = useMemo(() => slicesFromSamples(charted), [charted]);
  const derived = useMemo(() => {
    if (!current) return null;
    // Rates are EXP over recorded clock time (SPEC §7), breaks included. A
    // window shows once the run covers it.
    const rate5 = windowRate(slices, 300);
    const rate30 = windowRate(slices, 1800);
    const gainAt = lastGainAt(charted);
    const idle = gainAt === null || current.t - gainAt > 120;
    // The session still going: its last gain is within the session break.
    const last = sessions(slices).at(-1);
    const session = last && current.t - last.end <= SESSION_BREAK ? last : null;
    const sessionSlices = session ? slices.filter((slice) => slice.t >= session.start) : [];
    const spread = session ? rateSpread(sessionSlices) : null;
    const sessionRate =
      session && session.wall > 0 ? (session.recordedGained / session.wall) * 3600 : null;
    const typical = typicalGain(slices);
    const req = expRequired(current.lv);
    const eta = idle ? null : secondsToLevel(current.lv, current.exp, rate5);
    return {
      rate5,
      rate30,
      // No ETA while idle: the estimate would only climb.
      eta,
      // A fast pace is a short time: the high rate gives the low end.
      etaRange:
        eta !== null && spread
          ? {
              low: secondsToLevel(current.lv, current.exp, spread.high),
              high: secondsToLevel(current.lv, current.exp, spread.low),
            }
          : null,
      etaSession: idle ? null : secondsToLevel(current.lv, current.exp, sessionRate),
      // Seconds since the last gain, while idle: "no EXP for 3 min".
      idleFor: idle && gainAt !== null ? current.t - gainAt : idle ? null : 0,
      idle,
      expLeft: req ? Math.max(0, req.value - current.exp) : null,
      sessionRate,
      pctRate: percentRate(current.lv, rate5),
      session,
      killsPerHour: typical && rate5 ? rate5 / typical : null,
      killsToLevel: typical && req ? Math.ceil(Math.max(0, req.value - current.exp) / typical) : null,
    };
  }, [charted, current, slices]);
  const rateData = useMemo(() => {
    const hourAgo = (charted.at(-1)?.t ?? 0) - 3600;
    return rateSeries(slices).filter((point) => point.t >= hourAgo);
  }, [charted, slices]);
  const markers = useMemo(() => {
    const out: Marker[] = [];
    let lastMapAt = -Infinity;
    for (let i = 1; i < charted.length; i += 1) {
      const [a, b] = [charted[i - 1], charted[i]];
      if (b.event === "death") out.push({ t: b.t, kind: "death" });
      if (b.lv > a.lv) out.push({ t: b.t, kind: "level" });
      const known = (sample: Sample) => !sample.mapHidden && sample.map !== "unknown";
      if (known(a) && known(b) && lastLine(a.map) !== lastLine(b.map)) {
        // Map changes within a minute of each other (a party quest's stages,
        // a misread that flickers) draw as one line, not a fence of them.
        if (b.t - lastMapAt >= 60) out.push({ t: b.t, kind: "map" });
        lastMapAt = b.t;
      }
    }
    return out;
  }, [charted]);
  const [fields, setFields] = useState<Field[]>(loadFields);
  const toggleField = (field: Field) =>
    setFields((current) => {
      const next = current.includes(field)
        ? current.filter((f) => f !== field)
        : [...current, field];
      saveFields(next);
      return next;
    });
  const targetLabel = !target
    ? "…"
    : !target.configured
      ? "none"
      : target.found
        ? target.minimized
          ? "minimized"
          : target.process || target.title || "attached"
        : "not found";

  const mapHidden = current?.mapHidden === true;
  const mapUnknown = current?.map === "unknown" && !mapHidden;
  // Anything the overlay cannot show because it was never recognised. `profile` is
  // null until the first reading arrives, so it is not treated as missing. A level
  // of 0 is the backend's "not recognised" for the level box.
  const unrecognised: string[] = [];
  if (mapUnknown) unrecognised.push("map");
  // Name and job are only "not recognised" against a live reading: with no
  // game attached there is nothing to recognise, and blaming them sent players
  // to Calibration for a game that wasn't running.
  if (current && profile && !profile.name) unrecognised.push("name");
  if (current && profile && !profile.job) unrecognised.push("job");
  if (current && current.lv <= 0) unrecognised.push("level");

  const dot = dotState(capture, unrecognised, mapHidden);
  const lastHeight = useRef(0);

  // The window is created at a fixed size, and content that wraps (a multi-line
  // warning) used to overlap the rows below it. Let the panel decide the height and
  // push it to the window instead.
  useEffect(() => {
    const panel = document.querySelector<HTMLElement>(".panel");
    if (!panel) return;
    lastHeight.current = 0;

    const push = () => {
      const height = Math.ceil(panel.getBoundingClientRect().height);
      if (Math.abs(height - lastHeight.current) < 1) return;
      lastHeight.current = height;
      void api.resizeOverlay({ height }).catch(() => undefined);
    };

    push();
    const observer = new ResizeObserver(push);
    observer.observe(panel);
    return () => observer.disconnect();
  }, [expanded, current !== undefined]);
  const uncalibrated = capture?.state === "uncalibrated";
  const lost = capture?.state === "lost";
  const statusMapHidden = mapHidden && !lost;
  const [menuOpen, setMenuOpen] = useState(false);

  // One status line, not one per problem: two rows read as two separate complaints
  // and both ended with the same instruction, so they looked like echoes. The read
  // failure and the unrecognised fields are listed together and share one action.
  // A lost window is the exception: that reason is the whole message, and stale
  // field warnings from the last reading are noise.
  const waiting = !target?.configured
    ? "no game window chosen — pick it"
    : !target.found
      ? `waiting for ${target.process || target.title} to start`
      : "";
  const readReason =
    capture && capture.state !== "reading"
      ? capture.reason ?? (uncalibrated ? "not calibrated for this size" : "not reading")
      : !capture && target
        ? waiting
        : "";
  // The status line is a button that leads to the fix: the game picker when
  // there is no game, Calibration for anything misread.
  const needsGame = !!waiting && (lost || !capture);
  const statusParts: string[] = [];
  if (statusMapHidden) statusParts.push("minimap collapsed — expand it in game");
  if (readReason) statusParts.push(readReason);
  if (!lost && unrecognised.length > 0) {
    statusParts.push(`${joinWords(unrecognised)} not recognised`);
  }
  const statusAction = needsGame
    ? "Choose the game window"
    : unrecognised.length > 0 || uncalibrated || capture?.state === "degraded"
      ? "Fix in Calibration"
      : "";
  const statusTone = capture && capture.state !== "reading" ? capture.state : needsGame ? "lost" : "unrecognised";
  const openFix = () =>
    void (needsGame ? api.openTargetWindow() : api.openCalibration()).catch(() => undefined);

  // The overlay keeps its shape whatever the reading is doing. A value that could
  // not be read becomes a placeholder rather than dropping its row, so a failed
  // read can never reflow the window or hide the layout being read.
  const pct = current ? Math.max(0, Math.min(100, current.pct)) : 0;
  const lv = current?.lv ?? 0;
  const nextLv = lv > 0 ? lv + 1 : null;

  const rateText = (value: number | null | undefined) =>
    value === null || value === undefined ? PLACEHOLDER.rate : formatRate(value);
  const etaText = (value: number | null | undefined) =>
    value === null || value === undefined ? PLACEHOLDER.eta : formatDuration(value);
  const pctRateText = (value: number | null | undefined) =>
    value === null || value === undefined ? "—%/h" : `${value.toFixed(value >= 10 ? 1 : 2)}%/h`;
  const pausedText =
    derived?.idleFor && derived.idleFor >= 60
      ? `paused · no EXP for ${formatDuration(derived.idleFor)}`
      : "paused";
  // The headline ETA says what it is counting down to.
  const etaHeadline = !derived
    ? PLACEHOLDER.eta
    : derived.idle
      ? pausedText
      : derived.eta !== null && nextLv
        ? `${formatDuration(derived.eta)} to Lv ${nextLv}`
        : PLACEHOLDER.eta;
  const killsText = derived?.killsPerHour
    ? `≈${Math.round(derived.killsPerHour).toLocaleString()}/h · ${derived.killsToLevel?.toLocaleString() ?? "—"} to level`
    : null;
  const session = derived?.session ?? null;
  const sessionText = session
    ? `${formatDuration(session.wall)} · ${formatDuration(session.active)} active`
    : "—";
  const sessionGains = session
    ? [
        `+${session.gained.toLocaleString()} EXP`,
        session.levelUps ? `+${session.levelUps} lv` : "",
        `${session.deaths} death${session.deaths === 1 ? "" : "s"}${session.deaths ? ` (−${session.lost.toLocaleString()})` : ""}`,
      ]
        .filter(Boolean)
        .join(" · ")
    : "";
  const extras: Record<Field, string> = {
    pct: pctRateText(derived?.pctRate),
    session: `session ${sessionText}`,
    breaks: `session ${rateText(derived?.sessionRate)}`,
    kills: killsText ? `kills ${killsText}` : "kills —",
  };

  // The label is stored as "street\nmap name". The map name (last line) is what
  // actually identifies the map, so it is the headline; the street is context.
  // A collapsed minimap draws no name at all: both lines become placeholders and
  // "minimap collapsed" joins the status line.
  const mapLines = mapHidden || !current ? [] : current.map.split("\n");
  const mapLabel = mapHidden || !current ? PLACEHOLDER.map : mapLines[mapLines.length - 1];
  const mapSub =
    current && !mapHidden && mapLines.length > 1 ? mapLines[0] : PLACEHOLDER.street;
  const mapSubRead = current && !mapHidden && mapLines.length > 1;

  const name = profile?.name ?? null;
  const job = profile?.job ?? null;

  return (
    <div className={`panel ${expanded ? "expanded" : ""} ${interactive ? "active" : ""}`}>
      <div className="row head" data-tauri-drag-region>
        <span className={`dot ${dot.tone}`} title={dot.title} />
        <span
          className={`map ${current && !mapHidden && !mapUnknown ? "" : "muted"}`}
          data-tauri-drag-region
        >
          {mapLabel}
        </span>
        <span
          className="grip"
          title="Drag to move. Ctrl+Alt+M makes the overlay clickable when it isn't."
          data-tauri-drag-region
        >
          ⠿ drag
        </span>
      </div>
      <div className={`row map-sub ${mapSubRead ? "" : "muted"}`} data-tauri-drag-region>
        <span data-tauri-drag-region>{mapSub}</span>
      </div>

      <div className="row identity">
        <span className={name ? undefined : "muted"}>{name ?? PLACEHOLDER.name}</span>
        <span className="muted">·</span>
        <span className={job ? undefined : "muted"}>{job ?? PLACEHOLDER.job}</span>
      </div>

      <div className="row big">
        <span className={lv > 0 ? "level" : "level muted"}>
          Lv {lv > 0 ? lv : PLACEHOLDER.level}
        </span>
        <span className={`pct ${current ? "" : "muted"}`}>
          {current ? `${pct.toFixed(2)}%` : PLACEHOLDER.pct}
        </span>
      </div>

      <div className="bar" title={derived?.expLeft != null ? `${derived.expLeft.toLocaleString()} EXP to Lv ${nextLv}` : undefined}>
        <div className="fill" style={{ width: `${pct}%` }} />
      </div>

      <div className="row big">
        <span className="rate" title="EXP per hour over the last 5 minutes">
          {rateText(derived?.rate5)}
        </span>
        <span className="eta">{etaHeadline}</span>
      </div>

      {!expanded && fields.length > 0 && (
        <div className="row extras">
          {fields.map((field) => (
            <span key={field}>{extras[field]}</span>
          ))}
        </div>
      )}

      {expanded && (
        <div className="details">
          <section>
            <h3>Pace</h3>
            <div className="line">
              <span>Last 5 min</span>
              <span>{rateText(derived?.rate5)}</span>
            </div>
            <div className="line">
              <span>Last 30 min</span>
              <span className={derived?.rate30 == null ? "muted" : undefined}>
                {derived?.rate30 == null ? "not enough data yet" : rateText(derived.rate30)}
              </span>
            </div>
            <div className="line">
              <span>This session</span>
              <span>
                {rateText(derived?.sessionRate)}
                {session?.best5m != null && (
                  <span className="muted"> · best 5 min {rateText(session.best5m)}</span>
                )}
              </span>
            </div>
            <div className="line">
              <span>Level per hour</span>
              <span>{pctRateText(derived?.pctRate)}</span>
            </div>
            {killsText && (
              <div className="line">
                <span>Kills</span>
                <span>{killsText}</span>
              </div>
            )}
          </section>

          <section>
            <h3>
              Time to Lv {nextLv ?? "—"}
              {derived?.expLeft != null && ` · ${derived.expLeft.toLocaleString()} EXP left`}
            </h3>
            <div className="line">
              <span>At 5-min pace</span>
              <span className={derived?.idle ? "muted" : undefined}>
                {derived?.idle
                  ? "paused"
                  : derived?.eta != null
                    ? `${formatDuration(derived.eta)}${
                        derived.etaRange
                          ? ` (${etaText(derived.etaRange.low)}–${etaText(derived.etaRange.high)})`
                          : ""
                      }`
                    : PLACEHOLDER.eta}
              </span>
            </div>
            <div className="line">
              <span>At session pace</span>
              <span className={derived?.idle ? "muted" : undefined}>
                {derived?.idle ? "paused" : etaText(derived?.etaSession)}
              </span>
            </div>
          </section>

          <section>
            <h3>Session</h3>
            <div className="line">
              <span>{sessionText}</span>
              <span>{sessionGains}</span>
            </div>
          </section>

          <RateChart
            points={rateData}
            average={derived?.sessionRate ?? null}
            markers={markers}
            height={120}
          />
        </div>
      )}

      <div className="row buttons">
        <button className="ghost" onClick={() => setExpanded(!expanded)}>
          {expanded ? "Less ▴" : "More ▾"}
        </button>
        <button
          className="ghost"
          title="History (Ctrl+Alt+H)"
          onClick={() => void api.openHistory().catch(() => undefined)}
        >
          History
        </button>
        <button
          className={`ghost menu-toggle ${menuOpen ? "on" : ""}`}
          title="Game window, calibration and what the collapsed view shows"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen(!menuOpen)}
        >
          ⋯
        </button>
      </div>

      {menuOpen && (
        <div className="menu">
          <div className="line">
            <span className="muted">Game window: {targetLabel}</span>
            <button
              className="ghost"
              title="Choose the game window (Ctrl+Alt+T)"
              onClick={() => void api.openTargetWindow()}
            >
              Change…
            </button>
          </div>
          <div className="line">
            <span className="muted">Boxes and corrections</span>
            <button className="ghost" onClick={() => void api.openCalibration()}>
              Calibrate…
            </button>
          </div>
          <div className="menu-fields">
            <span className="muted">Show when collapsed:</span>
            {(Object.keys(FIELDS) as Field[]).map((field) => (
              <button
                key={field}
                className={`ghost ${fields.includes(field) ? "on" : ""}`}
                aria-pressed={fields.includes(field)}
                onClick={() => toggleField(field)}
              >
                {FIELDS[field]}
              </button>
            ))}
          </div>
          <div className="muted hotkeys">
            Ctrl+Alt+M click the overlay · V show/hide · H History · T game window
          </div>
        </div>
      )}

      {statusParts.length > 0 &&
        (statusAction ? (
          <button className={`status-btn ${statusTone}`} onClick={openFix}>
            <span>{statusParts.join(" · ")}</span>
            <span className="status-action">{statusAction} ›</span>
          </button>
        ) : (
          <div className={`status-btn ${statusTone}`}>
            <span>{statusParts.join(" · ")}</span>
          </div>
        ))}
    </div>
  );
}
