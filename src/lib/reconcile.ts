import { round2 } from "./money";

export interface StatementRow {
  /** When the money was actually spent (card purchase date if shown). */
  date: string;
  bookingDate: string;
  description: string;
  credit: number | null;
  debit: number | null;
  balance: number | null;
  merchant: string;
  categoryId: string;
}

export interface ExtractedStatement {
  month: string;
  currency: string;
  openingBalance: number;
  closingBalance: number | null;
  rows: StatementRow[];
}

export interface Reconciliation {
  ok: boolean;
  totalCredits: number;
  totalDebits: number;
  computedClosing: number;
  /** computedClosing - closingBalance; 0 when it adds up. */
  difference: number | null;
  /** Rows whose running balance doesn't follow from the row before. */
  badRows: number[];
}

const EPS = 0.011;

/**
 * Checks Claude's reading of a statement against the bank's own numbers:
 * opening + credits - debits must equal the closing balance, and each row's
 * running balance ("Saldo") must follow from the previous one. If Claude
 * misreads or skips a row, one of these breaks.
 */
export function reconcile(s: ExtractedStatement): Reconciliation {
  let prev = s.openingBalance;
  let credits = 0;
  let debits = 0;
  const badRows: number[] = [];

  s.rows.forEach((r, i) => {
    const c = r.credit ?? 0;
    const d = r.debit ?? 0;
    credits += c;
    debits += d;
    const expected = round2(prev + c - d);
    if (r.balance != null) {
      if (Math.abs(expected - r.balance) > EPS) badRows.push(i);
      prev = r.balance; // resync so one bad row isn't reported for every row after it
    } else {
      prev = expected;
    }
  });

  const computedClosing = round2(s.openingBalance + credits - debits);
  const difference = s.closingBalance == null ? null : round2(computedClosing - s.closingBalance);
  const closingOk = difference == null || Math.abs(difference) <= EPS;

  return {
    ok: closingOk && badRows.length === 0,
    totalCredits: round2(credits),
    totalDebits: round2(debits),
    computedClosing,
    difference,
    badRows,
  };
}

/** Rows with neither a credit nor a debit (carry-overs, totals) aren't transactions. */
export function transactionRows(s: ExtractedStatement): StatementRow[] {
  return s.rows.filter((r) => (r.credit ?? 0) !== 0 || (r.debit ?? 0) !== 0);
}

export function rowAmount(r: StatementRow): number {
  return round2((r.credit ?? 0) - (r.debit ?? 0));
}

export function normalizeDescription(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}

/**
 * Stable key for a bank row. The running balance makes two identical purchases
 * on the same day distinct; without one, the row's position breaks the tie.
 */
export function dedupeKey(r: StatementRow, occurrence: number): string {
  const tail = r.balance != null ? `b${r.balance.toFixed(2)}` : `n${occurrence}`;
  return `nlb|${r.bookingDate}|${rowAmount(r).toFixed(2)}|${normalizeDescription(r.description)}|${tail}`;
}
