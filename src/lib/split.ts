import { db, type Transaction } from "../db";
import { today } from "./dates";
import { round2 } from "./money";
import { owedPart } from "./reports";

/** What the others owe when a bill is split evenly between you and `people` others. */
export function evenShare(total: number, people: number): number {
  if (!Number.isFinite(total) || total <= 0 || !Number.isInteger(people) || people < 1) return 0;
  return round2((total * people) / (people + 1));
}

export interface OwedPerson {
  /** Name as typed, from the newest payment. */
  name: string;
  total: number;
  txs: Transaction[];
}

export interface OwedSummary {
  total: number;
  people: OwedPerson[];
}

/** Money people still owe you, grouped by who (names match regardless of case and spaces), largest first. */
export function owedSummary(txs: Transaction[]): OwedSummary {
  const m = new Map<string, OwedPerson>();
  for (const t of [...txs].sort((a, b) => b.date.localeCompare(a.date))) {
    const v = owedPart(t);
    if (v <= 0 || t.owedSettled) continue;
    const name = (t.owedBy ?? "").trim() || "Someone";
    const key = name.toLowerCase().replace(/\s+/g, " ");
    const p = m.get(key) ?? { name, total: 0, txs: [] };
    p.total = round2(p.total + v);
    p.txs.push(t);
    m.set(key, p);
  }
  const people = [...m.values()].sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
  return { total: round2(people.reduce((s, p) => s + p.total, 0)), people };
}

/**
 * Marks part of a payment as owed back by others, or clears it with amount 0.
 * Only money out can be split, and never for more than was paid.
 */
export async function setOwed(txId: number, amount: number, who: string): Promise<void> {
  const tx = await db.transactions.get(txId);
  if (!tx || tx.amount >= 0) return;
  const v = Number.isFinite(amount) ? round2(Math.min(Math.max(amount, 0), -tx.amount)) : 0;
  if (v <= 0) {
    await db.transactions.update(txId, { owedBack: undefined, owedBy: undefined, owedSettled: undefined });
    return;
  }
  await db.transactions.update(txId, { owedBack: v, owedBy: who.trim() || undefined });
}

/** Records that the money was paid back (or, with paid false, that it's still owed). */
export async function settleOwed(txIds: number[], paid = true, on = today()): Promise<void> {
  await db.transaction("rw", db.transactions, async () => {
    for (const id of txIds) await db.transactions.update(id, { owedSettled: paid ? on : undefined });
  });
}
