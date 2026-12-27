import { db, merchantKey, type PaymentMethod, type Receipt, type ReceiptItem, type Transaction } from "../db";
import { today } from "./dates";
import { keepChanges, putBackChanges } from "./kept";
import { findMatch } from "./matching";
import { round2 } from "./money";
import { matchRefunds, refuseSavedTwice } from "./refunds";
import {
  dedupeKey,
  reconcile,
  rowAmount,
  transactionRows,
  type ExtractedStatement,
  type Reconciliation,
} from "./reconcile";

export interface ImportResult {
  /** Null when every row was already imported, so no new statement was recorded. */
  statementId: number | null;
  added: number;
  skipped: number;
  linkedReceipts: number;
  /** Scanned refunds that might be one of the new rows, but not surely enough to merge them. */
  unsureRefunds: number;
  /** Rows that got back the split, note or category they had before their statement was removed. */
  restored: number;
  reconciliation: Reconciliation;
}

/** Your own category choices beat Claude's guesses. */
async function ruleMap(): Promise<Map<string, string>> {
  const rules = await db.rules.toArray();
  return new Map(rules.map((r) => [r.merchant, r.categoryId]));
}

/** A scanned card receipt waiting for its bank row. "Not sure" receipts may be card payments too. */
function awaitsBankRow(t: Transaction): boolean {
  return t.source === "receipt" && t.paymentMethod !== "cash" && t.amount < 0;
}

/**
 * What you decided about a purchase yourself. When one transaction takes
 * another's place (a receipt merged into its bank row, or put back when the
 * statement is removed), all of this has to move along, splits included.
 */
function yourChoices(t: Transaction) {
  const { categoryId, categoryLocked, note, owedBack, owedBy, owedSettled } = t;
  return { categoryId, categoryLocked, note, owedBack, owedBy, owedSettled };
}

export async function saveStatement(s: ExtractedStatement, fileName: string): Promise<ImportResult> {
  const reconciliation = reconcile(s);
  const rules = await ruleMap();
  const rows = transactionRows(s);

  return db.transaction("rw", db.transactions, db.statements, db.receipts, db.settings, async () => {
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
      };
    });

    const existing = new Set(
      (await db.transactions.where("dedupeKey").anyOf(candidates.map((c) => c.dedupeKey)).toArray()).map(
        (t) => t.dedupeKey,
      ),
    );
    const fresh = candidates.filter((c) => !existing.has(c.dedupeKey));
    const skipped = candidates.length - fresh.length;

    // The same statement imported again: nothing to record.
    if (!fresh.length) return { statementId: null, added: 0, skipped, linkedReceipts: 0, unsureRefunds: 0, restored: 0, reconciliation };

    const statementId = (await db.statements.add({
      month: s.month,
      openingBalance: s.openingBalance,
      closingBalance: s.closingBalance,
      reconciled: reconciliation.ok,
      importedAt: new Date().toISOString(),
      fileName,
      transactionCount: fresh.length,
    })) as number;
    for (const tx of fresh) tx.statementId = statementId;

    // A card receipt scanned before the statement arrived is already a
    // transaction. Merge it into the bank row so the purchase counts once.
    const pendingReceiptTx = await db.transactions.where("source").equals("receipt").filter(awaitsBankRow).toArray();
    let linkedReceipts = 0;
    for (const tx of fresh) {
      if (tx.amount >= 0) continue;
      const match = findMatch(pendingReceiptTx, tx.amount, tx.date);
      if (!match) continue;
      pendingReceiptTx.splice(pendingReceiptTx.indexOf(match), 1);
      Object.assign(tx, yourChoices(match), { receiptId: match.receiptId });
      await db.transactions.delete(match.id!);
      linkedReceipts++;
    }

    // If this statement was imported before and removed, your changes to its
    // rows come back. After the merge, so a receipt's own split or note wins.
    const restored = await putBackChanges(fresh);

    const ids = (await db.transactions.bulkAdd(fresh, { allKeys: true })) as number[];
    for (let i = 0; i < fresh.length; i++) {
      if (fresh[i].receiptId != null) {
        await db.receipts.update(fresh[i].receiptId!, { transactionId: ids[i], paymentMethod: "card" });
      }
    }

    const refunds = await matchRefunds();
    linkedReceipts += refunds.linked.size;
    const unsureRefunds = [...refunds.unsure.values()].filter((maybe) => maybe.some((id) => ids.includes(id))).length;

    return { statementId, added: fresh.length, skipped, linkedReceipts, unsureRefunds, restored, reconciliation };
  });
}

/**
 * Undoes a statement import: its bank rows go, and any receipt that was matched
 * to one of them becomes its own transaction again, so nothing is lost and
 * nothing counts twice if the statement is imported again. Splits, notes and
 * hand-picked categories on the other rows are remembered for that import.
 */
export async function deleteStatement(statementId: number): Promise<number> {
  return db.transaction("rw", db.transactions, db.receipts, db.statements, db.settings, async () => {
    const txs = await db.transactions.where("statementId").equals(statementId).toArray();
    await db.transactions.bulkDelete(txs.map((t) => t.id!));
    const withoutReceipt: Transaction[] = [];
    for (const t of txs) {
      const r = t.receiptId != null ? await db.receipts.get(t.receiptId) : undefined;
      if (!r) {
        withoutReceipt.push(t);
        continue;
      }
      const id = (await db.transactions.add({
        ...yourChoices(t),
        date: r.date,
        amount: r.refund ? r.total : -r.total,
        description: `${r.refund ? "Refund" : "Receipt"}: ${r.merchant}`,
        merchant: r.merchant,
        source: "receipt",
        paymentMethod: r.paymentMethod,
        dedupeKey: `receipt|${r.id}`,
        receiptId: r.id,
      })) as number;
      await db.receipts.update(r.id!, { transactionId: id });
    }
    await keepChanges(withoutReceipt);
    await db.statements.delete(statementId);
    return txs.length;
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
  /** Category picked on the form; without it, the merchant's rule or the items decide. */
  categoryId?: string;
  /** Fiscal receipt number from the QR code. */
  fiscalNumber?: string;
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
  const categoryId = r.categoryId ?? rules.get(merchantKey(r.merchant)) ?? dominantCategory(r.items);

  return db.transaction("rw", db.transactions, db.receipts, async () => {
    if (r.fiscalNumber) await refuseSavedTwice(r.fiscalNumber);
    const receipt: Receipt = {
      date,
      merchant: r.merchant,
      total,
      paymentMethod: r.paymentMethod,
      items: r.items,
      image,
      createdAt: new Date().toISOString(),
      ...(r.fiscalNumber ? { fiscalNumber: r.fiscalNumber } : {}),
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
        await db.receipts.update(receiptId, { transactionId: match.id, paymentMethod: "card" });
        return { receiptId, transactionId: match.id!, linkedToBank: true };
      }
    }

    // "Not sure" stays as it is: it counts as spending now, and if a bank row
    // with the same amount turns up later, the two are merged.
    const transactionId = (await db.transactions.add({
      date,
      amount: -total,
      description: `Receipt: ${r.merchant}`,
      merchant: r.merchant,
      categoryId,
      source: "receipt",
      paymentMethod: r.paymentMethod,
      dedupeKey: `receipt|${receiptId}`,
      receiptId,
    })) as number;
    await db.receipts.update(receiptId, { transactionId });
    return { receiptId, transactionId, linkedToBank: false };
  });
}

/** The category remembered for a merchant, if you've set one before. */
export async function categoryForMerchant(merchant: string): Promise<string | undefined> {
  return (await db.rules.get(merchantKey(merchant)))?.categoryId;
}

/** Other transactions from the same merchant, matched the way rules are (case and spaces ignored). */
async function sameMerchant(tx: Transaction): Promise<Transaction[]> {
  const key = merchantKey(tx.merchant);
  return db.transactions.filter((t) => t.id !== tx.id && merchantKey(t.merchant) === key).toArray();
}

/**
 * Changes a transaction's category. With applyToMerchant (the default) the
 * choice is remembered for that merchant and applied to its other
 * transactions you haven't set by hand; without it, only this one changes.
 * Returns how many other transactions moved.
 */
export async function setCategory(txId: number, categoryId: string, applyToMerchant = true): Promise<number> {
  return db.transaction("rw", db.transactions, db.rules, async () => {
    const tx = await db.transactions.get(txId);
    if (!tx) return 0;
    await db.transactions.update(txId, { categoryId, categoryLocked: true });
    if (!applyToMerchant) return 0;
    await db.rules.put({ merchant: merchantKey(tx.merchant), categoryId });
    const others = (await sameMerchant(tx)).filter((t) => !t.categoryLocked);
    for (const o of others) await db.transactions.update(o.id!, { categoryId });
    return others.length;
  });
}

/**
 * Renames a merchant, e.g. "MAXI 0123 BEOGRAD" to "Maxi", so reports group it
 * properly. With everywhere, every transaction with the old name changes and a
 * remembered category moves to the new name. Returns how many changed.
 */
export async function renameMerchant(txId: number, name: string, everywhere: boolean): Promise<number> {
  const newName = name.trim();
  if (!newName) return 0;
  return db.transaction("rw", db.transactions, db.rules, db.receipts, async () => {
    const tx = await db.transactions.get(txId);
    if (!tx || tx.merchant === newName) return 0;
    const targets = everywhere ? [tx, ...(await sameMerchant(tx))] : [tx];
    for (const t of targets) {
      await db.transactions.update(t.id!, { merchant: newName });
      if (t.receiptId != null && t.source === "receipt") await db.receipts.update(t.receiptId, { merchant: newName });
    }
    if (everywhere) {
      const oldRule = await db.rules.get(merchantKey(tx.merchant));
      const newKey = merchantKey(newName);
      if (oldRule && !(await db.rules.get(newKey))) await db.rules.put({ merchant: newKey, categoryId: oldRule.categoryId });
    }
    return targets.length;
  });
}

/**
 * Corrects a transaction you entered or scanned. Bank rows can't be changed
 * this way: their amounts and dates are checked against the statement.
 */
export async function updateTransaction(txId: number, patch: { date?: string; amount?: number }): Promise<void> {
  await db.transaction("rw", db.transactions, db.receipts, async () => {
    const tx = await db.transactions.get(txId);
    if (!tx || tx.source === "nlb") return;
    const date = patch.date || undefined;
    const amount = patch.amount != null && Number.isFinite(patch.amount) && patch.amount !== 0 ? round2(patch.amount) : undefined;
    await db.transactions.update(txId, { ...(date ? { date } : {}), ...(amount != null ? { amount } : {}) });
    if (tx.source === "receipt" && tx.receiptId != null) {
      await db.receipts.update(tx.receiptId, {
        ...(date ? { date } : {}),
        ...(amount != null ? { total: Math.abs(amount) } : {}),
      });
    }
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

/** Merchant -> category choices the app remembers, for Settings. */
export async function forgetRule(merchant: string): Promise<void> {
  await db.rules.delete(merchant);
}
