import { db, merchantKey, type PaymentMethod, type Receipt, type ReceiptItem, type Transaction } from "../db";
import { today } from "./dates";
import { findMatch } from "./matching";
import { round2 } from "./money";
import {
  dedupeKey,
  reconcile,
  rowAmount,
  transactionRows,
  type ExtractedStatement,
  type Reconciliation,
} from "./reconcile";

export interface ImportResult {
  statementId: number;
  added: number;
  skipped: number;
  linkedReceipts: number;
  reconciliation: Reconciliation;
}

/** Your own category choices beat Claude's guesses. */
async function ruleMap(): Promise<Map<string, string>> {
  const rules = await db.rules.toArray();
  return new Map(rules.map((r) => [r.merchant, r.categoryId]));
}

export async function saveStatement(s: ExtractedStatement, fileName: string): Promise<ImportResult> {
  const reconciliation = reconcile(s);
  const rules = await ruleMap();
  const rows = transactionRows(s);

  return db.transaction("rw", db.transactions, db.statements, db.receipts, async () => {
    const statementId = (await db.statements.add({
      month: s.month,
      openingBalance: s.openingBalance,
      closingBalance: s.closingBalance,
      reconciled: reconciliation.ok,
      importedAt: new Date().toISOString(),
      fileName,
      transactionCount: rows.length,
    })) as number;

    const seen = new Map<string, number>();
    const candidates: Transaction[] = rows.map((r) => {
      const base = `${r.bookingDate}|${rowAmount(r)}|${r.description}`;
      const occurrence = (seen.get(base) ?? 0) + 1;
      seen.set(base, occurrence);
      return {
        date: r.date || r.bookingDate,
        amount: rowAmount(r),
        description: r.description,
        merchant: r.merchant || r.description.slice(0, 40),
        categoryId: rules.get(merchantKey(r.merchant)) ?? r.categoryId,
        source: "nlb",
        paymentMethod: "card",
        dedupeKey: dedupeKey(r, occurrence),
        statementId,
      };
    });

    const existing = new Set(
      (await db.transactions.where("dedupeKey").anyOf(candidates.map((c) => c.dedupeKey)).toArray()).map(
        (t) => t.dedupeKey,
      ),
    );
    const fresh = candidates.filter((c) => !existing.has(c.dedupeKey));

    // A card receipt scanned before the statement arrived is already a
    // transaction. Merge it into the bank row so the purchase counts once.
    const pendingReceiptTx = await db.transactions
      .where("source")
      .equals("receipt")
      .filter((t) => t.paymentMethod === "card")
      .toArray();
    let linkedReceipts = 0;
    for (const tx of fresh) {
      if (tx.amount >= 0) continue;
      const match = findMatch(pendingReceiptTx, tx.amount, tx.date);
      if (!match) continue;
      pendingReceiptTx.splice(pendingReceiptTx.indexOf(match), 1);
      tx.receiptId = match.receiptId;
      tx.categoryId = match.categoryId;
      tx.categoryLocked = match.categoryLocked;
      tx.note = match.note;
      await db.transactions.delete(match.id!);
      linkedReceipts++;
    }

    const ids = (await db.transactions.bulkAdd(fresh, { allKeys: true })) as number[];
    for (let i = 0; i < fresh.length; i++) {
      if (fresh[i].receiptId != null) await db.receipts.update(fresh[i].receiptId!, { transactionId: ids[i] });
    }

    await db.statements.update(statementId, { transactionCount: fresh.length });
    return { statementId, added: fresh.length, skipped: candidates.length - fresh.length, linkedReceipts, reconciliation };
  });
}

/** The category with the biggest share of the receipt's money. */
export function dominantCategory(items: ReceiptItem[]): string {
  const totals = new Map<string, number>();
  for (const it of items) totals.set(it.categoryId, (totals.get(it.categoryId) ?? 0) + it.total);
  let best = "other";
  let bestTotal = -Infinity;
  for (const [id, t] of totals) {
    if (t > bestTotal) {
      best = id;
      bestTotal = t;
    }
  }
  return best;
}

export interface ReceiptInput {
  merchant: string;
  date: string | null;
  total: number;
  paymentMethod: PaymentMethod;
  items: ReceiptItem[];
}

export interface ReceiptResult {
  receiptId: number;
  transactionId: number;
  /** True when the receipt was attached to a bank row that was already imported. */
  linkedToBank: boolean;
}

export async function saveReceipt(r: ReceiptInput, image?: Blob): Promise<ReceiptResult> {
  const rules = await ruleMap();
  const date = r.date || today();
  const total = round2(r.total);
  const categoryId = rules.get(merchantKey(r.merchant)) ?? dominantCategory(r.items);

  return db.transaction("rw", db.transactions, db.receipts, async () => {
    const receipt: Receipt = {
      date,
      merchant: r.merchant,
      total,
      paymentMethod: r.paymentMethod,
      items: r.items,
      image,
      createdAt: new Date().toISOString(),
    };
    const receiptId = (await db.receipts.add(receipt)) as number;

    if (r.paymentMethod !== "cash") {
      const bankRows = await db.transactions
        .where("source")
        .equals("nlb")
        .filter((t) => t.receiptId == null && t.amount < 0)
        .toArray();
      const match = findMatch(bankRows, -total, date);
      if (match) {
        await db.transactions.update(match.id!, {
          receiptId,
          categoryId: match.categoryLocked ? match.categoryId : categoryId,
        });
        await db.receipts.update(receiptId, { transactionId: match.id });
        return { receiptId, transactionId: match.id!, linkedToBank: true };
      }
    }

    const transactionId = (await db.transactions.add({
      date,
      amount: -total,
      description: `Receipt: ${r.merchant}`,
      merchant: r.merchant,
      categoryId,
      source: "receipt",
      paymentMethod: r.paymentMethod === "unknown" ? "cash" : r.paymentMethod,
      dedupeKey: `receipt|${receiptId}`,
      receiptId,
    })) as number;
    await db.receipts.update(receiptId, { transactionId });
    return { receiptId, transactionId, linkedToBank: false };
  });
}

/**
 * Changes a transaction's category, remembers the choice for that merchant,
 * and applies it to the merchant's other transactions you haven't set by hand.
 */
export async function setCategory(txId: number, categoryId: string): Promise<number> {
  return db.transaction("rw", db.transactions, db.rules, async () => {
    const tx = await db.transactions.get(txId);
    if (!tx) return 0;
    await db.transactions.update(txId, { categoryId, categoryLocked: true });
    const key = merchantKey(tx.merchant);
    await db.rules.put({ merchant: key, categoryId });
    const others = await db.transactions
      .where("merchant")
      .equals(tx.merchant)
      .filter((t) => t.id !== txId && !t.categoryLocked)
      .toArray();
    for (const o of others) await db.transactions.update(o.id!, { categoryId });
    return others.length;
  });
}

export async function addManual(input: {
  date: string;
  amount: number;
  merchant: string;
  categoryId: string;
  paymentMethod: PaymentMethod;
  note?: string;
}): Promise<number> {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  return (await db.transactions.add({
    date: input.date,
    amount: round2(input.amount),
    description: input.note ?? input.merchant,
    merchant: input.merchant,
    categoryId: input.categoryId,
    source: "manual",
    paymentMethod: input.paymentMethod,
    dedupeKey: `manual|${stamp}`,
    note: input.note,
    categoryLocked: true,
  })) as number;
}

export async function deleteTransaction(id: number): Promise<void> {
  await db.transaction("rw", db.transactions, db.receipts, async () => {
    const tx = await db.transactions.get(id);
    if (!tx) return;
    // A receipt-only transaction goes with its receipt; a bank row just loses the link.
    if (tx.receiptId != null && tx.source !== "nlb") await db.receipts.delete(tx.receiptId);
    else if (tx.receiptId != null) await db.receipts.update(tx.receiptId, { transactionId: undefined });
    await db.transactions.delete(id);
  });
}
