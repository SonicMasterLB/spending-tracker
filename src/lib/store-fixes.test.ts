import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "../db";
import { exportBackup, restoreBackup } from "./backup";
import type { ExtractedStatement } from "./reconcile";
import { totalSpend } from "./reports";
import { evenShare, owedSummary, setOwed, settleOwed } from "./split";
import { deleteStatement, renameMerchant, saveReceipt, saveStatement, setCategory, updateTransaction } from "./store";

const statement: ExtractedStatement = {
  month: "2026-11",
  currency: "RSD",
  openingBalance: 10000,
  closingBalance: 6801,
  rows: [
    { date: "2026-11-03", bookingDate: "2026-11-04", description: "POS MAXI 0123 BEOGRAD", credit: null, debit: 2199, balance: 7801, merchant: "Maxi", categoryId: "groceries" },
    { date: "2026-11-05", bookingDate: "2026-11-05", description: "WOLT.COM", credit: null, debit: 1000, balance: 6801, merchant: "Wolt", categoryId: "delivery" },
  ],
};

const receipt = {
  merchant: "Maxi",
  date: "2026-11-03",
  total: 2199,
  paymentMethod: "unknown" as const,
  items: [{ name: "Deterdžent", quantity: 1, unitPrice: 2199, total: 2199, categoryId: "home" }],
};

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
});

describe("statement imports", () => {
  it("a repeated import records no second statement", async () => {
    const first = await saveStatement(statement, "nov.pdf");
    expect(first.statementId).not.toBeNull();
    const again = await saveStatement(statement, "nov.pdf");
    expect(again.statementId).toBeNull();
    expect(again.skipped).toBe(2);
    expect(await db.statements.count()).toBe(1);
  });

  it("a receipt marked 'not sure' merges with its bank row instead of counting twice", async () => {
    const r = await saveReceipt(receipt);
    expect(r.linkedToBank).toBe(false);
    expect((await db.transactions.get(r.transactionId))?.paymentMethod).toBe("unknown");
    const imp = await saveStatement(statement, "nov.pdf");
    expect(imp.linkedReceipts).toBe(1);
    expect(await db.transactions.count()).toBe(2);
    expect((await db.receipts.get(r.receiptId))?.paymentMethod).toBe("card");
  });

  it("removing an import keeps its receipts as their own transactions", async () => {
    const r = await saveReceipt({ ...receipt, paymentMethod: "card" });
    const imp = await saveStatement(statement, "nov.pdf");
    const removed = await deleteStatement(imp.statementId!);
    expect(removed).toBe(2);
    expect(await db.statements.count()).toBe(0);
    const left = await db.transactions.toArray();
    expect(left).toHaveLength(1);
    expect(left[0].source).toBe("receipt");
    expect(left[0].receiptId).toBe(r.receiptId);
    expect((await db.receipts.get(r.receiptId))?.transactionId).toBe(left[0].id);

    // Importing it again merges the receipt once more.
    const again = await saveStatement(statement, "nov.pdf");
    expect(again.added).toBe(2);
    expect(again.linkedReceipts).toBe(1);
    expect(await db.transactions.count()).toBe(2);
  });
});

describe("splits with friends", () => {
  const dinnerStatement: ExtractedStatement = {
    month: "2026-11",
    currency: "RSD",
    openingBalance: 10000,
    closingBalance: 6000,
    rows: [
      { date: "2026-11-07", bookingDate: "2026-11-09", description: "POS RESTORAN PRIMER", credit: null, debit: 3000, balance: 7000, merchant: "Restoran Primer", categoryId: "dining" },
      { date: "2026-11-10", bookingDate: "2026-11-10", description: "POS MAXI 0123 BEOGRAD", credit: null, debit: 1000, balance: 6000, merchant: "Maxi", categoryId: "groceries" },
    ],
  };

  const dinnerReceipt = {
    merchant: "Restoran Primer",
    date: "2026-11-07",
    total: 3000,
    paymentMethod: "card" as const,
    items: [{ name: "Večera", quantity: 1, unitPrice: 3000, total: 3000, categoryId: "dining" }],
  };

  /** The dinner's one transaction with its split, plus what the whole app counts as spent and still owed. */
  async function books(receiptId: number) {
    const txs = await db.transactions.toArray();
    const dinner = txs.filter((t) => t.receiptId === receiptId);
    expect(dinner).toHaveLength(1);
    const { source, amount, owedBack, owedBy, owedSettled } = dinner[0];
    return { source, amount, owedBack, owedBy, owedSettled, spent: totalSpend(txs), owed: owedSummary(txs).total };
  }

  it.each([
    { state: "outstanding", owedSettled: undefined, owed: 2000 },
    { state: "settled", owedSettled: "2026-11-08", owed: 0 },
  ])("keeps a split ($state) when its receipt is merged, put back and merged again", async ({ owedSettled, owed }) => {
    const r = await saveReceipt(dinnerReceipt);
    await setOwed(r.transactionId, evenShare(3000, 2), "Marko, Ana");
    if (owedSettled) await settleOwed([r.transactionId], true, owedSettled);
    const split = { amount: -3000, owedBack: 2000, owedBy: "Marko, Ana", owedSettled, owed };
    // Your share of the dinner is 1000. The statement adds 1000 of groceries.
    const asReceipt = { ...split, source: "receipt", spent: 1000 };
    const asBankRow = { ...split, source: "nlb", spent: 2000 };
    expect(await books(r.receiptId)).toEqual(asReceipt);

    const first = await saveStatement(dinnerStatement, "nov.pdf");
    expect(first.linkedReceipts).toBe(1);
    expect(await books(r.receiptId)).toEqual(asBankRow);

    // The same file again changes nothing.
    expect((await saveStatement(dinnerStatement, "nov.pdf")).skipped).toBe(2);
    expect(await books(r.receiptId)).toEqual(asBankRow);

    await deleteStatement(first.statementId!);
    expect(await books(r.receiptId)).toEqual(asReceipt);

    expect((await saveStatement(dinnerStatement, "nov.pdf")).linkedReceipts).toBe(1);
    expect(await books(r.receiptId)).toEqual(asBankRow);
  });

  it("keeps a split made on the bank row when a receipt is added and the statement is removed", async () => {
    const first = await saveStatement(dinnerStatement, "nov.pdf");
    const row = (await db.transactions.where("merchant").equals("Restoran Primer").first())!;
    await setOwed(row.id!, 1500, "Jovan");
    const r = await saveReceipt(dinnerReceipt);
    expect(r.linkedToBank).toBe(true);
    const split = { amount: -3000, owedBack: 1500, owedBy: "Jovan" };
    expect(await books(r.receiptId)).toEqual({ ...split, source: "nlb", spent: 2500, owed: 1500 });

    // Paid back while it's a bank row: that has to stick too.
    await settleOwed([row.id!], true, "2026-11-12");
    const settled = { ...split, owedSettled: "2026-11-12", owed: 0 };
    expect(await books(r.receiptId)).toEqual({ ...settled, source: "nlb", spent: 2500 });

    await deleteStatement(first.statementId!);
    expect(await books(r.receiptId)).toEqual({ ...settled, source: "receipt", spent: 1500 });

    await saveStatement(dinnerStatement, "nov.pdf");
    expect(await books(r.receiptId)).toEqual({ ...settled, source: "nlb", spent: 2500 });
  });

  it("keeps splits through a backup and restore", async () => {
    const r = await saveReceipt(dinnerReceipt);
    await setOwed(r.transactionId, 2000, "Marko, Ana");
    await settleOwed([r.transactionId], true, "2026-11-08");
    const before = await books(r.receiptId);
    const backup = await exportBackup();
    await db.transactions.clear();
    await restoreBackup(backup);
    expect(await books(r.receiptId)).toEqual(before);
  });
});

describe("editing", () => {
  it("can change one transaction's category without touching the merchant's others", async () => {
    await saveStatement(statement, "nov.pdf");
    await saveStatement(
      { ...statement, month: "2026-12", openingBalance: 6801, closingBalance: 5801, rows: [{ ...statement.rows[1], date: "2026-12-02", bookingDate: "2026-12-02", balance: 5801 }] },
      "dec.pdf",
    );
    const [a, b] = await db.transactions.where("merchant").equals("Wolt").sortBy("date");
    const moved = await setCategory(a.id!, "dining", false);
    expect(moved).toBe(0);
    expect((await db.transactions.get(b.id!))?.categoryId).toBe("delivery");
    expect(await db.rules.count()).toBe(0);
  });

  it("matches merchants case-insensitively when applying a category", async () => {
    await saveStatement(statement, "nov.pdf");
    const maxi = (await db.transactions.where("merchant").equals("Maxi").first())!;
    await db.transactions.add({ ...maxi, id: undefined, merchant: "MAXI", dedupeKey: "x1", date: "2026-11-20" });
    const moved = await setCategory(maxi.id!, "home");
    expect(moved).toBe(1);
  });

  it("renames a merchant everywhere and carries its remembered category", async () => {
    await saveStatement(statement, "nov.pdf");
    const wolt = (await db.transactions.where("merchant").equals("Wolt").first())!;
    await setCategory(wolt.id!, "dining");
    const n = await renameMerchant(wolt.id!, "Wolt Beograd", true);
    expect(n).toBe(1);
    expect((await db.rules.get("wolt beograd"))?.categoryId).toBe("dining");
  });

  it("corrects a scanned receipt's amount and date on both the transaction and the receipt", async () => {
    const r = await saveReceipt({ ...receipt, paymentMethod: "cash" });
    await updateTransaction(r.transactionId, { amount: -2099, date: "2026-11-04" });
    const t = await db.transactions.get(r.transactionId);
    expect(t?.amount).toBe(-2099);
    expect(t?.date).toBe("2026-11-04");
    const rc = await db.receipts.get(r.receiptId);
    expect(rc?.total).toBe(2099);
    expect(rc?.date).toBe("2026-11-04");
  });

  it("leaves bank rows alone", async () => {
    await saveStatement(statement, "nov.pdf");
    const maxi = (await db.transactions.where("merchant").equals("Maxi").first())!;
    await updateTransaction(maxi.id!, { amount: -5 });
    expect((await db.transactions.get(maxi.id!))?.amount).toBe(-2199);
  });
});
