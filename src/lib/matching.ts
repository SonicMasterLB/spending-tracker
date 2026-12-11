import { daysBetween } from "./dates";

export interface MatchCandidate {
  id?: number;
  date: string;
  amount: number;
}

/** Card payments usually post to the account within a few days of the purchase. */
export const MATCH_WINDOW_DAYS = 4;

/**
 * Finds the transaction that is the same purchase as a receipt (or the same
 * card receipt as a bank row): equal amount, dates within a few days, closest
 * date wins. Used so a card purchase with a scanned receipt is counted once.
 */
export function findMatch<T extends MatchCandidate>(
  candidates: T[],
  amount: number,
  date: string,
): T | undefined {
  let best: T | undefined;
  let bestGap = Infinity;
  for (const c of candidates) {
    if (Math.abs(c.amount - amount) > 0.011) continue;
    const gap = Math.abs(daysBetween(date, c.date));
    if (gap > MATCH_WINDOW_DAYS) continue;
    if (gap < bestGap) {
      best = c;
      bestGap = gap;
    }
  }
  return best;
}
