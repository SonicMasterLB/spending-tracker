import Dexie, { type EntityTable } from "dexie";

export type TxSource = "nlb" | "receipt" | "manual";
export type PaymentMethod = "card" | "cash" | "unknown";

export interface Transaction {
  id?: number;
  /** Booking date, YYYY-MM-DD. */
  date: string;
  /** Signed amount in RSD: negative is money out, positive is money in. */
  amount: number;
  /** Raw text from the bank statement or receipt. */
  description: string;
  /** Short readable merchant name, e.g. "Maxi" or "Wolt". */
  merchant: string;
  categoryId: string;
  source: TxSource;
  paymentMethod: PaymentMethod;
  /** Same bank row imported twice gets the same key, so it's skipped. */
  dedupeKey: string;
  statementId?: number;
  receiptId?: number;
  note?: string;
  /** True once the user picked the category by hand. */
  categoryLocked?: boolean;
  /** Part of a payment others owe you back (RSD, positive). It doesn't count as your spending. */
  owedBack?: number;
  /** Who owes it, as you typed it, e.g. "Marko" or "Ana, Jovan". */
  owedBy?: string;
  /** Date (YYYY-MM-DD) they paid you back. */
  owedSettled?: string;
}

export interface ReceiptItem {
  name: string;
  quantity: number;
  unitPrice: number;
  total: number;
  categoryId: string;
}

export interface Receipt {
  id?: number;
  date: string;
  merchant: string;
  total: number;
  paymentMethod: PaymentMethod;
  items: ReceiptItem[];
  /** Compressed JPEG of the photo. */
  image?: Blob;
  transactionId?: number;
  createdAt: string;
  /** Number of a Serbian fiscal receipt read from its QR code, so the same one isn't saved twice. */
  fiscalNumber?: string;
  /** Money back rather than a purchase. The total is positive either way. */
  refund?: boolean;
  /** dedupeKey of the bank row a refund was matched to, so it finds that row again if the statement is removed and reimported. */
  bankKey?: string;
}

export interface Statement {
  id?: number;
  /** YYYY-MM */
  month: string;
  openingBalance: number;
  closingBalance: number | null;
  /** True when opening + credits - debits matched the closing balance. */
  reconciled: boolean;
  importedAt: string;
  fileName: string;
  transactionCount: number;
}

/** Merchant -> category the user chose; beats Claude's guess on later imports. */
export interface Rule {
  merchant: string;
  categoryId: string;
}

export interface Setting {
  key: string;
  value: unknown;
}

export const db = new Dexie("spending") as Dexie & {
  transactions: EntityTable<Transaction, "id">;
  receipts: EntityTable<Receipt, "id">;
  statements: EntityTable<Statement, "id">;
  rules: EntityTable<Rule, "merchant">;
  settings: EntityTable<Setting, "key">;
};

db.version(1).stores({
  transactions: "++id, date, categoryId, merchant, source, &dedupeKey, statementId, receiptId",
  receipts: "++id, date, merchant, transactionId",
  statements: "++id, month",
  rules: "merchant",
  settings: "key",
});

export async function getSetting<T>(key: string, fallback: T): Promise<T> {
  const row = await db.settings.get(key);
  return row ? (row.value as T) : fallback;
}

export async function setSetting(key: string, value: unknown): Promise<void> {
  await db.settings.put({ key, value });
}

export function merchantKey(merchant: string): string {
  return merchant.trim().toLowerCase();
}
