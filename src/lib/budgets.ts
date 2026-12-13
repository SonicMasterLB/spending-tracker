import type { Transaction } from "../db";
import { CATEGORIES, category } from "./categories";
import { addDays, addMonths, daysBetween, monthKey } from "./dates";
import { round2 } from "./money";
import { byCategory, elapsedShare, inRange, totalSpend } from "./reports";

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
  /** What can still be spent each remaining day (today included); null when nothing is left or the month is over. */
  perDay: number | null;
  state: BudgetState;
}

export function monthBounds(month: string): { from: string; to: string } {
  return { from: `${month}-01`, to: addDays(`${addMonths(month, 1)}-01`, -1) };
}

function line(key: string, label: string, limit: number, spent: number, month: string, todayStr: string): BudgetLine {
  const { from, to } = monthBounds(month);
  const share = elapsedShare({ from, to }, todayStr);
  const inProgress = share > 0 && share < 1;
  // A projection from the first few days says more about rent day than about the month.
  const projected = inProgress && share >= 0.2 ? round2(spent / share) : null;
  const daysLeft = inProgress ? daysBetween(todayStr, to) + 1 : 0;
  const perDay = inProgress && spent < limit ? round2((limit - spent) / daysLeft) : null;

  let state: BudgetState = "ok";
  if (spent > limit) state = "over";
  else if (spent >= limit * 0.9 || (projected != null && projected > limit * 1.05)) state = "warn";

  return { key, label, limit, spent: round2(spent), projected, perDay, state };
}

/** Progress against each budget for one month (YYYY-MM). The overall budget comes first. */
export function budgetStatus(txs: Transaction[], budgets: Budgets, month: string, todayStr: string): BudgetLine[] {
  const { from, to } = monthBounds(month);
  const monthTx = inRange(txs, from, to);
  const spentBy = new Map(byCategory(monthTx).map((s) => [s.key, s.value]));
  const out: BudgetLine[] = [];
  if (budgets.total != null && budgets.total > 0) {
    out.push(line("total", "All spending", budgets.total, totalSpend(monthTx), month, todayStr));
  }
  const cats = Object.entries(budgets.categories)
    .filter(([, limit]) => limit > 0)
    .map(([id, limit]) => line(id, category(id).name, limit, spentBy.get(id) ?? 0, month, todayStr))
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
