import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { db, type Transaction } from "../db";
import { budgetStatus } from "./budgets";
import { monthCalendar } from "./calendar";
import { toCsv } from "./csv";
import { addToGoal, goalProgress, newGoal } from "./goals";
import { periodReport, spendValue } from "./reports";
import { evenShare, owedSummary, setOwed, settleOwed } from "./split";
import { exportBackup, restoreBackup } from "./backup";
import { setSetting, getSetting } from "../db";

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
    dedupeKey: `n${nextId}`,
    ...p,
  };
}

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
});

describe("shared costs", () => {
  it("only your share counts as spending, in reports and budgets", () => {
    const dinner = tx({ amount: -6000, categoryId: "dining", merchant: "Ambar", owedBack: 4000, owedBy: "Marko, Ana" });
    expect(spendValue(dinner)).toBe(2000);
    const data = [dinner, tx({ amount: -1000 })];
    const r = periodReport(data, "month", "2026-12-10", "2026-12-10");
    expect(r.total).toBe(3000);
    expect(r.categories.find((c) => c.key === "dining")?.value).toBe(2000);
    const [total] = budgetStatus(data, { total: 10000, categories: {} }, "2026-12", "2026-12-10");
    expect(total.spent).toBe(3000);
  });

  it("never takes off more than was paid, and ignores money in", () => {
    expect(spendValue(tx({ amount: -500, owedBack: 900 }))).toBe(0);
    expect(spendValue(tx({ amount: 500, owedBack: 300 }))).toBe(-500);
  });

  it("splits a bill evenly", () => {
    expect(evenShare(6000, 2)).toBe(4000);
    expect(evenShare(1000, 2)).toBe(666.67);
    expect(evenShare(1000, 0)).toBe(0);
    expect(evenShare(-5, 1)).toBe(0);
  });

  it("groups what people owe, leaves out settled ones", () => {
    const s = owedSummary([
      tx({ date: "2026-12-01", amount: -3000, owedBack: 1500, owedBy: "marko " }),
      tx({ date: "2026-12-05", amount: -2000, owedBack: 1000, owedBy: "Marko" }),
      tx({ amount: -800, owedBack: 400, owedBy: "Ana" }),
      tx({ amount: -800, owedBack: 400, owedBy: "Jovan", owedSettled: "2026-12-06" }),
      tx({ amount: -800 }),
    ]);
    expect(s.total).toBe(2900);
    expect(s.people.map((p) => [p.name, p.total, p.txs.length])).toEqual([
      ["Marko", 2500, 2],
      ["Ana", 400, 1],
    ]);
  });

  it("saves, caps, settles and clears a split in the database", async () => {
    const id = (await db.transactions.add(tx({ id: undefined, amount: -1200 }))) as number;
    await setOwed(id, 5000, "  Ana ");
    let t = (await db.transactions.get(id))!;
    expect([t.owedBack, t.owedBy]).toEqual([1200, "Ana"]);
    await settleOwed([id], true, "2026-12-14");
    expect((await db.transactions.get(id))!.owedSettled).toBe("2026-12-14");
    await setOwed(id, 0, "");
    t = (await db.transactions.get(id))!;
    expect([t.owedBack, t.owedBy, t.owedSettled]).toEqual([undefined, undefined, undefined]);
    const income = (await db.transactions.add(tx({ id: undefined, amount: 5000, categoryId: "income" }))) as number;
    await setOwed(income, 100, "x");
    expect((await db.transactions.get(income))!.owedBack).toBeUndefined();
  });
});

describe("savings goals", () => {
  it("tracks progress and what to put aside each month", () => {
    let g = newGoal("Laptop", 90000, "2027-05-31", "2026-12-15");
    g = addToGoal(g, 10000, "2026-11-20");
    g = addToGoal(g, 5000, "2026-12-02");
    const p = goalProgress(g, "2026-12-15");
    expect(p.saved).toBe(15000);
    expect(p.left).toBe(75000);
    expect(p.monthsLeft).toBe(6); // Dec to May
    expect(p.perMonth).toBe(12500);
    expect(p.thisMonth).toBe(5000);
    expect(p.done).toBe(false);
    expect(p.share).toBeCloseTo(1 / 6);
  });

  it("can't take out more than is saved, and knows when it's reached or overdue", () => {
    let g = newGoal("Trip", 1000, "2026-11-30", "2026-10-01");
    g = addToGoal(g, 300, "2026-10-02");
    g = addToGoal(g, -900, "2026-10-03");
    expect(goalProgress(g, "2026-10-04").saved).toBe(0);
    expect(goalProgress(g, "2026-12-01").overdue).toBe(true);
    expect(goalProgress(g, "2026-12-01").perMonth).toBeNull();
    g = addToGoal(g, 1200, "2026-12-02");
    const p = goalProgress(g, "2026-12-02");
    expect(p.done).toBe(true);
    expect(p.overdue).toBe(false);
    expect(p.share).toBe(1);
    expect(p.left).toBe(0);
  });

  it("goals without a deadline have no monthly figure", () => {
    const p = goalProgress(addToGoal(newGoal("Rainy day", 20000), 1000), "2026-12-15");
    expect([p.monthsLeft, p.perMonth]).toEqual([null, null]);
  });

  it("goes into and comes back from a backup", async () => {
    const g = addToGoal(newGoal("Laptop", 90000, undefined, "2026-12-01"), 2500, "2026-12-01");
    await setSetting("goals", [g]);
    const file = await exportBackup();
    await db.settings.clear();
    await restoreBackup(file);
    expect(await getSetting("goals", [])).toEqual([g]);
  });

  it("disappears when a backup from before it is restored, and the API key on the phone stays", async () => {
    await setSetting("apiKey", "test-key-on-this-phone");
    const olderBackup = await exportBackup();
    expect(await olderBackup.text()).not.toContain("test-key-on-this-phone");
    await setSetting("goals", [newGoal("Made after the backup", 50000, undefined, "2026-12-02")]);
    await restoreBackup(olderBackup);
    expect(await getSetting("goals", [])).toEqual([]);
    expect(await getSetting("apiKey", "")).toBe("test-key-on-this-phone");
  });
});

describe("restoring a backup", () => {
  it("leaves only the backup's settings and this phone's API key, even if the file has a key in it", async () => {
    await setSetting("budgets", { total: 40000, categories: {} });
    const backup = JSON.parse(await (await exportBackup()).text());
    backup.settings.push({ key: "apiKey", value: "test-key-in-the-file" });
    await setSetting("apiKey", "test-key-on-this-phone");
    await setSetting("budgets", { total: 99000, categories: {} });
    for (const key of ["goals", "subscriptionStatus", "suggestions", "reports"]) await setSetting(key, "made after the backup");
    await restoreBackup(new Blob([JSON.stringify(backup)]));
    expect(await db.settings.toArray()).toEqual([
      { key: "apiKey", value: "test-key-on-this-phone" },
      { key: "budgets", value: { total: 40000, categories: {} } },
    ]);
  });

  it("changes nothing when it fails halfway", async () => {
    await setSetting("apiKey", "test-key-on-this-phone");
    await setSetting("budgets", { total: 40000, categories: {} });
    await db.transactions.add(tx({}));
    const before = [await db.transactions.toArray(), await db.settings.toArray()];
    const row = tx({});
    // The same row twice can't be stored, so the restore stops partway through.
    const broken = new Blob([JSON.stringify({ app: "spending-tracker", version: 1, transactions: [row, row], settings: [] })]);
    await expect(restoreBackup(broken)).rejects.toThrow();
    expect([await db.transactions.toArray(), await db.settings.toArray()]).toEqual(before);
  });
});

describe("spending calendar", () => {
  const data = [
    tx({ date: "2026-12-01", amount: -4000 }),
    tx({ date: "2026-12-02", amount: -1000 }),
    tx({ date: "2026-12-04", amount: -1299, categoryId: "subscriptions", merchant: "Netflix" }),
    tx({ date: "2026-12-06", amount: -10000, categoryId: "cash", merchant: "ATM" }),
    tx({ date: "2026-12-20", amount: -500 }), // future
    tx({ date: "2026-11-30", amount: -9000 }), // other month
  ];
  const cal = monthCalendar(data, "2026-12", "2026-12-07");
  const days = cal.weeks.flat().filter((d) => d != null);

  it("lays the month out in weeks from Monday", () => {
    // 1 Dec 2026 is a Tuesday.
    expect(cal.weeks[0][0]).toBeNull();
    expect(cal.weeks[0][1]?.date).toBe("2026-12-01");
    expect(days).toHaveLength(31);
    expect(cal.weeks.every((w) => w.length === 7)).toBe(true);
  });

  it("shades days by day-to-day spending; bills and cash withdrawals don't count", () => {
    const by = Object.fromEntries(days.map((d) => [d.date, d]));
    expect(by["2026-12-01"].level).toBe(4);
    expect(by["2026-12-02"].level).toBe(1);
    expect(by["2026-12-04"].level).toBe(0);
    expect(by["2026-12-04"].value).toBe(1299);
    expect(by["2026-12-06"].value).toBe(0);
    expect(by["2026-12-20"].future).toBe(true);
  });

  it("counts no-spend days and streaks up to today", () => {
    expect(cal.noSpendDays).toBe(5); // 3, 4, 5, 6, 7
    expect(cal.streak).toBe(5);
    expect(cal.longestStreak).toBe(5);
    const later = monthCalendar(data, "2026-12", "2026-12-21");
    expect(later.streak).toBe(1); // 21st
    expect(later.longestStreak).toBe(17); // 3rd to 19th
  });
});

describe("spreadsheet export", () => {
  it("writes semicolon CSV with decimal commas, oldest first, and keeps formulas out", () => {
    const csv = toCsv([
      tx({ date: "2026-12-05", amount: -6000, merchant: "Ambar; Beograd", categoryId: "dining", owedBack: 4000, owedBy: "Marko" }),
      tx({ date: "2026-12-01", amount: -1234.5, merchant: "=HYPERLINK(1)", note: 'He said "hi"', description: "POS MAXI" }),
    ]);
    expect(csv.startsWith("﻿Date;Place;Category;Amount (RSD)")).toBe(true);
    const lines = csv.trim().split("\r\n");
    expect(lines).toHaveLength(3);
    expect(lines[1]).toBe(`2026-12-01;'=HYPERLINK(1);Groceries;-1234,50;1234,50;;;Card;Bank;"He said ""hi""";POS MAXI`);
    expect(lines[2]).toBe(`2026-12-05;"Ambar; Beograd";Restaurants & cafés;-6000,00;2000,00;4000,00;Marko;Card;Bank;;`);
  });
});
