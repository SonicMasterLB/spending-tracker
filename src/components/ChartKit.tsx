import { useState, type ReactNode } from "react";
import { fmt } from "../lib/money";

// Small SVG charts for the Charts screen. Each one is tap-to-read on a phone:
// a tap on a mark fills the readout line above the chart, and every card can
// also show its numbers as a plain table, so nothing depends on colour alone.

const W = 320;

/** "12.345" without the currency, for axis ticks. */
function short(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toLocaleString("sr-Latn-RS", { maximumFractionDigits: 1 })}M`;
  if (n >= 10_000) return `${Math.round(n / 1000)}k`;
  return Math.round(n).toLocaleString("sr-Latn-RS");
}

/** Column with a 4px rounded top, anchored flat on the baseline. */
function colPath(x: number, w: number, top: number, base: number): string {
  const h = base - top;
  if (h <= 0) return "";
  const r = Math.min(4, w / 2, h);
  return `M${x},${base} V${top + r} Q${x},${top} ${x + r},${top} H${x + w - r} Q${x + w},${top} ${x + w},${top + r} V${base} Z`;
}

/** A tidy top for the value axis: 1, 2 or 5 times a power of ten. */
function niceMax(v: number): number {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

function Grid({ max, h, top }: { max: number; h: number; top: number }) {
  return (
    <g>
      {[0.5, 1].map((f) => (
        <g key={f}>
          <line x1={0} x2={W} y1={top + h - h * f} y2={top + h - h * f} className="grid" />
          <text x={W} y={top + h - h * f - 4} textAnchor="end" className="tick">
            {short(max * f)}
          </text>
        </g>
      ))}
      <line x1={0} x2={W} y1={top + h} y2={top + h} className="axis" />
    </g>
  );
}

export function ChartCard({
  title,
  takeaway,
  table,
  children,
  id,
}: {
  title: string;
  takeaway?: ReactNode;
  table?: { head: string[]; rows: (string | number)[][] };
  children: ReactNode;
  id?: string;
}) {
  const [showTable, setShowTable] = useState(false);
  return (
    <section className="card chart-card" data-chart={id}>
      <div className="card-head">
        <h3>{title}</h3>
        {table && (
          <button className="link" onClick={() => setShowTable(!showTable)} aria-expanded={showTable}>
            {showTable ? "Hide numbers" : "Numbers"}
          </button>
        )}
      </div>
      {takeaway && <p className="takeaway">{takeaway}</p>}
      {children}
      {table && showTable && (
        <table className="num-table">
          <thead>
            <tr>
              {table.head.map((h) => (
                <th key={h}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {table.rows.map((r, i) => (
              <tr key={i}>
                {r.map((c, j) => (
                  <td key={j}>{typeof c === "number" ? fmt(c) : c}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

function Readout({ children, hint }: { children: ReactNode; hint: string }) {
  return <div className="chart-readout">{children ?? <span className="muted">{hint}</span>}</div>;
}

/**
 * One series of columns. `labels: "all"` prints every label (for 6–7 columns);
 * otherwise the first, middle and last. An optional dashed line marks an average.
 */
export function Columns({
  data,
  average,
  highlight,
  labels = "ends",
  detail,
  ariaLabel,
}: {
  data: { key: string; label: string; value: number }[];
  average?: number;
  highlight?: string;
  labels?: "all" | "ends";
  detail?: (i: number) => ReactNode;
  ariaLabel: string;
}) {
  const [active, setActive] = useState<number | null>(null);
  const top = 14;
  const H = 120;
  const max = niceMax(Math.max(average ?? 0, ...data.map((d) => d.value)));
  const gap = data.length > 14 ? 3 : 8;
  const bw = (W - gap * (data.length - 1)) / data.length;
  const y = (v: number) => top + H - (Math.max(0, v) / max) * H;
  const show = labels === "all" ? null : new Set([0, Math.floor((data.length - 1) / 2), data.length - 1]);
  const a = active != null ? data[active] : null;
  return (
    <div className="chart">
      <Readout hint="Tap a column for details">
        {a && (detail ? detail(active!) : <><strong>{fmt(a.value)}</strong> <span className="muted">{a.label}</span></>)}
      </Readout>
      <svg viewBox={`0 0 ${W} ${top + H + 18}`} role="img" aria-label={ariaLabel}>
        <Grid max={max} h={H} top={top} />
        {data.map((d, i) => {
          const x = i * (bw + gap);
          return (
            <g key={d.key} onClick={() => setActive(active === i ? null : i)} className="hit">
              <rect x={x - gap / 2} y={0} width={bw + gap} height={top + H} fill="transparent" />
              <path d={colPath(x, bw, y(d.value), top + H)} className={`col${d.key === highlight ? " now" : ""}${active === i ? " active" : ""}`} />
              {(!show || show.has(i)) && (
                <text x={x + bw / 2} y={top + H + 14} textAnchor="middle" className="tick">
                  {d.label}
                </text>
              )}
            </g>
          );
        })}
        {average != null && average > 0 && (
          <g pointerEvents="none">
            <line x1={0} x2={W} y1={y(average)} y2={y(average)} className="avg-line" />
            <text x={4} y={y(average) - 5} className="tick strong">
              average {short(average)}
            </text>
          </g>
        )}
      </svg>
    </div>
  );
}

/**
 * Two running totals across a month: this month (bold, violet) and last month
 * (thin, grey, for context). Both are named at their line ends.
 */
export function PaceLines({ current, previous, daysInMonth, monthName, prevName }: { current: number[]; previous: number[]; daysInMonth: number; monthName: string; prevName: string }) {
  const [day, setDay] = useState<number | null>(null);
  const top = 10;
  const H = 130;
  const right = 52;
  const plotW = W - right;
  const max = niceMax(Math.max(1, ...current, ...previous));
  const x = (i: number) => (daysInMonth <= 1 ? 0 : (i / (daysInMonth - 1)) * plotW);
  const y = (v: number) => top + H - (v / max) * H;
  const line = (arr: number[]) => arr.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  const pick = (e: React.PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - box.left) / box.width) * W;
    const i = Math.round((Math.min(plotW, Math.max(0, px)) / plotW) * (daysInMonth - 1));
    setDay(Math.min(i, Math.max(current.length, previous.length) - 1));
  };
  // Keep the two end labels from landing on top of each other.
  const endCur = current.length ? y(current[current.length - 1]) : null;
  let endPrev = previous.length ? y(previous[previous.length - 1]) : null;
  if (endCur != null && endPrev != null && Math.abs(endCur - endPrev) < 14) endPrev = endCur + (endPrev >= endCur ? 14 : -14);
  const cv = day != null ? current[day] : undefined;
  const pv = day != null ? previous[day] : undefined;
  return (
    <div className="chart">
      <Readout hint="Tap the chart to compare a day">
        {day != null && (
          <>
            <strong>Day {day + 1}:</strong> {cv != null ? fmt(cv) : "not yet"}
            {pv != null && <span className="muted"> · {prevName} {fmt(pv)}</span>}
          </>
        )}
      </Readout>
      <svg viewBox={`0 0 ${W} ${top + H + 18}`} role="img" aria-label="Running total this month and last month" onPointerDown={pick}>
        <g>
          {[0.5, 1].map((f) => (
            <g key={f}>
              <line x1={0} x2={plotW} y1={top + H - H * f} y2={top + H - H * f} className="grid" />
              <text x={0} y={top + H - H * f - 4} className="tick">
                {short(max * f)}
              </text>
            </g>
          ))}
          <line x1={0} x2={plotW} y1={top + H} y2={top + H} className="axis" />
        </g>
        {previous.length > 1 && <path d={line(previous)} className="line context" />}
        {current.length > 1 && <path d={line(current)} className="line main" />}
        {current.length === 1 && <circle cx={x(0)} cy={y(current[0])} r={4} className="dot main" />}
        {day != null && <line x1={x(day)} x2={x(day)} y1={top} y2={top + H} className="cursor" />}
        {day != null && cv != null && <circle cx={x(day)} cy={y(cv)} r={4.5} className="dot main ring" />}
        {day != null && pv != null && <circle cx={x(day)} cy={y(pv)} r={4} className="dot context ring" />}
        {endCur != null && (
          <text x={x(current.length - 1) + 6} y={endCur + 4} className="tick end-label strong">
            {monthName}
          </text>
        )}
        {endPrev != null && (
          <text x={x(previous.length - 1) + 6} y={endPrev + 4} className="tick end-label">
            {prevName}
          </text>
        )}
        <text x={0} y={top + H + 14} className="tick">
          1
        </text>
        <text x={plotW} y={top + H + 14} textAnchor="end" className="tick">
          {daysInMonth}
        </text>
      </svg>
    </div>
  );
}

/** Columns split into stacked parts, with a legend. Up to four named series plus one grey "rest". */
export function StackedColumns({
  rows,
  keys,
  labels,
  otherKey,
  highlight,
}: {
  rows: { key: string; label: string; values: Record<string, number>; total: number }[];
  keys: string[];
  labels: Record<string, string>;
  otherKey: string;
  highlight?: string;
}) {
  const [active, setActive] = useState<number | null>(null);
  const top = 14;
  const H = 130;
  const max = niceMax(Math.max(1, ...rows.map((r) => r.total)));
  const gap = 10;
  const bw = Math.min(40, (W - gap * (rows.length - 1)) / rows.length);
  const used = rows.length * bw + (rows.length - 1) * gap;
  const x0 = (W - used) / 2;
  const cls = (k: string) => (k === otherKey ? "s-other" : `s-${keys.indexOf(k) + 1}`);
  const a = active != null ? rows[active] : null;
  return (
    <div className="chart">
      <ul className="legend">
        {keys.map((k) => (
          <li key={k}>
            <span className={`swatch ${cls(k)}`} />
            {labels[k]}
          </li>
        ))}
      </ul>
      <Readout hint="Tap a column to see its parts">
        {a && (
          <span>
            <strong>{a.label}: {fmt(a.total)}</strong>
            {keys
              .filter((k) => a.values[k] > 0)
              .map((k) => (
                <span key={k} className="muted">
                  {" "}
                  · {labels[k]} {fmt(a.values[k])}
                </span>
              ))}
          </span>
        )}
      </Readout>
      <svg viewBox={`0 0 ${W} ${top + H + 18}`} role="img" aria-label="Spending by category, month by month">
        <Grid max={max} h={H} top={top} />
        {rows.map((r, i) => {
          const x = x0 + i * (bw + gap);
          let base = top + H;
          const parts = keys.filter((k) => r.values[k] > 0);
          return (
            <g key={r.key} onClick={() => setActive(active === i ? null : i)} className={`hit${active != null && active !== i ? " dim" : ""}`}>
              <rect x={x - gap / 2} y={0} width={bw + gap} height={top + H} fill="transparent" />
              {parts.map((k, j) => {
                const h = (r.values[k] / max) * H;
                const isTop = j === parts.length - 1;
                // 2px surface gap between stacked parts.
                const segTop = base - h;
                const d = isTop
                  ? colPath(x, bw, segTop, base)
                  : `M${x},${base} V${Math.min(base, segTop + 2)} H${x + bw} V${base} Z`;
                base = segTop;
                return <path key={k} d={d} className={`seg ${cls(k)}`} />;
              })}
              <text x={x + bw / 2} y={top + H + 14} textAnchor="middle" className={`tick${r.key === highlight ? " strong" : ""}`}>
                {r.label}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

/**
 * Bars that grow right for "more than usual" and left for "less than usual",
 * from a centre line. Each row prints its own signed amount.
 */
export function DivergingBars({ rows }: { rows: { key: string; label: string; diff: number; value: number; usual: number }[] }) {
  const [active, setActive] = useState<string | null>(null);
  const max = Math.max(1, ...rows.map((r) => Math.abs(r.diff)));
  const a = rows.find((r) => r.key === active);
  return (
    <div className="chart">
      <Readout hint="Tap a row to see both amounts">
        {a && (
          <>
            <strong>{a.label}:</strong> {fmt(a.value)} <span className="muted">· usually {fmt(a.usual)}</span>
          </>
        )}
      </Readout>
      <ul className="diverging">
        {rows.map((r) => {
          const pct = (Math.abs(r.diff) / max) * 50;
          const up = r.diff > 0;
          return (
            <li key={r.key} onClick={() => setActive(active === r.key ? null : r.key)} className={active === r.key ? "on" : ""}>
              <div className="div-head">
                <span>{r.label}</span>
                <span className="num">
                  {up ? "+" : "−"}
                  {fmt(Math.abs(r.diff))}
                </span>
              </div>
              <div className="div-track">
                <span className="div-mid" />
                <span className={`div-bar ${up ? "up" : "down"}`} style={up ? { left: "50%", width: `${pct}%` } : { right: "50%", width: `${pct}%` }} />
              </div>
            </li>
          );
        })}
      </ul>
      <div className="div-scale">
        <span>Less than usual</span>
        <span>More than usual</span>
      </div>
    </div>
  );
}

/** Two columns per month side by side: money in and spending, on one scale. */
export function PairedColumns({ rows, highlight }: { rows: { key: string; label: string; a: number; b: number }[]; highlight?: string }) {
  const [active, setActive] = useState<number | null>(null);
  const top = 14;
  const H = 120;
  const max = niceMax(Math.max(1, ...rows.flatMap((r) => [r.a, r.b])));
  const gap = 14;
  const groupW = Math.min(52, (W - gap * (rows.length - 1)) / rows.length);
  const used = rows.length * groupW + (rows.length - 1) * gap;
  const x0 = (W - used) / 2;
  const bw = (groupW - 2) / 2;
  const y = (v: number) => top + H - (Math.max(0, v) / max) * H;
  const r = active != null ? rows[active] : null;
  return (
    <div className="chart">
      <ul className="legend">
        <li>
          <span className="swatch p-in" />
          Money in
        </li>
        <li>
          <span className="swatch p-out" />
          Spending
        </li>
      </ul>
      <Readout hint="Tap a month for details">
        {r && (
          <>
            <strong>{r.label}:</strong> in {fmt(r.a)}, spent {fmt(r.b)}
            <span className="muted"> · {r.a - r.b >= 0 ? `${fmt(r.a - r.b)} left` : `${fmt(r.b - r.a)} more out than in`}</span>
          </>
        )}
      </Readout>
      <svg viewBox={`0 0 ${W} ${top + H + 18}`} role="img" aria-label="Money in and spending by month">
        <Grid max={max} h={H} top={top} />
        {rows.map((row, i) => {
          const x = x0 + i * (groupW + gap);
          return (
            <g key={row.key} onClick={() => setActive(active === i ? null : i)} className={`hit${active != null && active !== i ? " dim" : ""}`}>
              <rect x={x - gap / 2} y={0} width={groupW + gap} height={top + H} fill="transparent" />
              <path d={colPath(x, bw, y(row.a), top + H)} className="seg p-in" />
              <path d={colPath(x + bw + 2, bw, y(row.b), top + H)} className="seg p-out" />
              <text x={x + groupW / 2} y={top + H + 14} textAnchor="middle" className={`tick${row.key === highlight ? " strong" : ""}`}>
                {row.label}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
