import { db, type Receipt } from "../db";
import { blobToBase64 } from "./claude";

/**
 * Everything lives in the phone's browser storage, so a backup file is the
 * only copy outside it. Receipt photos are included as base64.
 */
export async function exportBackup(): Promise<Blob> {
  const [transactions, receipts, statements, rules, settings] = await Promise.all([
    db.transactions.toArray(),
    db.receipts.toArray(),
    db.statements.toArray(),
    db.rules.toArray(),
    db.settings.toArray(),
  ]);
  const receiptsOut = await Promise.all(
    receipts.map(async (r) => ({ ...r, image: r.image ? await blobToBase64(r.image) : undefined })),
  );
  const payload = {
    app: "spending-tracker",
    version: 1,
    exportedAt: new Date().toISOString(),
    transactions,
    receipts: receiptsOut,
    statements,
    rules,
    // The API key stays out of backups.
    settings: settings.filter((s) => s.key !== "apiKey"),
  };
  return new Blob([JSON.stringify(payload)], { type: "application/json" });
}

function base64ToBlob(b64: string, type: string): Blob {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type });
}

/** Replaces all data and settings with the backup's contents. Only this phone's API key is kept. */
export async function restoreBackup(file: Blob): Promise<number> {
  const data = JSON.parse(await file.text());
  if (data?.app !== "spending-tracker") throw new Error("That isn't a backup from this app.");
  await db.transaction("rw", [db.transactions, db.receipts, db.statements, db.rules, db.settings], async () => {
    await Promise.all([
      db.transactions.clear(),
      db.receipts.clear(),
      db.statements.clear(),
      db.rules.clear(),
      // Settings made after the backup have to go too, or they'd outlive the restore.
      db.settings.where("key").notEqual("apiKey").delete(),
    ]);
    await db.transactions.bulkAdd(data.transactions ?? []);
    await db.receipts.bulkAdd(
      (data.receipts ?? []).map((r: Receipt & { image?: string }) => ({
        ...r,
        image: r.image ? base64ToBlob(r.image, "image/jpeg") : undefined,
      })),
    );
    await db.statements.bulkAdd(data.statements ?? []);
    await db.rules.bulkAdd(data.rules ?? []);
    for (const s of data.settings ?? []) if (s.key !== "apiKey") await db.settings.put(s);
  });
  return (data.transactions ?? []).length;
}

export function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
