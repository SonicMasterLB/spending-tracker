import { useLiveQuery } from "dexie-react-hooks";
import { useEffect, useState } from "react";
import { db } from "../db";
import { shortDate } from "../lib/dates";
import { fmt, parseAmount } from "../lib/money";
import { deleteTransaction, renameMerchant, setCategory, updateTransaction } from "../lib/store";
import { isSpend } from "../lib/categories";
import { SplitSection } from "./SplitSection";
import { CategorySelect, Sheet } from "./ui";

export const SOURCE_LABEL = { nlb: "Bank", receipt: "Receipt", manual: "Manual" } as const;
const PAYMENT_LABEL = { card: "card", cash: "cash", unknown: "payment not known" } as const;

/** One transaction: see it, correct it, recategorize it, delete it. */
export function TxSheet({ id, onClose }: { id: number; onClose: () => void }) {
  const tx = useLiveQuery(() => db.transactions.get(id), [id]);
  const receipt = useLiveQuery(async () => (tx?.receiptId != null ? db.receipts.get(tx.receiptId) : undefined), [tx?.receiptId]);
  const sameMerchantCount = useLiveQuery(
    async () => (tx ? (await db.transactions.filter((t) => t.merchant.trim().toLowerCase() === tx.merchant.trim().toLowerCase()).count()) - 1 : 0),
    [tx?.merchant],
  );
  const [note, setNote] = useState("");
  const [name, setName] = useState("");
  const [date, setDate] = useState("");
  const [amount, setAmount] = useState("");
  const [applyAll, setApplyAll] = useState(true);
  const [msg, setMsg] = useState("");
  const [imgUrl, setImgUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!tx) return;
    setNote(tx.note ?? "");
    setName(tx.merchant);
    setDate(tx.date);
    setAmount(String(Math.abs(tx.amount)).replace(".", ","));
    // Only the first load; later edits come from the inputs themselves.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tx?.id]);
  useEffect(() => {
    if (!receipt?.image) return;
    const url = URL.createObjectURL(receipt.image);
    setImgUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [receipt?.image]);

  if (!tx) return null;
  const editable = tx.source !== "nlb";
  const others = sameMerchantCount ?? 0;

  async function saveName() {
    if (!tx || !name.trim() || name.trim() === tx.merchant) return;
    const n = await renameMerchant(id, name, applyAll);
    setMsg(n > 1 ? `Renamed ${n} transactions.` : "Renamed.");
  }

  async function saveAmount() {
    if (!tx) return;
    const v = parseAmount(amount);
    if (!Number.isFinite(v) || v <= 0) return;
    await updateTransaction(id, { amount: tx.amount < 0 ? -v : v });
  }

  return (
    <Sheet title={tx.merchant} onClose={onClose}>
      <div className={`detail-amount ${tx.amount > 0 ? "pos" : ""}`}>{fmt(tx.amount, true)}</div>
      <p className="muted small">
        {shortDate(tx.date)} {tx.date.slice(0, 4)} · {SOURCE_LABEL[tx.source]} · {PAYMENT_LABEL[tx.paymentMethod]}
      </p>
      {tx.source === "nlb" && <p className="small mono">{tx.description}</p>}

      <label>
        Category
        <CategorySelect
          value={tx.categoryId}
          onChange={async (c) => {
            // The checkbox only shows when there are other transactions; alone,
            // the choice is still remembered for future ones.
            const n = await setCategory(id, c, applyAll);
            setMsg(
              !applyAll
                ? "Changed for this transaction only."
                : n
                  ? `Also moved ${n} other ${tx.merchant} transaction${n === 1 ? "" : "s"}. Future ones will follow.`
                  : `Future ${tx.merchant} transactions will go here too.`,
            );
          }}
        />
      </label>

      <label>
        Name
        <input value={name} onChange={(e) => setName(e.target.value)} onBlur={saveName} enterKeyHint="done" />
      </label>

      {others > 0 && (
        <label className="check-label inline">
          <input type="checkbox" checked={applyAll} onChange={(e) => setApplyAll(e.target.checked)} />
          Apply name and category changes to all {others + 1} {tx.merchant} transactions
        </label>
      )}
      {msg && <p className="muted small">{msg}</p>}

      {editable && (
        <div className="row2 edit-row">
          <label>
            Date
            <input
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              onBlur={() => date && date !== tx.date && updateTransaction(id, { date })}
            />
          </label>
          <label>
            Amount (RSD)
            <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} onBlur={saveAmount} />
          </label>
        </div>
      )}

      {tx.amount < 0 && isSpend(tx.categoryId) && <SplitSection tx={tx} />}

      <label>
        Note
        <input value={note} onChange={(e) => setNote(e.target.value)} onBlur={() => db.transactions.update(id, { note })} />
      </label>

      {receipt && (
        <div className="receipt-box">
          {receipt.items.length > 0 && <h3>Receipt items</h3>}
          {receipt.fiscalNumber && <p className="muted small">{receipt.refund ? "Refund, fiscal" : "Fiscal"} receipt {receipt.fiscalNumber}</p>}
          <ul className="list">
            {receipt.items.map((it, i) => (
              <li key={i}>
                <span>
                  {it.name}
                  {it.quantity !== 1 && <span className="muted small"> ×{it.quantity}</span>}
                </span>
                <span className="num">{fmt(it.total, true)}</span>
              </li>
            ))}
          </ul>
          {imgUrl && <img src={imgUrl} alt="Receipt photo" className="receipt-img" />}
        </div>
      )}

      <button
        className="danger"
        onClick={async () => {
          if (!confirm("Delete this transaction?")) return;
          await deleteTransaction(id);
          onClose();
        }}
      >
        Delete
      </button>
    </Sheet>
  );
}
