import { useLiveQuery } from "dexie-react-hooks";
import { useMemo, useState } from "react";
import { SOURCE_LABEL, TxSheet } from "../components/TxSheet";
import { db, type Transaction } from "../db";
import { CATEGORIES, category } from "../lib/categories";
import { monthKey, monthLabel, shortDate } from "../lib/dates";
import { fmt, round2 } from "../lib/money";
import { spendValue } from "../lib/reports";
import { toCsv } from "../lib/csv";
import { download } from "../lib/backup";

const SHOWN = 500;

export default function Activity() {
  const txs = useLiveQuery(() => db.transactions.orderBy("date").reverse().toArray(), []);
  const [q, setQ] = useState("");
  const [cat, setCat] = useState("");
  const [month, setMonth] = useState("");
  const [openId, setOpenId] = useState<number | null>(null);

  const months = useMemo(() => [...new Set((txs ?? []).map((t) => monthKey(t.date)))], [txs]);

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (txs ?? []).filter(
      (t) =>
        (!cat || t.categoryId === cat) &&
        (!month || monthKey(t.date) === month) &&
        (!needle ||
          t.merchant.toLowerCase().includes(needle) ||
          t.description.toLowerCase().includes(needle) ||
          (t.note ?? "").toLowerCase().includes(needle)),
    );
  }, [txs, q, cat, month]);

  const totals = useMemo(() => {
    let spent = 0;
    let moneyIn = 0;
    for (const t of filtered) {
      spent += spendValue(t);
      if (t.amount > 0 && category(t.categoryId).kind === "income") moneyIn += t.amount;
    }
    return { spent: round2(spent), moneyIn: round2(moneyIn) };
  }, [filtered]);

  const groups = useMemo(() => {
    const m = new Map<string, Transaction[]>();
    for (const t of filtered.slice(0, SHOWN)) m.set(t.date, [...(m.get(t.date) ?? []), t]);
    return [...m];
  }, [filtered]);

  const filtering = !!(q || cat || month);

  return (
    <section className="page">
      <h1>Activity</h1>
      <div className="filters">
        <input type="search" placeholder="Search merchant, description or note" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="filter-row">
          <select value={month} onChange={(e) => setMonth(e.target.value)} aria-label="Month">
            <option value="">All months</option>
            {months.map((m) => (
              <option key={m} value={m}>
                {monthLabel(m)}
              </option>
            ))}
          </select>
          <select value={cat} onChange={(e) => setCat(e.target.value)} aria-label="Category">
            <option value="">All categories</option>
            {CATEGORIES.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {filtered.length > 0 && (
        <p className="muted small summary-line">
          {filtered.length} transaction{filtered.length === 1 ? "" : "s"}
          {totals.spent !== 0 && <> · spent {fmt(totals.spent)}</>}
          {totals.moneyIn > 0 && <> · in {fmt(totals.moneyIn)}</>}
          <button
            className="link small"
            onClick={() => download(new Blob([toCsv(filtered)], { type: "text/csv;charset=utf-8" }), `spending-${month || "all"}-${new Date().toISOString().slice(0, 10)}.csv`)}
          >
            Export
          </button>
          {filtering && (
            <button
              className="link small"
              onClick={() => {
                setQ("");
                setCat("");
                setMonth("");
              }}
            >
              Clear
            </button>
          )}
        </p>
      )}

      {groups.length === 0 && <p className="muted">No transactions{filtering ? " match" : " yet"}.</p>}

      {groups.map(([date, list]) => (
        <div key={date} className="day-group">
          <div className="day-head">{shortDate(date)}</div>
          <ul className="tx-list">
            {list.map((t) => (
              <TxRow key={t.id} t={t} onOpen={() => setOpenId(t.id!)} />
            ))}
          </ul>
        </div>
      ))}

      {filtered.length > SHOWN && (
        <p className="muted small">Showing the newest {SHOWN}. Pick a month or search to see older ones.</p>
      )}

      {openId != null && <TxSheet id={openId} onClose={() => setOpenId(null)} />}
    </section>
  );
}

export function TxRow({ t, onOpen, showDate }: { t: Transaction; onOpen: () => void; showDate?: boolean }) {
  return (
    <li onClick={onOpen} role="button" tabIndex={0} onKeyDown={(e) => e.key === "Enter" && onOpen()}>
      <span className="dot" style={{ background: category(t.categoryId).color }} aria-hidden />
      <div className="tx-main">
        <div>{t.merchant}</div>
        <div className="muted small">
          {showDate ? `${shortDate(t.date)} · ` : ""}
          {category(t.categoryId).name} · {SOURCE_LABEL[t.source]}
          {t.receiptId != null && t.source === "nlb" ? " + receipt" : ""}
        </div>
      </div>
      <span className={`num ${t.amount > 0 ? "pos" : ""}`}>{fmt(t.amount, true)}</span>
    </li>
  );
}
