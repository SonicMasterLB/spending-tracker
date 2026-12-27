import type { PaymentMethod } from "../db";
import { addManual } from "./store";

export interface RefundInput {
  merchant: string;
  date: string;
  /** The amount that came back, as a positive number. */
  total: number;
  paymentMethod: PaymentMethod;
  categoryId: string;
  /** Fiscal receipt number from the QR code. */
  fiscalNumber: string;
}

/** Saves a refund scanned from a fiscal receipt's QR code. */
export async function saveRefund(r: RefundInput): Promise<void> {
  await addManual({
    date: r.date,
    amount: r.total,
    merchant: r.merchant,
    categoryId: r.categoryId,
    paymentMethod: r.paymentMethod === "cash" ? "cash" : "card",
    note: `Refund, fiscal receipt ${r.fiscalNumber}`,
  });
}
