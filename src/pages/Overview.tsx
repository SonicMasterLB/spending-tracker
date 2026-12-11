import { useLiveQuery } from "dexie-react-hooks";
import { useMemo, useState } from "react";
import type { Tab } from "../App";
import { BarChart, RankBars } from "../components/BarChart";
import { Segmented, Spinner } from "../components/ui";
import { db, getSetting, setSetting } from "../db";
import { describeError, getSuggestions, type Suggestion } from "../lib/claude";
import { addDays, addMonths, monthKey, monthLabel, shortDate, today } from "../lib/dates";
import { buildSummary, detectSubscriptions, localTips } from "../lib/insights";
import { fmt } from "../lib/money";
import { periodReport, type Period } from "../lib/reports";

const PERIODS: { id: Period; label: string }[] = [
  { id: "day", label: "Day" },
  { id: "week", label: "Week" },
  { id: "month", label: "Month" },
  { id: "year", label: "Year" },
];

function shift(anchor: string, period: Period, dir: number): string {
  if (period === "day") return addDays(anchor, dir);
  if (period === "week") return addDays(anchor, 7 * dir);
  if (period === "month") return `${addMonths(monthKey(anchor), dir)}-01`;
  return `${Number(anchor.slice(0, 4)) + dir}-01-01`;
}

function title(period: Period, from: string, to: string): string {
  if (period === "day") return from === today() ? "Today" : shortDate(from);
  if (period === "week") return `${shortDate(from)} – ${shortDate(to)}`;
  if (period === "month") return monthLabel(monthKey(from));
  return from.slice(0, 4);
}

export default function Overview({ onNavigate }: { onNavigate: (t: Tab) => void }) {
  const [period, setPeriod] = useState<Period>("month");
  const [anchor, setAnchor] = useState(today());
  const txs = useLiveQuery(() => db.transactions.toArray(), []);
  const receipts = useLiveQuery(() => db.receipts.toArray(), []);
  const saved = useLiveQuery(() => getSetting<{ at: string; items: Suggestion[] } | null>("suggestions", null), []);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const todayStr = today();
  const report = useMemo(() => (txs ? periodReport(txs, period, anchor) : null), [txs, period, anchor]);
  const tips = useMemo(() => (txs ? localTips(txs, todayStr) : []), [txs, todayStr]);
  const subs = useMemo(() => (txs ? detectSubscriptions(txs, todayStr) : []), [txs, todayStr]);

  if (!txs || !report) return null;

  if (txs.length === 0) {
    return (
      <section className="page">
        <h1>Spending</h1>
        <div className="card empty">
          <p>No data yet. Start by importing an NLB statement or scanning a receipt.</p>
          <button className="primary" onClick={() => onNavigate("add")}>
            Add data
          </button>
        </div>
      </section>
    );
  }

  const projected = report.projected;
  const diff = report.baseline != null && report.baseline > 0 ? report.total - report.baseline : null;

  async function askClaude() {
    setLoading(true);
    setError("");
    try {
      const items = await getSuggestions(buildSummary(txs!, receipts ?? [], todayStr));
      await setSetting("suggestions", { at: new Date().toISOString(), items });
    } catch (e) {
      setError(describeError(e));
    } finally {
      setLoading(false);
    }
  }

  return (
    <section className="page">
      <Segmented options={PERIODS} value={period} onChange={(p) => { setPeriod(p); setAnchor(todayStr); }} />

      <div className="period-nav">
        <button className="icon-btn" onClick={() => setAnchor(shift(anchor, period, -1))} aria-label="Previous">‹</button>
        <h2>{title(period, report.from, report.to)}</h2>
        <button className="icon-btn" onClick={() => setAnchor(shift(anchor, period, 1))} disabled={report.to >= todayStr} aria-label="Next">›</button>
      </div>

      <div className="card hero">
        <div className="muted small">Spent</div>
        <div className="hero-num">{fmt(report.total)}</div>
        {diff != null && (
          <div className={`delta ${diff > 0 ? "up" : "down"}`}>
            {diff > 0 ? "▲" : "▼"} {fmt(Math.abs(diff))} {diff > 0 ? "more" : "less"} than {report.baselineLabel}
          </div>
        )}
        {projected != null && <div className="muted small">On track for about {fmt(projected)}</div>}
        {report.income > 0 && <div className="muted small">Income: {fmt(report.income)}</div>}
      </div>

      {report.total > 0 && (
        <div className="card">
          <h3>{period === "year" ? "By month" : period === "day" ? "Last 14 days" : "By day"}</h3>
          <BarChart
            data={report.series}
            highlight={period === "year" ? monthKey(todayStr) : todayStr}
            labelFor={(k) => (k.length === 7 ? monthLabel(k) : shortDate(k))}
          />
        </div>
      )}

      {report.categories.length > 0 && (
        <div className="card">
          <h3>Where it went</h3>
          <RankBars rows={report.categories} total={report.total} />
        </div>
      )}

      {report.merchants.length > 0 && (
        <div className="card">
          <h3>Top places</h3>
          <RankBars
            rows={report.merchants.slice(0, 6).map((m) => ({ key: m.merchant, label: m.merchant, value: m.total, sub: `${m.count} ${m.count === 1 ? "purchase" : "purchases"}` }))}
            total={report.total}
          />
        </div>
      )}

      <div className="card">
        <h3>Suggestions</h3>
        {tips.length === 0 && !saved?.items.length && <p className="muted">Nothing stands out yet. Tips get better with a few months of data.</p>}
        <ul className="tips">
          {tips.slice(0, 5).map((t) => (
            <li key={t.title}>
              <strong>{t.title}</strong>
              <p>{t.detail}</p>
            </li>
          ))}
        </ul>
        {saved?.items.length ? (
          <>
            <h4>From Claude <span className="muted small">· {shortDate(saved.at.slice(0, 10))}</span></h4>
            <ul className="tips">
              {saved.items.map((s) => (
                <li key={s.title}>
                  <strong>{s.title}</strong>
                  <p>{s.detail}</p>
                  {s.monthlySavingRsd > 0 && <p className="saving">Could save about {fmt(s.monthlySavingRsd)} a month</p>}
                </li>
              ))}
            </ul>
          </>
        ) : null}
        {loading ? (
          <Spinner label="Claude is looking at your spending…" />
        ) : (
          <button className="secondary" onClick={askClaude}>
            {saved?.items.length ? "Refresh Claude's suggestions" : "Get suggestions from Claude"}
          </button>
        )}
        {error && <p className="error">{error}</p>}
      </div>

      {subs.length > 0 && (
        <div className="card">
          <h3>Recurring charges</h3>
          <ul className="list">
            {subs.map((s) => (
              <li key={s.merchant}>
                <span>{s.merchant}</span>
                <span className="num">
                  {fmt(s.amount)} <span className="muted small">/{s.cadence === "monthly" ? "mo" : "yr"}</span>
                </span>
              </li>
            ))}
          </ul>
          <p className="muted small">
            About {fmt(subs.reduce((s, x) => s + x.monthlyCost, 0) * 12)} a year in total.
          </p>
        </div>
      )}
    </section>
  );
}
