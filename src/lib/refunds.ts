import { db, type PaymentMethod, type Receipt, type ReceiptItem, type Transaction } from "../db";
import { isSpend } from "./categories";
import { shortDate, today } from "./dates";
import { pairRefunds } from "./matching";
import { round2 } from "./money";

/** Before refunds were stored as receipts, they were manual entries with the receipt number only in this text. */
function oldRefundNumber(t: Transaction): string | undefined {
  return t.source === "manual" && t.amount > 0 ? /^Refund, fiscal receipt (\S+)$/.exec(t.description)?.[1] : undefined;
}

/** What was already saved from the same fiscal QR code, if anything. */
export async function findFiscalReceipt(fiscalNumber: string): Promise<Pick<Receipt, "merchant" | "date"> | undefined> {
  return (
    (await db.receipts.filter((r) => r.fiscalNumber === fiscalNumber).first()) ??
    (await db.transactions.where("source").equals("manual").filter((t) => oldRefundNumber(t) === fiscalNumber).first())
  );
}

/**
 * Stops a fiscal receipt from being saved twice. Call it in the transaction
 * that saves the receipt: those run one after another, so of two scans saved at
 * the same moment, the second one finds the first.
 */
export async function refuseSavedTwice(fiscalNumber: string): Promise<void> {
  const saved = await findFiscalReceipt(fiscalNumber);
  if (saved) throw new Error(`You already saved this receipt (${saved.merchant}, ${shortDate(saved.date)}).`);
}

export interface RefundInput {
  merchant: string;
  date: string;
  /** The amount that came back, as a positive number. */
  total: number;
  paymentMethod: PaymentMethod;
  categoryId: string;
  /** True when you picked the category yourself, so it beats the bank row's. */
  categoryPicked?: boolean;
  /** Fiscal receipt number from the QR code. */
  fiscalNumber: string;
  /** What was returned, when the receipt itself was read. */
  items?: ReceiptItem[];
}

export interface RefundResult {
  /** True when the refund was attached to a bank row that was already imported. */
  linkedToBank: boolean;
  /** True when a bank row might be this refund, but not surely enough to merge them. */
  unsure: boolean;
}

/** Saves a refund from a fiscal receipt whose QR code was read. */
export async function saveRefund(r: RefundInput, image?: Blob): Promise<RefundResult> {
  const date = r.date || today();
  const total = round2(r.total);
  return db.transaction("rw", db.transactions, db.receipts, async () => {
    await refuseSavedTwice(r.fiscalNumber);
    const receiptId = (await db.receipts.add({
      date,
      merchant: r.merchant,
      total,
      paymentMethod: r.paymentMethod,
      items: r.items ?? [],
      image,
      createdAt: new Date().toISOString(),
      fiscalNumber: r.fiscalNumber,
      refund: true,
    })) as number;
    const id = (await db.transactions.add({
      date,
      amount: total,
      description: `Refund: ${r.merchant}`,
      merchant: r.merchant,
      categoryId: r.categoryId,
      ...(r.categoryPicked ? { categoryLocked: true } : {}),
      source: "receipt",
      paymentMethod: r.paymentMethod,
      dedupeKey: `receipt|${receiptId}`,
      receiptId,
    })) as number;
    await db.receipts.update(receiptId, { transactionId: id });

    const { linked, unsure } = await matchRefunds();
    return { linkedToBank: linked.has(id), unsure: unsure.has(id) };
  });
}

/** A scanned card refund that no bank row has taken over yet. "Not sure" refunds may be on the card too. */
function awaitsBankRow(t: Transaction): boolean {
  return t.amount > 0 && t.paymentMethod !== "cash" && (t.source === "receipt" || oldRefundNumber(t) != null);
}

export interface RefundMatches {
  /** Transaction ids of the scans that were merged into a bank row. */
  linked: Set<number>;
  /** Scans left on their own, with the ids of the bank rows they might be. */
  unsure: Map<number, number[]>;
}

/**
 * Merges scanned card refunds into their bank rows, so each counts once. It
 * runs after a refund is scanned and after a statement is imported, so the
 * order doesn't matter. Call it in a transaction that can change transactions
 * and receipts.
 */
export async function matchRefunds(): Promise<RefundMatches> {
  const scans = await db.transactions.where("source").anyOf("receipt", "manual").filter(awaitsBankRow).toArray();
  const rows = await db.transactions
    .where("source")
    .equals("nlb")
    .filter((t) => t.amount > 0 && t.receiptId == null)
    .toArray();

  // A refund whose statement was removed goes back to the very same row, even
  // if another refund has turned up since that looks just like it.
  const known = new Map<Transaction, Transaction>();
  const byKey = new Map(rows.map((t) => [t.dedupeKey, t]));
  for (const s of scans) {
    const bankKey = s.receiptId != null ? (await db.receipts.get(s.receiptId))?.bankKey : undefined;
    const row = bankKey ? byKey.get(bankKey) : undefined;
    if (!row || row.amount !== s.amount) continue;
    known.set(s, row);
    byKey.delete(row.dedupeKey);
  }

  const { pairs, unsure } = pairRefunds(
    scans.filter((s) => !known.has(s)),
    [...byKey.values()],
  );
  const links = [...known, ...pairs];
  for (const [scan, row] of links) await link(scan, row);
  return {
    linked: new Set(links.map(([s]) => s.id!)),
    unsure: new Map([...unsure].map(([s, maybe]) => [s.id!, maybe.map((t) => t.id!)])),
  };
}

/** The bank row takes the scan's place, with the category and notes from both. */
async function link(scan: Transaction, row: Transaction): Promise<void> {
  const fiscalNumber = oldRefundNumber(scan);
  const receiptId =
    scan.receiptId ??
    ((await db.receipts.add({
      date: scan.date,
      merchant: scan.merchant,
      total: scan.amount,
      paymentMethod: "card",
      items: [],
      createdAt: new Date().toISOString(),
      fiscalNumber,
      refund: true,
    })) as number);

  // A category you picked wins, the bank row's first, and then what was
  // returned, as it does for purchases. Otherwise the bank row keeps its own,
  // unless that one would leave the refund out of your spending.
  const hasItems = !!(await db.receipts.get(receiptId))?.items.length;
  const keepsCategory = row.categoryLocked || (!scan.categoryLocked && !hasItems && isSpend(row.categoryId));
  // The number is on the receipt now, so an old entry's text isn't needed.
  const scanNote = fiscalNumber && scan.note === scan.description ? undefined : scan.note;
  const notes = [...new Set([row.note, scanNote].filter((n) => n))];

  await db.transactions.update(row.id!, {
    receiptId,
    ...(keepsCategory ? {} : { categoryId: scan.categoryId, categoryLocked: scan.categoryLocked }),
    ...(notes.length ? { note: notes.join(" · ") } : {}),
  });
  await db.receipts.update(receiptId, { transactionId: row.id, paymentMethod: "card", bankKey: row.dedupeKey });
  await db.transactions.delete(scan.id!);
}
