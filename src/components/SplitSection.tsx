import { useEffect, useState } from "react";
import type { Transaction } from "../db";
import { shortDate } from "../lib/dates";
import { fmt, parseAmount } from "../lib/money";
import { owedPart } from "../lib/reports";
import { evenShare, setOwed, settleOwed } from "../lib/split";

const show = (n: number) => (n ? String(n).replace(".", ",") : "");

/** Part of a payment that friends owe you back. Only your share then counts as spending. */
export function SplitSection({ tx }: { tx: Transaction }) {
  const paid = -tx.amount;
  const [open, setOpen] = useState(!!tx.owedBack);
  const [amount, setAmount] = useState(show(owedPart(tx)));
  const [who, setWho] = useState(tx.owedBy ?? "");

  useEffect(() => {
    setAmount(show(owedPart(tx)));
    setWho(tx.owedBy ?? "");
    setOpen(!!tx.owedBack);
    // Only when another transaction opens; typing shouldn't be overwritten.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tx.id]);

  const owed = owedPart(tx);

  async function save(nextAmount = amount, nextWho = who) {
    const v = parseAmount(nextAmount);
    await setOwed(tx.id!, Number.isFinite(v) ? v : 0, nextWho);
  }

  if (!open)
    return (
      <button className="ghost-row" onClick={() => setOpen(true)}>
        <span>Split with friends</span>
        <span className="muted small">Only your share counts</span>
      </button>
    );

  return (
    <div className="split-box">
      <div className="card-head">
        <h3>Split with friends</h3>
        {owed > 0 && <span className="num small">Your share {fmt(paid - owed, true)}</span>}
      </div>
      <div className="chip-row" role="group" aria-label="Split evenly">
        {[1, 2, 3, 4].map((n) => (
          <button
            key={n}
            className="chip"
            onClick={() => {
              const v = show(evenShare(paid, n));
              setAmount(v);
              save(v);
            }}
          >
            {n === 1 ? "Half each" : `${n + 1} ways`}
          </button>
        ))}
      </div>
      <div className="row2 edit-row">
        <label>
          They owe you (RSD)
          <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} onBlur={() => save()} placeholder="0" />
        </label>
        <label>
          Who
          <input value={who} onChange={(e) => setWho(e.target.value)} onBlur={() => save()} placeholder="e.g. Marko" enterKeyHint="done" />
        </label>
      </div>
      {owed > 0 && (
        <label className="check-label inline">
          <input type="checkbox" checked={!!tx.owedSettled} onChange={(e) => settleOwed([tx.id!], e.target.checked)} />
          {tx.owedSettled ? `Paid back on ${shortDate(tx.owedSettled)}` : "They've paid me back"}
        </label>
      )}
      {owed > 0 && (
        <button
          className="link small"
          onClick={async () => {
            setAmount("");
            setWho("");
            await setOwed(tx.id!, 0, "");
            setOpen(false);
          }}
        >
          Remove the split
        </button>
      )}
      <p className="hint">When they send the money to your account, put that row under Transfers &amp; savings so it isn't counted as income.</p>
    </div>
  );
}
