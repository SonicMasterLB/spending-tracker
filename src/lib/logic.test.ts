import { describe, expect, it } from "vitest";
import type { Transaction } from "../db";
import { detectSubscriptions, localTips } from "./insights";
import { findMatch } from "./matching";
import { parseSerbianNumber, round2 } from "./money";
import { dedupeKey, reconcile, transactionRows, type ExtractedStatement, type StatementRow } from "./reconcile";
import { periodReport, spendValue } from "./reports";

function row(p: Partial<StatementRow>): StatementRow {
  return {
    date: "2026-11-03",
    bookingDate: "2026-11-03",
    description: "POS MAXI",
    credit: null,
    debit: null,
    balance: null,
    merchant: "Maxi",
    categoryId: "groceries",
    ...p,
  };
}

let nextId = 1;
function tx(p: Partial<Transaction>): Transaction {
  return {
    id: nextId++,
    date: "2026-11-03",
    amount: -1000,
    description: "",
    merchant: "Maxi",
    categoryId: "groceries",
    source: "nlb",
    paymentMethod: "card",
    dedupeKey: `k${nextId}`,
    ...p,
  };
}

describe("parseSerbianNumber", () => {
  it("reads dot thousands and comma decimals", () => {
    expect(parseSerbianNumber("28.286,75")).toBe(28286.75);
    expect(parseSerbianNumber("1.200")).toBe(1200);
    expect(parseSerbianNumber("0,00")).toBe(0);
    expect(parseSerbianNumber("")).toBeNull();
  });
});

describe("reconcile", () => {
  const base: ExtractedStatement = {
    month: "2026-11",
    currency: "RSD",
    openingBalance: 28286.75,
    closingBalance: 27136.75,
    rows: [
      row({ debit: 1250.5, balance: 27036.25 }),
      row({ credit: 5000, balance: 32036.25, merchant: "Employer", categoryId: "income" }),
      row({ debit: 4899.5, balance: 27136.75 }),
      row({ description: "Prenos stanja", balance: 27136.75 }),
    ],
  };

  it("accepts a statement that adds up", () => {
    const r = reconcile(base);
    expect(r.ok).toBe(true);
    expect(r.totalDebits).toBe(6150);
    expect(r.totalCredits).toBe(5000);
    expect(r.difference).toBe(0);
  });

  it("flags a misread amount at the right row", () => {
    const bad = { ...base, rows: base.rows.map((r, i) => (i === 0 ? { ...r, debit: 1205.5 } : r)) };
    const r = reconcile(bad);
    expect(r.ok).toBe(false);
    expect(r.badRows).toEqual([0]);
    expect(r.difference).toBe(45);
  });

  it("flags a skipped row", () => {
    const r = reconcile({ ...base, rows: [base.rows[0], base.rows[2]] });
    expect(r.ok).toBe(false);
    expect(r.badRows).toEqual([1]);
  });

  it("ignores rows with no money moving", () => {
    expect(transactionRows(base)).toHaveLength(3);
  });

  it("gives identical same-day purchases different keys", () => {
    const a = row({ debit: 200, balance: 1000 });
    const b = row({ debit: 200, balance: 800 });
    expect(dedupeKey(a, 1)).not.toBe(dedupeKey(b, 2));
    expect(dedupeKey(a, 1)).toBe(dedupeKey({ ...a }, 1));
  });
});

describe("findMatch", () => {
  it("matches the same amount within a few days, closest first", () => {
    const c = [tx({ date: "2026-11-01", amount: -899 }), tx({ date: "2026-11-04", amount: -899 }), tx({ date: "2026-11-03", amount: -900 })];
    expect(findMatch(c, -899, "2026-11-03")?.date).toBe("2026-11-04");
    expect(findMatch(c, -899, "2026-11-20")).toBeUndefined();
    expect(findMatch(c, -123, "2026-11-03")).toBeUndefined();
  });
});

describe("reports", () => {
  const data = [
    tx({ date: "2026-11-02", amount: -1000 }),
    tx({ date: "2026-11-03", amount: -500, categoryId: "dining", merchant: "Kafana" }),
    tx({ date: "2026-11-03", amount: 200, categoryId: "groceries" }), // refund
    tx({ date: "2026-11-04", amount: -10000, categoryId: "cash", merchant: "ATM" }),
    tx({ date: "2026-11-05", amount: 150000, categoryId: "income", merchant: "Employer" }),
    tx({ date: "2026-10-15", amount: -3000 }),
  ];

  it("counts spending only: refunds reduce it, cash withdrawals and income don't count", () => {
    expect(spendValue(data[3])).toBe(0);
    expect(spendValue(data[4])).toBe(0);
    const r = periodReport(data, "month", "2026-11-20");
    expect(r.total).toBe(1300);
    expect(r.income).toBe(150000);
    expect(r.categories.map((c) => c.key)).toEqual(["groceries", "dining"]);
    expect(r.series).toHaveLength(30);
  });

  it("compares a month in progress with a typical month at the same point", () => {
    const hist = [
      tx({ date: "2026-08-01", amount: -3000 }),
      tx({ date: "2026-09-10", amount: -3000 }),
      tx({ date: "2026-10-10", amount: -3000 }),
      tx({ date: "2026-11-10", amount: -3000 }),
      tx({ date: "2026-12-05", amount: -1000 }),
    ];
    const r = periodReport(hist, "month", "2026-12-10", "2026-12-10");
    expect(r.baseline).toBe(round2((3000 * 10) / 31));
    expect(r.baselineLabel).toBe("a typical month at this point");
    expect(r.projected).toBe(3100);
  });

  it("doesn't project a year the data only partly covers", () => {
    expect(periodReport(data, "year", "2026-11-20", "2026-11-20").projected).toBeNull();
  });

  it("weeks start on Monday", () => {
    const r = periodReport(data, "week", "2026-11-04"); // a Wednesday
    expect(r.from).toBe("2026-11-02");
    expect(r.to).toBe("2026-11-08");
  });

  it("year view compares with the same span last year only when there is data", () => {
    const r = periodReport(data, "year", "2026-11-20");
    expect(r.baseline).toBeNull();
    expect(r.series).toHaveLength(12);
    expect(r.series[9].value).toBe(3000);
  });
});

describe("subscriptions", () => {
  it("finds a monthly charge and ignores irregular shopping", () => {
    const data = [
      tx({ date: "2026-08-10", amount: -1299, merchant: "Netflix", categoryId: "subscriptions" }),
      tx({ date: "2026-09-10", amount: -1299, merchant: "Netflix", categoryId: "subscriptions" }),
      tx({ date: "2026-10-10", amount: -1299, merchant: "Netflix", categoryId: "subscriptions" }),
      tx({ date: "2026-11-10", amount: -1299, merchant: "Netflix", categoryId: "subscriptions" }),
      tx({ date: "2026-11-01", amount: -2300 }),
      tx({ date: "2026-11-04", amount: -450 }),
      tx({ date: "2026-11-20", amount: -6100 }),
      // Same fuel amount on the same day each month is still not a subscription.
      tx({ date: "2026-09-14", amount: -5200, merchant: "NIS", categoryId: "transport" }),
      tx({ date: "2026-10-14", amount: -5200, merchant: "NIS", categoryId: "transport" }),
      tx({ date: "2026-11-14", amount: -5200, merchant: "NIS", categoryId: "transport" }),
    ];
    const subs = detectSubscriptions(data, "2026-11-25");
    expect(subs.map((s) => s.merchant)).toEqual(["Netflix"]);
    expect(subs[0].nextDate).toBe("2026-12-10");
    expect(localTips(data, "2026-11-25").some((t) => t.title.includes("Netflix"))).toBe(true);
  });

  it("drops a subscription that stopped", () => {
    const data = [
      tx({ date: "2026-03-10", amount: -999, merchant: "Gym" }),
      tx({ date: "2026-04-10", amount: -999, merchant: "Gym" }),
    ];
    expect(detectSubscriptions(data, "2026-11-25")).toHaveLength(0);
  });
});
