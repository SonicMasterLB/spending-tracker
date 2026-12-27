import { merchantKey, type Receipt, type Transaction } from "../db";
import { budgetStatus, hasBudgets, type BudgetLine, type Budgets } from "./budgets";
import { category } from "./categories";
import { addDays, addMonths, daysBetween, monthKey } from "./dates";
import { round2 } from "./money";
import { byCategory, byMerchant, inRange, spendValue, totalSpend } from "./reports";

export interface Subscription {
  /** merchantKey of the merchant, used to remember what you decided about it. */
  key: string;
  merchant: string;
  categoryId: string;
  amount: number;
  cadence: "monthly" | "yearly";
  monthlyCost: number;
  lastDate: string;
  nextDate: string;
  charges: number;
}

/** What you told the app about a recurring charge. Stored in settings under "subscriptionStatus". */
export interface SubStatus {
  status: "ignored" | "cancelled";
  /** YYYY-MM-DD you marked it. */
  at: string;
}
export type SubStatusMap = Record<string, SubStatus>;

// Groceries, fuel or coffee bought on a similar day each month aren't subscriptions.
const RECURRING_CATEGORIES = new Set(["subscriptions", "utilities", "entertainment", "other", "personal", "fees"]);

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** Same day of the month, n months later; the 31st becomes the month's last day where needed. */
export function addMonthsToDate(date: string, n: number): string {
  const month = addMonths(date.slice(0, 7), n);
  const day = Number(date.slice(8, 10));
  const last = Number(addDays(`${addMonths(month, 1)}-01`, -1).slice(8, 10));
  return `${month}-${String(Math.min(day, last)).padStart(2, "0")}`;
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
  for (const [key, list] of groups) {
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
      key,
      merchant: last.merchant,
      categoryId: last.categoryId,
      amount,
      cadence,
      monthlyCost: round2(cadence === "monthly" ? amount : amount / 12),
      lastDate: last.date,
      nextDate: addMonthsToDate(last.date, cadence === "monthly" ? 1 : 12),
      charges: similar.length,
    });
  }
  return out.sort((a, b) => b.monthlyCost - a.monthlyCost);
}

export interface SubscriptionView {
  /** Still running, including ones you cancelled that charged again. */
  active: Subscription[];
  /** You marked them cancelled and nothing has been charged since. */
  cancelled: Subscription[];
  /** You said these aren't recurring charges. */
  ignored: Subscription[];
  /** Marked cancelled, but a charge came after that. */
  stillCharging: Subscription[];
  /** Active charges expected in the next 7 days, soonest first. */
  upcoming: Subscription[];
}

export function classifySubscriptions(subs: Subscription[], statuses: SubStatusMap, todayStr: string): SubscriptionView {
  const view: SubscriptionView = { active: [], cancelled: [], ignored: [], stillCharging: [], upcoming: [] };
  for (const s of subs) {
    const st = statuses[s.key];
    if (st?.status === "ignored") view.ignored.push(s);
    else if (st?.status === "cancelled" && s.lastDate <= st.at) view.cancelled.push(s);
    else {
      if (st?.status === "cancelled") view.stillCharging.push(s);
      view.active.push(s);
    }
  }
  const soon = addDays(todayStr, 7);
  view.upcoming = view.active
    .filter((s) => s.nextDate >= todayStr && s.nextDate <= soon)
    .sort((a, b) => a.nextDate.localeCompare(b.nextDate));
  return view;
}

export interface Tip {
  title: string;
  detail: string;
  /** Rough yearly amount at stake, for sorting. */
  yearly: number;
}

const n0 = (v: number) => Math.round(v).toLocaleString("sr-Latn-RS");

export interface TipOptions {
  budgets?: Budgets | null;
  subStatus?: SubStatusMap;
}

/** Rule-based tips that need no API call. Claude's suggestions go deeper. */
export function localTips(txs: Transaction[], todayStr: string, opts: TipOptions = {}): Tip[] {
  const tips: Tip[] = [];
  const last30 = inRange(txs, addDays(todayStr, -29), todayStr);
  const prev90 = inRange(txs, addDays(todayStr, -119), addDays(todayStr, -30));
  const havePrev = txs.some((t) => t.date <= addDays(todayStr, -119));

  const subs = classifySubscriptions(detectSubscriptions(txs, todayStr), opts.subStatus ?? {}, todayStr);

  // Budgets you set, for the month in progress.
  if (hasBudgets(opts.budgets)) {
    const pace: BudgetLine[] = [];
    for (const b of budgetStatus(txs, opts.budgets, monthKey(todayStr), todayStr, subs.active)) {
      const name = b.key === "total" ? "Monthly budget" : `${b.label} budget`;
      if (b.state === "over") {
        tips.push({
          title: `${name}: ${n0(b.spent - b.limit)} RSD over`,
          detail: `${n0(b.spent)} RSD spent this month against ${n0(b.limit)} RSD.`,
          yearly: (b.spent - b.limit) * 12 + 1e6, // a broken budget goes first
        });
      } else if (b.state === "warn" && b.projected != null && b.projected > b.limit) {
        pace.push(b);
      }
    }
    if (pace.length === 1) {
      const b = pace[0];
      tips.push({
        title: `${b.key === "total" ? "Monthly budget" : `${b.label} budget`} is on pace to run over`,
        detail: `${n0(b.spent)} of ${n0(b.limit)} RSD used. At this pace the month ends near ${n0(b.projected!)} RSD.${b.perDay != null ? ` Keep to about ${n0(b.perDay)} RSD a day to stay inside it.` : ""}`,
        yearly: (b.projected! - b.limit) * 12 + 5e5,
      });
    } else if (pace.length > 1) {
      tips.push({
        title: `${pace.length} budgets are on pace to run over`,
        detail: pace.map((b) => `${b.label}: heading for ${n0(b.projected!)} of ${n0(b.limit)} RSD`).join(". ") + ".",
        yearly: pace.reduce((s, b) => s + (b.projected! - b.limit) * 12, 0) + 5e5,
      });
    }
  }

  // Categories running well above their usual level.
  if (havePrev) {
    const now = new Map(byCategory(last30).map((s) => [s.key, s.value]));
    const before = new Map(byCategory(prev90).map((s) => [s.key, s.value / 3]));
    for (const [id, value] of now) {
      const usual = before.get(id) ?? 0;
      if (value - usual >= 2000 && value >= usual * 1.25) {
        tips.push({
          title: `${category(id).name} is up ${usual ? Math.round((value / usual - 1) * 100) + "%" : "sharply"}`,
          detail: `${n0(value)} RSD in the last 30 days against a usual ${n0(usual)} RSD.`,
          yearly: (value - usual) * 12,
        });
      }
    }
  }

  // Frequent small purchases add up.
  for (const m of byMerchant(last30)) {
    if (m.count >= 6 && m.total / m.count <= 1500) {
      tips.push({
        title: `${m.count} visits to ${m.merchant} in 30 days`,
        detail: `Small amounts, ${n0(m.total)} RSD in total. At this pace that's about ${n0(m.total * 12)} RSD a year.`,
        yearly: m.total * 12,
      });
    }
  }

  // Delivery is usually the easiest cut.
  const delivery = byCategory(last30).find((s) => s.key === "delivery");
  if (delivery && delivery.value >= 3000) {
    tips.push({
      title: "Food delivery",
      detail: `${n0(delivery.value)} RSD in 30 days. Halving it saves about ${n0(delivery.value * 6)} RSD a year.`,
      yearly: delivery.value * 6,
    });
  }

  for (const s of subs.stillCharging) {
    tips.push({
      title: `${s.merchant} charged again after you cancelled`,
      detail: `${n0(s.amount)} RSD on ${s.lastDate}. Check that the cancellation went through, or ask for a refund.`,
      yearly: s.monthlyCost * 12 + 1e6,
    });
  }
  for (const s of subs.active) {
    if (subs.stillCharging.includes(s)) continue;
    tips.push({
      title: `${s.categoryId === "subscriptions" ? "Subscription" : "Recurring"}: ${s.merchant}`,
      detail: `${n0(s.amount)} RSD ${s.cadence === "monthly" ? "a month" : "a year"}, next charge around ${s.nextDate}. Still using it?`,
      yearly: s.monthlyCost * 12,
    });
  }

  return tips.sort((a, b) => b.yearly - a.yearly);
}

/** Compact picture of the data for Claude: totals, not the raw history. */
export function buildSummary(txs: Transaction[], receipts: Receipt[], todayStr: string, opts: TipOptions = {}) {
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
  // What you returned isn't something you buy.
  const recentReceipts = receipts.filter((r) => !r.refund && r.date >= addDays(todayStr, -89));
  const items = new Map<string, { total: number; count: number; categoryId: string }>();
  for (const r of recentReceipts)
    for (const it of r.items) {
      const k = it.name.toLowerCase();
      const cur = items.get(k) ?? { total: 0, count: 0, categoryId: it.categoryId };
      cur.total += it.total;
      cur.count += it.quantity || 1;
      items.set(k, cur);
    }

  const subs = classifySubscriptions(detectSubscriptions(txs, todayStr), opts.subStatus ?? {}, todayStr);

  return {
    today: todayStr,
    currency: "RSD",
    dataFrom: txs.length ? txs.reduce((m, t) => (t.date < m ? t.date : m), txs[0].date) : null,
    months,
    topMerchantsLast90Days: byMerchant(recent).slice(0, 20),
    subscriptions: subs.active.map((s) => ({
      merchant: s.merchant,
      amount: s.amount,
      cadence: s.cadence,
      ...(subs.stillCharging.includes(s) ? { note: "user cancelled it, but it charged again" } : {}),
    })),
    ...(subs.cancelled.length ? { cancelledSubscriptions: subs.cancelled.map((s) => s.merchant) } : {}),
    ...(hasBudgets(opts.budgets)
      ? {
          budgetsThisMonth: budgetStatus(txs, opts.budgets, thisMonth, todayStr, subs.active).map((b) => ({
            budget: b.key,
            limit: b.limit,
            spent: b.spent,
            projected: b.projected,
          })),
        }
      : {}),
    topReceiptItemsLast90Days: [...items]
      .map(([name, v]) => ({ name, total: round2(v.total), count: v.count, categoryId: v.categoryId }))
      .sort((a, b) => b.total - a.total)
      .slice(0, 30),
    cashReceiptsCount: recentReceipts.filter((r) => r.paymentMethod === "cash").length,
  };
}
