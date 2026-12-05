// The overlay's graph: the EXP rate over the last hour, with the
// session's average as a dashed line and deaths, level-ups and map changes
// marked. A rate shows a slowdown as a dip; the cumulative curve it replaces
// only ever rose, so the rate was its slope and idle a flat stretch.

import { useEffect, useRef } from "react";
import uPlot from "uplot";
import "uplot/dist/uPlot.min.css";
import { tooltipPlugin, tooltipTime } from "./chartTooltip";
import { formatRate } from "./rates";

export type RatePoint = { t: number; rate: number | null };
export type Marker = { t: number; kind: "death" | "level" | "map" };

type Props = {
  points: RatePoint[];
  average: number | null;
  markers: Marker[];
  height?: number;
};

const MARKER_COLOURS: Record<Marker["kind"], string> = {
  death: "#f87171",
  level: "#facc15",
  map: "#60a5fa",
};

function compact(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `${Math.round(value / 1_000)}k`;
  return String(Math.round(value));
}

/** The largest 1, 2 or 5 × 10^n at or below `value` (0 for nothing). */
function roundBelow(value: number): number {
  if (!(value > 0)) return 0;
  const power = 10 ** Math.floor(Math.log10(value));
  const step = [5, 2, 1].find((m) => m * power <= value) ?? 1;
  return step * power;
}

function data(points: RatePoint[], average: number | null): uPlot.AlignedData {
  return [
    points.map((point) => point.t),
    points.map((point) => point.rate),
    points.map(() => average),
  ];
}

export default function RateChart({ points, average, markers, height = 110 }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const chart = useRef<uPlot | null>(null);
  const markerRef = useRef<Marker[]>(markers);
  markerRef.current = markers;
  const pointsRef = useRef<RatePoint[]>(points);
  pointsRef.current = points;
  const averageRef = useRef<number | null>(average);
  averageRef.current = average;

  useEffect(() => {
    if (!host.current) return;
    const axis = {
      stroke: "#94a3b8",
      grid: { stroke: "rgba(100,116,139,0.15)" },
      ticks: { stroke: "rgba(100,116,139,0.25)" },
      font: "11px Segoe UI",
    };
    const options: uPlot.Options = {
      width: host.current.clientWidth,
      height,
      padding: [8, 10, 0, 0],
      cursor: { y: false, points: { show: false } },
      plugins: [
        tooltipPlugin((index) => {
          const point = pointsRef.current[index];
          if (!point) return null;
          const lines = [tooltipTime(point.t), `5m ${formatRate(point.rate)}`];
          if (averageRef.current !== null) lines.push(`session avg ${formatRate(averageRef.current)}`);
          const near = markerRef.current.filter((m) => Math.abs(m.t - point.t) <= 30);
          for (const marker of near) {
            lines.push(marker.kind === "death" ? "death" : marker.kind === "level" ? "level up" : "map change");
          }
          return lines;
        }),
      ],
      legend: { show: false },
      scales: { x: { time: true }, y: { auto: true, range: (_u, _min, max) => [0, Math.max(1, max) * 1.1] } },
      axes: [
        {
          ...axis,
          // Times only: on a one-hour graph the date uPlot adds under the
          // first tick is noise.
          values: (_u, splits) =>
            splits.map((v) =>
              new Date(v * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }),
            ),
        },
        // At 70 px tall uPlot's own ticks leave only "0": draw 0 and the
        // largest round value (1, 2 or 5 × 10^n) under the top.
        {
          ...axis,
          size: 44,
          splits: (_u, _axis, min, max) => [min, roundBelow(max)],
          values: (_u, splits) => splits.map((v) => compact(v)),
        },
      ],
      series: [
        {},
        { stroke: "#4ade80", width: 2, fill: "rgba(74,222,128,0.08)", spanGaps: false },
        { stroke: "rgba(148,163,184,0.7)", width: 1, dash: [4, 4] },
      ],
      hooks: {
        draw: [
          (u) => {
            const ctx = u.ctx;
            const [x0, x1] = [u.scales.x.min ?? 0, u.scales.x.max ?? 0];
            ctx.save();
            ctx.lineWidth = 1 * devicePixelRatio;
            for (const marker of markerRef.current) {
              if (marker.t < x0 || marker.t > x1) continue;
              const x = Math.round(u.valToPos(marker.t, "x", true));
              ctx.strokeStyle = MARKER_COLOURS[marker.kind];
              ctx.beginPath();
              ctx.moveTo(x, u.bbox.top);
              ctx.lineTo(x, u.bbox.top + u.bbox.height);
              ctx.stroke();
            }
            ctx.restore();
          },
        ],
      },
    };
    chart.current = new uPlot(options, data(points, average), host.current);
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
    chart.current?.setData(data(points, average));
  }, [points, average, markers]);

  return <div className="chart" ref={host} />;
}
