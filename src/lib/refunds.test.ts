import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "../db";
import { exportBackup, restoreBackup } from "./backup";
import { buildSummary } from "./insights";
import type { ExtractedStatement, StatementRow } from "./reconcile";
import { sameShop } from "./matching";
import { findFiscalReceipt, saveRefund, type RefundInput } from "./refunds";
import { totalSpend } from "./reports";
import { owedSummary, setOwed } from "./split";
import { addManual, deleteStatement, deleteTransaction, saveReceipt, saveStatement, setCategory } from "./store";

// All made up: a 3000 RSD purchase at Zara, and 500 RSD of it refunded a few
// days later. Counted right, that's 2500 spent, whichever order things arrive in.

const FISCAL = "AB12CD34-EF56GH78-1";

const refund: RefundInput = {
  merchant: "Zara",
  date: "2026-11-10",
  total: 500,
  paymentMethod: "card",
  categoryId: "shopping",
  fiscalNumber: FISCAL,
};

type Row = Pick<StatementRow, "date" | "description" | "merchant" | "categoryId"> & { amount: number };

const purchaseRow: Row = { date: "2026-11-02", amount: -3000, description: "POS ZARA DELTA CITY BEOGRAD", merchant: "Zara", categoryId: "shopping" };
const refundRow: Row = { date: "2026-11-12", amount: 500, description: "POVRACAJ ZARA DELTA CITY BEOGRAD", merchant: "Zara", categoryId: "shopping" };

/** A statement that adds up, from signed amounts. */
function statement(rows: Row[]): ExtractedStatement {
  let balance = 10000;
  const out = rows.map(({ amount, ...r }) => {
    balance += amount;
    return { ...r, bookingDate: r.date, credit: amount > 0 ? amount : null, debit: amount < 0 ? -amount : null, balance };
  });
  return { month: "2026-11", currency: "RSD", openingBalance: 10000, closingBalance: balance, rows: out };
}

const november = statement([purchaseRow, refundRow]);

const importNovember = () => saveStatement(november, "nov.pdf");

async function books() {
  const txs = await db.transactions.toArray();
  return { rows: txs.length, spent: totalSpend(txs) };
}

const moneyBack = () => db.transactions.filter((t) => t.amount > 0).toArray();

/** The two ways a scan and its statement can arrive. */
async function arrive(order: "scan first" | "statement first", scans: RefundInput[], s: ExtractedStatement) {
  let imported = order === "statement first" ? await saveStatement(s, "nov.pdf") : undefined;
  let scanned;
  for (const r of scans) scanned = await saveRefund(r);
  imported ??= await saveStatement(s, "nov.pdf");
  // What the screen for the last step says.
  return order === "scan first"
    ? { linked: imported.linkedReceipts, unsure: imported.unsureRefunds }
    : { linked: Number(scanned!.linkedToBank), unsure: Number(scanned!.unsure) };
}

const ORDERS = [{ order: "scan first" }, { order: "statement first" }] as const;

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
});

describe("scanning the same refund twice", () => {
  it("saves it once", async () => {
    expect(await findFiscalReceipt(FISCAL)).toBeUndefined();
    await saveRefund(refund);
    expect(await findFiscalReceipt(FISCAL)).toMatchObject({ merchant: "Zara", date: "2026-11-10" });
    await expect(saveRefund(refund)).rejects.toThrow("You already saved this receipt (Zara, 10 Nov).");
    expect(await books()).toEqual({ rows: 1, spent: -500 });
  });

  it("saves it once when several scans are saved at the same moment", async () => {
    const results = await Promise.allSettled([saveRefund(refund), saveRefund(refund), saveRefund(refund)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await books()).toEqual({ rows: 1, spent: -500 });
  });

  it("saves it once after it was matched to its bank row", async () => {
    await saveRefund(refund);
    await importNovember();
    await saveRefund(refund).catch(() => {});
    expect(await books()).toEqual({ rows: 2, spent: 2500 });
  });

  it("knows the refunds saved before they were stored as receipts", async () => {
    await addManual({ date: refund.date, amount: 500, merchant: "Zara", categoryId: "shopping", paymentMethod: "card", note: `Refund, fiscal receipt ${FISCAL}` });
    await saveRefund(refund).catch(() => {});
    expect(await books()).toEqual({ rows: 1, spent: -500 });
  });

  it("still saves two different refunds from the same shop", async () => {
    await saveRefund(refund);
    await saveRefund({ ...refund, fiscalNumber: "AB12CD34-EF56GH78-2" });
    expect(await books()).toEqual({ rows: 2, spent: -1000 });
  });

  it("does the same for purchases", async () => {
    const purchase = { merchant: "Zara", date: "2026-11-02", total: 3000, paymentMethod: "cash" as const, items: [], categoryId: "shopping", fiscalNumber: "AB12CD34-EF56GH78-9" };
    await Promise.allSettled([saveReceipt(purchase), saveReceipt(purchase)]);
    expect(await books()).toEqual({ rows: 1, spent: 3000 });
    expect(await db.receipts.count()).toBe(1);
  });
});

describe("a card refund and its bank row", () => {
  it.each(ORDERS)("count once ($order)", async ({ order }) => {
    expect(await arrive(order, [refund], november)).toEqual({ linked: 1, unsure: 0 });
    expect(await books()).toEqual({ rows: 2, spent: 2500 });
    const [row] = await moneyBack();
    expect(row).toMatchObject({ source: "nlb", amount: 500, date: "2026-11-12", categoryId: "shopping" });
    const receipts = await db.receipts.toArray();
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toMatchObject({ id: row.receiptId, transactionId: row.id, fiscalNumber: FISCAL, total: 500 });
  });

  it.each(ORDERS)("count once when the payment is 'not sure' ($order)", async ({ order }) => {
    await arrive(order, [{ ...refund, paymentMethod: "unknown" }], november);
    expect(await books()).toEqual({ rows: 2, spent: 2500 });
  });

  it.each(ORDERS)("count as a refund even if the bank row was read as income ($order)", async ({ order }) => {
    await arrive(order, [refund], statement([purchaseRow, { ...refundRow, categoryId: "income" }]));
    expect(await books()).toEqual({ rows: 2, spent: 2500 });
  });

  it("count once when the refund was saved before refunds were stored as receipts", async () => {
    await addManual({ date: refund.date, amount: 500, merchant: "Zara", categoryId: "shopping", paymentMethod: "card", note: `Refund, fiscal receipt ${FISCAL}` });
    await importNovember();
    expect(await books()).toEqual({ rows: 2, spent: 2500 });
    expect((await db.receipts.toArray())[0]).toMatchObject({ fiscalNumber: FISCAL, total: 500 });
    // The number moved to the receipt, so the old entry's text is gone.
    expect((await moneyBack())[0].note).toBeUndefined();
  });

  it.each(ORDERS)("take the category you picked, or else the bank row's ($order)", async ({ order }) => {
    const scan = { ...refund, categoryId: "other" };
    await arrive(order, [scan], november);
    expect((await moneyBack())[0].categoryId).toBe("shopping");
    await Promise.all(db.tables.map((t) => t.clear()));
    await arrive(order, [{ ...scan, categoryPicked: true }], november);
    expect((await moneyBack())[0]).toMatchObject({ categoryId: "other", categoryLocked: true });
  });

  it("keep a note made while the refund was waiting", async () => {
    await saveRefund(refund);
    await db.transactions.update((await moneyBack())[0].id!, { note: "Vraćena jakna" });
    await importNovember();
    expect((await moneyBack())[0].note).toBe("Vraćena jakna");
  });

  it.each(ORDERS)("pick the right shop when another refund has the same amount ($order)", async ({ order }) => {
    const other: Row = { ...refundRow, description: "POVRACAJ SPORT VISION NIS", merchant: "Sport Vision" };
    await arrive(order, [refund], statement([purchaseRow, other, refundRow]));
    // Two real refunds of 500.
    expect(await books()).toEqual({ rows: 3, spent: 2000 });
    expect((await moneyBack()).filter((t) => t.receiptId != null).map((t) => t.merchant)).toEqual(["Zara"]);
  });
});

describe("a refund whose items were read from the receipt", () => {
  const jacket = { name: "Jakna", quantity: 1, unitPrice: 500, total: 500, categoryId: "home" };
  const read: RefundInput = { ...refund, categoryId: "home", items: [jacket] };

  it.each(ORDERS)("counts once, in the category of what was returned ($order)", async ({ order }) => {
    expect(await arrive(order, [read], november)).toEqual({ linked: 1, unsure: 0 });
    expect(await books()).toEqual({ rows: 2, spent: 2500 });
    expect((await moneyBack())[0]).toMatchObject({ source: "nlb", amount: 500, categoryId: "home" });
    expect((await db.receipts.toArray())[0]).toMatchObject({ refund: true, fiscalNumber: FISCAL, items: [jacket] });
  });

  it("is known when the same receipt's QR code is scanned, and the other way round", async () => {
    await saveRefund(read);
    await expect(saveRefund(refund)).rejects.toThrow("already saved");
    await Promise.all(db.tables.map((t) => t.clear()));
    await saveRefund(refund);
    await expect(saveRefund(read)).rejects.toThrow("already saved");
    expect(await books()).toEqual({ rows: 1, spent: -500 });
  });

  it("keeps its photo", async () => {
    await saveRefund(read, new Blob(["made up"], { type: "image/jpeg" }));
    expect((await db.receipts.toArray())[0].image).toBeDefined();
  });

  it("isn't listed as something you buy", async () => {
    await saveRefund(read);
    const summary = buildSummary(await db.transactions.toArray(), await db.receipts.toArray(), "2026-11-30");
    expect(summary.topReceiptItemsLast90Days).toEqual([]);
  });
});

describe("refunds that must stay apart", () => {
  it.each(ORDERS)("the same amount from another shop ($order)", async ({ order }) => {
    const said = await arrive(order, [refund], statement([purchaseRow, { ...refundRow, description: "POVRACAJ SPORT VISION NIS", merchant: "Sport Vision" }]));
    expect(said).toEqual({ linked: 0, unsure: 1 });
    expect(await books()).toEqual({ rows: 3, spent: 2000 });
    expect((await moneyBack()).map((t) => t.source).sort()).toEqual(["nlb", "receipt"]);
  });

  it.each([
    { when: "before the refund was made", date: "2026-11-09" },
    { when: "more than two weeks later", date: "2026-11-25" },
  ])("a bank row from $when", async ({ date }) => {
    expect(await arrive("scan first", [refund], statement([purchaseRow, { ...refundRow, date }]))).toEqual({ linked: 0, unsure: 0 });
    expect(await books()).toEqual({ rows: 3, spent: 2000 });
  });

  it.each(ORDERS)("a cash refund ($order)", async ({ order }) => {
    expect(await arrive(order, [{ ...refund, paymentMethod: "cash" }], november)).toEqual({ linked: 0, unsure: 0 });
    // 500 in cash, and another 500 on the card.
    expect(await books()).toEqual({ rows: 3, spent: 2000 });
    expect((await moneyBack()).map((t) => t.paymentMethod).sort()).toEqual(["card", "cash"]);
  });
});

describe("refunds that could be more than one bank row", () => {
  const twoRows = statement([purchaseRow, refundRow, { ...refundRow, date: "2026-11-14" }]);

  it.each(ORDERS)("aren't guessed at ($order)", async ({ order }) => {
    expect(await arrive(order, [refund], twoRows)).toEqual({ linked: 0, unsure: 1 });
    const back = await moneyBack();
    expect(back.filter((t) => t.source === "nlb").every((t) => t.receiptId == null)).toBe(true);
    expect(back.filter((t) => t.source === "receipt")).toHaveLength(1);

    // Deleting the scan, as the app suggests, leaves the bank's two refunds.
    await deleteTransaction(back.find((t) => t.source === "receipt")!.id!);
    expect(await books()).toEqual({ rows: 3, spent: 2000 });
    expect(await db.receipts.count()).toBe(0);
  });

  it("aren't guessed at when two scans fit one row", async () => {
    const said = await arrive("scan first", [refund, { ...refund, fiscalNumber: "AB12CD34-EF56GH78-2" }], november);
    expect(said).toEqual({ linked: 0, unsure: 2 });
    const back = await moneyBack();
    expect(back.map((t) => t.source).sort()).toEqual(["nlb", "receipt", "receipt"]);
    expect(back.find((t) => t.source === "nlb")!.receiptId).toBeUndefined();
  });
});

describe("removing a statement and importing it again", () => {
  it.each(ORDERS)("keeps the refund, its category and its note ($order)", async ({ order }) => {
    await arrive(order, [refund], november);
    const [row] = await moneyBack();
    await setCategory(row.id!, "home", false);
    await db.transactions.update(row.id!, { note: "Vraćena jakna" });

    // Twice, so it doesn't only work the first time.
    for (let round = 0; round < 2; round++) {
      const s = (await db.statements.toArray())[0];
      await deleteStatement(s.id!);
      expect(await books()).toEqual({ rows: 1, spent: -500 });
      expect((await moneyBack())[0]).toMatchObject({ source: "receipt", amount: 500, merchant: "Zara", date: "2026-11-10", categoryId: "home", note: "Vraćena jakna" });
      await saveRefund(refund).catch(() => {});
      expect(await books()).toEqual({ rows: 1, spent: -500 });

      await importNovember();
      expect(await books()).toEqual({ rows: 2, spent: 2500 });
      expect((await moneyBack())[0]).toMatchObject({ source: "nlb", categoryId: "home", note: "Vraćena jakna" });
      expect(await db.receipts.toArray()).toMatchObject([{ fiscalNumber: FISCAL, total: 500 }]);
    }
  });

  it("finds the same row again when a second refund looks just like it", async () => {
    const first = await importNovember();
    await saveRefund(refund);
    // Same shop and amount, but its bank row comes with the next statement.
    await saveRefund({ ...refund, date: "2026-11-11", fiscalNumber: "AB12CD34-EF56GH78-2" });
    expect(await books()).toEqual({ rows: 3, spent: 2000 });
    await deleteStatement(first.statementId!);
    expect(await books()).toEqual({ rows: 2, spent: -1000 });
    await importNovember();
    expect(await books()).toEqual({ rows: 3, spent: 2000 });
    const row = (await moneyBack()).find((t) => t.source === "nlb")!;
    expect((await db.receipts.get(row.receiptId!))?.fiscalNumber).toBe(FISCAL);
  });

  it("puts changes made on the bank row back when the refund was scanned in between", async () => {
    const first = await importNovember();
    const [row] = await moneyBack();
    await setCategory(row.id!, "home", false);
    await db.transactions.update(row.id!, { note: "Vraćena jakna" });
    await deleteStatement(first.statementId!);
    await saveRefund(refund);
    await importNovember();
    expect(await books()).toEqual({ rows: 2, spent: 2500 });
    expect((await moneyBack())[0]).toMatchObject({ categoryId: "home", note: "Vraćena jakna" });
  });

  it("leaves a purchase receipt and its split in the same statement alone", async () => {
    const r = await saveReceipt({ merchant: "Zara", date: "2026-11-02", total: 3000, paymentMethod: "card", items: [], categoryId: "shopping" });
    await setOwed(r.transactionId, 1000, "Marko");
    await saveRefund(refund);
    // Your 2000 of the purchase, less the 500 that came back.
    const whole = { rows: 2, spent: 1500 };
    for (let round = 0; round < 2; round++) {
      const { statementId } = await importNovember();
      expect(await books()).toEqual(whole);
      await deleteStatement(statementId!);
      expect(await books()).toEqual(whole);
      expect(owedSummary(await db.transactions.toArray()).total).toBe(1000);
    }
  });
});

describe("sameShop", () => {
  it.each([
    ["Zara", "Zara", "POS ZARA DELTA CITY BEOGRAD"],
    ["Макси", "MAXI 0123", "POS MAXI 0123 BEOGRAD"],
    ["Maxi Vračar", "Maxi", "POS MAXI 0123 BEOGRAD"],
    ["H&M", "H & M", "H & M 045 NOVI SAD"],
    ["Čarobni Đak d.o.o.", "CAROBNI DJAK", "CAROBNI DJAK DOO"],
    ["dm", "DM Drogerie Markt", "DM DROGERIE MARKT 31"],
  ])("%s is %s", (name, merchant, description) => {
    expect(sameShop(name, { merchant, description })).toBe(true);
  });

  it.each([
    ["Zara", "Sport Vision", "POVRACAJ SPORT VISION NIS"],
    ["Max", "Maxi", "POS MAXI 0123 BEOGRAD"],
    // Words any row could have don't name a shop.
    ["Povraćaj Beograd", "Maxi", "POVRACAJ MAXI BEOGRAD"],
    ["123", "Maxi", "POS MAXI 123 BEOGRAD"],
  ])("%s isn't %s", (name, merchant, description) => {
    expect(sameShop(name, { merchant, description })).toBe(false);
  });
});

describe("a backup restored", () => {
  it.each([
    { state: "matched to its bank row", matched: true, now: { rows: 2, spent: 2500 } },
    { state: "waiting for its bank row", matched: false, now: { rows: 1, spent: -500 } },
  ])("keeps a refund $state", async ({ matched, now }) => {
    await saveRefund(refund);
    const { statementId } = await importNovember();
    if (!matched) await deleteStatement(statementId!);
    const backup = await exportBackup();
    await Promise.all(db.tables.map((t) => t.clear()));
    await restoreBackup(backup);
    expect(await books()).toEqual(now);

    // Still known by its number, and still matched only once.
    await saveRefund(refund).catch(() => {});
    expect(await books()).toEqual(now);
    await importNovember();
    expect(await books()).toEqual({ rows: 2, spent: 2500 });
  });
});
