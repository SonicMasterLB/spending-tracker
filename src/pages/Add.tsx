import { useEffect, useRef, useState } from "react";
import { CategorySelect, Spinner } from "../components/ui";
import type { PaymentMethod, ReceiptItem } from "../db";
import { useBackLayer } from "../lib/back";
import { isSpend } from "../lib/categories";
import { compressImage, describeError, extractReceipt, extractStatement } from "../lib/claude";
import { monthLabel, shortDate, today } from "../lib/dates";
import { fmt, parseAmount, round2 } from "../lib/money";
import { reconcile, rowAmount, transactionRows, type ExtractedStatement } from "../lib/reconcile";
import { addManual, saveReceipt, saveStatement } from "../lib/store";

type Mode = "menu" | "statement" | "receipt" | "manual";

/** A receipt line while it's being checked; _k keeps each row's inputs in place when one is removed. */
type EditItem = ReceiptItem & { _k: number };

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

  // Back from a statement, receipt or form returns to this menu.
  useBackLayer(mode !== "menu", reset);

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
  const [attempt, setAttempt] = useState(0);
  const running = useRef(-1);

  useEffect(() => {
    // Guards against React running the effect twice for the same attempt.
    if (running.current === attempt) return;
    running.current = attempt;
    setData(null);
    setError("");
    extractStatement(file).then(
      (d) => running.current === attempt && setData(d),
      (e) => running.current === attempt && setError(describeError(e)),
    );
  }, [file, attempt]);

  const readAgain = () => setAttempt((a) => a + 1);

  if (error)
    return (
      <section className="page">
        <h1>Import statement</h1>
        <p className="error">{error}</p>
        <div className="row-buttons">
          <button onClick={onCancel}>Back</button>
          <button className="primary" onClick={readAgain}>
            Try again
          </button>
        </div>
      </section>
    );
  if (!data)
    return (
      <section className="page">
        <h1>Import statement</h1>
        <Spinner label="Claude is reading the statement. This takes a minute or two." />
        <p className="muted small">Keep the app open until it's done.</p>
      </section>
    );

  const rec = reconcile(data);
  const rows = transactionRows(data);

  async function save() {
    setSaving(true);
    try {
      const r = await saveStatement(data!, file.name);
      setResult(
        r.added === 0
          ? `Nothing new: all ${r.skipped} transactions in this statement were already imported.`
          : `Added ${r.added} transaction${r.added === 1 ? "" : "s"}` +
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

  const monthTitle = /^\d{4}-\d{2}$/.test(data.month) ? monthLabel(data.month) : data.month;

  return (
    <section className="page">
      <h1>Statement {monthTitle}</h1>
      <div className={`card check ${rec.ok ? "ok" : "warn"}`}>
        {rec.ok ? (
          <p>
            <strong>✓ Adds up.</strong> Opening {fmt(data.openingBalance, true)} + {fmt(rec.totalCredits, true)} in − {fmt(rec.totalDebits, true)} out ={" "}
            {fmt(rec.computedClosing, true)}, same as NLB's closing balance.
          </p>
        ) : (
          <>
            <p>
              <strong>⚠ Doesn't add up.</strong>{" "}
              {rec.difference != null && `Off by ${fmt(rec.difference, true)} against NLB's closing balance. `}
              {rec.badRows.length > 0 && `${rec.badRows.length} row${rec.badRows.length === 1 ? "" : "s"} don't match the running balance (marked below). `}
              Claude probably misread a number. Reading it again usually fixes it.
            </p>
            <button className="secondary" onClick={readAgain}>
              Read the statement again
            </button>
          </>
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
  const [total, setTotal] = useState("");
  const [payment, setPayment] = useState<PaymentMethod>("unknown");
  const [items, setItems] = useState<EditItem[] | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState("");
  const [attempt, setAttempt] = useState(0);
  const running = useRef(-1);

  useEffect(() => {
    if (running.current === attempt) return;
    running.current = attempt;
    setError("");
    setItems(null);
    (async () => {
      try {
        const jpeg = await compressImage(file);
        setImage(jpeg);
        const r = await extractReceipt(jpeg);
        if (running.current !== attempt) return;
        setMerchant(r.merchant);
        if (r.date) setDate(r.date);
        setTotal(String(r.total).replace(".", ","));
        setPayment(r.paymentMethod);
        setItems(r.items.map((it, k) => ({ ...it, _k: k })));
      } catch (e) {
        if (running.current === attempt) setError(describeError(e));
      }
    })();
  }, [file, attempt]);

  if (error)
    return (
      <section className="page">
        <h1>Receipt</h1>
        <p className="error">{error}</p>
        <div className="row-buttons">
          <button onClick={onCancel}>Back</button>
          <button className="primary" onClick={() => setAttempt((a) => a + 1)}>
            Try again
          </button>
        </div>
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

  const totalValue = parseAmount(total);
  const itemsSum = round2(items.reduce((s, it) => s + it.total, 0));
  const sumOff = Number.isFinite(totalValue) && Math.abs(itemsSum - totalValue) > 1;
  const setItem = (k: number, patch: Partial<ReceiptItem>) => setItems(items.map((x) => (x._k === k ? { ...x, ...patch } : x)));

  async function save() {
    setSaving(true);
    try {
      const clean: ReceiptItem[] = items!.map((x) => ({
        name: x.name,
        quantity: x.quantity,
        unitPrice: x.unitPrice,
        total: x.total,
        categoryId: x.categoryId,
      }));
      const r = await saveReceipt({ merchant: merchant.trim(), date, total: totalValue, paymentMethod: payment, items: clean }, image ?? undefined);
      setResult(
        r.linkedToBank
          ? "Matched to the card payment already imported from your statement, so it's counted once."
          : payment === "cash"
            ? "Saved as cash spending."
            : "Saved. When the statement with this payment arrives, it will be matched automatically.",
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
            <input inputMode="decimal" value={total} onChange={(e) => setTotal(e.target.value)} />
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
      {sumOff && (
        <p className="warn-text">
          Items add up to {fmt(itemsSum, true)}, not {fmt(totalValue, true)}. Worth a quick check.
        </p>
      )}
      <ul className="item-list">
        {items.map((it) => (
          <li key={it._k}>
            <div className="item-top">
              <input value={it.name} onChange={(e) => setItem(it._k, { name: e.target.value })} aria-label="Item name" />
              <button className="icon-btn small-x" onClick={() => setItems(items.filter((x) => x._k !== it._k))} aria-label="Remove item">
                ✕
              </button>
            </div>
            <div className="row2">
              <CategorySelect value={it.categoryId} onChange={(c) => setItem(it._k, { categoryId: c })} />
              <input
                className="price-input"
                inputMode="decimal"
                defaultValue={String(it.total).replace(".", ",")}
                aria-label="Item price"
                onBlur={(e) => {
                  const v = parseAmount(e.target.value);
                  if (Number.isFinite(v) && v >= 0) setItem(it._k, { total: round2(v), unitPrice: it.quantity ? round2(v / it.quantity) : v });
                }}
              />
            </div>
          </li>
        ))}
      </ul>

      <div className="sticky-actions">
        <button onClick={onCancel}>Cancel</button>
        <button className="primary" onClick={save} disabled={saving || !merchant.trim() || !(totalValue > 0)}>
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

  const value = parseAmount(amount);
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
            <input
              type="checkbox"
              checked={isIncome}
              onChange={(e) => {
                setIsIncome(e.target.checked);
                // Money in is usually income; switching back restores a spending category.
                if (e.target.checked && categoryId === "other") setCategoryId("income");
                if (!e.target.checked && !isSpend(categoryId)) setCategoryId("other");
              }}
            />{" "}
            Money in
          </label>
        </div>
        {isIncome && isSpend(categoryId) && <p className="muted small">Money in under a spending category counts as a refund and lowers that category's total.</p>}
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
