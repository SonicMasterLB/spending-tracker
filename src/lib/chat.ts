import type Anthropic from "@anthropic-ai/sdk";
import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import * as z from "zod/v4";
import { db } from "../db";
import { CATEGORY_IDS, categoryList, category } from "./categories";
import { getClient, MODEL } from "./claude";
import { monthKey, startOfWeek, today } from "./dates";
import { buildSummary } from "./insights";
import { round2 } from "./money";
import { spendValue } from "./reports";

export interface ChatTurn {
  role: "user" | "assistant";
  text: string;
}

const MAX_ROWS = 200;

const queryTransactions = betaZodTool({
  name: "query_transactions",
  description:
    "List individual transactions matching filters, newest first. Amounts are signed RSD (negative = money out). Use for specific purchases, merchants or dates.",
  inputSchema: z.object({
    from: z.string().optional().describe("Start date YYYY-MM-DD, inclusive"),
    to: z.string().optional().describe("End date YYYY-MM-DD, inclusive"),
    categoryId: z.enum(CATEGORY_IDS).optional(),
    merchantContains: z.string().optional().describe("Case-insensitive text to find in merchant or description"),
    limit: z.number().optional().describe(`Max rows, default 50, max ${MAX_ROWS}`),
  }),
  run: async ({ from, to, categoryId, merchantContains, limit }) => {
    const needle = merchantContains?.toLowerCase();
    const rows = await db.transactions
      .orderBy("date")
      .reverse()
      .filter(
        (t) =>
          (!from || t.date >= from) &&
          (!to || t.date <= to) &&
          (!categoryId || t.categoryId === categoryId) &&
          (!needle || t.merchant.toLowerCase().includes(needle) || t.description.toLowerCase().includes(needle)),
      )
      .limit(Math.min(limit ?? 50, MAX_ROWS))
      .toArray();
    if (!rows.length) return "No matching transactions.";
    return rows
      .map((t) => `${t.date} | ${t.amount} | ${t.merchant} | ${t.categoryId} | ${t.source}${t.receiptId ? " | has receipt" : ""}`)
      .join("\n");
  },
});

const spendingSummary = betaZodTool({
  name: "spending_summary",
  description:
    "Total spending in a date range grouped by category, merchant, month, week or day. Excludes income, transfers and cash withdrawals; refunds reduce totals.",
  inputSchema: z.object({
    from: z.string().describe("Start date YYYY-MM-DD, inclusive"),
    to: z.string().describe("End date YYYY-MM-DD, inclusive"),
    groupBy: z.enum(["category", "merchant", "month", "week", "day"]),
  }),
  run: async ({ from, to, groupBy }) => {
    const txs = await db.transactions.where("date").between(from, to, true, true).toArray();
    const groups = new Map<string, { total: number; count: number }>();
    for (const t of txs) {
      const v = spendValue(t);
      if (v === 0) continue;
      const key =
        groupBy === "category"
          ? category(t.categoryId).name
          : groupBy === "merchant"
            ? t.merchant
            : groupBy === "month"
              ? monthKey(t.date)
              : groupBy === "week"
                ? `week of ${startOfWeek(t.date)}`
                : t.date;
      const g = groups.get(key) ?? { total: 0, count: 0 };
      g.total += v;
      g.count += 1;
      groups.set(key, g);
    }
    const sorted = [...groups].sort((a, b) =>
      groupBy === "category" || groupBy === "merchant" ? b[1].total - a[1].total : a[0].localeCompare(b[0]),
    );
    const total = sorted.reduce((s, [, g]) => s + g.total, 0);
    return [
      `Total spending ${from}..${to}: ${round2(total)} RSD`,
      ...sorted.map(([k, g]) => `${k}: ${round2(g.total)} RSD (${g.count} transactions)`),
    ].join("\n");
  },
});

const searchReceiptItems = betaZodTool({
  name: "search_receipt_items",
  description:
    "Search line items on scanned receipts (e.g. 'mleko', 'coffee', 'pivo'). Receipts may be in Serbian Cyrillic or Latin; try both spellings if the first search finds nothing.",
  inputSchema: z.object({
    query: z.string().describe("Text to find in item names, case-insensitive"),
    from: z.string().optional(),
    to: z.string().optional(),
  }),
  run: async ({ query, from, to }) => {
    const q = query.toLowerCase();
    const receipts = await db.receipts.toArray();
    const hits: string[] = [];
    for (const r of receipts) {
      if ((from && r.date < from) || (to && r.date > to)) continue;
      for (const it of r.items)
        if (it.name.toLowerCase().includes(q))
          hits.push(`${r.date} | ${r.merchant} | ${it.name} | qty ${it.quantity} | ${it.total} RSD${r.refund ? " | returned, money back" : ""}`);
    }
    return hits.length ? hits.slice(0, MAX_ROWS).join("\n") : "No matching receipt items.";
  },
});

const SYSTEM = `You are the assistant inside a personal spending tracker used by one person in Serbia. Answer questions about their own spending using the tools; don't guess numbers you can look up. Amounts are RSD.

Data model:
- Transactions come from NLB bank statements (source nlb), scanned receipts (source receipt, often cash) and manual entries.
- Spending excludes income, transfers and cash withdrawals. An ATM withdrawal is not spending; the cash receipts scanned afterwards are.
- A card receipt matched to a bank row is the same purchase, counted once, with item detail available.

Categories:
${categoryList()}

Answer briefly and concretely, in the language the user writes in. Lead with the number they asked for. When suggesting savings, name specific cheaper alternatives.`;

/** How many earlier turns go to Claude with each question; older ones stay on screen only. */
const HISTORY_SENT = 20;

/**
 * Answers one question. `onText` gets the answer text so far while it streams in;
 * if Claude goes on to look something up, the next step's text replaces it.
 */
export async function ask(history: ChatTurn[], question: string, onText?: (soFar: string) => void): Promise<string> {
  const client = await getClient();
  const [txs, receipts] = await Promise.all([db.transactions.toArray(), db.receipts.toArray()]);
  const overview = JSON.stringify(buildSummary(txs, receipts, today()));

  const messages: Anthropic.Beta.BetaMessageParam[] = [
    ...history.slice(-HISTORY_SENT).map((t) => ({ role: t.role, content: t.text })),
    { role: "user", content: question },
  ];

  const runner = client.beta.messages.toolRunner({
    model: MODEL,
    max_tokens: 16000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "low" },
    // Caches everything up to the newest message, so each lookup step of one
    // question re-reads the earlier steps from cache instead of paying full price.
    cache_control: { type: "ephemeral" },
    thread: false,
    max_iterations: 8,
    stream: true,
    system: [
      { type: "text", text: SYSTEM },
      { type: "text", text: `Overview of the data:\n${overview}`, cache_control: { type: "ephemeral" } },
    ],
    tools: [queryTransactions, spendingSummary, searchReceiptItems],
    messages,
  });

  let final: Anthropic.Beta.BetaMessage | undefined;
  for await (const stream of runner) {
    if (onText) stream.on("text", (_delta, snapshot) => onText(snapshot));
    final = await stream.finalMessage();
  }
  if (!final) return "No answer came back. Try asking again.";

  if (final.stop_reason === "refusal") return "Claude declined to answer that one.";
  const text = final.content
    .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
    .map((b) => b.text)
    .join("\n")
    .trim();
  return text || "No answer came back. Try asking again.";
}
