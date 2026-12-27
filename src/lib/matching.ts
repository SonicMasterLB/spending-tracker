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

/** Refunds reach the account slower than payments leave it: often a week, sometimes two. */
export const REFUND_WINDOW_DAYS = 14;

export interface RefundCandidate extends MatchCandidate {
  merchant: string;
  description: string;
}

const CYRILLIC: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "g", д: "d", ђ: "dj", е: "e", ж: "z", з: "z", и: "i", ј: "j", к: "k", л: "l", љ: "lj", м: "m",
  н: "n", њ: "nj", о: "o", п: "p", р: "r", с: "s", т: "t", ћ: "c", у: "u", ф: "f", х: "h", ц: "c", ч: "c", џ: "dz", ш: "s",
};

/** Words that turn up next to any shop's name, so they don't say which shop it is. */
const COMMON_WORDS = new Set(
  "doo ad pr str szr sztr beograd novi sad nis srbija serbia rs rsd com www pos kartica refund refundacija povracaj povrat storno kupovina prodavnica trgovina shop store".split(" "),
);

/** The words of a shop's name, the same for "Макси", "MAXI 0123 BEOGRAD" and "Maxi d.o.o." */
function shopWords(text: string): string[] {
  const latin = text
    .toLowerCase()
    .replace(/[а-џ]/g, (c) => CYRILLIC[c] ?? c)
    .replace(/đ/g, "dj")
    .normalize("NFD")
    .replace(/[\u0300-\u036f'’]/g, "")
    // Serbian spells x as ks: Maxi is Макси.
    .replace(/x/g, "ks")
    // "H&M" is one word, not two letters.
    .replace(/\s*&\s*/g, "");
  return (latin.match(/[a-z0-9]+/g) ?? []).filter((w) => w.length > 1 && !/^\d+$/.test(w) && !COMMON_WORDS.has(w));
}

/** Whether a shop's name as you typed it and a bank row are the same shop, e.g. "Zara" and "POS ZARA DELTA CITY". */
export function sameShop(name: string, row: { merchant: string; description: string }): boolean {
  const mine = shopWords(name);
  const theirs = shopWords(row.merchant);
  const all = new Set([...theirs, ...shopWords(row.description)]);
  return mine.length > 0 && (mine.every((w) => all.has(w)) || (theirs.length > 0 && theirs.every((w) => mine.includes(w))));
}

/**
 * Finds which bank rows are the scanned card refunds. A pair needs the same
 * amount, the same shop and a bank date up to two weeks after the refund, and
 * neither side may fit anything else. The scans left over that a remaining
 * bank row might still be (same amount and dates) are returned as unsure, with
 * those rows.
 */
export function pairRefunds<S extends RefundCandidate, B extends RefundCandidate>(
  scans: S[],
  rows: B[],
): { pairs: Map<S, B>; unsure: Map<S, B[]> } {
  const close = (s: S, b: B) => {
    const gap = daysBetween(s.date, b.date);
    return Math.abs(s.amount - b.amount) <= 0.011 && gap >= 0 && gap <= REFUND_WINDOW_DAYS;
  };
  const fits = (s: S, b: B) => close(s, b) && sameShop(s.merchant, b);

  const pairs = new Map<S, B>();
  for (const s of scans) {
    const mine = rows.filter((b) => fits(s, b));
    if (mine.length === 1 && scans.filter((o) => fits(o, mine[0])).length === 1) pairs.set(s, mine[0]);
  }
  const taken = new Set(pairs.values());
  const unsure = new Map<S, B[]>();
  for (const s of scans) {
    if (pairs.has(s)) continue;
    const maybe = rows.filter((b) => !taken.has(b) && close(s, b));
    if (maybe.length) unsure.set(s, maybe);
  }
  return { pairs, unsure };
}
