import { getSetting, setSetting } from "../db";
import { daysBetween, monthKey, today } from "./dates";
import { round2 } from "./money";

export interface GoalEntry {
  date: string;
  /** Positive puts money in, negative takes it out. */
  amount: number;
}

export interface Goal {
  id: string;
  name: string;
  target: number;
  /** Optional YYYY-MM-DD to reach it by. */
  deadline?: string;
  createdAt: string;
  entries: GoalEntry[];
}

export interface GoalProgress {
  saved: number;
  left: number;
  /** 0..1 */
  share: number;
  done: boolean;
  /** Whole months left until the deadline, counting the current one; null without a deadline. */
  monthsLeft: number | null;
  /** What to put aside each month to make the deadline; null without one or once reached. */
  perMonth: number | null;
  /** Saved this calendar month. */
  thisMonth: number;
  overdue: boolean;
}

export function goalSaved(g: Goal): number {
  return round2(g.entries.reduce((s, e) => s + e.amount, 0));
}

export function goalProgress(g: Goal, todayStr = today()): GoalProgress {
  const saved = goalSaved(g);
  const left = round2(Math.max(0, g.target - saved));
  const done = g.target > 0 && saved >= g.target;
  const share = g.target > 0 ? Math.min(1, Math.max(0, saved / g.target)) : 0;
  const thisMonth = round2(g.entries.filter((e) => monthKey(e.date) === monthKey(todayStr)).reduce((s, e) => s + e.amount, 0));
  let monthsLeft: number | null = null;
  let perMonth: number | null = null;
  let overdue = false;
  if (g.deadline) {
    const [ty, tm] = todayStr.split("-").map(Number);
    const [dy, dm] = g.deadline.split("-").map(Number);
    monthsLeft = Math.max(0, (dy - ty) * 12 + (dm - tm) + 1);
    overdue = !done && daysBetween(todayStr, g.deadline) < 0;
    if (!done && !overdue && monthsLeft > 0) perMonth = round2(left / monthsLeft);
  }
  return { saved, left, share, done, monthsLeft, perMonth, thisMonth, overdue };
}

export function newGoal(name: string, target: number, deadline?: string, todayStr = today()): Goal {
  return {
    id: `g${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    name: name.trim(),
    target: round2(target),
    ...(deadline ? { deadline } : {}),
    createdAt: todayStr,
    entries: [],
  };
}

/** Adds money to a goal (negative takes some out); the saved total never goes below zero. */
export function addToGoal(g: Goal, amount: number, date = today()): Goal {
  if (!Number.isFinite(amount) || amount === 0) return g;
  const saved = goalSaved(g);
  const v = round2(Math.max(amount, -saved));
  if (v === 0) return g;
  return { ...g, entries: [...g.entries, { date, amount: v }] };
}

export const loadGoals = () => getSetting<Goal[]>("goals", []);
export const saveGoals = (goals: Goal[]) => setSetting("goals", goals);
