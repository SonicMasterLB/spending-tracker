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

describe("removing a statement and importing it again", () => {
  async function bankRow(merchant: string) {
    return (await db.transactions.where("merchant").equals(merchant).first())!;
  }

  async function choices(merchant: string) {
    const { categoryId, categoryLocked, note, owedBack, owedBy, owedSettled } = await bankRow(merchant);
    return { categoryId, categoryLocked, note, owedBack, owedBy, owedSettled };
  }

  async function totals() {
    const txs = await db.transactions.toArray();
    return { rows: txs.length, spent: totalSpend(txs), owed: owedSummary(txs).total };
  }

  /** Imports the statement and splits its Maxi row (2199) three ways, so your share is 733. */
  async function importAndSplit(s = statement) {
    const { statementId } = await saveStatement(s, "nov.pdf");
    const { id } = await bankRow("Maxi");
    await setOwed(id!, evenShare(2199, 2), "Marko, Ana");
    return { statementId: statementId!, id: id! };
  }

  it.each([
    { state: "outstanding", owedSettled: undefined, owed: 1466 },
    { state: "settled", owedSettled: "2026-11-08", owed: 0 },
  ])("puts back the split ($state), note and category of a row without a receipt", async ({ owedSettled, owed }) => {
    let { statementId, id } = await importAndSplit();
    if (owedSettled) await settleOwed([id], true, owedSettled);
    await setCategory(id, "home", false);
    await db.transactions.update(id, { note: "Poklon za stan" });
    const mine = { categoryId: "home", categoryLocked: true, note: "Poklon za stan", owedBack: 1466, owedBy: "Marko, Ana", owedSettled };
    const whole = { rows: 2, spent: 1733, owed };
    expect(await choices("Maxi")).toEqual(mine);
    expect(await totals()).toEqual(whole);

    // Twice, so it doesn't only work the first time.
    for (let round = 0; round < 2; round++) {
      await deleteStatement(statementId);
      expect(await totals()).toEqual({ rows: 0, spent: 0, owed: 0 });
      const again = await saveStatement(statement, "nov.pdf");
      expect(again.restored).toBe(1);
      statementId = again.statementId!;
      expect(await choices("Maxi")).toEqual(mine);
      expect(await choices("Wolt")).toEqual({ categoryId: "delivery" });
      expect(await totals()).toEqual(whole);
    }
    // Once everything is back in place, nothing extra is stored.
    expect(await db.settings.count()).toBe(0);
  });

  it("still finds the row when the bank's text is read a little differently", async () => {
    const { statementId } = await importAndSplit();
    await deleteStatement(statementId);
    const [maxi, wolt] = statement.rows;
    await saveStatement({ ...statement, rows: [{ ...maxi, description: "POS MAXI 123 BEOGRAD RS" }, wolt] }, "nov.pdf");
    expect((await bankRow("Maxi")).owedBack).toBe(1466);
    expect(await totals()).toEqual({ rows: 2, spent: 1733, owed: 1466 });
  });

  it("doesn't guess between two rows with the same date and amount", async () => {
    const [maxi] = statement.rows;
    const twins: ExtractedStatement = {
      ...statement,
      closingBalance: 5602,
      rows: [maxi, { ...maxi, description: "POS IDEA 55 BEOGRAD", merchant: "Idea", balance: 5602 }],
    };
    const { statementId } = await importAndSplit(twins);
    await deleteStatement(statementId);

    const reread = { ...twins, rows: twins.rows.map((r) => ({ ...r, description: `${r.description} RS` })) };
    const second = await saveStatement(reread, "nov.pdf");
    expect(await totals()).toEqual({ rows: 2, spent: 4398, owed: 0 });

    // The split isn't thrown away: it returns with the row it belongs to.
    await deleteStatement(second.statementId!);
    await saveStatement(twins, "nov.pdf");
    expect((await bankRow("Maxi")).owedBack).toBe(1466);
    expect((await bankRow("Idea")).owedBack).toBeUndefined();
    expect(await totals()).toEqual({ rows: 2, spent: 2932, owed: 1466 });
  });

  it("doesn't bring back a split you removed, or freeze categories you never picked", async () => {
    const { statementId } = await importAndSplit();
    await deleteStatement(statementId);
    const second = await saveStatement(statement, "nov.pdf");
    await setOwed((await bankRow("Maxi")).id!, 0, "");
    await deleteStatement(second.statementId!);
    const [maxi, wolt] = statement.rows;
    await saveStatement({ ...statement, rows: [{ ...maxi, categoryId: "home" }, wolt] }, "nov.pdf");
    expect(await choices("Maxi")).toEqual({ categoryId: "home" });
    expect(await totals()).toEqual({ rows: 2, spent: 3199, owed: 0 });
  });

  it("adds the split to a receipt scanned in between, unless the receipt has its own", async () => {
    const { statementId } = await importAndSplit();
    await deleteStatement(statementId);
    const r = await saveReceipt(receipt);
    const second = await saveStatement(statement, "nov.pdf");
    expect(second.linkedReceipts).toBe(1);
    const row = await bankRow("Maxi");
    expect([row.receiptId, row.owedBack, row.owedBy]).toEqual([r.receiptId, 1466, "Marko, Ana"]);
    expect(await totals()).toEqual({ rows: 2, spent: 1733, owed: 1466 });
  });

  it("lets a receipt's own split win over the one from the removed row", async () => {
    const { statementId } = await importAndSplit();
    await deleteStatement(statementId);
    const r = await saveReceipt(receipt);
    await setOwed(r.transactionId, 500, "Jovan");
    await saveStatement(statement, "nov.pdf");
    const row = await bankRow("Maxi");
    expect([row.owedBack, row.owedBy]).toEqual([500, "Jovan"]);
    expect(await totals()).toEqual({ rows: 2, spent: 2699, owed: 500 });
  });

  it("keeps them in a backup made before the statement is back", async () => {
    const { statementId } = await importAndSplit();
    await deleteStatement(statementId);
    const backup = await exportBackup();
    await db.settings.clear();
    await restoreBackup(backup);
    await saveStatement(statement, "nov.pdf");
    expect(await totals()).toEqual({ rows: 2, spent: 1733, owed: 1466 });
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
