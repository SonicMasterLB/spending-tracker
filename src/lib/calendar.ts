import type { Transaction } from "../db";
import { isFixedCost } from "./categories";
import { addDays, addMonths, parseIso } from "./dates";
import { round2 } from "./money";
import { spendValue } from "./reports";

export interface CalendarDay {
  date: string;
  /** Day's spending, bills and subscriptions included. */
  value: number;
  /** 0 = nothing day-to-day spent, 1..4 = how heavy the day was compared with the month's other days. */
  level: 0 | 1 | 2 | 3 | 4;
  future: boolean;
}

export interface MonthCalendar {
  /** Weeks from Monday; null pads the days outside the month. */
  weeks: (CalendarDay | null)[][];
  /** Days so far with no day-to-day spending (bills and subscriptions that came out on their own don't break one). */
  noSpendDays: number;
  /** No-spend days in a row up to today (or the month's last day for a past month). */
  streak: number;
  /** Most no-spend days in a row in the month so far. */
  longestStreak: number;
}

/**
 * A month as a calendar. Each day is shaded by its day-to-day spending against
 * the month's busiest day, so one big bill doesn't wash every other day out.
 */
export function monthCalendar(txs: Transaction[], month: string, todayStr: string): MonthCalendar {
  const first = `${month}-01`;
  const last = addDays(`${addMonths(month, 1)}-01`, -1);
  const all = new Map<string, number>();
  const daily = new Map<string, number>();
  for (const t of txs) {
    if (t.date < first || t.date > last) continue;
    const v = spendValue(t);
    if (v === 0) continue;
    all.set(t.date, (all.get(t.date) ?? 0) + v);
    if (!isFixedCost(t.categoryId)) daily.set(t.date, (daily.get(t.date) ?? 0) + v);
  }
  const max = Math.max(0, ...[...daily.values()]);

  const days: CalendarDay[] = [];
  for (let d = first; d <= last; d = addDays(d, 1)) {
    const v = daily.get(d) ?? 0;
    const level = (v <= 0 || max <= 0 ? 0 : Math.min(4, Math.max(1, Math.ceil((v / max) * 4)))) as CalendarDay["level"];
    days.push({ date: d, value: round2(all.get(d) ?? 0), level, future: d > todayStr });
  }

  const lead = (parseIso(first).getDay() + 6) % 7;
  const cells: (CalendarDay | null)[] = [...Array(lead).fill(null), ...days];
  while (cells.length % 7) cells.push(null);
  const weeks: (CalendarDay | null)[][] = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));

  const past = days.filter((d) => !d.future);
  let streak = 0;
  for (let i = past.length - 1; i >= 0 && past[i].level === 0; i--) streak++;
  let longestStreak = 0;
  let run = 0;
  for (const d of past) {
    run = d.level === 0 ? run + 1 : 0;
    longestStreak = Math.max(longestStreak, run);
  }
  return { weeks, noSpendDays: past.filter((d) => d.level === 0).length, streak, longestStreak };
}
