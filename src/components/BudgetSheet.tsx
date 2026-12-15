import { useLiveQuery } from "dexie-react-hooks";
import { useEffect, useMemo, useState } from "react";
import { db, getSetting, setSetting } from "../db";
import { budgetCategories, monthlyAverages, NO_BUDGETS, suggestBudgets, type Budgets } from "../lib/budgets";
import { today } from "../lib/dates";
import { fmt, parseAmount } from "../lib/money";
import { Sheet } from "./ui";

const show = (n: number | null | undefined) => (n ? Math.round(n).toLocaleString("sr-Latn-RS") : "");

/** Edit monthly budgets: one overall limit and any number of category limits. */
export function BudgetSheet({ onClose }: { onClose: () => void }) {
  const txs = useLiveQuery(() => db.transactions.toArray(), []);
  const [total, setTotal] = useState("");
  const [cats, setCats] = useState<Record<string, string>>({});
  const [loaded, setLoaded] = useState(false);
  const [msg, setMsg] = useState("");

  useEffect(() => {
    getSetting<Budgets>("budgets", NO_BUDGETS).then((b) => {
      setTotal(show(b.total));
      setCats(Object.fromEntries(Object.entries(b.categories).map(([k, v]) => [k, show(v)])));
      setLoaded(true);
    });
  }, []);

  const todayStr = today();
  const avg = useMemo(() => (txs ? monthlyAverages(txs, todayStr) : null), [txs, todayStr]);
  const avgBy = new Map(avg?.categories.map((c) => [c.id, c.average]) ?? []);

  function fillFromHistory() {
    const s = txs ? suggestBudgets(txs, todayStr) : null;
    if (!s) {
      setMsg("There isn't a full month of data yet. Import a statement first, or type budgets in yourself.");
      return;
    }
    setTotal(show(s.total));
    setCats(Object.fromEntries(Object.entries(s.categories).map(([k, v]) => [k, show(v)])));
    setMsg(`Filled in from your average over the last ${avg?.months === 1 ? "month" : `${avg?.months} months`}. Adjust anything, then save.`);
  }

  async function save() {
    const t = parseAmount(total);
    const categories: Record<string, number> = {};
    for (const [k, v] of Object.entries(cats)) {
      const n = parseAmount(v);
      if (Number.isFinite(n) && n > 0) categories[k] = Math.round(n);
    }
    await setSetting("budgets", { total: Number.isFinite(t) && t > 0 ? Math.round(t) : null, categories } satisfies Budgets);
    onClose();
  }

  return (
    <Sheet title="Monthly budgets" onClose={onClose}>
      <p className="muted small">
        Leave a field empty for no limit. The Overview shows how each month is going, and tips warn you when a budget is on pace to run
        over.
      </p>
      <button className="secondary" onClick={fillFromHistory} disabled={!txs}>
        Suggest from my recent months
      </button>
      {msg && <p className="small">{msg}</p>}

      {loaded && (
        <div className="form budget-form">
          <label>
            All spending, per month (RSD)
            <input inputMode="decimal" value={total} onChange={(e) => setTotal(e.target.value)} placeholder="No limit" />
            {avg?.months ? <span className="hint">Usually {fmt(avg.total)}</span> : null}
          </label>
          {budgetCategories().map((c) => (
            <label key={c.id}>
              <span className="budget-label">
                <span className="dot" style={{ background: c.color }} aria-hidden />
                {c.name}
              </span>
              <input
                inputMode="decimal"
                value={cats[c.id] ?? ""}
                onChange={(e) => setCats({ ...cats, [c.id]: e.target.value })}
                placeholder="No limit"
              />
              {avgBy.get(c.id) ? <span className="hint">Usually {fmt(avgBy.get(c.id)!)}</span> : null}
            </label>
          ))}
        </div>
      )}

      <div className="sheet-actions">
        <button onClick={onClose}>Cancel</button>
        <button className="primary" onClick={save} disabled={!loaded}>
          Save budgets
        </button>
      </div>
    </Sheet>
  );
}
