const rsd = new Intl.NumberFormat("sr-Latn-RS", {
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
});
const rsd2 = new Intl.NumberFormat("sr-Latn-RS", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/** 12345.6 -> "12.346 RSD" */
export function fmt(amount: number, decimals = false): string {
  return `${(decimals ? rsd2 : rsd).format(amount)} RSD`;
}

/** Parses Serbian-formatted numbers such as "28.286,75" or "1.200" -> 28286.75 / 1200. */
export function parseSerbianNumber(text: string): number | null {
  const cleaned = text.replace(/\s|RSD|din\.?/gi, "");
  if (!cleaned) return null;
  const normalized = cleaned.replace(/\./g, "").replace(",", ".");
  const n = Number(normalized);
  return Number.isFinite(n) ? n : null;
}

/** Rounds to whole para (2 decimals) so sums of floats compare cleanly. */
export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** Parses what people type for an amount: "1.299,50", "1299.5" or "1 299". */
export function parseAmount(text: string): number {
  const t = text.replace(/\s/g, "");
  if (!t) return NaN;
  // Both separators: the last one is the decimal mark.
  if (t.includes(",") && t.includes(".")) {
    return t.lastIndexOf(",") > t.lastIndexOf(".") ? Number(t.replace(/\./g, "").replace(",", ".")) : Number(t.replace(/,/g, ""));
  }
  if (t.includes(",")) return Number(t.replace(",", "."));
  // A lone dot followed by exactly three digits is a thousands separator ("1.200").
  if (/^\d{1,3}(\.\d{3})+$/.test(t)) return Number(t.replace(/\./g, ""));
  return Number(t);
}
