// Prints part of e2e-inline.json (written by e2e-mobile.mjs) as annotations.
// GitHub keeps 4096 characters per annotation and 10 of each level per step,
// so each screenshot is split into chunks. Usage: node print-inline-shots.mjs <from> <to>
import { existsSync, readFileSync } from "node:fs";

if (!existsSync("e2e-inline.json")) process.exit(0);
const shots = JSON.parse(readFileSync("e2e-inline.json", "utf8"));
const SIZE = 4000;
const chunks = [];
for (const [name, b64] of shots) {
  const n = Math.ceil(b64.length / SIZE);
  for (let i = 0; i < n; i++) chunks.push([`shot ${name} ${i + 1}/${n}`, b64.slice(i * SIZE, (i + 1) * SIZE)]);
}
const from = Number(process.argv[2] ?? 0);
const to = Math.min(chunks.length, Number(process.argv[3] ?? chunks.length));
chunks.slice(from, to).forEach(([title, data], i) => console.log(`::${i < 10 ? "notice" : "warning"} title=${title}::${data}`));
if (from === 0) console.log(`${chunks.length} chunks in total`);
