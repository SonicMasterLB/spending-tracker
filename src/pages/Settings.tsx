import { useLiveQuery } from "dexie-react-hooks";
import { useEffect, useRef, useState } from "react";
import { db, getSetting, setSetting } from "../db";
import { download, exportBackup, restoreBackup } from "../lib/backup";
import { describeError, getClient, MODEL } from "../lib/claude";
import { fmt } from "../lib/money";

export default function Settings() {
  const [key, setKey] = useState("");
  const [keyStatus, setKeyStatus] = useState("");
  const [persisted, setPersisted] = useState<boolean | null>(null);
  const [backupMsg, setBackupMsg] = useState("");
  const restoreInput = useRef<HTMLInputElement>(null);
  const statements = useLiveQuery(() => db.statements.orderBy("month").reverse().toArray(), []);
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

  return (
    <section className="page">
      <h1>Settings</h1>

      <div className="card">
        <h3>Claude API key</h3>
        <p className="muted small">
          Used for reading receipts and statements, suggestions and chat. Create one at console.anthropic.com in the organization where you claimed your Max plan's monthly API credit. It's stored only on this phone.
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
                  {s.month} {s.reconciled ? "✓" : "⚠"}
                  <span className="muted small"> · {s.transactionCount} new</span>
                </span>
                <span className="num">{s.closingBalance != null ? fmt(s.closingBalance) : ""}</span>
              </li>
            ))}
          </ul>
          <p className="muted small">✓ means Claude's reading matched NLB's balances exactly.</p>
        </div>
      )}

      <div className="card">
        <h3>How counting works</h3>
        <ul className="small plain">
          <li>ATM withdrawals aren't spending; the cash receipts you scan are.</li>
          <li>A card receipt is matched to its bank row (same amount, within 4 days), so it counts once.</li>
          <li>Change a category once and the app remembers it for that merchant.</li>
        </ul>
      </div>
    </section>
  );
}
