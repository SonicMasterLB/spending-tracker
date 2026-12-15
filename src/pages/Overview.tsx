import { useLiveQuery } from "dexie-react-hooks";
import { useMemo, useState } from "react";
import type { Tab } from "../App";
import { BarChart, RankBars } from "../components/BarChart";
import { BudgetSheet } from "../components/BudgetSheet";
import { SpendCalendar } from "../components/Calendar";
import { GoalSheet } from "../components/GoalSheet";
import { DrillSheet } from "../components/DrillSheet";
import { SubscriptionSheet } from "../components/SubscriptionSheet";
import Charts from "./Charts";
import { Meter, Segmented, Spinner } from "../components/ui";
import { db, getSetting, merchantKey, setSetting, type Transaction } from "../db";
import { budgetStatus, hasBudgets, NO_BUDGETS, type BudgetLine, type Budgets } from "../lib/budgets";
import { category, isFixedCost, isSpend as isSpendCat } from "../lib/categories";
import { describeError, getSuggestions, writeReport, type Suggestion } from "../lib/claude";
import { addDays, addMonths, monthKey, monthLabel, shortDate, today } from "../lib/dates";
import { buildSummary, classifySubscriptions, detectSubscriptions, localTips, type SubStatusMap } from "../lib/insights";
import { goalProgress, loadGoals, saveGoals, type Goal } from "../lib/goals";
import { fmt } from "../lib/money";
import { owedSummary, settleOwed } from "../lib/split";
import { elapsedShare, periodReport, type Period, type PeriodReport } from "../lib/reports";

const PERIODS: { id: Period; label: string }[] = [
  { id: "day", label: "Day" },
  { id: "week", label: "Week" },
  { id: "month", label: "Month" },
  { id: "year", label: "Year" },
];

interface SavedReport {
  at: string;
  text: string;
}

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

function periodName(period: Period, from: string, to: string): string {
  if (period === "day") return `${shortDate(from)} ${from.slice(0, 4)}`;
  if (period === "week") return `the week ${shortDate(from)} – ${shortDate(to)} ${to.slice(0, 4)}`;
  if (period === "month") return monthLabel(monthKey(from));
  return `the year ${from.slice(0, 4)}`;
}

/** "▲ 24% vs usual", only when the change is big enough to matter. */
function changeNote(value: number, usual: number | undefined) {
  if (!usual || usual < 500) return undefined;
  const pct = Math.round((value / usual - 1) * 100);
  if (Math.abs(pct) < 15) return undefined;
  return <span className={pct > 0 ? "up" : "down"}>{pct > 0 ? `▲ ${pct}%` : `▼ ${-pct}%`} vs usual</span>;
}

export default function Overview({ onNavigate }: { onNavigate: (t: Tab) => void }) {
  const [period, setPeriod] = useState<Period>("month");
  const [anchor, setAnchor] = useState(today());
  const txs = useLiveQuery(() => db.transactions.toArray(), []);
  const receipts = useLiveQuery(() => db.receipts.toArray(), []);
  const saved = useLiveQuery(() => getSetting<{ at: string; items: Suggestion[] } | null>("suggestions", null), []);
  const budgets = useLiveQuery(() => getSetting<Budgets>("budgets", NO_BUDGETS), []);
  const subStatus = useLiveQuery(() => getSetting<SubStatusMap>("subscriptionStatus", {}), []);
  const reports = useLiveQuery(() => getSetting<Record<string, SavedReport>>("reports", {}), []);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [reportBusy, setReportBusy] = useState(false);
  const [reportError, setReportError] = useState("");
  // What the open drill-down shows; its transactions are looked up on every render so edits show at once.
  const [drill, setDrill] = useState<{ kind: "category" | "merchant"; key: string; title: string } | null>(null);
  const [subKey, setSubKey] = useState<string | null>(null);
  const [editBudgets, setEditBudgets] = useState(false);
  const [showHidden, setShowHidden] = useState(false);
  const goals = useLiveQuery(() => loadGoals(), []);
  // A goal id, "new" for a new goal, or null when no goal sheet is open.
  const [goalId, setGoalId] = useState<string | null>(null);
  const [dayDrill, setDayDrill] = useState<string | null>(null);
  const [showCharts, setShowCharts] = useState(false);

  const todayStr = today();
  const report = useMemo(() => (txs ? periodReport(txs, period, anchor) : null), [txs, period, anchor]);
  const tips = useMemo(() => (txs ? localTips(txs, todayStr, { budgets, subStatus }) : []), [txs, todayStr, budgets, subStatus]);
  const subs = useMemo(
    () => (txs ? classifySubscriptions(detectSubscriptions(txs, todayStr), subStatus ?? {}, todayStr) : null),
    [txs, todayStr, subStatus],
  );
  // Day and week views show the budget of the month they fall in.
  const budgetMonth = monthKey(period === "year" ? todayStr : anchor);
  const budgetLines = useMemo(
    () => (txs && hasBudgets(budgets) ? budgetStatus(txs, budgets, budgetMonth, todayStr, subs?.active) : []),
    [txs, budgets, budgetMonth, todayStr, subs],
  );

  const owed = useMemo(() => (txs ? owedSummary(txs) : null), [txs]);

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
  const reportKey = `${period}:${report.from}`;
  const savedReport = reports?.[reportKey];
  const inProgress = elapsedShare(report, todayStr) < 1;
  const totalBudget = budgetLines.find((b) => b.key === "total");
  const allSubs = subs ? [...subs.active, ...subs.cancelled, ...subs.ignored] : [];
  const openSub = allSubs.find((s) => s.key === subKey);
  const hiddenSubs = subs ? [...subs.cancelled, ...subs.ignored] : [];
  const periodText = periodName(period, report.from, report.to);

  async function askClaude() {
    setLoading(true);
    setError("");
    try {
      const items = await getSuggestions(buildSummary(txs!, receipts ?? [], todayStr, { budgets, subStatus }));
      await setSetting("suggestions", { at: new Date().toISOString(), items });
    } catch (e) {
      setError(describeError(e));
    } finally {
      setLoading(false);
    }
  }

  async function makeReport(r: PeriodReport) {
    setReportBusy(true);
    setReportError("");
    try {
      const data = {
        period: r.period,
        from: r.from,
        to: r.to,
        inProgress,
        spent: r.total,
        income: r.income,
        comparedWith: r.baseline != null ? { label: r.baselineLabel, amount: r.baseline } : null,
        projectedAtCurrentPace: r.projected,
        categories: r.categories.slice(0, 8).map((c) => ({ name: c.label, spent: c.value, usual: r.categoryBaseline?.[c.key] ?? null })),
        topPlaces: r.merchants.slice(0, 8).map((m) => ({ name: m.merchant, spent: m.total, purchases: m.count })),
        ...(period !== "year" && budgetLines.length
          ? { budgetsFor: monthLabel(budgetMonth), budgets: budgetLines.map((b) => ({ name: b.label, limit: b.limit, spent: b.spent, projected: b.projected })) }
          : {}),
        recurringCharges: subs?.active.map((s) => ({ name: s.merchant, amount: s.amount, cadence: s.cadence })) ?? [],
      };
      const text = await writeReport(periodText, data);
      const all = { ...(await getSetting<Record<string, SavedReport>>("reports", {})), [reportKey]: { at: new Date().toISOString(), text } };
      // Keep the 30 newest.
      const kept = Object.entries(all)
        .sort((a, b) => b[1].at.localeCompare(a[1].at))
        .slice(0, 30);
      await setSetting("reports", Object.fromEntries(kept));
    } catch (e) {
      setReportError(describeError(e));
    } finally {
      setReportBusy(false);
    }
  }

  const openGoal = goals?.find((g) => g.id === goalId);
  async function putGoal(g: Goal) {
    const list = await loadGoals();
    await saveGoals(list.some((x) => x.id === g.id) ? list.map((x) => (x.id === g.id ? g : x)) : [...list, g]);
  }
  async function dropGoal(id: string) {
    await saveGoals((await loadGoals()).filter((g) => g.id !== id));
  }

  const drillCategory = (id: string) => setDrill({ kind: "category", key: id, title: category(id).name });
  const drillMerchant = (name: string) => setDrill({ kind: "merchant", key: merchantKey(name), title: name });
  const drillTxs: Transaction[] = !drill
    ? []
    : drill.kind === "category"
      ? report.transactions.filter((t) => t.categoryId === drill.key)
      : report.transactions.filter((t) => merchantKey(t.merchant) === drill.key);

  return (
    <section className="page">
      <Segmented
        options={PERIODS}
        value={period}
        onChange={(p) => {
          setPeriod(p);
          setAnchor(todayStr);
        }}
      />

      <div className="period-nav">
        <button className="icon-btn" onClick={() => setAnchor(shift(anchor, period, -1))} aria-label="Previous">
          ‹
        </button>
        <h2>{title(period, report.from, report.to)}</h2>
        <button className="icon-btn" onClick={() => setAnchor(shift(anchor, period, 1))} disabled={report.to >= todayStr} aria-label="Next">
          ›
        </button>
      </div>

      <div className="card hero">
        <div className="hero-label">Spent</div>
        <div className="hero-num">
          {fmt(report.total).replace(/\s*RSD$/, "")}
          <span className="unit">RSD</span>
        </div>
        {diff != null && (
          <div className={`delta ${diff > 0 ? "up" : "down"}`}>
            {fmt(Math.abs(diff))} {diff > 0 ? "more" : "less"} than {report.baselineLabel}
          </div>
        )}
        {projected != null && <div className="muted small">On track for about {fmt(projected)}</div>}
        {report.income > 0 && (
          <div className="muted small">
            Income {fmt(report.income)} ·{" "}
            {report.income >= report.total ? `${fmt(report.income - report.total)} left over` : `${fmt(report.total - report.income)} more out than in`}
          </div>
        )}
        {(period === "day" || period === "week") && totalBudget && totalBudget.perDay != null && (
          <div className="muted small">
            {fmt(totalBudget.limit - totalBudget.spent)} left in {monthLabel(budgetMonth)}'s budget, about {fmt(totalBudget.perDay)} a day
          </div>
        )}
        {(period === "day" || period === "week") && totalBudget && totalBudget.state === "over" && (
          <div><div className="delta up">{fmt(totalBudget.spent - totalBudget.limit)} over {monthLabel(budgetMonth)}'s budget</div></div>
        )}
      </div>

      {report.total > 0 && (
        <div className="card">
          <div className="card-head">
            <h3>{period === "year" ? "By month" : period === "day" ? "Last 14 days" : "By day"}</h3>
            <button className="link" onClick={() => setShowCharts(true)}>
              More charts
            </button>
          </div>
          <BarChart
            data={report.series}
            highlight={period === "year" ? monthKey(todayStr) : todayStr}
            labelFor={(k) => (k.length === 7 ? monthLabel(k) : shortDate(k))}
          />
        </div>
      )}

      {period === "month" && (
        <div className="card">
          <h3>Calendar</h3>
          <SpendCalendar txs={txs} month={monthKey(report.from)} todayStr={todayStr} onDay={setDayDrill} />
        </div>
      )}

      {owed && owed.people.length > 0 && (
        <div className="card">
          <div className="card-head">
            <h3>Owed to you</h3>
            <span className="num">{fmt(owed.total)}</span>
          </div>
          <ul className="list owed">
            {owed.people.map((p) => (
              <li key={p.name}>
                <span>
                  {p.name}
                  <span className="muted small"> · {p.txs.length === 1 ? p.txs[0].merchant : `${p.txs.length} payments`}</span>
                </span>
                <span className="owed-right">
                  <span className="num">{fmt(p.total)}</span>
                  <button
                    className="chip"
                    onClick={() => confirm(`Mark ${fmt(p.total)} from ${p.name} as paid back?`) && settleOwed(p.txs.map((t) => t.id!))}
                  >
                    Paid back
                  </button>
                </span>
              </li>
            ))}
          </ul>
          <p className="muted small">Only your share of a split bill counts as spending. Split one from any payment's details.</p>
        </div>
      )}

      {period === "month" && budgetLines.length > 0 && (
        <div className="card">
          <div className="card-head">
            <h3>Budgets</h3>
            <button className="link small" onClick={() => setEditBudgets(true)}>
              Edit
            </button>
          </div>
          <ul className="budgets">
            {budgetLines.map((b) => (
              <BudgetRow key={b.key} b={b} onOpen={b.key === "total" ? undefined : () => drillCategory(b.key)} />
            ))}
          </ul>
        </div>
      )}

      {period === "month" && goals && (
        <div className="card">
          <div className="card-head">
            <h3>Savings goals</h3>
            <button className="link small" onClick={() => setGoalId("new")}>
              New goal
            </button>
          </div>
          {goals.length === 0 ? (
            <>
              <p className="muted small">Saving up for something? Set a goal and the app works out how much to put aside each month.</p>
              <button className="secondary" onClick={() => setGoalId("new")}>
                Set a goal
              </button>
            </>
          ) : (
            <ul className="goals">
              {goals.map((g) => (
                <GoalRow key={g.id} g={g} todayStr={todayStr} onOpen={() => setGoalId(g.id)} />
              ))}
            </ul>
          )}
        </div>
      )}

      {report.categories.length > 0 && (
        <div className="card">
          <h3>Where it went</h3>
          <RankBars
            rows={report.categories.map((c) => ({
              ...c,
              // Mid-period, bills that already came out would look like a jump.
              sub: inProgress && isFixedCost(c.key) ? undefined : changeNote(c.value, report.categoryBaseline?.[c.key]),
            }))}
            total={report.total}
            onSelect={drillCategory}
          />
          <p className="muted small">Tap a category to see what's in it.</p>
        </div>
      )}

      {report.merchants.length > 0 && (
        <div className="card">
          <h3>Top places</h3>
          <RankBars
            rows={report.merchants.slice(0, 6).map((m) => ({
              key: m.merchant,
              label: m.merchant,
              value: m.total,
              sub: `${m.count} ${m.count === 1 ? "purchase" : "purchases"}`,
            }))}
            total={report.total}
            onSelect={drillMerchant}
          />
        </div>
      )}

      {period === "month" && budgetLines.length === 0 && (
        <div className="card">
          <h3>Budgets</h3>
          <p className="muted small">Set a monthly limit, overall or per category. The app then tells you how much is left each day and warns you before you run over.</p>
          <button className="secondary" onClick={() => setEditBudgets(true)}>
            Set budgets
          </button>
        </div>
      )}

      {report.total > 0 && (
        <div className="card">
          <h3>Report</h3>
          {savedReport ? (
            <>
              <p className="report-text">{savedReport.text}</p>
              <p className="muted small">Written by Claude on {shortDate(savedReport.at.slice(0, 10))}</p>
            </>
          ) : (
            <p className="muted small">A short write-up of {periodText}: how it compares, what stood out and one thing to change.</p>
          )}
          {reportBusy ? (
            <Spinner label="Claude is writing the report…" />
          ) : (
            <button className="secondary" onClick={() => makeReport(report)}>
              {savedReport ? "Write it again" : `Write a ${period} report`}
            </button>
          )}
          {reportError && <p className="error">{reportError}</p>}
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
            <h4>
              From Claude <span className="muted small">· {shortDate(saved.at.slice(0, 10))}</span>
            </h4>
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

      {subs && allSubs.length > 0 && (
        <div className="card">
          <h3>Recurring charges</h3>
          {subs.stillCharging.map((s) => (
            <p key={s.key} className="warn-text">
              {s.merchant} charged {fmt(s.amount)} on {shortDate(s.lastDate)}, after you marked it cancelled.
            </p>
          ))}
          {subs.upcoming.length > 0 && (
            <>
              <h4>Coming up this week</h4>
              <ul className="list">
                {subs.upcoming.map((s) => (
                  <li key={s.key} className="tappable" onClick={() => setSubKey(s.key)}>
                    <span>{s.merchant}</span>
                    <span className="num">
                      {fmt(s.amount)} <span className="muted small">· {shortDate(s.nextDate)}</span>
                    </span>
                  </li>
                ))}
              </ul>
              <h4>All</h4>
            </>
          )}
          {subs.active.length > 0 ? (
            <ul className="list">
              {subs.active.map((s) => (
                <li key={s.key} className="tappable" onClick={() => setSubKey(s.key)}>
                  <span>{s.merchant}</span>
                  <span className="num">
                    {fmt(s.amount)} <span className="muted small">/{s.cadence === "monthly" ? "mo" : "yr"}</span>
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted small">Nothing recurring is running.</p>
          )}
          {subs.active.length > 0 && (
            <p className="muted small">
              About {fmt(subs.active.reduce((s, x) => s + x.monthlyCost, 0) * 12)} a year in total. Tap one to mark it cancelled.
            </p>
          )}
          {hiddenSubs.length > 0 && (
            <>
              <button className="link small" onClick={() => setShowHidden(!showHidden)}>
                {showHidden ? "Hide" : "Show"} {hiddenSubs.length} cancelled or dismissed
              </button>
              {showHidden && (
                <ul className="list">
                  {hiddenSubs.map((s) => (
                    <li key={s.key} className="tappable muted" onClick={() => setSubKey(s.key)}>
                      <span>{s.merchant}</span>
                      <span className="small">{subStatus?.[s.key]?.status === "cancelled" ? "cancelled" : "not recurring"}</span>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </div>
      )}

      {drill && (
        <DrillSheet title={drill.title} subtitle={title(period, report.from, report.to)} txs={drillTxs} onClose={() => setDrill(null)} />
      )}
      {openSub && <SubscriptionSheet sub={openSub} status={subStatus?.[openSub.key]} onClose={() => setSubKey(null)} />}
      {editBudgets && <BudgetSheet onClose={() => setEditBudgets(false)} />}
      {goalId != null && (goalId === "new" || openGoal) && (
        <GoalSheet
          key={goalId}
          goal={openGoal}
          onSave={putGoal}
          onDelete={openGoal ? () => dropGoal(openGoal.id) : undefined}
          onClose={() => setGoalId(null)}
        />
      )}
      {dayDrill && (
        <DrillSheet
          title={`${shortDate(dayDrill)} ${dayDrill.slice(0, 4)}`}
          subtitle="Spending that day"
          txs={txs.filter((t) => t.date === dayDrill && t.amount < 0 && isSpendCat(t.categoryId))}
          onClose={() => setDayDrill(null)}
        />
      )}
      {showCharts && <Charts txs={txs} initialMonth={monthKey(period === "year" ? todayStr : anchor)} todayStr={todayStr} onClose={() => setShowCharts(false)} />}
    </section>
  );
}

function GoalRow({ g, todayStr, onOpen }: { g: Goal; todayStr: string; onOpen: () => void }) {
  const p = goalProgress(g, todayStr);
  return (
    <li className="tappable" onClick={onOpen} role="button" tabIndex={0} onKeyDown={(e) => e.key === "Enter" && onOpen()}>
      <div className="rank-head">
        <span className="rank-label">{g.name}</span>
        <span className="num">
          {fmt(p.saved)} <span className="muted">/ {fmt(g.target)}</span>
        </span>
      </div>
      <Meter value={p.saved} max={g.target} state="ok" />
      <div className={`small ${p.overdue ? "warn-text" : p.done ? "pos" : "muted"}`}>
        {p.done
          ? "Reached. Well done."
          : p.overdue
            ? `${fmt(p.left)} still to go; the date has passed`
            : p.perMonth != null
              ? `${fmt(p.left)} to go · put aside about ${fmt(p.perMonth)} a month${p.thisMonth > 0 ? ` (${fmt(p.thisMonth)} so far this month)` : ""}`
              : `${fmt(p.left)} to go`}
      </div>
    </li>
  );
}

function BudgetRow({ b, onOpen }: { b: BudgetLine; onOpen?: () => void }) {
  const left = b.limit - b.spent;
  return (
    <li onClick={onOpen} className={onOpen ? "tappable" : undefined}>
      <div className="rank-head">
        <span className="rank-label">{b.label}</span>
        <span className="num">
          {fmt(b.spent)} <span className="muted">/ {fmt(b.limit)}</span>
        </span>
      </div>
      <Meter value={b.spent} max={b.limit} state={b.state} />
      <div className={`small ${b.state === "over" ? "error" : b.state === "warn" ? "warn-text" : "muted"}`}>
        {left < 0
          ? `${fmt(-left)} over`
          : [
              `${fmt(left)} left`,
              b.upcoming > 0 ? `${fmt(b.upcoming)} in bills still to come` : null,
              b.perDay != null ? `about ${fmt(b.perDay)} a day` : null,
              b.projected != null && b.projected > b.limit ? `heading for ${fmt(b.projected)}` : null,
            ]
              .filter(Boolean)
              .join(" · ")}
      </div>
    </li>
  );
}
