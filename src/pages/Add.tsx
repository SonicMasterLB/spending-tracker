import { useEffect, useRef, useState, type ReactNode } from "react";
import { CategorySelect, Spinner } from "../components/ui";
import type { PaymentMethod, ReceiptItem } from "../db";
import { useBackLayer } from "../lib/back";
import { isSpend } from "../lib/categories";
import { compressImage, describeError, extractReceipt, extractStatement } from "../lib/claude";
import { monthLabel, shortDate, today } from "../lib/dates";
import { fmt, parseAmount, round2 } from "../lib/money";
import { reconcile, rowAmount, transactionRows, type ExtractedStatement } from "../lib/reconcile";
import { parseQr, readFiscalQr, readQrFromImage, type FiscalQr, type QrContent } from "../lib/qr";
import { findFiscalReceipt, refuseSavedTwice, saveRefund, type RefundResult } from "../lib/refunds";
import { addManual, categoryForMerchant, dominantCategory, saveReceipt, saveStatement } from "../lib/store";

type Mode = "menu" | "statement" | "receipt" | "manual" | "qr";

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
  const qrInput = useRef<HTMLInputElement>(null);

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

  // No capture attribute, so the phone offers the gallery and files instead of the camera.
  const qrPicker = () => (
    <input
      ref={qrInput}
      type="file"
      accept="image/*"
      hidden
      onChange={(e) => {
        const f = e.target.files?.[0];
        e.target.value = "";
        if (f) {
          setFile(f);
          setMode("qr");
        }
      }}
    />
  );

  // Back from a statement, receipt or form returns to this menu.
  useBackLayer(mode !== "menu", reset);

  if (mode === "statement" && file) return <StatementFlow file={file} onCancel={reset} onDone={onDone} />;
  if (mode === "receipt" && file) return <ReceiptFlow file={file} onCancel={reset} onDone={onDone} />;
  if (mode === "manual") return <ManualForm onCancel={reset} onDone={onDone} />;
  if (mode === "qr" && file)
    return (
      <QrFlow
        file={file}
        onCancel={reset}
        onDone={onDone}
        onPickAnother={() => qrInput.current?.click()}
        onReadReceipt={() => setMode("receipt")}
        pickerInput={qrPicker()}
      />
    );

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
      <button className="action-card" onClick={() => qrInput.current?.click()}>
        <strong>Scan a QR code from the gallery</strong>
        <span className="muted">Pick a picture or screenshot with a QR code. A fiscal receipt or a bill’s payment slip fills in the amount and date for you.</span>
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
      {qrPicker()}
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
              (r.restored ? `, put your earlier changes back on ${r.restored}` : "") +
              "." +
              (r.unsureRefunds
                ? ` ${r.unsureRefunds} scanned refund${r.unsureRefunds === 1 ? "" : "s"} might also be in this statement, but the match isn't certain, so both count. If it's the same money, delete the scanned refund in Activity.`
                : ""),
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
  const [qr, setQr] = useState<FiscalQr | null>(null);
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
        // The receipt's QR code says for certain whether this is a refund, how
        // much and when, and which receipt it is. Claude only has the printed text.
        const code = await readFiscalQr(file);
        if (code && notAPurchase(code)) throw new Error(INVOICE_NOTE[code.invoiceType!]);
        if (code) await refuseSavedTwice(code.receiptNumber);
        const r = await extractReceipt(jpeg);
        if (running.current !== attempt) return;
        setQr(code);
        setMerchant(r.merchant);
        const day = code?.date ?? r.date;
        if (day) setDate(day);
        // A refund may print its amounts with a minus.
        const plain = (n: number) => (isRefund(code) ? Math.abs(n) : n);
        setTotal(String(code?.total ?? plain(r.total)).replace(".", ","));
        setPayment(r.paymentMethod);
        setItems(r.items.map((it, k) => ({ ...it, unitPrice: plain(it.unitPrice), total: plain(it.total), _k: k })));
      } catch (e) {
        if (running.current === attempt) setError(describeError(e));
      }
    })();
  }, [file, attempt]);

  // Once it's saved, a second tap that was refused isn't worth showing.
  if (error && !result)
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

  const refund = isRefund(qr);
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
      const shop = merchant.trim();
      if (refund) {
        const r = await saveRefund(
          {
            merchant: shop,
            date,
            total: totalValue,
            paymentMethod: payment,
            categoryId: (await categoryForMerchant(shop)) ?? dominantCategory(clean),
            fiscalNumber: qr!.receiptNumber,
            items: clean,
          },
          image ?? undefined,
        );
        setResult(refundMessage(r, payment));
        return;
      }
      const r = await saveReceipt(
        { merchant: shop, date, total: totalValue, paymentMethod: payment, items: clean, fiscalNumber: qr?.receiptNumber },
        image ?? undefined,
      );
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
      <h1>{refund ? "Check the refund" : "Check the receipt"}</h1>
      {refund && <p className="warn-text">This is a refund, so it's saved as money back.</p>}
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
          {saving ? "Saving…" : refund ? "Save refund" : "Save receipt"}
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

// ------------------------------------------------------------------------ QR

const INVOICE_NOTE: Record<number, string> = {
  1: "This is a pro forma receipt, not a purchase, so it isn't saved as spending.",
  2: "This is a copy of a receipt. If you already saved the original, saving it again counts it twice.",
  3: "This is a training receipt from a till in test mode, not a purchase, so it isn't saved as spending.",
  4: "This is an advance payment receipt.",
};

/** Pro forma and training receipts. */
const notAPurchase = (qr: FiscalQr) => qr.invoiceType === 1 || qr.invoiceType === 3;

const isRefund = (qr: FiscalQr | null) => qr?.transactionType === 1;

function QrFlow({
  file,
  onCancel,
  onDone,
  onPickAnother,
  onReadReceipt,
  pickerInput,
}: {
  file: File;
  onCancel: () => void;
  onDone: () => void;
  onPickAnother: () => void;
  onReadReceipt: () => void;
  pickerInput: ReactNode;
}) {
  const [content, setContent] = useState<QrContent | null | undefined>(undefined);
  const [error, setError] = useState("");

  useEffect(() => {
    let live = true;
    setContent(undefined);
    setError("");
    readQrFromImage(file).then(
      (raw) => live && setContent(raw == null ? null : parseQr(raw)),
      () => live && setError("Couldn't open this picture. Try another one."),
    );
    return () => {
      live = false;
    };
  }, [file]);

  const page = (body: ReactNode) => (
    <section className="page">
      {body}
      {pickerInput}
    </section>
  );

  if (error || content === null)
    return page(
      <>
        <h1>QR code</h1>
        <p className={error ? "error" : ""}>
          {error || "No QR code found in this picture. A sharper picture, or a screenshot cropped around the code, usually works."}
        </p>
        <div className="row-buttons">
          <button onClick={onCancel}>Back</button>
          <button className="primary" onClick={onPickAnother}>
            Pick another
          </button>
        </div>
      </>,
    );
  if (content === undefined) return page(<><h1>QR code</h1><Spinner label="Looking for a QR code…" /></>);

  if (content.kind === "fiscal") return page(<FiscalForm qr={content} onCancel={onCancel} onDone={onDone} onReadReceipt={onReadReceipt} />);
  if (content.kind === "ips") return page(<SlipForm qr={content} onCancel={onCancel} onDone={onDone} />);

  const value = content.kind === "url" ? content.url : content.text;
  return page(
    <>
      <h1>QR code</h1>
      <div className="card">
        {content.kind === "url" ? (
          <a href={content.url} target="_blank" rel="noopener noreferrer" className="qr-text">
            {content.url}
          </a>
        ) : (
          <p className="qr-text">{content.text}</p>
        )}
      </div>
      <p className="muted small">This code isn't a receipt or a payment slip, so there's nothing to add to your spending.</p>
      <div className="row-buttons">
        <button onClick={onCancel}>Back</button>
        <CopyButton text={value} />
      </div>
    </>,
  );
}

function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setDone(true);
        } catch {
          setDone(false);
        }
      }}
    >
      {done ? "Copied" : "Copy"}
    </button>
  );
}

/** Shop, date, amount, category and payment, shared by the receipt and payment slip forms. */
function useExpenseFields(init: { merchant: string; date: string | null; amount: number | null; payment: PaymentMethod }) {
  const [merchant, setMerchant] = useState(init.merchant);
  const [date, setDate] = useState(init.date ?? today());
  const [amount, setAmount] = useState(init.amount != null ? String(init.amount).replace(".", ",") : "");
  const [categoryId, setCategoryId] = useState("other");
  const [categoryTouched, setCategoryTouched] = useState(false);
  const [payment, setPayment] = useState<PaymentMethod>(init.payment);

  // A merchant you've categorised before goes to the same category.
  const lookUpCategory = async (name: string) => {
    if (categoryTouched || !name.trim()) return;
    const c = await categoryForMerchant(name);
    if (c) setCategoryId(c);
  };
  useEffect(() => {
    void lookUpCategory(init.merchant);
    // Only for the prefilled name; later names are looked up when the field loses focus.
  }, []);

  const value = parseAmount(amount);
  const fields = (
    <div className="form">
      <label>
        Shop / payee
        <input value={merchant} onChange={(e) => setMerchant(e.target.value)} onBlur={() => lookUpCategory(merchant)} placeholder="e.g. Maxi" />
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
        <CategorySelect
          value={categoryId}
          onChange={(c) => {
            setCategoryId(c);
            setCategoryTouched(true);
          }}
        />
      </label>
      <label>
        Paid by
        <select value={payment} onChange={(e) => setPayment(e.target.value as PaymentMethod)}>
          <option value="card">Card or bank</option>
          <option value="cash">Cash</option>
          <option value="unknown">Not sure</option>
        </select>
      </label>
    </div>
  );
  return { merchant: merchant.trim(), date, value, categoryId, categoryPicked: categoryTouched, payment, fields, valid: !!merchant.trim() && value > 0 };
}

function savedMessage(r: { linkedToBank: boolean }, payment: PaymentMethod) {
  return r.linkedToBank
    ? "Matched to the payment already imported from your statement, so it's counted once."
    : payment === "cash"
      ? "Saved as cash spending."
      : "Saved. When the statement with this payment arrives, it will be matched automatically.";
}

function refundMessage(r: RefundResult, payment: PaymentMethod) {
  if (r.linkedToBank) return "Matched to the refund already imported from your statement, so it's counted once.";
  if (r.unsure)
    return "Saved as money back. A bank row with the same amount might be this refund, but the match isn't certain, so both count. If it's the same money, delete the scanned refund in Activity.";
  return payment === "cash"
    ? "Saved as cash money back."
    : "Saved as money back. When the statement with this refund arrives, it will be matched automatically.";
}

function Saved({ text, onDone }: { text: string; onDone: () => void }) {
  return (
    <>
      <h1>Saved</h1>
      <p>{text}</p>
      <button className="primary" onClick={onDone}>
        See transactions
      </button>
    </>
  );
}

function FiscalForm({
  qr,
  onCancel,
  onDone,
  onReadReceipt,
}: {
  qr: Extract<QrContent, { kind: "fiscal" }>;
  onCancel: () => void;
  onDone: () => void;
  onReadReceipt: () => void;
}) {
  const f = useExpenseFields({ merchant: "", date: qr.date, amount: qr.total, payment: "unknown" });
  const [already, setAlready] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState("");

  useEffect(() => {
    findFiscalReceipt(qr.receiptNumber).then((r) => setAlready(r ? `${r.merchant}, ${shortDate(r.date)}` : null));
  }, [qr.receiptNumber]);

  const refund = isRefund(qr);
  if (result) return <Saved text={result} onDone={onDone} />;

  async function save() {
    setSaving(true);
    setError("");
    try {
      if (refund) {
        const r = await saveRefund({
          merchant: f.merchant,
          date: f.date,
          total: f.value,
          paymentMethod: f.payment,
          categoryId: f.categoryId,
          categoryPicked: f.categoryPicked,
          fiscalNumber: qr.receiptNumber,
        });
        setResult(refundMessage(r, f.payment));
      } else {
        const r = await saveReceipt({
          merchant: f.merchant,
          date: f.date,
          total: f.value,
          paymentMethod: f.payment,
          items: [],
          categoryId: f.categoryId,
          fiscalNumber: qr.receiptNumber,
        });
        setResult(savedMessage(r, f.payment));
      }
    } catch (e) {
      setError(describeError(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <h1>{refund ? "Refund receipt" : "Fiscal receipt"}</h1>
      <p className="muted small">
        Receipt {qr.receiptNumber}.{" "}
        <a href={qr.url} target="_blank" rel="noopener noreferrer">
          Open it on the tax office site
        </a>{" "}
        to see the shop and items.
      </p>
      {qr.total == null && <p className="warn-text">The amount couldn't be read from this code. Type it from the receipt.</p>}
      {qr.invoiceType != null && INVOICE_NOTE[qr.invoiceType] && <p className="warn-text">{INVOICE_NOTE[qr.invoiceType]}</p>}
      {refund && <p className="warn-text">This is a refund, so it's saved as money back.</p>}
      {already && <p className="warn-text">You already saved this receipt ({already}).</p>}
      {f.fields}
      {error && <p className="error">{error}</p>}
      <button className="link-button" onClick={onReadReceipt}>
        Is this a photo of the paper receipt? Let Claude read the shop and items instead.
      </button>
      <div className="sticky-actions">
        <button onClick={onCancel}>Cancel</button>
        <button className="primary" onClick={save} disabled={saving || !f.valid || !!already || notAPurchase(qr)}>
          {saving ? "Saving…" : "Save"}
        </button>
      </div>
    </>
  );
}

function SlipForm({ qr, onCancel, onDone }: { qr: Extract<QrContent, { kind: "ips" }>; onCancel: () => void; onDone: () => void }) {
  const f = useExpenseFields({ merchant: qr.payee, date: null, amount: qr.amount, payment: "unknown" });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState("");
  if (result) return <Saved text={result} onDone={onDone} />;

  async function save() {
    setSaving(true);
    setError("");
    try {
      const r = await saveReceipt({
        merchant: f.merchant,
        date: f.date,
        total: f.value,
        paymentMethod: f.payment,
        items: qr.purpose ? [{ name: qr.purpose, quantity: 1, unitPrice: f.value, total: f.value, categoryId: f.categoryId }] : [],
        categoryId: f.categoryId,
      });
      setResult(savedMessage(r, f.payment));
    } catch (e) {
      setError(describeError(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <h1>Bill payment slip</h1>
      <p className="muted small">
        {qr.purpose && <>{qr.purpose}. </>}
        Saving it here only records the spending. It doesn't pay the bill.
      </p>
      {qr.amount == null && <p className="warn-text">The slip has no amount. Type it from the bill.</p>}
      {f.fields}
      {error && <p className="error">{error}</p>}
      <div className="sticky-actions">
        <button onClick={onCancel}>Cancel</button>
        <button className="primary" onClick={save} disabled={saving || !f.valid}>
          {saving ? "Saving…" : "Save"}
        </button>
      </div>
    </>
  );
}
