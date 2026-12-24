import { db, getSetting, setSetting, type Transaction } from "../db";

/** What you changed yourself on a bank row, kept after its statement is removed. */
interface KeptRow {
  /** The row's dedupeKey. */
  key: string;
  /** Only when you picked the category by hand. */
  categoryId?: string;
  note?: string;
  owedBack?: number;
  owedBy?: string;
  owedSettled?: string;
}

/** Lives in settings, so it's part of backups. */
const SETTING = "removedRowChanges";

const load = () => getSetting<KeptRow[]>(SETTING, []);

async function save(kept: KeptRow[]): Promise<void> {
  if (kept.length) await setSetting(SETTING, kept);
  else await db.settings.delete(SETTING);
}

/** "nlb|booking date|amount" from a dedupeKey: the part that doesn't depend on how the bank's text was read. */
function dateAndAmount(key: string): string {
  return key.split("|").slice(0, 3).join("|");
}

function changesOn(t: Transaction): KeptRow | null {
  const kept: KeptRow = {
    key: t.dedupeKey,
    ...(t.categoryLocked ? { categoryId: t.categoryId } : {}),
    ...(t.note ? { note: t.note } : {}),
    ...(t.owedBack ? { owedBack: t.owedBack, owedBy: t.owedBy, owedSettled: t.owedSettled } : {}),
  };
  return Object.keys(kept).length > 1 ? kept : null;
}

/** Remembers your changes on bank rows that are being removed. Call it in the transaction that removes them. */
export async function keepChanges(removed: Transaction[]): Promise<void> {
  const keys = new Set(removed.map((t) => t.dedupeKey));
  const older = (await load()).filter((k) => !keys.has(k.key));
  await save([...older, ...removed.map(changesOn).filter((k) => k !== null)]);
}

/** Fills in what the row doesn't have yet; a receipt merged into it may already have brought its own. */
function apply(k: KeptRow, t: Transaction): void {
  if (k.categoryId && !t.categoryLocked) {
    t.categoryId = k.categoryId;
    t.categoryLocked = true;
  }
  if (k.note && !t.note) t.note = k.note;
  if (k.owedBack && !t.owedBack) {
    t.owedBack = k.owedBack;
    t.owedBy = k.owedBy;
    t.owedSettled = k.owedSettled;
  }
}

/**
 * Puts remembered changes back on rows about to be added, and returns how many
 * rows got theirs. Claude may read the bank's text a little differently the
 * second time, so a row that isn't found by its key is matched by booking date
 * and amount, but only when nothing else has the same ones. What can't be
 * placed stays remembered.
 */
export async function putBackChanges(rows: Transaction[]): Promise<number> {
  const kept = await load();
  const byKey = new Map(rows.map((t) => [t.dedupeKey, t]));
  const placed = new Map<KeptRow, Transaction>();
  for (const k of kept) {
    const t = byKey.get(k.key);
    if (t) placed.set(k, t);
  }

  const found = new Set(placed.values());
  const looseKept = kept.filter((k) => !placed.has(k));
  const looseRows = rows.filter((t) => !found.has(t));
  for (const k of looseKept) {
    const same = dateAndAmount(k.key);
    const candidates = looseRows.filter((t) => dateAndAmount(t.dedupeKey) === same);
    const rivals = looseKept.filter((o) => dateAndAmount(o.key) === same);
    if (candidates.length === 1 && rivals.length === 1) placed.set(k, candidates[0]);
  }

  for (const [k, t] of placed) apply(k, t);
  if (placed.size) await save(kept.filter((k) => !placed.has(k)));
  return placed.size;
}
