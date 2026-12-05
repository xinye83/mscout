import { test } from "node:test";
import assert from "node:assert/strict";
import {
  bestRate,
  IDLE_PAUSE,
  rateSeries,
  rateSpread,
  sessions,
  slicesFromSamples,
  typicalGain,
  windowRate,
} from "./stats.ts";
import type { Sample } from "./types.ts";

function row(t: number, exp: number, extra: Partial<Sample> = {}): Sample {
  return { t, lv: 10, exp, pct: 0, map: "Field", state: "gaining", conf: 1, ...extra };
}

/** One row a second from `from` to `to`, gaining `each` every `every` seconds. */
function grind(from: number, to: number, start: number, every: number, each: number, extra: Partial<Sample> = {}): Sample[] {
  const rows: Sample[] = [];
  let exp = start;
  for (let t = from; t <= to; t += 1) {
    if (t > from && (t - from) % every === 0) exp += each;
    rows.push(row(t, exp, extra));
  }
  return rows;
}

test("steady gains count as active time, and the rate is EXP over clock time", () => {
  const slices = slicesFromSamples(grind(0, 600, 0, 5, 10));
  const active = slices.reduce((sum, slice) => sum + slice.active, 0);
  // The first gain has no gain before it to measure from.
  assert.equal(active, 595);
  // 10 EXP every 5 s is 7,200 an hour.
  assert.equal(Math.round(windowRate(slices, 300)!), 7200);
});

test("a break longer than the pause is not active time", () => {
  const rows = [...grind(0, 300, 0, 5, 10), ...grind(301, 900, 600, 1000, 0), ...grind(901, 1200, 600, 5, 10)];
  const slices = slicesFromSamples(rows);
  const active = slices.reduce((sum, slice) => sum + slice.active, 0);
  // 300 s before the break and 295 s after it (the gain that ends the break
  // restarts the clock); the 600 s break itself does not count.
  assert.ok(active >= 585 && active <= 600, `active ${active}`);
  const gained = slices.reduce((sum, slice) => sum + slice.gained, 0);
  assert.equal(gained, rows.at(-1)!.exp);
});

test("waits up to the pause count, longer ones do not", () => {
  const short = slicesFromSamples(grind(0, 300, 0, IDLE_PAUSE, 100));
  const long = slicesFromSamples(grind(0, 300, 0, IDLE_PAUSE + 1, 100));
  assert.ok(short.reduce((sum, s) => sum + s.active, 0) >= 270);
  assert.equal(long.reduce((sum, s) => sum + s.active, 0), 0);
});

test("a rate needs the window covered", () => {
  const slices = slicesFromSamples(grind(0, 200, 0, 5, 10));
  assert.equal(windowRate(slices, 300), null);
});

test("a recording gap breaks the stretch", () => {
  const rows = [...grind(0, 100, 0, 5, 10), ...grind(120, 200, 200, 5, 10)];
  const slices = slicesFromSamples(rows);
  assert.equal(slices.find((slice) => slice.t === 120)!.wall, 0);
  assert.equal(slices.find((slice) => slice.t === 120)!.active, 0);
});

test("a death is lost EXP, not a negative gain", () => {
  const rows = [row(0, 1000), row(1, 1010), row(2, 900, { event: "death" }), row(3, 905)];
  const slices = slicesFromSamples(rows);
  assert.equal(slices[1].lost, 110);
  assert.equal(slices[1].deaths, 1);
  assert.equal(slices.reduce((sum, s) => sum + s.gained, 0), 15);
});

test("ten minutes without a gain start a new session", () => {
  const rows = [...grind(0, 600, 0, 5, 10), ...grind(601, 1300, 1200, 10_000, 0), ...grind(1301, 1900, 1200, 5, 10, { map: "Other" })];
  const found = sessions(slicesFromSamples(rows));
  assert.equal(found.length, 2);
  assert.equal(found[0].gained, 1200);
  assert.deepEqual(found[1].maps.map((share) => share.map), ["Other"]);
});

test("a pause counts in the rate", () => {
  // Five minutes at 7,200/h, then five idle minutes: the last 10 minutes
  // earned 600 EXP, which is 3,600/h, not the 7,200/h of the active part.
  const rows = [...grind(0, 300, 0, 5, 10), ...grind(301, 600, 600, 10_000, 0)];
  const rate = windowRate(slicesFromSamples(rows), 600)!;
  assert.ok(Math.abs(rate - 3600) < 50, `rate ${rate}`);
});

test("EXP gained while not recording stays out of every rate", () => {
  // Five minutes at 7,200/h, the app closed for ten minutes while 5,000 EXP
  // came in, then five more minutes at 7,200/h. The 5,000 had no recorded
  // time behind it: counted, it put a 1.2M/h spike in History.
  const rows = [...grind(0, 300, 0, 5, 10), ...grind(900, 1200, 5600, 5, 10)];
  const slices = slicesFromSamples(rows);
  const [session] = sessions(slices);
  assert.equal(session.gained - session.recordedGained, 5000);
  const rate = (session.recordedGained / session.wall) * 3600;
  assert.ok(Math.abs(rate - 7200) < 100, `session rate ${rate}`);
  const peak = Math.max(...rateSeries(slices, 300).map((point) => point.rate ?? 0));
  assert.ok(peak < 7500, `rate series peaked at ${peak}`);
  assert.ok(bestRate(slices, 300)! < 7500);
});

test("a lump gain after a pause counts in the session rate, within its best 5 minutes", () => {
  // Five minutes of steady play, a 60 s wait, then a 1,200 stage-clear bonus,
  // then more steady play. The bonus is EXP earned in the session's time.
  const rows = [
    ...grind(0, 300, 0, 5, 10),
    ...grind(301, 360, 600, 10_000, 0),
    row(361, 1800),
    ...grind(362, 660, 1800, 5, 10).slice(1),
  ];
  const [session] = sessions(slicesFromSamples(rows));
  assert.equal(session.gained, rows.at(-1)!.exp);
  const rate = (session.gained / session.wall) * 3600;
  assert.ok(Math.abs(rate - 13_350) < 300, `session rate ${rate}`);
  assert.ok(rate <= session.best5m! + 1, "the session rate does not exceed its best 5 minutes");
});

test("a different character starts a new session", () => {
  const rows = [...grind(0, 120, 0, 5, 10, { name: "A" }), ...grind(121, 240, 0, 5, 10, { name: "B" })];
  const found = sessions(slicesFromSamples(rows));
  assert.deepEqual(found.map((session) => session.name), ["A", "B"]);
});

test("the best 5 minutes are found", () => {
  const rows = [...grind(0, 600, 0, 5, 10), ...grind(601, 1200, 1200, 5, 30)];
  const best = bestRate(slicesFromSamples(rows), 300)!;
  assert.ok(Math.abs(best - 21_600) < 500, `best ${best}`);
});

test("the spread needs ten minutes and orders low below high", () => {
  assert.equal(rateSpread(slicesFromSamples(grind(0, 300, 0, 5, 10))), null);
  const rows = [...grind(0, 600, 0, 5, 10), ...grind(601, 1200, 1200, 5, 20)];
  const spread = rateSpread(slicesFromSamples(rows))!;
  assert.ok(spread.low < spread.high);
});

test("a steady gain size is the typical gain; a mixed one is not", () => {
  assert.equal(typicalGain(slicesFromSamples(grind(0, 300, 0, 5, 42))), 42);
  const mixed: Sample[] = [];
  let exp = 0;
  for (let t = 0; t <= 300; t += 1) {
    if (t > 0 && t % 5 === 0) exp += t % 10 === 0 ? 10 : 200;
    mixed.push(row(t, exp));
  }
  assert.equal(typicalGain(slicesFromSamples(mixed)), null);
});
