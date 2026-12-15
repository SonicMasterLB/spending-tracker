import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "../db";
import type { ExtractedStatement } from "./reconcile";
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
