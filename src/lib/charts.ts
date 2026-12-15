import type { Transaction } from "../db";
import { category } from "./categories";
import { addDays, addMonths, daysBetween, monthKey, parseIso } from "./dates";
import { round2 } from "./money";
import { periodReport, spendValue } from "./reports";

// Numbers behind the Charts screen. Everything here is plain data so it can be
// tested without drawing anything; spendValue stays the one rule for what
// counts as spending.

/** First month the data has anything in, or null for no data. */
function firstMonth(txs: Transaction[]): string | null {
  let min: string | null = null;
  for (const t of txs) if (min == null || t.date < min) min = t.date;
  return min ? monthKey(min) : null;
}

/** Up to n months ending with endMonth, never starting before the data does. */
export function monthsBack(txs: Transaction[], endMonth: string, n: number): string[] {
  const first = firstMonth(txs);
  const out: string[] = [];
  for (let i = n - 1; i >= 0; i--) {
    const m = addMonths(endMonth, -i);
    if (first && m >= first) out.push(m);
  }
  return out;
}

export interface MonthTotal {
  month: string;
  value: number;
}

/** Spending per month for the last n months up to endMonth, and their average. */
export function monthlyTotals(txs: Transaction[], endMonth: string, n = 12): { months: MonthTotal[]; average: number } {
  const months = monthsBack(txs, endMonth, n);
  const sums = new Map(months.map((m) => [m, 0]));
  for (const t of txs) {
    const m = monthKey(t.date);
    if (sums.has(m)) sums.set(m, sums.get(m)! + spendValue(t));
  }
  const out = months.map((m) => ({ month: m, value: round2(sums.get(m)!) }));
  const average = out.length ? round2(out.reduce((s, x) => s + x.value, 0) / out.length) : 0;
  return { months: out, average };
}

function daysIn(month: string): number {
  return daysBetween(`${month}-01`, `${addMonths(month, 1)}-01`);
}

/**
 * Running total through a month, one value per day. For the month that holds
 * today, it stops at today so the line doesn't run flat into the future.
 */
export function cumulative(txs: Transaction[], month: string, todayStr: string): number[] {
  const n = daysIn(month);
  const daily = new Array<number>(n).fill(0);
  for (const t of txs) {
    if (monthKey(t.date) !== month) continue;
    daily[Number(t.date.slice(8, 10)) - 1] += spendValue(t);
  }
  const stop = monthKey(todayStr) === month ? Number(todayStr.slice(8, 10)) : monthKey(todayStr) < month ? 0 : n;
  const out: number[] = [];
  let run = 0;
  for (let i = 0; i < stop; i++) {
    run += daily[i];
    out.push(round2(run));
  }
  return out;
}

export interface PaceCompare {
  thisMonth: number[];
  lastMonth: number[];
  /** Day of the month both lines are compared at (the last day this month has). */
  day: number;
  /** Spent this month by that day, minus last month by the same day. */
  difference: number;
}

export function paceCompare(txs: Transaction[], month: string, todayStr: string): PaceCompare {
  const thisMonth = cumulative(txs, month, todayStr);
  const prev = addMonths(month, -1);
  const lastMonth = monthsBack(txs, prev, 1).length ? cumulative(txs, prev, todayStr) : [];
  const day = thisMonth.length;
  const at = (arr: number[], d: number) => (d <= 0 ? 0 : arr[Math.min(d, arr.length) - 1] ?? 0);
  return { thisMonth, lastMonth, day, difference: round2(at(thisMonth, day) - at(lastMonth, day)) };
}

export const OTHER = "other-cats";

export interface CategoryMonths {
  /** Up to `top` category ids, biggest first, then OTHER if anything is left. */
  keys: string[];
  labels: Record<string, string>;
  rows: { month: string; values: Record<string, number>; total: number }[];
}

/**
 * Spending per month split into the biggest categories over the whole window,
 * with the rest folded into one "Everything else" group.
 */
export function categoryMonths(txs: Transaction[], endMonth: string, n = 6, top = 4): CategoryMonths {
  const months = monthsBack(txs, endMonth, n);
  const set = new Set(months);
  const byCat = new Map<string, number>();
  const cells = new Map<string, Map<string, number>>(months.map((m) => [m, new Map()]));
  for (const t of txs) {
    const m = monthKey(t.date);
    if (!set.has(m)) continue;
    const v = spendValue(t);
    if (v === 0) continue;
    byCat.set(t.categoryId, (byCat.get(t.categoryId) ?? 0) + v);
    const row = cells.get(m)!;
    row.set(t.categoryId, (row.get(t.categoryId) ?? 0) + v);
  }
  const ranked = [...byCat].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  const keys = ranked.slice(0, top).map(([id]) => id);
  const hasOther = ranked.length > top;
  if (hasOther) keys.push(OTHER);
  const labels: Record<string, string> = Object.fromEntries(keys.map((k) => [k, k === OTHER ? "Everything else" : category(k).name]));
  const rows = months.map((m) => {
    const values: Record<string, number> = Object.fromEntries(keys.map((k) => [k, 0]));
    for (const [id, v] of cells.get(m)!) {
      const k = keys.includes(id) ? id : OTHER;
      if (k in values) values[k] += v;
    }
    for (const k of keys) values[k] = Math.max(0, round2(values[k]));
    return { month: m, values, total: round2(keys.reduce((s, k) => s + values[k], 0)) };
  });
  return { keys, labels, rows };
}

export interface CategoryChange {
  id: string;
  label: string;
  value: number;
  usual: number;
  /** value - usual: positive means more than usual. */
  diff: number;
}

/**
 * Each category this month against a typical month at the same point, biggest
 * changes first. Empty when there isn't enough history to compare.
 */
export function vsUsual(txs: Transaction[], month: string, todayStr: string, limit = 6): CategoryChange[] {
  const r = periodReport(txs, "month", `${month}-01`, todayStr);
  if (!r.categoryBaseline) return [];
  const usual = r.categoryBaseline;
  const ids = new Set([...r.categories.map((c) => c.key), ...Object.keys(usual)]);
  const out: CategoryChange[] = [];
  for (const id of ids) {
    const value = r.categories.find((c) => c.key === id)?.value ?? 0;
    const u = usual[id] ?? 0;
    const diff = round2(value - u);
    if (Math.abs(diff) < 1) continue;
    out.push({ id, label: category(id).name, value, usual: u, diff });
  }
  return out.sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff)).slice(0, limit);
}

export const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/**
 * Average spending on each day of the week over the last `weeks` weeks up to
 * endDate (Monday first). Each weekday is divided by how many times it came up
 * in the stretch the data covers, so a missing Sunday doesn't count as zero.
 */
export function weekdayAverages(txs: Transaction[], endDate: string, weeks = 12): number[] {
  let from = addDays(endDate, -(weeks * 7 - 1));
  let first: string | null = null;
  for (const t of txs) if (t.date <= endDate && (first == null || t.date < first)) first = t.date;
  if (!first) return new Array(7).fill(0);
  if (first > from) from = first;
  const sums = new Array<number>(7).fill(0);
  const counts = new Array<number>(7).fill(0);
  for (let d = from; d <= endDate; d = addDays(d, 1)) counts[(parseIso(d).getDay() + 6) % 7] += 1;
  for (const t of txs) {
    if (t.date < from || t.date > endDate) continue;
    sums[(parseIso(t.date).getDay() + 6) % 7] += spendValue(t);
  }
  return sums.map((s, i) => (counts[i] ? round2(s / counts[i]) : 0));
}

export const SIZE_BUCKETS = [
  { label: "Under 500", max: 500 },
  { label: "500–1.000", max: 1000 },
  { label: "1.000–2.500", max: 2500 },
  { label: "2.500–5.000", max: 5000 },
  { label: "5.000–10.000", max: 10000 },
  { label: "10.000 and up", max: Infinity },
];

export interface SizeBucket {
  label: string;
  count: number;
  total: number;
}

/** Purchases in a date range grouped by size: how many there were and what they added up to. */
export function purchaseSizes(txs: Transaction[], from: string, to: string): SizeBucket[] {
  const out = SIZE_BUCKETS.map((b) => ({ label: b.label, count: 0, total: 0 }));
  for (const t of txs) {
    if (t.date < from || t.date > to) continue;
    const v = spendValue(t);
    if (v <= 0) continue;
    const i = SIZE_BUCKETS.findIndex((b) => v < b.max);
    out[i].count += 1;
    out[i].total += v;
  }
  return out.map((b) => ({ ...b, total: round2(b.total) }));
}

export interface InOut {
  month: string;
  income: number;
  spending: number;
  left: number;
}

/** Money that came in (income only) against spending, per month. */
export function incomeVsSpending(txs: Transaction[], endMonth: string, n = 6): InOut[] {
  const months = monthsBack(txs, endMonth, n);
  const rows = new Map(months.map((m) => [m, { income: 0, spending: 0 }]));
  for (const t of txs) {
    const r = rows.get(monthKey(t.date));
    if (!r) continue;
    r.spending += spendValue(t);
    if (category(t.categoryId).kind === "income" && t.amount > 0) r.income += t.amount;
  }
  return months.map((m) => {
    const r = rows.get(m)!;
    const income = round2(r.income);
    const spending = round2(r.spending);
    return { month: m, income, spending, left: round2(income - spending) };
  });
}
