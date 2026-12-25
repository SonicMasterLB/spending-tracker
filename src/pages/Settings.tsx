import { useLiveQuery } from "dexie-react-hooks";
import { useEffect, useRef, useState } from "react";
import { BudgetSheet } from "../components/BudgetSheet";
import { db, getSetting, setSetting } from "../db";
import { download, exportBackup, restoreBackup } from "../lib/backup";
import { hasBudgets, NO_BUDGETS, type Budgets } from "../lib/budgets";
import { category } from "../lib/categories";
import { describeError, getClient, MODEL } from "../lib/claude";
import { monthLabel } from "../lib/dates";
import { fmt } from "../lib/money";
import { deleteStatement, forgetRule } from "../lib/store";

export default function Settings() {
  const [key, setKey] = useState("");
  const [keyStatus, setKeyStatus] = useState("");
  const [persisted, setPersisted] = useState<boolean | null>(null);
  const [backupMsg, setBackupMsg] = useState("");
  const [statementMsg, setStatementMsg] = useState("");
  const [editBudgets, setEditBudgets] = useState(false);
  const [showRules, setShowRules] = useState(false);
  const restoreInput = useRef<HTMLInputElement>(null);
  const statements = useLiveQuery(() => db.statements.orderBy("month").reverse().toArray(), []);
  const rules = useLiveQuery(() => db.rules.toArray(), []);
  const budgets = useLiveQuery(() => getSetting<Budgets>("budgets", NO_BUDGETS), []);
  const counts = useLiveQuery(async () => ({ tx: await db.transactions.count(), receipts: await db.receipts.count() }), []);

  useEffect(() => {
    getSetting("apiKey", "").then((k) => setKey(k ? "••••••••" + k.slice(-4) : ""));
    navigator.storage?.persisted?.().then(setPersisted);
  }, []);

  async function saveKey() {
    if (key.startsWith("••")) return;
    await setSetting("apiKey", key.trim());
    setKeyStatus("Checking…");
    try {
      const client = await getClient();
      await client.models.retrieve(MODEL);
      setKeyStatus("✓ Key works.");
      setKey("••••••••" + key.trim().slice(-4));
    } catch (e) {
      setKeyStatus(describeError(e));
    }
  }

  const budgetCount = budgets ? Object.keys(budgets.categories).length : 0;

  return (
    <section className="page">
      <h1>Settings</h1>

      <div className="card">
        <h3>Claude API key</h3>
        <p className="muted small">
          Used for reading receipts and statements, reports, suggestions and chat. Create one at console.anthropic.com in the organization where
          you claimed your Max plan's monthly API credit. It's stored only on this phone.
        </p>
        <div className="row-input">
          <input
            type="password"
            placeholder="sk-ant-…"
            value={key}
            onFocus={() => key.startsWith("••") && setKey("")}
            onChange={(e) => setKey(e.target.value)}
            autoComplete="off"
          />
          <button className="primary" onClick={saveKey} disabled={!key || key.startsWith("••")}>
            Save
          </button>
        </div>
        {keyStatus && <p className="small">{keyStatus}</p>}
      </div>

      <div className="card">
        <div className="card-head">
          <h3>Monthly budgets</h3>
          <button className="link small" onClick={() => setEditBudgets(true)}>
            {hasBudgets(budgets) ? "Edit" : "Set up"}
          </button>
        </div>
        <p className="small">
          {hasBudgets(budgets)
            ? [
                budgets.total != null ? `${fmt(budgets.total)} a month overall` : null,
                budgetCount ? `${budgetCount} categor${budgetCount === 1 ? "y" : "ies"} with a limit` : null,
              ]
                .filter(Boolean)
                .join(", ") + "."
            : "No budgets yet."}
        </p>
      </div>

      <div className="card">
        <h3>Your data</h3>
        <p className="small">
          {counts?.tx ?? 0} transactions, {counts?.receipts ?? 0} receipts, stored on this phone only.
          {persisted === false && " The browser may clear it if storage runs low, so keep a backup."}
        </p>
        <div className="row-buttons">
          <button
            onClick={async () => {
              download(await exportBackup(), `spending-backup-${new Date().toISOString().slice(0, 10)}.json`);
              setBackupMsg("Backup saved to Downloads.");
            }}
          >
            Export backup
          </button>
          <button onClick={() => restoreInput.current?.click()}>Restore backup</button>
        </div>
        {backupMsg && <p className="small">{backupMsg}</p>}
        <input
          ref={restoreInput}
          type="file"
          accept="application/json"
          hidden
          onChange={async (e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (!f || !confirm("Replace everything on this phone with the backup?")) return;
            try {
              const n = await restoreBackup(f);
              setBackupMsg(`Restored ${n} transactions.`);
            } catch (err) {
              setBackupMsg(describeError(err));
            }
          }}
        />
      </div>

      {statements && statements.length > 0 && (
        <div className="card">
          <h3>Imported statements</h3>
          <ul className="list">
            {statements.map((s) => (
              <li key={s.id}>
                <span>
                  {monthLabel(s.month)} {s.reconciled ? "✓" : "⚠"}
                  <span className="muted small"> · {s.transactionCount} rows</span>
                  {s.closingBalance != null && <span className="muted small"> · closing {fmt(s.closingBalance)}</span>}
                </span>
                <button
                  className="link small danger-link"
                  onClick={async () => {
                    if (!confirm(`Remove the ${monthLabel(s.month)} import and its ${s.transactionCount} transactions? Scanned receipts are kept. Your splits, notes and category choices come back if you import it again.`)) return;
                    const n = await deleteStatement(s.id!);
                    setStatementMsg(`Removed ${n} transactions. You can import the statement again.`);
                  }}
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
          {statementMsg && <p className="small">{statementMsg}</p>}
          <p className="muted small">
            ✓ means Claude's reading matched NLB's balances exactly. If an import went wrong, remove it and import the PDF again.
          </p>
        </div>
      )}

      {rules && rules.length > 0 && (
        <div className="card">
          <div className="card-head">
            <h3>Remembered categories</h3>
            <button className="link small" onClick={() => setShowRules(!showRules)}>
              {showRules ? "Hide" : `Show ${rules.length}`}
            </button>
          </div>
          <p className="muted small">When you change a category, new transactions from that merchant follow it.</p>
          {showRules && (
            <ul className="list">
              {rules
                .slice()
                .sort((a, b) => a.merchant.localeCompare(b.merchant))
                .map((r) => (
                  <li key={r.merchant}>
                    <span>
                      {r.merchant} <span className="muted small">→ {category(r.categoryId).name}</span>
                    </span>
                    <button className="link small danger-link" onClick={() => forgetRule(r.merchant)}>
                      Forget
                    </button>
                  </li>
                ))}
            </ul>
          )}
        </div>
      )}

      <div className="card">
        <h3>How counting works</h3>
        <ul className="small plain">
          <li>ATM withdrawals aren't spending; the cash receipts you scan are.</li>
          <li>A card receipt is matched to its bank row (same amount, within 4 days), so it counts once. So is a receipt marked "Not sure".</li>
          <li>Change a category once and the app remembers it for that merchant.</li>
          <li>The phone's back button closes sheets and goes back to the Overview before it leaves the app.</li>
        </ul>
      </div>

      {editBudgets && <BudgetSheet onClose={() => setEditBudgets(false)} />}
    </section>
  );
}
