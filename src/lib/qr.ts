// Reading QR codes from a picture, and making sense of what they hold.
//
// Two kinds matter for spending in Serbia:
// - Fiscal receipts: every shop receipt carries a QR with a link to
//   suf.purs.gov.rs/v/?vl=... The vl value is the tax office's verification
//   data, and it holds the receipt's total and time, so those are read here
//   without going online.
// - NBS IPS payment slips (bills): "K:PR|V:01|C:1|R:...|N:...|I:RSD...|..."
//   with the payee, amount and purpose.
// Anything else is shown as a link or plain text.

export interface FiscalQr {
  kind: "fiscal";
  url: string;
  /** "XXXXXXXX-XXXXXXXX-123", the number printed on the receipt. Also used to spot a receipt saved twice. */
  receiptNumber: string;
  /** Total in RSD, or null when the code couldn't be read. */
  total: number | null;
  /** YYYY-MM-DD in Serbian time, or null when the code couldn't be read. */
  date: string | null;
  /** 0 normal, 1 pro forma, 2 copy, 3 training, 4 advance. */
  invoiceType: number | null;
  /** 0 sale, 1 refund. */
  transactionType: number | null;
}

export interface IpsQr {
  kind: "ips";
  payee: string;
  amount: number | null;
  purpose: string;
  account: string;
}

export interface UrlQr {
  kind: "url";
  url: string;
}

export interface TextQr {
  kind: "text";
  text: string;
}

export type QrContent = FiscalQr | IpsQr | UrlQr | TextQr;

const FISCAL_HOSTS = new Set(["suf.purs.gov.rs"]);

export function parseQr(raw: string): QrContent {
  const text = raw.trim();
  const fiscal = parseFiscalUrl(text);
  if (fiscal) return fiscal;
  const ips = parseIps(text);
  if (ips) return ips;
  if (/^https?:\/\//i.test(text)) {
    try {
      return { kind: "url", url: new URL(text).href };
    } catch {
      // fall through to plain text
    }
  }
  return { kind: "text", text };
}

// ------------------------------------------------------------------ fiscal

export function parseFiscalUrl(text: string): FiscalQr | null {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || !FISCAL_HOSTS.has(url.hostname.toLowerCase())) return null;
  // Read vl from the raw query: URLSearchParams would turn base64's "+" into a space.
  const m = /[?&]vl=([^&#]*)/.exec(url.search);
  if (!m) return null;
  let vl: string;
  try {
    vl = decodeURIComponent(m[1]).replace(/ /g, "+");
  } catch {
    return null;
  }
  const decoded = decodeVl(vl);
  if (!decoded) return null;
  return { kind: "fiscal", url: url.href, ...decoded };
}

/**
 * Verification data layout (TaxCore): version (1 byte), requested by (8, ASCII),
 * signed by (8, ASCII), total counter (4, LE), transaction type counter (4, LE),
 * total amount (8, LE, in 1/10000 RSD), time (8, LE, ms since 1970 UTC),
 * invoice type (1), transaction type (1), then buyer ID, encrypted data,
 * signature and hash. Amount and date are only kept when they look sane, so a
 * different layout leaves them empty instead of filling in nonsense.
 */
export function decodeVl(vl: string): Omit<FiscalQr, "kind" | "url"> | null {
  let bytes: Uint8Array;
  try {
    const bin = atob(vl);
    bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
  if (bytes.length < 43) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ascii = (from: number, len: number) => String.fromCharCode(...bytes.subarray(from, from + len));
  const requestedBy = ascii(1, 8);
  const signedBy = ascii(9, 8);
  if (!/^[A-Z0-9]{8}$/i.test(requestedBy) || !/^[A-Z0-9]{8}$/i.test(signedBy)) return null;
  const totalCounter = view.getUint32(17, true);
  const amount = Number(view.getBigUint64(25, true)) / 10000;
  const ms = Number(view.getBigUint64(33, true));
  const invoiceType = bytes[41];
  const transactionType = bytes[42];

  const sane = (n: number, lo: number, hi: number) => Number.isFinite(n) && n >= lo && n <= hi;
  const total = sane(amount, 0, 100_000_000) ? Math.round(amount * 100) / 100 : null;
  // Fiscalization 2.0 started in 2022; allow a day ahead for clock skew.
  const date = sane(ms, Date.UTC(2021, 0, 1), Date.now() + 86_400_000) ? belgradeDate(ms) : null;

  return {
    receiptNumber: `${requestedBy}-${signedBy}-${totalCounter}`,
    total,
    date,
    invoiceType: invoiceType <= 4 ? invoiceType : null,
    transactionType: transactionType <= 1 ? transactionType : null,
  };
}

/** Calendar date in Serbia for a moment in time. */
export function belgradeDate(ms: number): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Belgrade",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(ms));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

// --------------------------------------------------------------------- IPS

export function parseIps(text: string): IpsQr | null {
  if (!/^K:(PR|PT|PK|EK)\|/.test(text)) return null;
  const fields = new Map<string, string>();
  for (const part of text.split("|")) {
    const i = part.indexOf(":");
    if (i > 0) fields.set(part.slice(0, i), part.slice(i + 1));
  }
  const amountText = fields.get("I") ?? "";
  const am = /^RSD(\d+(?:,\d{1,2})?)$/.exec(amountText);
  const amount = am ? Number(am[1].replace(",", ".")) : null;
  // N can hold the payee's name and address on separate lines; the first line is the name.
  const payee = (fields.get("N") ?? "").split(/\r?\n/)[0].trim();
  return {
    kind: "ips",
    payee,
    amount: amount != null && amount > 0 ? amount : null,
    purpose: (fields.get("S") ?? "").trim(),
    account: fields.get("R") ?? "",
  };
}

// ----------------------------------------------------------------- reading

interface Detector {
  detect(source: ImageBitmapSource): Promise<{ rawValue: string }[]>;
}

/**
 * Finds a QR code in a picture. Uses the phone's own barcode reader when the
 * browser has one (Chrome on Android does), and jsQR otherwise or when that
 * finds nothing. Returns null when there's no readable code.
 */
export async function readQrFromImage(file: Blob): Promise<string | null> {
  const bitmap = await createImageBitmap(file);
  try {
    const BD = (globalThis as { BarcodeDetector?: new (o: { formats: string[] }) => Detector }).BarcodeDetector;
    if (BD) {
      try {
        const found = await new BD({ formats: ["qr_code"] }).detect(bitmap);
        if (found[0]?.rawValue) return found[0].rawValue;
      } catch {
        // Not supported on this device after all; jsQR below.
      }
    }
    const { default: jsQR } = await import("jsqr");
    // Big photos are slow to scan and small ones lose detail, so try a few sizes.
    const longest = Math.max(bitmap.width, bitmap.height);
    const sizes = [...new Set([Math.min(longest, 2000), 1200, 800].filter((s) => s <= longest))];
    for (const size of sizes) {
      const scale = size / longest;
      const w = Math.max(1, Math.round(bitmap.width * scale));
      const h = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) break;
      ctx.drawImage(bitmap, 0, 0, w, h);
      const img = ctx.getImageData(0, 0, w, h);
      const code = jsQR(img.data, w, h, { inversionAttempts: "attemptBoth" });
      if (code?.data) return code.data;
    }
    return null;
  } finally {
    bitmap.close();
  }
}

/** The fiscal receipt QR code in a photo of a receipt, or null when there's none that can be read. */
export async function readFiscalQr(photo: Blob): Promise<FiscalQr | null> {
  const raw = await readQrFromImage(photo).catch(() => null);
  const qr = raw == null ? null : parseQr(raw);
  return qr?.kind === "fiscal" ? qr : null;
}
