import type { Transaction } from "../db";
import { category } from "./categories";
import { round2 } from "./money";
import { owedPart, spendValue } from "./reports";

const SOURCE = { nlb: "Bank", receipt: "Receipt", manual: "Manual" } as const;
const PAYMENT = { card: "Card", cash: "Cash", unknown: "" } as const;

/** 1234.5 -> "1234,50": a decimal comma, as spreadsheets in Serbian expect. */
function num(n: number): string {
  return round2(n).toFixed(2).replace(".", ",");
}

function cell(v: string): string {
  // A leading =, +, - or @ would run as a formula in a spreadsheet.
  const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[;"\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/**
 * Transactions as a CSV that Excel and Google Sheets open as they are:
 * semicolon-separated with decimal commas, and a byte-order mark so Cyrillic
 * names show correctly. Oldest first.
 */
export function toCsv(txs: Transaction[]): string {
  const head = ["Date", "Place", "Category", "Amount (RSD)", "Counts as spending (RSD)", "Owed back (RSD)", "Owed by", "Payment", "Source", "Note", "Bank text"];
  const rows = [...txs]
    .sort((a, b) => a.date.localeCompare(b.date) || (a.id ?? 0) - (b.id ?? 0))
    .map((t) => {
      const owed = owedPart(t);
      return [
        t.date,
        cell(t.merchant),
        cell(category(t.categoryId).name),
        num(t.amount),
        num(spendValue(t)),
        owed ? num(owed) : "",
        owed ? cell(t.owedBy ?? "") : "",
        PAYMENT[t.paymentMethod],
        SOURCE[t.source],
        cell(t.note ?? ""),
        t.source === "nlb" ? cell(t.description) : "",
      ].join(";");
    });
  return "﻿" + [head.join(";"), ...rows].join("\r\n") + "\r\n";
}
