import { useLiveQuery } from "dexie-react-hooks";
import { useEffect, useMemo, useState } from "react";
import { CategorySelect, Sheet } from "../components/ui";
import { db, type Transaction } from "../db";
import { CATEGORIES, category } from "../lib/categories";
import { shortDate } from "../lib/dates";
import { fmt } from "../lib/money";
import { deleteTransaction, setCategory } from "../lib/store";

const SOURCE_LABEL = { nlb: "Bank", receipt: "Receipt", manual: "Manual" } as const;

export default function Activity() {
  const txs = useLiveQuery(() => db.transactions.orderBy("date").reverse().toArray(), []);
  const [q, setQ] = useState("");
  const [cat, setCat] = useState("");
  const [openId, setOpenId] = useState<number | null>(null);

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (txs ?? []).filter(
      (t) =>
        (!cat || t.categoryId === cat) &&
        (!needle || t.merchant.toLowerCase().includes(needle) || t.description.toLowerCase().includes(needle)),
    );
  }, [txs, q, cat]);

  const groups = useMemo(() => {
    const m = new Map<string, Transaction[]>();
    for (const t of filtered.slice(0, 500)) m.set(t.date, [...(m.get(t.date) ?? []), t]);
    return [...m];
  }, [filtered]);

  return (
    <section className="page">
      <h1>Activity</h1>
      <div className="filters">
        <input type="search" placeholder="Search merchant or description" value={q} onChange={(e) => setQ(e.target.value)} />
        <select value={cat} onChange={(e) => setCat(e.target.value)}>
          <option value="">All categories</option>
          {CATEGORIES.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </div>

      {groups.length === 0 && <p className="muted">No transactions{q || cat ? " match" : " yet"}.</p>}

      {groups.map(([date, list]) => (
        <div key={date} className="day-group">
          <div className="day-head">{shortDate(date)}</div>
          <ul className="tx-list">
            {list.map((t) => (
              <li key={t.id} onClick={() => setOpenId(t.id!)}>
                <span className="dot" style={{ background: category(t.categoryId).color }} aria-hidden />
                <div className="tx-main">
                  <div>{t.merchant}</div>
                  <div className="muted small">
                    {category(t.categoryId).name} · {SOURCE_LABEL[t.source]}
                    {t.receiptId != null && t.source === "nlb" ? " + receipt" : ""}
                  </div>
                </div>
                <span className={`num ${t.amount > 0 ? "pos" : ""}`}>{fmt(t.amount, true)}</span>
              </li>
            ))}
          </ul>
        </div>
      ))}

      {openId != null && <TxSheet id={openId} onClose={() => setOpenId(null)} />}
    </section>
  );
}

function TxSheet({ id, onClose }: { id: number; onClose: () => void }) {
  const tx = useLiveQuery(() => db.transactions.get(id), [id]);
  const receipt = useLiveQuery(async () => (tx?.receiptId != null ? db.receipts.get(tx.receiptId) : undefined), [tx?.receiptId]);
  const [note, setNote] = useState("");
  const [msg, setMsg] = useState("");
  const [imgUrl, setImgUrl] = useState<string | null>(null);

  useEffect(() => setNote(tx?.note ?? ""), [tx?.id]);
  useEffect(() => {
    if (!receipt?.image) return;
    const url = URL.createObjectURL(receipt.image);
    setImgUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [receipt?.image]);

  if (!tx) return null;

  return (
    <Sheet title={tx.merchant} onClose={onClose}>
      <div className="detail-amount">{fmt(tx.amount, true)}</div>
      <p className="muted small">
        {shortDate(tx.date)} {tx.date.slice(0, 4)} · {SOURCE_LABEL[tx.source]} · {tx.paymentMethod}
      </p>
      {tx.source === "nlb" && <p className="small mono">{tx.description}</p>}

      <label>
        Category
        <CategorySelect
          value={tx.categoryId}
          onChange={async (c) => {
            const n = await setCategory(id, c);
            setMsg(n ? `Also moved ${n} other ${tx.merchant} transaction${n === 1 ? "" : "s"}. Future ones will follow.` : `Future ${tx.merchant} transactions will go here too.`);
          }}
        />
      </label>
      {msg && <p className="muted small">{msg}</p>}

      <label>
        Note
        <input value={note} onChange={(e) => setNote(e.target.value)} onBlur={() => db.transactions.update(id, { note })} />
      </label>

      {receipt && (
        <div className="receipt-box">
          <h3>Receipt items</h3>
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
