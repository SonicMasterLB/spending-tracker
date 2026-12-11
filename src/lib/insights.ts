import { merchantKey, type Receipt, type Transaction } from "../db";
import { category } from "./categories";
import { addDays, addMonths, daysBetween, monthKey } from "./dates";
import { round2 } from "./money";
import { byCategory, byMerchant, inRange, spendValue, totalSpend } from "./reports";

export interface Subscription {
  merchant: string;
  categoryId: string;
  amount: number;
  cadence: "monthly" | "yearly";
  monthlyCost: number;
  lastDate: string;
  nextDate: string;
  charges: number;
}

// Groceries, fuel or coffee bought on a similar day each month aren't subscriptions.
const RECURRING_CATEGORIES = new Set(["subscriptions", "utilities", "entertainment", "other", "personal", "fees"]);

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/**
 * Recurring charges: the same merchant, a similar amount (within 15%), at
 * roughly monthly or yearly gaps, and still active.
 */
export function detectSubscriptions(txs: Transaction[], todayStr: string): Subscription[] {
  const groups = new Map<string, Transaction[]>();
  for (const t of txs) {
    if (t.amount >= 0 || spendValue(t) <= 0 || !RECURRING_CATEGORIES.has(t.categoryId)) continue;
    const k = merchantKey(t.merchant);
    groups.set(k, [...(groups.get(k) ?? []), t]);
  }

  const out: Subscription[] = [];
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    list.sort((a, b) => a.date.localeCompare(b.date));
    const amounts = list.map((t) => -t.amount);
    const med = median(amounts);
    const similar = list.filter((t) => Math.abs(-t.amount - med) <= med * 0.15);
    // Outside "subscriptions", ask for three charges before calling it recurring.
    if (similar.length < (list[0].categoryId === "subscriptions" ? 2 : 3)) continue;

    const gaps = similar.slice(1).map((t, i) => daysBetween(similar[i].date, t.date));
    const g = median(gaps);
    let cadence: Subscription["cadence"] | null = null;
    if (g >= 26 && g <= 35 && gaps.every((x) => x >= 20 && x <= 40)) cadence = "monthly";
    else if (g >= 350 && g <= 380) cadence = "yearly";
    if (!cadence) continue;

    const last = similar[similar.length - 1];
    const period = cadence === "monthly" ? 31 : 366;
    if (daysBetween(last.date, todayStr) > period + 15) continue; // looks cancelled

    const amount = -last.amount;
    out.push({
      merchant: last.merchant,
      categoryId: last.categoryId,
      amount,
      cadence,
      monthlyCost: round2(cadence === "monthly" ? amount : amount / 12),
      lastDate: last.date,
      nextDate: addDays(last.date, cadence === "monthly" ? 30 : 365),
      charges: similar.length,
    });
  }
  return out.sort((a, b) => b.monthlyCost - a.monthlyCost);
}

export interface Tip {
  title: string;
  detail: string;
  /** Rough yearly amount at stake, for sorting. */
  yearly: number;
}

/** Rule-based tips that need no API call. Claude's suggestions go deeper. */
export function localTips(txs: Transaction[], todayStr: string): Tip[] {
  const tips: Tip[] = [];
  const last30 = inRange(txs, addDays(todayStr, -29), todayStr);
  const prev90 = inRange(txs, addDays(todayStr, -119), addDays(todayStr, -30));
  const havePrev = txs.some((t) => t.date <= addDays(todayStr, -119));

  // Categories running well above their usual level.
  if (havePrev) {
    const now = new Map(byCategory(last30).map((s) => [s.key, s.value]));
    const before = new Map(byCategory(prev90).map((s) => [s.key, s.value / 3]));
    for (const [id, value] of now) {
      const usual = before.get(id) ?? 0;
      if (value - usual >= 2000 && value >= usual * 1.25) {
        tips.push({
          title: `${category(id).name} is up ${usual ? Math.round((value / usual - 1) * 100) + "%" : "sharply"}`,
          detail: `${Math.round(value).toLocaleString("sr-Latn-RS")} RSD in the last 30 days against a usual ${Math.round(usual).toLocaleString("sr-Latn-RS")} RSD.`,
          yearly: (value - usual) * 12,
        });
      }
    }
  }

  // Frequent small purchases add up.
  for (const m of byMerchant(last30)) {
    if (m.count >= 6 && m.total / m.count <= 1500) {
      tips.push({
        title: `${m.count} visits to ${m.merchant} this month`,
        detail: `Small amounts, ${Math.round(m.total).toLocaleString("sr-Latn-RS")} RSD in total. At this pace that's about ${Math.round(m.total * 12).toLocaleString("sr-Latn-RS")} RSD a year.`,
        yearly: m.total * 12,
      });
    }
  }

  // Delivery is usually the easiest cut.
  const delivery = byCategory(last30).find((s) => s.key === "delivery");
  if (delivery && delivery.value >= 3000) {
    tips.push({
      title: "Food delivery",
      detail: `${Math.round(delivery.value).toLocaleString("sr-Latn-RS")} RSD in 30 days. Halving it saves about ${Math.round(delivery.value * 6).toLocaleString("sr-Latn-RS")} RSD a year.`,
      yearly: delivery.value * 6,
    });
  }

  for (const s of detectSubscriptions(txs, todayStr)) {
    tips.push({
      title: `${s.categoryId === "subscriptions" ? "Subscription" : "Recurring"}: ${s.merchant}`,
      detail: `${Math.round(s.amount).toLocaleString("sr-Latn-RS")} RSD ${s.cadence === "monthly" ? "a month" : "a year"}, next charge around ${s.nextDate}. Still using it?`,
      yearly: s.monthlyCost * 12,
    });
  }

  return tips.sort((a, b) => b.yearly - a.yearly);
}

/** Compact picture of the data for Claude: totals, not the raw history. */
export function buildSummary(txs: Transaction[], receipts: Receipt[], todayStr: string) {
  const months: Record<string, unknown> = {};
  const thisMonth = monthKey(todayStr);
  for (let i = 5; i >= 0; i--) {
    const m = addMonths(thisMonth, -i);
    const monthTx = txs.filter((t) => monthKey(t.date) === m);
    if (!monthTx.length) continue;
    months[m] = {
      totalSpend: totalSpend(monthTx),
      income: round2(monthTx.filter((t) => category(t.categoryId).kind === "income" && t.amount > 0).reduce((s, t) => s + t.amount, 0)),
      byCategory: Object.fromEntries(byCategory(monthTx).map((s) => [s.key, s.value])),
      ...(m === thisMonth ? { note: "month in progress" } : {}),
    };
  }

  const recent = inRange(txs, addDays(todayStr, -89), todayStr);
  const recentReceipts = receipts.filter((r) => r.date >= addDays(todayStr, -89));
  const items = new Map<string, { total: number; count: number; categoryId: string }>();
  for (const r of recentReceipts)
    for (const it of r.items) {
      const k = it.name.toLowerCase();
      const cur = items.get(k) ?? { total: 0, count: 0, categoryId: it.categoryId };
      cur.total += it.total;
      cur.count += it.quantity || 1;
      items.set(k, cur);
    }

  return {
    today: todayStr,
    currency: "RSD",
    dataFrom: txs.length ? txs.reduce((m, t) => (t.date < m ? t.date : m), txs[0].date) : null,
    months,
    topMerchantsLast90Days: byMerchant(recent).slice(0, 20),
    subscriptions: detectSubscriptions(txs, todayStr).map((s) => ({
      merchant: s.merchant,
      amount: s.amount,
      cadence: s.cadence,
    })),
    topReceiptItemsLast90Days: [...items]
      .map(([name, v]) => ({ name, total: round2(v.total), count: v.count, categoryId: v.categoryId }))
      .sort((a, b) => b.total - a.total)
      .slice(0, 30),
    cashReceiptsCount: recentReceipts.filter((r) => r.paymentMethod === "cash").length,
  };
}
