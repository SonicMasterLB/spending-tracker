import { useState } from "react";
import type { Transaction } from "../db";
import { fmt } from "../lib/money";
import { spendValue } from "../lib/reports";
import { TxRow } from "../pages/Activity";
import { TxSheet } from "./TxSheet";
import { Sheet } from "./ui";

/** The transactions behind one line of a report, e.g. a category or a shop in a given month. */
export function DrillSheet({ title, subtitle, txs, onClose }: { title: string; subtitle: string; txs: Transaction[]; onClose: () => void }) {
  const [openId, setOpenId] = useState<number | null>(null);
  const total = txs.reduce((s, t) => s + spendValue(t), 0);
  const list = [...txs].sort((a, b) => b.date.localeCompare(a.date) || (a.id ?? 0) - (b.id ?? 0));

  return (
    <>
      <Sheet title={title} onClose={onClose}>
        <div className="detail-amount">{fmt(total)}</div>
        <p className="muted small">
          {subtitle} · {list.length} transaction{list.length === 1 ? "" : "s"}
        </p>
        <ul className="tx-list drill">
          {list.map((t) => (
            <TxRow key={t.id} t={t} showDate onOpen={() => setOpenId(t.id!)} />
          ))}
        </ul>
      </Sheet>
      {openId != null && <TxSheet id={openId} onClose={() => setOpenId(null)} />}
    </>
  );
}
