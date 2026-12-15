import { describe, expect, it } from "vitest";
import type { Transaction } from "../db";
import { budgetStatus, monthlyAverages, suggestBudgets } from "./budgets";
import { addMonthsToDate, classifySubscriptions, detectSubscriptions, localTips } from "./insights";
import { parseAmount, round2 } from "./money";
import { periodReport } from "./reports";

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
    dedupeKey: `f${nextId}`,
    ...p,
  };
}

describe("budgets", () => {
  const data = [
    tx({ date: "2026-12-02", amount: -9000 }),
    tx({ date: "2026-12-05", amount: -4000, categoryId: "delivery", merchant: "Wolt" }),
    tx({ date: "2026-12-06", amount: -500, categoryId: "cash", merchant: "ATM" }), // not spending
    tx({ date: "2026-11-20", amount: -7000 }), // other month
  ];

  it("reports spent, what's left per day, and the state of each budget", () => {
    const lines = budgetStatus(data, { total: 20000, categories: { groceries: 10000, delivery: 3000 } }, "2026-12", "2026-12-10");
    expect(lines.map((l) => l.key)).toEqual(["total", "delivery", "groceries"]);
    const [total, delivery, groceries] = lines;
    expect(total.spent).toBe(13000);
    // 22 days left including today.
    expect(total.perDay).toBe(Math.round(((20000 - 13000) / 22) * 100) / 100);
    expect(total.state).toBe("warn"); // on pace for ~40k
    expect(delivery.state).toBe("over");
    expect(delivery.perDay).toBeNull();
    expect(groceries.state).toBe("warn"); // 90% used
  });

  it("doesn't project from the first days of a month", () => {
    const [line] = budgetStatus([tx({ date: "2026-12-01", amount: -9000 })], { total: 30000, categories: {} }, "2026-12", "2026-12-02");
    expect(line.projected).toBeNull();
    expect(line.state).toBe("ok");
  });

  it("a finished month has no per-day figure", () => {
    const [line] = budgetStatus(data, { total: 5000, categories: {} }, "2026-11", "2026-12-10");
    expect(line.spent).toBe(7000);
    expect(line.perDay).toBeNull();
    expect(line.state).toBe("over");
  });

  it("suggests budgets from full months only", () => {
    const hist = [
      tx({ date: "2026-09-03", amount: -12000 }),
      tx({ date: "2026-10-03", amount: -14000 }),
      tx({ date: "2026-11-03", amount: -13000 }),
      tx({ date: "2026-11-04", amount: -600, categoryId: "fees", merchant: "NLB" }),
      tx({ date: "2026-12-03", amount: -50000 }), // month in progress: ignored
    ];
    const avg = monthlyAverages(hist, "2026-12-10");
    expect(avg.months).toBe(3);
    expect(avg.categories.find((c) => c.id === "groceries")?.average).toBe(13000);
    const s = suggestBudgets(hist, "2026-12-10")!;
    expect(s.categories).toEqual({ groceries: 13000 }); // fees average 200: too small to budget
    expect(s.total).toBe(13000); // 95% of 13.200, rounded up to the next thousand
    expect(suggestBudgets([tx({ date: "2026-12-03" })], "2026-12-10")).toBeNull();
  });

  it("budget tips show up when a budget runs over", () => {
    const tips = localTips(data, "2026-12-10", { budgets: { total: null, categories: { delivery: 3000 } } });
    expect(tips[0].title).toBe("Food delivery budget: 1.000 RSD over");
  });
});

describe("recurring charges", () => {
  const netflix = [
    tx({ date: "2026-09-12", amount: -1299, merchant: "Netflix", categoryId: "subscriptions" }),
    tx({ date: "2026-10-12", amount: -1299, merchant: "Netflix", categoryId: "subscriptions" }),
    tx({ date: "2026-11-12", amount: -1299, merchant: "Netflix", categoryId: "subscriptions" }),
  ];
  const spotify = [
    tx({ date: "2026-10-01", amount: -699, merchant: "Spotify", categoryId: "subscriptions" }),
    tx({ date: "2026-11-01", amount: -699, merchant: "Spotify", categoryId: "subscriptions" }),
  ];
  const subs = detectSubscriptions([...netflix, ...spotify], "2026-12-08");

  it("next charge keeps the day of the month", () => {
    expect(addMonthsToDate("2026-01-31", 1)).toBe("2026-02-28");
    expect(addMonthsToDate("2026-11-12", 1)).toBe("2026-12-12");
    expect(subs.find((s) => s.merchant === "Netflix")?.nextDate).toBe("2026-12-12");
  });

  it("lists what's coming up this week", () => {
    const view = classifySubscriptions(subs, {}, "2026-12-08");
    expect(view.upcoming.map((s) => s.merchant)).toEqual(["Netflix"]);
  });

  it("hides cancelled and dismissed ones, and flags a cancelled one that charges again", () => {
    const view = classifySubscriptions(
      subs,
      { netflix: { status: "cancelled", at: "2026-11-20" }, spotify: { status: "ignored", at: "2026-11-20" } },
      "2026-12-08",
    );
    expect(view.active).toHaveLength(0);
    expect(view.cancelled.map((s) => s.merchant)).toEqual(["Netflix"]);
    expect(view.ignored.map((s) => s.merchant)).toEqual(["Spotify"]);

    const again = detectSubscriptions(
      [...netflix, tx({ date: "2026-12-12", amount: -1299, merchant: "Netflix", categoryId: "subscriptions" })],
      "2026-12-13",
    );
    const v2 = classifySubscriptions(again, { netflix: { status: "cancelled", at: "2026-11-20" } }, "2026-12-13");
    expect(v2.stillCharging.map((s) => s.merchant)).toEqual(["Netflix"]);
    const tips = localTips(
      [...netflix, tx({ date: "2026-12-12", amount: -1299, merchant: "Netflix", categoryId: "subscriptions" })],
      "2026-12-13",
      { subStatus: { netflix: { status: "cancelled", at: "2026-11-20" } } },
    );
    expect(tips[0].title).toBe("Netflix charged again after you cancelled");
  });
});

describe("reports", () => {
  it("compares each category with its usual level", () => {
    const hist = [
      tx({ date: "2026-08-01", amount: -3000 }),
      tx({ date: "2026-09-05", amount: -3000 }),
      tx({ date: "2026-10-05", amount: -3000 }),
      tx({ date: "2026-09-06", amount: -900, categoryId: "dining", merchant: "Kafana" }),
      tx({ date: "2026-11-05", amount: -6000 }),
    ];
    const r = periodReport(hist, "month", "2026-11-15", "2026-12-01");
    expect(r.categoryBaseline).toEqual({ groceries: 3000, dining: 300 });
  });
});

describe("parseAmount", () => {
  it("reads what people type", () => {
    expect(parseAmount("1.299,50")).toBe(1299.5);
    expect(parseAmount("1299,5")).toBe(1299.5);
    expect(parseAmount("1299.5")).toBe(1299.5);
    expect(parseAmount("1.200")).toBe(1200);
    expect(parseAmount("1 200")).toBe(1200);
    expect(parseAmount("1,299.50")).toBe(1299.5);
    expect(parseAmount("")).toBeNaN();
    expect(parseAmount("abc")).toBeNaN();
  });
});

describe("budgets with bills and subscriptions", () => {
  const months = ["2026-09", "2026-10", "2026-11", "2026-12"];
  const data = [
    ...months.map((m) => tx({ date: `${m}-01`, amount: -699, merchant: "Spotify", categoryId: "subscriptions" })),
    ...months.map((m) => tx({ date: `${m}-12`, amount: -1299, merchant: "Netflix", categoryId: "subscriptions" })),
    ...months.slice(0, 3).map((m) => tx({ date: `${m}-20`, amount: -3890, merchant: "Yettel", categoryId: "utilities" })),
    tx({ date: "2026-12-05", amount: -6000 }),
  ];
  const today = "2026-12-13";

  it("doesn't read bills as a daily pace, and counts the ones still to come", () => {
    const recurring = detectSubscriptions(data, today);
    const lines = budgetStatus(data, { total: 30000, categories: { subscriptions: 2000, utilities: 4000 } }, "2026-12", today, recurring);
    const subs = lines.find((l) => l.key === "subscriptions")!;
    expect(subs.spent).toBe(1998);
    expect(subs.state).toBe("ok");
    expect(subs.perDay).toBeNull();
    const util = lines.find((l) => l.key === "utilities")!;
    expect(util.upcoming).toBe(3890);
    expect(util.projected).toBe(3890);
    expect(util.state).toBe("ok");
    const total = lines.find((l) => l.key === "total")!;
    // 7.998 spent so far: 1.998 in subscriptions, 6.000 day-to-day. Yettel's 3.890 is still due.
    expect(total.upcoming).toBe(3890);
    expect(total.projected).toBe(round2(7998 + 6000 * (31 / 13 - 1) + 3890));
    expect(total.perDay).toBe(round2((30000 - 7998 - 3890) / 19));
  });

  it("several budgets running fast make one tip", () => {
    const fast = [
      tx({ date: "2026-12-02", amount: -4000, categoryId: "dining", merchant: "Kafana" }),
      tx({ date: "2026-12-03", amount: -4000, categoryId: "delivery", merchant: "Wolt" }),
    ];
    const tips = localTips(fast, "2026-12-10", { budgets: { total: null, categories: { dining: 10000, delivery: 10000 } } });
    expect(tips[0].title).toBe("2 budgets are on pace to run over");
  });
});
