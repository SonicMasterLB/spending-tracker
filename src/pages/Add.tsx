import { useEffect, useRef, useState } from "react";
import { CategorySelect, Spinner } from "../components/ui";
import type { PaymentMethod, ReceiptItem } from "../db";
import { compressImage, describeError, extractReceipt, extractStatement } from "../lib/claude";
import { shortDate, today } from "../lib/dates";
import { fmt, round2 } from "../lib/money";
import { reconcile, rowAmount, transactionRows, type ExtractedStatement } from "../lib/reconcile";
import { addManual, saveReceipt, saveStatement } from "../lib/store";

type Mode = "menu" | "statement" | "receipt" | "manual";

export default function Add({
  sharedFile,
  onSharedHandled,
  onDone,
}: {
  sharedFile: File | null;
  onSharedHandled: () => void;
  onDone: () => void;
}) {
  const [mode, setMode] = useState<Mode>("menu");
  const [file, setFile] = useState<File | null>(null);
  const pdfInput = useRef<HTMLInputElement>(null);
  const photoInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!sharedFile) return;
    setFile(sharedFile);
    setMode(sharedFile.type === "application/pdf" ? "statement" : "receipt");
    onSharedHandled();
  }, [sharedFile, onSharedHandled]);

  const reset = () => {
    setFile(null);
    setMode("menu");
  };

  if (mode === "statement" && file) return <StatementFlow file={file} onCancel={reset} onDone={onDone} />;
  if (mode === "receipt" && file) return <ReceiptFlow file={file} onCancel={reset} onDone={onDone} />;
  if (mode === "manual") return <ManualForm onCancel={reset} onDone={onDone} />;

  return (
    <section className="page">
      <h1>Add</h1>
      <button className="action-card" onClick={() => photoInput.current?.click()}>
        <strong>Scan a receipt</strong>
        <span className="muted">Take a photo. Claude reads the shop, items and total.</span>
      </button>
      <button className="action-card" onClick={() => pdfInput.current?.click()}>
        <strong>Import NLB statement</strong>
        <span className="muted">The monthly PDF from NLB Klik. You can also share a PDF to this app from your phone’s share menu.</span>
      </button>
      <button className="action-card" onClick={() => setMode("manual")}>
        <strong>Add by hand</strong>
        <span className="muted">Cash spending without a receipt, or anything else.</span>
      </button>

      <input
        ref={photoInput}
        type="file"
        accept="image/*"
        capture="environment"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) {
            setFile(f);
            setMode("receipt");
          }
        }}
      />
      <input
        ref={pdfInput}
        type="file"
        accept="application/pdf"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) {
            setFile(f);
            setMode("statement");
          }
        }}
      />
    </section>
  );
}

// ------------------------------------------------------------------ statement

function StatementFlow({ file, onCancel, onDone }: { file: File; onCancel: () => void; onDone: () => void }) {
  const [data, setData] = useState<ExtractedStatement | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState("");
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    extractStatement(file).then(setData, (e) => setError(describeError(e)));
  }, [file]);

  if (error)
    return (
      <section className="page">
        <h1>Import statement</h1>
        <p className="error">{error}</p>
        <button onClick={onCancel}>Back</button>
      </section>
    );
  if (!data)
    return (
      <section className="page">
        <h1>Import statement</h1>
        <Spinner label="Claude is reading the statement. This takes about a minute." />
      </section>
    );

  const rec = reconcile(data);
  const rows = transactionRows(data);

  async function save() {
    setSaving(true);
    try {
      const r = await saveStatement(data!, file.name);
      setResult(
        `Added ${r.added} transaction${r.added === 1 ? "" : "s"}` +
          (r.skipped ? `, skipped ${r.skipped} already imported` : "") +
          (r.linkedReceipts ? `, matched ${r.linkedReceipts} to scanned receipts` : "") +
          ".",
      );
    } catch (e) {
      setError(describeError(e));
    } finally {
      setSaving(false);
    }
  }

  if (result)
    return (
      <section className="page">
        <h1>Imported</h1>
        <p>{result}</p>
        <button className="primary" onClick={onDone}>
          See transactions
        </button>
      </section>
    );

  return (
    <section className="page">
      <h1>Statement {data.month}</h1>
      <div className={`card check ${rec.ok ? "ok" : "warn"}`}>
        {rec.ok ? (
          <p>
            <strong>✓ Adds up.</strong> Opening {fmt(data.openingBalance, true)} + {fmt(rec.totalCredits, true)} in − {fmt(rec.totalDebits, true)} out ={" "}
            {fmt(rec.computedClosing, true)}, same as NLB's closing balance.
          </p>
        ) : (
          <p>
            <strong>⚠ Doesn't add up.</strong>{" "}
            {rec.difference != null && `Off by ${fmt(rec.difference, true)} against NLB's closing balance. `}
            {rec.badRows.length > 0 && `${rec.badRows.length} row${rec.badRows.length === 1 ? "" : "s"} don't match the running balance (marked below). `}
            Check those rows against the PDF, or cancel and try again.
          </p>
        )}
      </div>

      <ul className="tx-list review">
        {data.rows.map((r, i) =>
          (r.credit ?? 0) === 0 && (r.debit ?? 0) === 0 ? null : (
            <li key={i} className={rec.badRows.includes(i) ? "bad" : ""}>
              <div className="tx-main">
                <div>{r.merchant}</div>
                <div className="muted small">
                  {shortDate(r.date)} · {r.description.slice(0, 60)}
                </div>
                <CategorySelect
                  value={r.categoryId}
                  onChange={(c) => setData({ ...data, rows: data.rows.map((x, j) => (j === i ? { ...x, categoryId: c } : x)) })}
                />
              </div>
              <span className={`num ${rowAmount(r) > 0 ? "pos" : ""}`}>{fmt(rowAmount(r), true)}</span>
            </li>
          ),
        )}
      </ul>

      <div className="sticky-actions">
        <button onClick={onCancel}>Cancel</button>
        <button className="primary" onClick={save} disabled={saving}>
          {saving ? "Saving…" : `Save ${rows.length} transactions`}
        </button>
      </div>
    </section>
  );
}

// -------------------------------------------------------------------- receipt

function ReceiptFlow({ file, onCancel, onDone }: { file: File; onCancel: () => void; onDone: () => void }) {
  const [image, setImage] = useState<Blob | null>(null);
  const [merchant, setMerchant] = useState("");
  const [date, setDate] = useState(today());
  const [total, setTotal] = useState(0);
  const [payment, setPayment] = useState<PaymentMethod>("unknown");
  const [items, setItems] = useState<ReceiptItem[] | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState("");
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    (async () => {
      try {
        const jpeg = await compressImage(file);
        setImage(jpeg);
        const r = await extractReceipt(jpeg);
        setMerchant(r.merchant);
        if (r.date) setDate(r.date);
        setTotal(r.total);
        setPayment(r.paymentMethod);
        setItems(r.items);
      } catch (e) {
        setError(describeError(e));
      }
    })();
  }, [file]);

  if (error)
    return (
      <section className="page">
        <h1>Receipt</h1>
        <p className="error">{error}</p>
        <button onClick={onCancel}>Back</button>
      </section>
    );
  if (!items)
    return (
      <section className="page">
        <h1>Receipt</h1>
        <Spinner label="Claude is reading the receipt…" />
      </section>
    );

  if (result)
    return (
      <section className="page">
        <h1>Saved</h1>
        <p>{result}</p>
        <button className="primary" onClick={onDone}>
          See transactions
        </button>
      </section>
    );

  const itemsSum = round2(items.reduce((s, it) => s + it.total, 0));
  const sumOff = Math.abs(itemsSum - total) > 1;

  async function save() {
    setSaving(true);
    try {
      const r = await saveReceipt({ merchant, date, total, paymentMethod: payment, items: items! }, image ?? undefined);
      setResult(
        r.linkedToBank
          ? "Matched to the card payment already imported from your statement, so it's counted once."
          : payment === "cash"
            ? "Saved as cash spending."
            : "Saved. When the statement with this card payment arrives, it will be matched automatically.",
      );
    } catch (e) {
      setError(describeError(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="page">
      <h1>Check the receipt</h1>
      <div className="form">
        <label>
          Shop
          <input value={merchant} onChange={(e) => setMerchant(e.target.value)} />
        </label>
        <div className="row2">
          <label>
            Date
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </label>
          <label>
            Total (RSD)
            <input type="number" inputMode="decimal" value={total} onChange={(e) => setTotal(Number(e.target.value))} />
          </label>
        </div>
        <label>
          Paid by
          <select value={payment} onChange={(e) => setPayment(e.target.value as PaymentMethod)}>
            <option value="card">Card</option>
            <option value="cash">Cash</option>
            <option value="unknown">Not sure</option>
          </select>
        </label>
      </div>

      <h3>
        Items <span className="muted small">· {items.length}</span>
      </h3>
      {sumOff && <p className="warn-text">Items add up to {fmt(itemsSum, true)}, not {fmt(total, true)}. Worth a quick check.</p>}
      <ul className="item-list">
        {items.map((it, i) => (
          <li key={i}>
            <input value={it.name} onChange={(e) => setItems(items.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
            <div className="row2">
              <CategorySelect value={it.categoryId} onChange={(c) => setItems(items.map((x, j) => (j === i ? { ...x, categoryId: c } : x)))} />
              <span className="num">{fmt(it.total, true)}</span>
            </div>
          </li>
        ))}
      </ul>

      <div className="sticky-actions">
        <button onClick={onCancel}>Cancel</button>
        <button className="primary" onClick={save} disabled={saving || !merchant || total <= 0}>
          {saving ? "Saving…" : "Save receipt"}
        </button>
      </div>
    </section>
  );
}

// --------------------------------------------------------------------- manual

function ManualForm({ onCancel, onDone }: { onCancel: () => void; onDone: () => void }) {
  const [merchant, setMerchant] = useState("");
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(today());
  const [categoryId, setCategoryId] = useState("other");
  const [payment, setPayment] = useState<PaymentMethod>("cash");
  const [isIncome, setIsIncome] = useState(false);
  const [note, setNote] = useState("");

  const value = Number(amount.replace(",", "."));
  const valid = merchant.trim() && value > 0;

  return (
    <section className="page">
      <h1>Add by hand</h1>
      <div className="form">
        <label>
          Where / what
          <input value={merchant} onChange={(e) => setMerchant(e.target.value)} placeholder="e.g. Pijaca, haircut" />
        </label>
        <div className="row2">
          <label>
            Amount (RSD)
            <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </label>
          <label>
            Date
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </label>
        </div>
        <label>
          Category
          <CategorySelect value={categoryId} onChange={setCategoryId} />
        </label>
        <div className="row2">
          <label>
            Paid by
            <select value={payment} onChange={(e) => setPayment(e.target.value as PaymentMethod)}>
              <option value="cash">Cash</option>
              <option value="card">Card</option>
            </select>
          </label>
          <label className="check-label">
            <input type="checkbox" checked={isIncome} onChange={(e) => setIsIncome(e.target.checked)} /> Money in
          </label>
        </div>
        <label>
          Note
          <input value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
      </div>
      <div className="sticky-actions">
        <button onClick={onCancel}>Cancel</button>
        <button
          className="primary"
          disabled={!valid}
          onClick={async () => {
            await addManual({ date, amount: isIncome ? value : -value, merchant: merchant.trim(), categoryId, paymentMethod: payment, note: note || undefined });
            onDone();
          }}
        >
          Save
        </button>
      </div>
    </section>
  );
}
