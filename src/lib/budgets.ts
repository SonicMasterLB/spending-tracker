import { merchantKey, type Transaction } from "../db";
import { CATEGORIES, category, isFixedCost } from "./categories";
import { addDays, addMonths, daysBetween, monthKey } from "./dates";
import { round2 } from "./money";
import { byCategory, elapsedShare, inRange, spendValue, totalSpend } from "./reports";

/** Monthly limits in RSD. Stored in settings under "budgets". */
export interface Budgets {
  /** Limit for all spending in a month; null when not set. */
  total: number | null;
  /** Category id -> monthly limit. */
  categories: Record<string, number>;
}

export const NO_BUDGETS: Budgets = { total: null, categories: {} };

export function hasBudgets(b: Budgets | null | undefined): b is Budgets {
  return !!b && (b.total != null || Object.keys(b.categories).length > 0);
}

export type BudgetState = "ok" | "warn" | "over";

export interface BudgetLine {
  /** "total" or a category id. */
  key: string;
  label: string;
  limit: number;
  spent: number;
  /** Where the month ends at the current pace; null once the month is over or too early to tell. */
  projected: number | null;
  /**
   * What can still be spent each remaining day (today included), after the
   * recurring charges still to come; null for bills, when nothing is left or
   * the month is over.
   */
  perDay: number | null;
  /** Recurring charges expected later this month. */
  upcoming: number;
  state: BudgetState;
}

/** A charge expected to repeat, as detectSubscriptions finds it. */
export interface Recurring {
  key: string;
  categoryId: string;
  amount: number;
  nextDate: string;
}

export function monthBounds(month: string): { from: string; to: string } {
  return { from: `${month}-01`, to: addDays(`${addMonths(month, 1)}-01`, -1) };
}

interface LineInput {
  key: string;
  label: string;
  limit: number;
  /** Everything spent so far this month. */
  spent: number;
  /** The part of spent that came from recurring charges. */
  recurringSpent: number;
  /** Recurring charges still expected this month. */
  upcoming: number;
  /** Bills only: nothing to spread over the days. */
  fixed: boolean;
}

function line(x: LineInput, month: string, todayStr: string): BudgetLine {
  const { from, to } = monthBounds(month);
  const share = elapsedShare({ from, to }, todayStr);
  const inProgress = share > 0 && share < 1;
  // Day-to-day spending keeps its pace; recurring charges come once, and the
  // ones still due are added as they are. A projection from the first few
  // days says more about rent day than about the month.
  const variable = x.fixed ? 0 : Math.max(0, x.spent - x.recurringSpent);
  const projected = inProgress && share >= 0.2 ? round2(x.spent + variable * (1 / share - 1) + x.upcoming) : null;
  const daysLeft = inProgress ? daysBetween(todayStr, to) + 1 : 0;
  const free = x.limit - x.spent - x.upcoming;
  const perDay = inProgress && !x.fixed && free / daysLeft >= 1 ? round2(free / daysLeft) : null;

  let state: BudgetState = "ok";
  if (x.spent > x.limit) state = "over";
  else if (x.fixed ? projected != null && projected > x.limit : x.spent >= x.limit * 0.9 || (projected != null && projected > x.limit * 1.05))
    state = "warn";

  return { key: x.key, label: x.label, limit: x.limit, spent: round2(x.spent), projected, perDay, upcoming: round2(x.upcoming), state };
}

/**
 * Progress against each budget for one month (YYYY-MM). The overall budget
 * comes first. Pass the detected recurring charges so bills aren't read as a
 * daily pace.
 */
export function budgetStatus(
  txs: Transaction[],
  budgets: Budgets,
  month: string,
  todayStr: string,
  recurring: Recurring[] = [],
): BudgetLine[] {
  const { from, to } = monthBounds(month);
  const monthTx = inRange(txs, from, to);
  const spentBy = new Map(byCategory(monthTx).map((s) => [s.key, s.value]));
  const recurringKeys = new Set(recurring.map((r) => r.key));
  const recurringBy = new Map<string, number>();
  for (const t of monthTx) {
    if (!recurringKeys.has(merchantKey(t.merchant))) continue;
    recurringBy.set(t.categoryId, (recurringBy.get(t.categoryId) ?? 0) + spendValue(t));
  }
  // Due later this month (or due earlier but not on a statement yet).
  const due = recurring.filter((r) => r.nextDate >= from && r.nextDate <= to && month >= monthKey(todayStr));
  const upcomingBy = new Map<string, number>();
  for (const r of due) upcomingBy.set(r.categoryId, (upcomingBy.get(r.categoryId) ?? 0) + r.amount);
  const sum = (m: Map<string, number>) => [...m.values()].reduce((a, b) => a + b, 0);

  const out: BudgetLine[] = [];
  if (budgets.total != null && budgets.total > 0) {
    out.push(
      line(
        {
          key: "total",
          label: "All spending",
          limit: budgets.total,
          spent: totalSpend(monthTx),
          recurringSpent: sum(recurringBy),
          upcoming: sum(upcomingBy),
          fixed: false,
        },
        month,
        todayStr,
      ),
    );
  }
  const cats = Object.entries(budgets.categories)
    .filter(([, limit]) => limit > 0)
    .map(([id, limit]) =>
      line(
        {
          key: id,
          label: category(id).name,
          limit,
          spent: spentBy.get(id) ?? 0,
          recurringSpent: recurringBy.get(id) ?? 0,
          upcoming: upcomingBy.get(id) ?? 0,
          fixed: isFixedCost(id),
        },
        month,
        todayStr,
      ),
    )
    // Closest to (or furthest past) its limit first.
    .sort((a, b) => b.spent / b.limit - a.spent / a.limit);
  return [...out, ...cats];
}

export interface CategoryAverage {
  id: string;
  average: number;
}

/**
 * Average monthly spending per category over the last few complete months
 * (up to 3) that the data fully covers. Empty when there's no full month yet.
 */
export function monthlyAverages(txs: Transaction[], todayStr: string): { months: number; total: number; categories: CategoryAverage[] } {
  if (!txs.length) return { months: 0, total: 0, categories: [] };
  const first = txs.reduce((m, t) => (t.date < m ? t.date : m), txs[0].date);
  const thisMonth = monthKey(todayStr);
  const months: string[] = [];
  for (let i = 1; i <= 3; i++) {
    const m = addMonths(thisMonth, -i);
    // Only months the data covers from the start. A statement's first row is
    // often a few days into the month, so allow a week.
    if (first <= `${m}-07`) months.push(m);
  }
  if (!months.length) return { months: 0, total: 0, categories: [] };

  const from = `${months[months.length - 1]}-01`;
  const to = monthBounds(months[0]).to;
  const span = inRange(txs, from, to);
  const n = months.length;
  return {
    months: n,
    total: round2(totalSpend(span) / n),
    categories: byCategory(span).map((s) => ({ id: s.key, average: round2(s.value / n) })),
  };
}

function roundUp(n: number, step: number): number {
  return Math.ceil(n / step) * step;
}

/**
 * Starting budgets from recent months: each regular category at its average,
 * rounded up, and an overall limit a little under the usual total so there's
 * something to aim for.
 */
export function suggestBudgets(txs: Transaction[], todayStr: string): Budgets | null {
  const avg = monthlyAverages(txs, todayStr);
  if (!avg.months) return null;
  const categories: Record<string, number> = {};
  for (const c of avg.categories) {
    if (c.average < 1000) continue;
    categories[c.id] = roundUp(c.average, c.average >= 10000 ? 1000 : 500);
  }
  return { total: avg.total > 0 ? roundUp(avg.total * 0.95, 1000) : null, categories };
}

/** Spending categories in display order, for the budget editor. */
export function budgetCategories() {
  return CATEGORIES.filter((c) => c.kind === "spend");
}
