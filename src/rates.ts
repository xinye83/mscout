import type { Sample } from "./types";
import { expRequired, totalExp } from "./expTable.ts";

export function total(sample: Sample): number {
  return totalExp(sample.lv, sample.exp);
}

/**
 * The trailing run of samples that belong to the character now on screen.
 *
 * Cumulative EXP is per character, so a rate or chart that spans a switch
 * subtracts one character's total from another's (a level-1 alt after a level-37
 * main read as about -20M/h). A switch is a different character name, or a
 * level lower than the sample before it - levels never go down for one
 * character, and older rows carry no name.
 */
export function currentCharacterRun(samples: Sample[]): Sample[] {
  let name = samples.at(-1)?.name;
  for (let i = samples.length - 1; i > 0; i -= 1) {
    const previous = samples[i - 1];
    if (previous.lv > samples[i].lv) return samples.slice(i);
    if (name && previous.name && previous.name !== name) return samples.slice(i);
    name ??= previous.name;
  }
  return samples;
}

export function rateOver(samples: Sample[], windowSec: number): number | null {
  if (samples.length < 2) return null;

  const last = samples[samples.length - 1];
  const cutoff = last.t - windowSec;

  // Require a full window of history: the baseline must be at or before the
  // cutoff. Without this, a session that just started computes a "30-minute"
  // rate from a few seconds of data and the ETA drifts wildly while idle.
  let firstIndex = -1;
  for (let i = samples.length - 2; i >= 0; i -= 1) {
    if (samples[i].t <= cutoff) {
      firstIndex = i;
      break;
    }
  }
  if (firstIndex < 0) return null;
  const first = samples[firstIndex];

  const elapsed = last.t - first.t;
  if (elapsed <= 0) return null;

  // The rate is EXP earned per hour. EXP lost to a recorded death is added back,
  // so one death does not turn the window's rate negative and send the ETA to
  // "never"; the time spent re-earning it is still in the window.
  let lostToDeaths = 0;
  for (let i = firstIndex + 1; i < samples.length; i += 1) {
    if (samples[i].event === "death") {
      lostToDeaths += Math.max(0, total(samples[i - 1]) - total(samples[i]));
    }
  }

  return ((total(last) - total(first) + lostToDeaths) / elapsed) * 3600;
}

export function etaSeconds(sample: Sample, ratePerHour: number | null): number | null {
  if (ratePerHour === null || ratePerHour <= 0) return null;

  const req = expRequired(sample.lv);
  if (!req) return null;

  const remaining = Math.max(0, req.value - sample.exp);
  return (remaining / ratePerHour) * 3600;
}

/**
 * "54.3k/h". No rate yet (`null`) is "—/h"; a rate of zero, as when idle, is
 * "0/h": nothing earned is a value, not missing data.
 */
export function formatRate(ratePerHour: number | null): string {
  if (ratePerHour === null) return "—/h";
  const abs = Math.abs(ratePerHour);
  if (abs >= 1_000_000) return `${(ratePerHour / 1_000_000).toFixed(2)}M/h`;
  if (abs >= 1_000) return `${(ratePerHour / 1_000).toFixed(1)}k/h`;
  return `${Math.round(ratePerHour)}/h`;
}

export function formatDuration(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) return "-";
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0) return `${h}h ${String(m).padStart(2, "0")}m`;
  return `${m}m`;
}
