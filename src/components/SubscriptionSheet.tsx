import { useLiveQuery } from "dexie-react-hooks";
import { db, getSetting, merchantKey, setSetting } from "../db";
import { shortDate, today } from "../lib/dates";
import type { SubStatus, SubStatusMap, Subscription } from "../lib/insights";
import { fmt } from "../lib/money";
import { Sheet } from "./ui";

export async function setSubStatus(key: string, status: SubStatus["status"] | null): Promise<void> {
  const all = await getSetting<SubStatusMap>("subscriptionStatus", {});
  const next = { ...all };
  if (status) next[key] = { status, at: today() };
  else delete next[key];
  await setSetting("subscriptionStatus", next);
}

/** One recurring charge: its history, and telling the app you cancelled it or that it isn't one. */
export function SubscriptionSheet({ sub, status, onClose }: { sub: Subscription; status?: SubStatus; onClose: () => void }) {
  const history = useLiveQuery(
    () =>
      db.transactions
        .filter((t) => merchantKey(t.merchant) === sub.key && t.amount < 0)
        .toArray()
        .then((list) => list.sort((a, b) => b.date.localeCompare(a.date))),
    [sub.key],
  );
  const yearly = sub.monthlyCost * 12;
  const stillCharging = status?.status === "cancelled" && sub.lastDate > status.at;

  async function mark(s: SubStatus["status"] | null) {
    await setSubStatus(sub.key, s);
    onClose();
  }

  return (
    <Sheet title={sub.merchant} onClose={onClose}>
      <div className="detail-amount">
        {fmt(sub.amount)} <span className="muted small">{sub.cadence === "monthly" ? "a month" : "a year"}</span>
      </div>
      <p className="muted small">
        About {fmt(yearly)} a year · last charged {shortDate(sub.lastDate)} · next around {shortDate(sub.nextDate)}
      </p>

      {stillCharging && (
        <p className="warn-text">
          You marked this cancelled on {shortDate(status!.at)}, but it charged again on {shortDate(sub.lastDate)}. Check that the
          cancellation went through, or ask for a refund.
        </p>
      )}

      {!status && (
        <>
          <p className="small">Cancelled it? Mark it here: it stops counting as a running cost, and the app warns you if it charges again.</p>
          <div className="row-buttons">
            <button onClick={() => mark("cancelled")}>I cancelled it</button>
            <button onClick={() => mark("ignored")}>Not a subscription</button>
          </div>
        </>
      )}
      {status && (
        <div className="row-buttons">
          <button onClick={() => mark(null)}>
            {status.status === "ignored" ? "It is recurring after all" : "Not cancelled after all"}
          </button>
        </div>
      )}

      <h3 className="section-gap">Charges</h3>
      <ul className="list">
        {(history ?? []).slice(0, 24).map((t) => (
          <li key={t.id}>
            <span>
              {shortDate(t.date)} {t.date.slice(0, 4)}
            </span>
            <span className="num">{fmt(-t.amount, true)}</span>
          </li>
        ))}
      </ul>
    </Sheet>
  );
}
