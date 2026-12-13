import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import * as z from "zod/v4";
import { CATEGORY_IDS, categoryList } from "./categories";
import type { ExtractedStatement } from "./reconcile";
import { getSetting } from "../db";

export const MODEL = "claude-opus-5-5";

// If a safety classifier declines a request, the API retries it on a fallback
// model inside the same call instead of failing.
const FALLBACK = {
  betas: ["server-side-fallback-2026-07-01"],
  fallbacks: "default" as const,
};

export class MissingKeyError extends Error {
  constructor() {
    super("Add your Claude API key in Settings first.");
  }
}

export async function getClient(): Promise<Anthropic> {
  const apiKey = await getSetting<string>("apiKey", "");
  if (!apiKey) throw new MissingKeyError();
  // The key lives only on this phone and requests go straight to Anthropic,
  // which is why the SDK's browser guard is turned off.
  return new Anthropic({ apiKey, dangerouslyAllowBrowser: true });
}

/** Turns SDK errors into something worth showing on a phone screen. */
export function describeError(err: unknown): string {
  if (err instanceof MissingKeyError) return err.message;
  if (err instanceof Anthropic.AuthenticationError) return "Claude rejected the API key. Check it in Settings.";
  if (err instanceof Anthropic.PermissionDeniedError) return "This API key isn't allowed to do that. Check your Console organization.";
  if (err instanceof Anthropic.RateLimitError) return "Too many requests right now. Try again in a minute.";
  if (err instanceof Anthropic.BadRequestError) {
    if (/credit balance/i.test(err.message)) return "Your API credit is used up for this month (check console.anthropic.com).";
    return `Claude couldn't process that: ${err.message}`;
  }
  if (err instanceof Anthropic.APIConnectionError) return "No connection to Claude. Are you online?";
  if (err instanceof Anthropic.APIError) return `Claude API error ${err.status}: ${err.message}`;
  return err instanceof Error ? err.message : String(err);
}

function checkRefusal(msg: { stop_reason: string | null }) {
  if (msg.stop_reason === "refusal") throw new Error("Claude declined to process this. Try a clearer photo or file.");
  if (msg.stop_reason === "max_tokens") throw new Error("The answer was cut off. Try a shorter statement (one month at a time).");
}

export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

// ---------------------------------------------------------------- statements

const categoryEnum = z.enum(CATEGORY_IDS);

const StatementSchema = z.object({
  isStatement: z.boolean().describe("false if this file is not a bank account statement"),
  month: z.string().describe("Statement month as YYYY-MM"),
  currency: z.string().describe("Account currency, e.g. RSD"),
  openingBalance: z.number().describe("Početno stanje / Initial balance"),
  closingBalance: z.number().nullable().describe("Novo stanje / New balance, null if not shown"),
  rows: z.array(
    z.object({
      date: z.string().describe("YYYY-MM-DD the money was actually spent or received (see instructions)"),
      bookingDate: z.string().describe("YYYY-MM-DD from the Datum knjiženja column"),
      description: z.string().describe("Full Opis text, all lines joined with spaces"),
      credit: z.number().nullable().describe("Priliv / Credits amount, null if empty"),
      debit: z.number().nullable().describe("Odliv / Debits amount, null if empty"),
      balance: z.number().nullable().describe("Saldo / Balance after this row, null if empty"),
      merchant: z.string().describe("Short readable merchant or counterparty name"),
      categoryId: categoryEnum,
    }),
  ),
});

const STATEMENT_PROMPT = `This is a monthly current-account statement from NLB Komercijalna banka (Serbia), titled "Izvod tekućeg računa / Current account statement". Extract every table row exactly as printed, in order, across all pages.

Columns: Datum izvršenja (currency date), Datum knjiženja (booking date), Kurs (exchange rate), Opis (description, may wrap over several lines), Priliv (credit, money in), Odliv (debit, money out), Saldo (running balance).

Rules:
- Numbers use Serbian format: "28.286,75" means 28286.75. Return plain numbers.
- Dates are DD.MM.YYYY. Return YYYY-MM-DD.
- "date": if the description contains the actual card purchase date, use it; otherwise use Datum izvršenja.
- Copy each amount exactly. Don't skip, merge or reorder rows. The app checks your numbers against the opening balance, closing balance and every running balance, so a single misread digit will be caught.
- Include rows that have only a description and balance (credit and debit both null); the app ignores them.
- merchant: a short human name, e.g. "MAXI 0123 BEOGRAD RS" -> "Maxi", "WOLT.COM" -> "Wolt". For a transfer to or from a person, use their name.
- categoryId, pick one:
${categoryList()}
  Hints: ATM / "isplata gotovine" / bankomat -> cash. Salary / zarada / plata -> income. Provizija / naknada / održavanje računa -> fees. Wolt, Glovo, Donesi -> delivery. EPS, Infostan, Yettel, MTS, A1, SBB, Telekom bills -> utilities. Netflix, Spotify, Google, Apple, YouTube, iCloud, gym memberships -> subscriptions. NIS, Petrol, Lukoil, OMV, MOL, Gazprom, parking, BusPlus, Yandex/CarGo taxi -> transport. Maxi, Idea, Lidl, Univerexport, Roda, Mercator, Aman, Tempo, Shop&Go -> groceries. Lilly, DM -> personal. Benu, apoteka -> health. Transfers between your own accounts or to savings -> transfer.`;

export async function extractStatement(pdf: Blob): Promise<ExtractedStatement> {
  const client = await getClient();
  const data = await blobToBase64(pdf);
  // A month of rows can be a long answer. The SDK refuses a non-streaming
  // request this large (it could outlast the HTTP timeout), so stream it and
  // take the finished message.
  const stream = client.beta.messages.stream({
    model: MODEL,
    max_tokens: 64000,
    betas: [...FALLBACK.betas, "structured-outputs-2025-12-15"],
    fallbacks: FALLBACK.fallbacks,
    output_config: { effort: "medium", format: betaZodOutputFormat(StatementSchema) },
    messages: [
      {
        role: "user",
        content: [
          { type: "document", source: { type: "base64", media_type: "application/pdf", data } },
          { type: "text", text: STATEMENT_PROMPT },
        ],
      },
    ],
  });
  const msg = await stream.finalMessage();
  checkRefusal(msg);
  const out = msg.parsed_output;
  if (!out) throw new Error("Claude's answer couldn't be read. Try again.");
  if (!out.isStatement) throw new Error("That file doesn't look like a bank statement.");
  return {
    month: out.month,
    currency: out.currency,
    openingBalance: out.openingBalance,
    closingBalance: out.closingBalance,
    rows: out.rows.map((r) => ({
      date: r.date,
      bookingDate: r.bookingDate,
      description: r.description,
      credit: r.credit,
      debit: r.debit,
      balance: r.balance,
      merchant: r.merchant,
      categoryId: r.categoryId,
    })),
  };
}

// ------------------------------------------------------------------ receipts

const ReceiptSchema = z.object({
  isReceipt: z.boolean().describe("false if the photo is not a shop receipt or is unreadable"),
  merchant: z.string().describe("Shop name, short and readable, e.g. Maxi, Lidl, Benu"),
  date: z.string().nullable().describe("Purchase date YYYY-MM-DD, null if not visible"),
  total: z.number().describe("Total paid (Ukupan iznos / Укупан износ)"),
  paymentMethod: z.enum(["card", "cash", "unknown"]),
  items: z.array(
    z.object({
      name: z.string().describe("Readable item name in the receipt's language, obvious abbreviations expanded"),
      quantity: z.number(),
      unitPrice: z.number(),
      total: z.number(),
      categoryId: categoryEnum,
    }),
  ),
});

export type ExtractedReceipt = z.infer<typeof ReceiptSchema>;

const RECEIPT_PROMPT = `Read this shop receipt. It is most likely a Serbian fiscal receipt (ФИСКАЛНИ РАЧУН), possibly in Cyrillic.

- Numbers may use Serbian format ("1.299,99" = 1299.99). Return plain numbers.
- paymentMethod: "card" for Платна картица / Platna kartica / Bezgotovinsko, "cash" for Готовина / Gotovina, else "unknown".
- One entry per purchased line. Skip tax summary lines (PDV/ПДВ, Ознака, Стопа) and change given (Повраћај).
- categoryId per item, pick one:
${categoryList()}`;

/** Shrinks a phone photo so the upload is small and cheap but still legible. */
export async function compressImage(file: Blob, maxSide = 1600, quality = 0.85): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const w = Math.round(bitmap.width * scale);
  const h = Math.round(bitmap.height * scale);
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, w, h);
  bitmap.close();
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Couldn't compress the photo"))), "image/jpeg", quality),
  );
}

export async function extractReceipt(jpeg: Blob): Promise<ExtractedReceipt> {
  const client = await getClient();
  const data = await blobToBase64(jpeg);
  const msg = await client.beta.messages.parse({
    model: MODEL,
    max_tokens: 16000,
    ...FALLBACK,
    output_config: { effort: "medium", format: betaZodOutputFormat(ReceiptSchema) },
    messages: [
      {
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: "image/jpeg", data } },
          { type: "text", text: RECEIPT_PROMPT },
        ],
      },
    ],
  });
  checkRefusal(msg);
  const out = msg.parsed_output;
  if (!out) throw new Error("Claude's answer couldn't be read. Try again.");
  if (!out.isReceipt) throw new Error("That photo doesn't look like a readable receipt.");
  return out;
}

// --------------------------------------------------------------- suggestions

const SuggestionsSchema = z.object({
  suggestions: z.array(
    z.object({
      title: z.string().describe("Short headline, under 60 characters"),
      detail: z.string().describe("2-3 sentences: what to change, and the concrete cheaper alternative"),
      kind: z.enum(["cut", "swap", "habit", "subscription"]),
      monthlySavingRsd: z.number().describe("Realistic estimated monthly saving in RSD"),
    }),
  ),
});

export type Suggestion = z.infer<typeof SuggestionsSchema>["suggestions"][number];

export async function getSuggestions(summary: unknown): Promise<Suggestion[]> {
  const client = await getClient();
  const msg = await client.beta.messages.parse({
    model: MODEL,
    max_tokens: 16000,
    ...FALLBACK,
    output_config: { effort: "medium", format: betaZodOutputFormat(SuggestionsSchema) },
    system:
      "You help one person in Serbia spend less without making life worse. Base every suggestion on their actual numbers. Prefer specific swaps available in Serbia (store brands, cheaper chains, cheaper plans, cooking instead of delivery) over generic advice. Never invent spending they don't have. If they set budgets, say which ones are at risk. Don't suggest cancelling something they already cancelled. Amounts are in RSD.",
    messages: [
      {
        role: "user",
        content: `Here is a summary of my spending. Give me 4 to 7 suggestions, biggest realistic saving first.\n\n${JSON.stringify(summary)}`,
      },
    ],
  });
  checkRefusal(msg);
  return msg.parsed_output?.suggestions ?? [];
}

// ------------------------------------------------------------------- reports

const REPORT_SYSTEM = `You write short spending reports for one person in Serbia, using only the numbers you are given. Plain text: no Markdown, headings or bullet symbols. At most 3 short paragraphs and about 120 words: what the period cost and how that compares with usual, what stood out (categories, places, budgets, recurring charges), and one concrete thing to do in the next period. Write amounts like "12.345 RSD". Don't invent numbers, and don't call a period in progress finished.`;

/** A few sentences on one day, week, month or year, from the same figures the Overview shows. */
export async function writeReport(periodLabel: string, data: unknown): Promise<string> {
  const client = await getClient();
  const msg = await client.beta.messages.create({
    model: MODEL,
    max_tokens: 8000,
    ...FALLBACK,
    output_config: { effort: "low" },
    system: REPORT_SYSTEM,
    messages: [{ role: "user", content: `Report for ${periodLabel}:\n${JSON.stringify(data)}` }],
  });
  checkRefusal(msg);
  const text = msg.content
    .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
    .map((b) => b.text)
    .join("\n")
    .trim();
  if (!text) throw new Error("No report came back. Try again.");
  return text;
}
