import { describe, expect, it } from "vitest";
import type { Transaction } from "../db";
import {
  categoryMonths,
  cumulative,
  incomeVsSpending,
  monthlyTotals,
  OTHER,
  paceCompare,
  purchaseSizes,
  vsUsual,
  weekdayAverages,
} from "./charts";

let nextId = 1;
function tx(p: Partial<Transaction>): Transaction {
  return {
    id: nextId++,
    date: "2026-12-03",
    amount: -1000,
    description: "",
    merchant: "Maxi",
    categoryId: "groceries",
    source: "nlb",
    paymentMethod: "card",
    dedupeKey: `c${nextId}`,
    ...p,
  };
}

describe("monthly totals", () => {
  it("adds up each month, skips months before the data starts and averages the rest", () => {
    const data = [
      tx({ date: "2026-10-05", amount: -3000 }),
      tx({ date: "2026-11-05", amount: -1000 }),
      tx({ date: "2026-11-20", amount: -1000, owedBack: 500 }),
      tx({ date: "2026-12-01", amount: 50000, categoryId: "income" }),
    ];
    const r = monthlyTotals(data, "2026-12", 12);
    expect(r.months.map((m) => m.month)).toEqual(["2026-10", "2026-11", "2026-12"]);
    expect(r.months.map((m) => m.value)).toEqual([3000, 1500, 0]);
    expect(r.average).toBe(1500);
  });
});

describe("pace against last month", () => {
  it("runs a total day by day and stops at today in the current month", () => {
    const data = [tx({ date: "2026-12-01", amount: -100 }), tx({ date: "2026-12-03", amount: -200 })];
    expect(cumulative(data, "2026-12", "2026-12-04")).toEqual([100, 100, 300, 300]);
    expect(cumulative(data, "2026-12", "2027-01-10")).toHaveLength(31);
    expect(cumulative(data, "2026-12", "2026-11-30")).toEqual([]);
  });

  it("compares this month with last month at the same day", () => {
    const data = [
      tx({ date: "2026-11-02", amount: -1000 }),
      tx({ date: "2026-11-25", amount: -9000 }),
      tx({ date: "2026-12-01", amount: -1500 }),
    ];
    const p = paceCompare(data, "2026-12", "2026-12-10");
    expect(p.day).toBe(10);
    expect(p.lastMonth).toHaveLength(30);
    expect(p.difference).toBe(500);
  });

  it("has no last-month line when the data starts this month", () => {
    const p = paceCompare([tx({ date: "2026-12-01" })], "2026-12", "2026-12-05");
    expect(p.lastMonth).toEqual([]);
  });
});

describe("categories by month", () => {
  it("keeps the biggest categories over the window and folds the rest together", () => {
    const data = [
      tx({ date: "2026-11-03", amount: -5000, categoryId: "groceries" }),
      tx({ date: "2026-12-03", amount: -4000, categoryId: "dining" }),
      tx({ date: "2026-12-04", amount: -3000, categoryId: "transport" }),
      tx({ date: "2026-12-05", amount: -2000, categoryId: "delivery" }),
      tx({ date: "2026-12-06", amount: -700, categoryId: "health" }),
      tx({ date: "2026-12-07", amount: -300, categoryId: "fees" }),
    ];
    const c = categoryMonths(data, "2026-12", 6, 4);
    expect(c.keys).toEqual(["groceries", "dining", "transport", "delivery", OTHER]);
    expect(c.labels[OTHER]).toBe("Everything else");
    const dec = c.rows.find((r) => r.month === "2026-12")!;
    expect(dec.values[OTHER]).toBe(1000);
    expect(dec.values.groceries).toBe(0);
    expect(dec.total).toBe(10000);
  });

  it("adds no extra group when there are only a few categories", () => {
    const c = categoryMonths([tx({}), tx({ categoryId: "dining" })], "2026-12");
    expect(c.keys).toEqual(["groceries", "dining"]);
  });
});

describe("compared with usual", () => {
  it("lists the categories that moved most against a typical month", () => {
    const data = [
      tx({ date: "2026-08-15", amount: -1 }),
      ...["2026-09", "2026-10", "2026-11"].flatMap((m) => [
        tx({ date: `${m}-05`, amount: -3000, categoryId: "groceries" }),
        tx({ date: `${m}-06`, amount: -600, categoryId: "dining" }),
      ]),
      tx({ date: "2026-12-02", amount: -9000, categoryId: "dining" }),
    ];
    const out = vsUsual(data, "2026-12", "2026-12-31");
    expect(out[0]).toMatchObject({ id: "dining", value: 9000, usual: 600, diff: 8400 });
    expect(out[1]).toMatchObject({ id: "groceries", value: 0, diff: -3000 });
  });

  it("is empty without history", () => {
    expect(vsUsual([tx({})], "2026-12", "2026-12-10")).toEqual([]);
  });
});

describe("day of the week", () => {
  it("averages each weekday over the days the data covers", () => {
    // 2026-12-07 and 2026-12-14 are Mondays; 2026-12-12 is a Saturday.
    const data = [
      tx({ date: "2026-12-07", amount: -1000 }),
      tx({ date: "2026-12-14", amount: -3000 }),
      tx({ date: "2026-12-12", amount: -500 }),
    ];
    const avg = weekdayAverages(data, "2026-12-14", 12);
    expect(avg[0]).toBe(2000);
    expect(avg[5]).toBe(500);
    expect(avg[2]).toBe(0);
  });
});

describe("purchase sizes", () => {
  it("counts purchases by size and ignores money in", () => {
    const data = [
      tx({ amount: -300 }),
      tx({ amount: -499.99 }),
      tx({ amount: -500 }),
      tx({ amount: -12000 }),
      tx({ amount: 2000, categoryId: "income" }),
      tx({ amount: -800, date: "2026-11-30" }),
    ];
    const s = purchaseSizes(data, "2026-12-01", "2026-12-31");
    expect(s[0]).toEqual({ label: "Under 500", count: 2, total: 799.99 });
    expect(s[1].count).toBe(1);
    expect(s[5]).toMatchObject({ count: 1, total: 12000 });
  });
});

describe("money in and out", () => {
  it("puts income next to spending with what was left over", () => {
    const data = [
      tx({ date: "2026-12-01", amount: 50000, categoryId: "income" }),
      tx({ date: "2026-12-02", amount: -20000 }),
      tx({ date: "2026-12-03", amount: -5000, categoryId: "transfer" }),
    ];
    expect(incomeVsSpending(data, "2026-12")).toEqual([{ month: "2026-12", income: 50000, spending: 20000, left: 30000 }]);
  });
});
