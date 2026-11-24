// A hover tooltip for a uPlot chart: a small box that follows the cursor and
// shows whatever `describe` returns for the data point under it.

import type uPlot from "uplot";

/**
 * A uPlot plugin that shows `describe(index)` beside the cursor. `describe`
 * returns lines of text, or `null` for a point with nothing to show (a gap).
 */
export function tooltipPlugin(describe: (index: number) => string[] | null): uPlot.Plugin {
  let box: HTMLDivElement | null = null;
  return {
    hooks: {
      init: (u) => {
        box = document.createElement("div");
        box.className = "chart-tooltip";
        box.style.display = "none";
        u.over.appendChild(box);
        u.over.addEventListener("mouseleave", () => {
          if (box) box.style.display = "none";
        });
      },
      setCursor: (u) => {
        if (!box) return;
        const index = u.cursor.idx;
        const left = u.cursor.left ?? -1;
        const top = u.cursor.top ?? -1;
        const lines = index === null || index === undefined || left < 0 ? null : describe(index);
        if (!lines || lines.length === 0) {
          box.style.display = "none";
          return;
        }
        box.replaceChildren(
          ...lines.map((line, i) => {
            const row = document.createElement("div");
            if (i === 0) row.className = "chart-tooltip-head";
            row.textContent = line;
            return row;
          }),
        );
        box.style.display = "block";
        // Keep the box inside the plot: flip to the cursor's left (or above)
        // when it would run past the right (or bottom) edge.
        const width = box.offsetWidth;
        const height = box.offsetHeight;
        const plotWidth = u.over.clientWidth;
        const plotHeight = u.over.clientHeight;
        const x = left + 12 + width > plotWidth ? left - 12 - width : left + 12;
        const y = top + 12 + height > plotHeight ? Math.max(0, top - 12 - height) : top + 12;
        box.style.transform = `translate(${Math.max(0, x)}px, ${y}px)`;
      },
    },
  };
}

/** "Nov 23, 21:54" for a Unix time. */
export function tooltipTime(t: number): string {
  return new Date(t * 1000).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}
