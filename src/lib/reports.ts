import type { Transaction } from "../db";
import { category, isSpend } from "./categories";
import { addDays, addMonths, daysBetween, monthKey, startOfMonth, startOfWeek, today } from "./dates";
import { round2 } from "./money";

/** The part of a payment that others owe you back, never more than the payment itself. */
export function owedPart(t: Transaction): number {
  if (t.amount >= 0 || !t.owedBack || t.owedBack <= 0) return 0;
  return Math.min(t.owedBack, -t.amount);
}

/**
 * How much a transaction adds to spending. Money out in a spending category
 * counts, less any part friends owe you back; a refund in one (money in)
 * reduces it. Income, transfers and cash withdrawals count as zero.
 */
export function spendValue(t: Transaction): number {
  return isSpend(t.categoryId) ? round2(-t.amount - owedPart(t)) : 0;
}

export function inRange(txs: Transaction[], from: string, to: string): Transaction[] {
  return txs.filter((t) => t.date >= from && t.date <= to);
}

export function totalSpend(txs: Transaction[]): number {
  return round2(txs.reduce((s, t) => s + spendValue(t), 0));
}

export interface Slice {
  key: string;
  label: string;
  value: number;
  color?: string;
}

export function byCategory(txs: Transaction[]): Slice[] {
  const m = new Map<string, number>();
  for (const t of txs) {
    const v = spendValue(t);
    if (v !== 0) m.set(t.categoryId, (m.get(t.categoryId) ?? 0) + v);
  }
  return [...m]
    .map(([id, value]) => ({ key: id, label: category(id).name, value: round2(value), color: category(id).color }))
    .filter((s) => s.value > 0)
    .sort((a, b) => b.value - a.value);
}

export interface MerchantStat {
  merchant: string;
  total: number;
  count: number;
}

export function byMerchant(txs: Transaction[]): MerchantStat[] {
  const m = new Map<string, MerchantStat>();
  for (const t of txs) {
    const v = spendValue(t);
    if (v === 0) continue;
    const s = m.get(t.merchant) ?? { merchant: t.merchant, total: 0, count: 0 };
    s.total += v;
    s.count += 1;
    m.set(t.merchant, s);
  }
  return [...m.values()].map((s) => ({ ...s, total: round2(s.total) })).sort((a, b) => b.total - a.total);
}

export type Period = "day" | "week" | "month" | "year";

export interface PeriodReport {
  period: Period;
  from: string;
  to: string;
  total: number;
  income: number;
  /** What a typical period cost before this one (pro-rated while this one is in progress). */
  baseline: number | null;
  baselineLabel: string;
  /** The same comparison per category id (pro-rated like baseline); null when there's no history. */
  categoryBaseline: Record<string, number> | null;
  /** Where the period is heading at the current pace; null when it can't be judged. */
  projected: number | null;
  categories: Slice[];
  merchants: MerchantStat[];
  /** Bars: days for day/week/month, months for year. */
  series: Slice[];
  transactions: Transaction[];
}

function sumDays(txs: Transaction[], from: string, to: string): Slice[] {
  const out: Slice[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push({ key: d, label: d, value: 0 });
  const idx = new Map(out.map((s, i) => [s.key, i]));
  for (const t of txs) {
    const i = idx.get(t.date);
    if (i != null) out[i].value += spendValue(t);
  }
  return out.map((s) => ({ ...s, value: round2(s.value) }));
}

function sumMonths(txs: Transaction[], fromMonth: string, toMonth: string): Slice[] {
  const out: Slice[] = [];
  for (let m = fromMonth; m <= toMonth; m = addMonths(m, 1)) out.push({ key: m, label: m, value: 0 });
  const idx = new Map(out.map((s, i) => [s.key, i]));
  for (const t of txs) {
    const i = idx.get(monthKey(t.date));
    if (i != null) out[i].value += spendValue(t);
  }
  return out.map((s) => ({ ...s, value: round2(s.value) }));
}

function income(txs: Transaction[]): number {
  return round2(txs.filter((t) => category(t.categoryId).kind === "income" && t.amount > 0).reduce((s, t) => s + t.amount, 0));
}

/** Only compare against history the app actually has, so an empty past doesn't read as "0 RSD". */
function covered(all: Transaction[], from: string): boolean {
  return all.some((t) => t.date <= from);
}

/** Share of the period's days that have passed (0 before it starts, 1 after it ends). */
export function elapsedShare(r: { from: string; to: string }, todayStr: string): number {
  if (todayStr < r.from) return 0;
  if (todayStr >= r.to) return 1;
  return (daysBetween(r.from, todayStr) + 1) / (daysBetween(r.from, r.to) + 1);
}

export function periodReport(all: Transaction[], period: Period, anchor: string, todayStr = today()): PeriodReport {
  let from: string;
  let to: string;
  let baseline: number | null = null;
  let baselineLabel = "";
  let series: Slice[];
  // The stretch of history the baseline averages over, and how many periods it holds.
  let base: { from: string; to: string; periods: number } | null = null;

  if (period === "day") {
    from = to = anchor;
    const start = addDays(anchor, -30);
    if (covered(all, start)) {
      base = { from: start, to: addDays(anchor, -1), periods: 30 };
      baselineLabel = "your daily average (last 30 days)";
    }
    series = sumDays(inRange(all, addDays(anchor, -13), anchor), addDays(anchor, -13), anchor);
  } else if (period === "week") {
    from = startOfWeek(anchor);
    to = addDays(from, 6);
    const start = addDays(from, -28);
    if (covered(all, start)) {
      base = { from: start, to: addDays(from, -1), periods: 4 };
      baselineLabel = "your weekly average (previous 4 weeks)";
    }
    series = sumDays(inRange(all, from, to), from, to);
  } else if (period === "month") {
    from = startOfMonth(anchor);
    to = addDays(`${addMonths(monthKey(anchor), 1)}-01`, -1);
    const start = `${addMonths(monthKey(anchor), -3)}-01`;
    if (covered(all, start)) {
      base = { from: start, to: addDays(from, -1), periods: 3 };
      baselineLabel = "your monthly average (previous 3 months)";
    }
    series = sumDays(inRange(all, from, to), from, to);
  } else {
    const y = anchor.slice(0, 4);
    from = `${y}-01-01`;
    to = `${y}-12-31`;
    const prevFrom = `${Number(y) - 1}-01-01`;
    if (covered(all, prevFrom)) {
      // Same span of last year, so a year in progress is compared fairly.
      const prevTo = `${Number(y) - 1}${(todayStr < to ? todayStr : to).slice(4)}`;
      base = { from: prevFrom, to: prevTo, periods: 1 };
      baselineLabel = "the same period last year";
    }
    series = sumMonths(inRange(all, from, to), `${y}-01`, `${y}-12`);
  }

  const txs = inRange(all, from, to);
  const total = totalSpend(txs);

  // Mid-week or mid-month, compare with a typical period at the same point,
  // not with a whole one.
  const share = elapsedShare({ from, to }, todayStr);
  let factor = 1;
  if ((period === "week" || period === "month") && share > 0 && share < 1 && base) {
    factor = share;
    baselineLabel = `a typical ${period} at this point`;
  }
  let categoryBaseline: Record<string, number> | null = null;
  if (base) {
    const history = inRange(all, base.from, base.to);
    const scale = factor / base.periods;
    baseline = round2(totalSpend(history) * scale);
    categoryBaseline = Object.fromEntries(byCategory(history).map((s) => [s.key, round2(s.value * scale)]));
  }
  // Project only when the data covers the whole period so far.
  const projected = period !== "day" && share > 0 && share < 1 && covered(all, from) ? round2(total / share) : null;

  return {
    period,
    from,
    to,
    total,
    income: income(txs),
    baseline,
    baselineLabel,
    categoryBaseline,
    projected,
    categories: byCategory(txs),
    merchants: byMerchant(txs),
    series,
    transactions: txs.sort((a, b) => b.date.localeCompare(a.date)),
  };
}
