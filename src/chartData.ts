import type { ChartPoint } from "./ExpChart";

/**
 * Reduce the point count for the chart, keeping the gaps.
 *
 * A `gap` point is a break in the line (a period with no recording), not a data
 * point, so it must survive thinning. Keeping only each bucket's last point — the
 * obvious version — drops a gap marker whenever a real sample follows it in the
 * same bucket, which silently joins the line across an outage. That only happens
 * once there are enough rows to thin, which is why it showed up on large ranges.
 *
 * Real points are averaged rather than sampled, so a short burst or dip still
 * moves the line instead of being skipped. A run with no rate (all idle)
 * stays empty.
 */
export function downsample(points: ChartPoint[], max: number): ChartPoint[] {
  if (points.length <= max) return points;
  const bucket = Math.ceil(points.length / max);
  const out: ChartPoint[] = [];

  // Merge each run of real points between breaks into one point at the run's
  // last time with its mean rate. Runs never span a break, so times stay
  // ascending and a rate is never averaged across an outage.
  const flush = (run: ChartPoint[]) => {
    const last = run[run.length - 1];
    if (!last) return;
    const rates = run.flatMap((point) => (point.rate === null ? [] : [point.rate]));
    const rate = rates.length > 0 ? rates.reduce((sum, value) => sum + value, 0) / rates.length : null;
    out.push({ ...last, rate });
  };
  for (let i = 0; i < points.length; i += bucket) {
    let run: ChartPoint[] = [];
    for (const point of points.slice(i, i + bucket)) {
      if (point.gap) {
        flush(run);
        run = [];
        out.push(point);
      } else {
        run.push(point);
      }
    }
    flush(run);
  }

  return out;
}
