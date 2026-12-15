import { useState, type ReactNode } from "react";
import type { Slice } from "../lib/reports";
import { fmt } from "../lib/money";

/**
 * Single-series column chart (spending per day or month). One colour, no
 * legend; tap a bar to read its exact value.
 */
export function BarChart({
  data,
  labelFor,
  highlight,
}: {
  data: Slice[];
  labelFor: (key: string) => string;
  highlight?: string;
}) {
  const [active, setActive] = useState<number | null>(null);
  const max = Math.max(1, ...data.map((d) => d.value));
  const W = 320;
  const H = 120;
  const gap = data.length > 20 ? 2 : 4;
  const bw = (W - gap * (data.length - 1)) / data.length;
  const shown = active != null ? data[active] : null;

  // Label only the first, middle and last bar so labels never collide.
  const labelIdx = new Set([0, Math.floor((data.length - 1) / 2), data.length - 1]);

  return (
    <div className="chart">
      <div className="chart-readout">
        {shown ? (
          <>
            <strong>{fmt(shown.value)}</strong> <span className="muted">{labelFor(shown.key)}</span>
          </>
        ) : (
          <span className="muted">Tap a bar for details</span>
        )}
      </div>
      <svg viewBox={`0 0 ${W} ${H + 18}`} role="img" aria-label="Spending over time">
        <line x1="0" x2={W} y1={H} y2={H} className="axis" />
        {data.map((d, i) => {
          const h = d.value > 0 ? Math.max(2, (d.value / max) * (H - 6)) : 0;
          const x = i * (bw + gap);
          const r = Math.min(4, bw / 2, h / 2);
          return (
            <g key={d.key} onClick={() => setActive(active === i ? null : i)}>
              {/* Hit target taller and wider than the bar itself. */}
              <rect x={x - gap / 2} y={0} width={bw + gap} height={H} fill="transparent" />
              {h > 0 && (
                <path
                  className={`bar${active === i ? " active" : ""}${highlight === d.key ? " today" : ""}`}
                  d={`M${x},${H} V${H - h + r} Q${x},${H - h} ${x + r},${H - h} H${x + bw - r} Q${x + bw},${H - h} ${x + bw},${H - h + r} V${H} Z`}
                />
              )}
              {labelIdx.has(i) && (
                <text x={x + bw / 2} y={H + 14} textAnchor={i === 0 ? "start" : i === data.length - 1 ? "end" : "middle"} className="tick">
                  {labelFor(d.key)}
                </text>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

/**
 * Horizontal bars with the name and amount as text, so identity never relies
 * on colour. With onSelect, each row opens the transactions behind it.
 */
export function RankBars({
  rows,
  total,
  onSelect,
}: {
  rows: { key: string; label: string; value: number; sub?: ReactNode }[];
  total: number;
  onSelect?: (key: string) => void;
}) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <ul className={`rank${onSelect ? " selectable" : ""}`}>
      {rows.map((r) => (
        <li
          key={r.key}
          onClick={onSelect ? () => onSelect(r.key) : undefined}
          role={onSelect ? "button" : undefined}
          tabIndex={onSelect ? 0 : undefined}
          onKeyDown={onSelect ? (e) => e.key === "Enter" && onSelect(r.key) : undefined}
        >
          <div className="rank-head">
            <span className="rank-label">{r.label}</span>
            <span className="num">
              {fmt(r.value)}
              <span className="muted"> · {total > 0 ? Math.round((r.value / total) * 100) : 0}%</span>
            </span>
          </div>
          <div className="rank-track">
            <div className="rank-fill" style={{ width: `${(r.value / max) * 100}%` }} />
          </div>
          {r.sub && <div className="muted small">{r.sub}</div>}
        </li>
      ))}
    </ul>
  );
}
