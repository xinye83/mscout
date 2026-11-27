import { test } from "node:test";
import assert from "node:assert/strict";
import { downsample } from "./chartData.ts";
import type { ChartPoint } from "./ExpChart.ts";

/** Runs of rates, each followed by a break, as History emits them. */
function series(runs: (number | null)[][], start = 1000): ChartPoint[] {
  const points: ChartPoint[] = [];
  let t = start;
  for (const run of runs) {
    for (const rate of run) {
      points.push({ t, rate });
      t += 1;
    }
    points.push({ t, rate: null, gap: true });
    t += 1;
  }
  return points;
}

const gaps = (points: ChartPoint[]) => points.filter((p) => p.gap).length;

test("a small series is returned untouched", () => {
  const points = series([[1, 1, 1], [1, 1]]);
  assert.deepEqual(downsample(points, 10_000), points);
});

test("thinning keeps every gap marker", () => {
  const points = series([
    Array(100).fill(1),
    Array(100).fill(1),
    Array(100).fill(1),
    Array(100).fill(1),
  ]);
  assert.equal(gaps(points), 4);
  const thinned = downsample(points, 20);
  assert.equal(gaps(thinned), 4, "a break must not be dropped when the series is thinned");
  assert.ok(thinned.length <= 40, `expected a real reduction, got ${thinned.length}`);
});

test("a break followed by samples in the same bucket survives", () => {
  const points: ChartPoint[] = [];
  for (let i = 0; i < 50; i += 1) points.push({ t: i, rate: 100 });
  points.push({ t: 50, rate: null, gap: true });
  for (let i = 51; i < 100; i += 1) points.push({ t: i, rate: 100 });
  assert.equal(gaps(downsample(points, 2)), 1);
});

test("output stays in ascending time order", () => {
  const points = series([Array(60).fill(1), Array(60).fill(1), Array(60).fill(1)]);
  const thinned = downsample(points, 12);
  for (let i = 1; i < thinned.length; i += 1) {
    assert.ok(thinned[i].t > thinned[i - 1].t, `time went backwards at ${i}`);
  }
});

test("a bucket's rate is the mean of its rates, idle points aside", () => {
  const points: ChartPoint[] = [
    { t: 0, rate: 100 },
    { t: 1, rate: null },
    { t: 2, rate: 300 },
    { t: 3, rate: null },
    { t: 4, rate: null },
    { t: 5, rate: null },
  ];
  const thinned = downsample(points, 2);
  assert.deepEqual(thinned, [
    { t: 2, rate: 200 },
    { t: 5, rate: null },
  ]);
});

test("an all-real series reduces without inventing gaps", () => {
  const points: ChartPoint[] = [];
  for (let i = 0; i < 1000; i += 1) points.push({ t: i, rate: i });
  const thinned = downsample(points, 100);
  assert.ok(thinned.length <= 100, `expected <= 100 points, got ${thinned.length}`);
  assert.equal(gaps(thinned), 0);
  assert.equal(thinned[thinned.length - 1].t, 999, "the last time is kept");
});
