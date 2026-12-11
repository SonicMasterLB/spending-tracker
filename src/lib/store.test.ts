import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "../db";
import type { ExtractedStatement } from "./reconcile";
import { saveReceipt, saveStatement, setCategory } from "./store";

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

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
});

describe("saveStatement", () => {
  it("imports once and skips the same rows on a second import", async () => {
    const first = await saveStatement(statement, "nov.pdf");
    expect(first.added).toBe(2);
    expect(first.reconciliation.ok).toBe(true);
    const second = await saveStatement(statement, "nov.pdf");
    expect(second.added).toBe(0);
    expect(second.skipped).toBe(2);
    expect(await db.transactions.count()).toBe(2);
  });
});

describe("receipts and bank rows count once", () => {
  const receipt = {
    merchant: "Maxi",
    date: "2026-11-03",
    total: 2199,
    paymentMethod: "card" as const,
    items: [
      { name: "Mleko 1L", quantity: 2, unitPrice: 149.5, total: 299, categoryId: "groceries" },
      { name: "Deterdžent", quantity: 1, unitPrice: 1900, total: 1900, categoryId: "home" },
    ],
  };

  it("links a receipt to a bank row already imported", async () => {
    await saveStatement(statement, "nov.pdf");
    const r = await saveReceipt(receipt);
    expect(r.linkedToBank).toBe(true);
    expect(await db.transactions.count()).toBe(2);
    const tx = await db.transactions.get(r.transactionId);
    expect(tx?.receiptId).toBe(r.receiptId);
    expect(tx?.categoryId).toBe("home"); // biggest share of the receipt
  });

  it("merges a receipt scanned before the statement arrived", async () => {
    const r = await saveReceipt(receipt);
    expect(r.linkedToBank).toBe(false);
    expect(await db.transactions.count()).toBe(1);
    const imp = await saveStatement(statement, "nov.pdf");
    expect(imp.linkedReceipts).toBe(1);
    const all = await db.transactions.toArray();
    expect(all).toHaveLength(2);
    const maxi = all.find((t) => t.merchant === "Maxi")!;
    expect(maxi.source).toBe("nlb");
    expect(maxi.receiptId).toBe(r.receiptId);
    expect((await db.receipts.get(r.receiptId))?.transactionId).toBe(maxi.id);
  });

  it("keeps cash receipts separate", async () => {
    await saveStatement(statement, "nov.pdf");
    const r = await saveReceipt({ ...receipt, paymentMethod: "cash" });
    expect(r.linkedToBank).toBe(false);
    expect(await db.transactions.count()).toBe(3);
  });
});

describe("setCategory", () => {
  it("remembers the choice for the merchant on later imports", async () => {
    await saveStatement(statement, "nov.pdf");
    const wolt = (await db.transactions.where("merchant").equals("Wolt").first())!;
    await setCategory(wolt.id!, "dining");
    const dec: ExtractedStatement = {
      ...statement,
      month: "2026-12",
      openingBalance: 6801,
      closingBalance: 5801,
      rows: [{ ...statement.rows[1], date: "2026-12-02", bookingDate: "2026-12-02", balance: 5801 }],
    };
    await saveStatement(dec, "dec.pdf");
    const wolts = await db.transactions.where("merchant").equals("Wolt").toArray();
    expect(wolts.map((t) => t.categoryId)).toEqual(["dining", "dining"]);
  });
});
