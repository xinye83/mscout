// The History window's graph: the active EXP rate over the chosen range, with
// the range's average as a dashed line. A slowdown shows as a dip; idle time
// with no active play in the window leaves the line empty, and a period with
// no recording is a break.

import { useEffect, useRef } from "react";
import uPlot from "uplot";
import "uplot/dist/uPlot.min.css";
import { tooltipPlugin, tooltipTime } from "./chartTooltip";
import { formatRate } from "./rates";

/** What the hover tooltip shows for a point, beyond its time and rate. */
export type PointInfo = {
  lv: number;
  exp: number;
  map: string;
};

/**
 * One point of the graph. `rate` is the active EXP/h over the trailing
 * window, null when the window had too little active play. A `gap` point
 * marks a period with no recording.
 */
export type ChartPoint = { t: number; rate: number | null; gap?: boolean; info?: PointInfo };

type Props = {
  samples: ChartPoint[];
  /** The trailing window behind each rate, for the tooltip ("15m"). */
  window: string;
  average: number | null;
  height?: number;
};

function compact(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(1)}B`;
  if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `${Math.round(value / 1_000)}k`;
  return String(Math.round(value));
}

function chartData(samples: ChartPoint[], average: number | null): uPlot.AlignedData {
  return [
    samples.map((sample) => sample.t),
    samples.map((sample) => sample.rate),
    samples.map((sample) => (sample.gap ? null : average)),
  ];
}

export default function ExpChart({ samples, window: span, average, height = 150 }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const chart = useRef<uPlot | null>(null);
  // The tooltip reads what the chart shows now, not what it was built with.
  const shown = useRef({ samples, span, average });
  shown.current = { samples, span, average };

  useEffect(() => {
    if (!host.current) return;
    const axis = {
      stroke: "#64748b",
      grid: { stroke: "rgba(100,116,139,0.15)" },
      ticks: { stroke: "rgba(100,116,139,0.25)" },
      font: "10px Segoe UI",
    };

    const options: uPlot.Options = {
      width: host.current.clientWidth,
      height,
      padding: [8, 10, 0, 0],
      cursor: { drag: { x: true, y: false } },
      plugins: [
        tooltipPlugin((index) => {
          const { samples: points, span: label, average: avg } = shown.current;
          const point = points[index];
          if (!point || point.gap) return null;
          const lines = [tooltipTime(point.t), `${label} ${formatRate(point.rate)}`];
          if (avg !== null) lines.push(`range avg ${formatRate(avg)}`);
          if (point.info) {
            lines.push(`Lv ${point.info.lv} · ${point.info.exp.toLocaleString()} exp`);
            if (point.info.map && point.info.map !== "unknown") lines.push(point.info.map);
          }
          return lines;
        }),
      ],
      legend: { show: false },
      scales: {
        x: { time: true },
        y: { auto: true, range: (_u, _min, max) => [0, Math.max(1, max) * 1.1] },
      },
      axes: [axis, { ...axis, size: 52, values: (_u, splits) => splits.map((v) => compact(v)) }],
      series: [
        {},
        { stroke: "#4ade80", width: 2, fill: "rgba(74,222,128,0.08)", spanGaps: false },
        { stroke: "rgba(148,163,184,0.7)", width: 1, dash: [4, 4], spanGaps: false },
      ],
    };

    chart.current = new uPlot(options, chartData(samples, average), host.current);

    const resize = () => {
      if (host.current && chart.current) {
        chart.current.setSize({ width: host.current.clientWidth, height });
      }
    };
    window.addEventListener("resize", resize);

    return () => {
      window.removeEventListener("resize", resize);
      chart.current?.destroy();
      chart.current = null;
    };
    // The chart is built once per height; data changes go through setData.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [height]);

  useEffect(() => {
    chart.current?.setData(chartData(samples, average));
  }, [samples, average]);

  return <div className="chart" ref={host} />;
}
