// Mobile smoke test, run in CI against the production build (vite preview).
// It fills the app with three months of made-up spending, then walks the
// screens on a phone-sized viewport (Xiaomi 11T Pro: 393 x 873 CSS px) and
// checks that nothing is wider than the screen, that the back button closes
// sheets instead of leaving the app, and that the main flows work.
// Failures are printed as GitHub annotations. Screenshots go to e2e-shots/.
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium } from "playwright";

const BASE = process.env.E2E_URL ?? "http://localhost:4173/";
const SHOTS = "e2e-shots";
mkdirSync(SHOTS, { recursive: true });

const failures = [];
const notes = [];
const fail = (msg) => {
  failures.push(msg);
  console.log(`::error title=e2e::${msg}`);
};

// ------------------------------------------------------------- sample data

function iso(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function sampleTransactions() {
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const out = [];
  const add = (date, amount, merchant, categoryId, extra = {}) =>
    out.push({
      date: iso(date),
      amount,
      description: `POS ${merchant.toUpperCase()} BEOGRAD`,
      merchant,
      categoryId,
      source: "nlb",
      paymentMethod: "card",
      dedupeKey: `e2e|${out.length}`,
      ...extra,
    });
  const today = new Date();
  for (let back = 120; back >= 0; back--) {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - back);
    const dom = d.getDate();
    if (back % 3 === 0) add(d, -Math.round(1500 + rand() * 2500), "Maxi", "groceries");
    if (back % 2 === 0) add(d, -Math.round(280 + rand() * 120), "Kafeterija", "dining");
    if (back % 5 === 0) add(d, -Math.round(1200 + rand() * 1300), "Wolt", "delivery");
    if (back % 7 === 0) add(d, -5200, "NIS Petrol", "transport");
    if (back % 7 === 3) add(d, -800, "Pijaca Kalenić", "groceries", { source: "manual", paymentMethod: "cash" });
    if (dom === 12) add(d, -1299, "Netflix", "subscriptions");
    if (dom === 1) add(d, -699, "Spotify", "subscriptions");
    if (dom === 7) add(d, -3890, "Yettel", "utilities");
    if (dom === 15) add(d, -Math.round(4200 + rand() * 600), "EPS", "utilities");
    if (dom === 5) add(d, 152000, "Employer d.o.o.", "income");
    if (dom === 6) add(d, -10000, "ATM NLB", "cash");
    if (back === 9) add(d, -3000, "PAYPAL*AMAZONMKTPLACEEU-SARLDEDUCTIONSERVICES", "shopping");
  }
  return out;
}

async function seed(page) {
  const txs = sampleTransactions();
  await page.evaluate(
    (txs) =>
      new Promise((resolve, reject) => {
        const req = indexedDB.open("spending");
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const db = req.result;
          const t = db.transaction(["transactions"], "readwrite");
          const store = t.objectStore("transactions");
          for (const x of txs) store.add(x);
          t.oncomplete = () => {
            db.close();
            resolve(undefined);
          };
          t.onerror = () => reject(t.error);
        };
      }),
    txs,
  );
  notes.push(`seeded ${txs.length} transactions`);
}

// ----------------------------------------------------------------- checks

async function checkWidth(page, label) {
  const r = await page.evaluate(() => {
    const w = window.innerWidth;
    const offenders = [];
    for (const el of document.querySelectorAll("body *")) {
      const b = el.getBoundingClientRect();
      if (!b.width || !b.height) continue;
      if (b.right > w + 1 || b.left < -1) {
        const cls = typeof el.className === "string" ? el.className : "";
        offenders.push(`${el.tagName.toLowerCase()}${cls ? "." + cls.split(" ").join(".") : ""} "${(el.textContent || "").trim().slice(0, 30)}" ${Math.round(b.left)}..${Math.round(b.right)}`);
      }
      if (offenders.length >= 4) break;
    }
    return { w, scroll: document.documentElement.scrollWidth, offenders };
  });
  if (r.offenders.length || r.scroll > r.w + 1) fail(`${label}: wider than the ${r.w}px screen (page ${r.scroll}px): ${r.offenders.join("; ")}`);
}

// With E2E_INLINE=1, small JPEGs of the screen are also printed as notices,
// so they can be read back from the check run without downloading artifacts.
const INLINE = process.env.E2E_INLINE === "1";
const inline = [];

async function shot(page, name) {
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
  if (INLINE) inline.push([name, (await page.screenshot({ type: "jpeg", quality: 25, scale: "css" })).toString("base64")]);
}

/** A viewport shot with `selector` scrolled to the top of the screen. */
async function shotAt(page, name, selector) {
  if (!INLINE) return;
  await page.locator(selector).first().evaluate((el) => el.scrollIntoView({ block: "start" }));
  await page.waitForTimeout(150);
  inline.push([name, (await page.screenshot({ type: "jpeg", quality: 25, scale: "css" })).toString("base64")]);
  await page.evaluate(() => window.scrollTo(0, 0));
}

async function step(name, fn) {
  try {
    await fn();
  } catch (e) {
    fail(`${name}: ${String(e?.message ?? e).split("\n")[0]}`);
  }
}

const tab = (page, name) => page.locator(`.tabbar button[aria-label="${name}"]`);
const back = async (page) => {
  await page.evaluate(() => history.back());
  await page.waitForTimeout(400);
};
const sheets = (page) => page.locator(".sheet").count();

// ------------------------------------------------------------------- run

const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: 393, height: 873 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
  locale: "sr-Latn-RS",
});
const page = await context.newPage();
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(e.message));
page.on("console", (m) => m.type() === "error" && pageErrors.push(m.text()));
page.on("dialog", (d) => d.accept());

await page.goto(BASE);
await page.getByText("No data yet").waitFor();
await seed(page);
await page.reload();
await page.getByText("Spent").first().waitFor();

for (const p of ["Day", "Week", "Month", "Year"]) {
  await step(`Overview ${p}`, async () => {
    await page.getByRole("tab", { name: p }).click();
    await page.waitForTimeout(250);
    await checkWidth(page, `Overview, ${p}`);
    await shot(page, `overview-${p.toLowerCase()}`);
  });
}

await step("Budgets", async () => {
  await page.getByRole("tab", { name: "Month" }).click();
  await page.getByRole("button", { name: "Set budgets" }).click();
  await page.getByRole("button", { name: "Suggest from my recent months" }).click();
  await checkWidth(page, "Budget sheet");
  await shot(page, "budget-sheet");
  await page.getByRole("button", { name: "Save budgets" }).click();
  await page.locator(".budgets li").first().waitFor();
  notes.push(`${await page.locator(".budgets li").count()} budget rows`);
  await checkWidth(page, "Overview with budgets");
  await shot(page, "overview-month-budgets");
  await shotAt(page, "month-budgets", ".budgets");
  await shotAt(page, "month-categories", ".rank.selectable");
  await shotAt(page, "month-recurring", "h3:text('Recurring charges')");
});

await step("Drill-down and back", async () => {
  await page.locator(".rank.selectable li").first().click();
  await page.locator(".tx-list.drill li").first().waitFor();
  await checkWidth(page, "Category drill-down");
  await shot(page, "drill-down");
  await page.locator(".tx-list.drill li").first().click();
  await page.waitForTimeout(300);
  if ((await sheets(page)) !== 2) fail(`Drill-down: expected 2 sheets open, found ${await sheets(page)}`);
  await checkWidth(page, "Transaction sheet");
  await shot(page, "transaction-sheet");
  await back(page);
  if ((await sheets(page)) !== 1) fail(`Back from a transaction should leave the drill-down open; ${await sheets(page)} sheets open`);
  await back(page);
  if ((await sheets(page)) !== 0) fail(`Second back should close the drill-down; ${await sheets(page)} sheets open`);
  if (!page.url().startsWith(BASE)) fail(`Back left the app: now at ${page.url()}`);
});

await step("Recurring charges", async () => {
  const netflix = page.locator(".list li.tappable", { hasText: "Netflix" }).first();
  await netflix.click();
  await page.getByRole("button", { name: "I cancelled it" }).click();
  await page.getByRole("button", { name: /Show 1 cancelled or dismissed/ }).waitFor();
});

await step("Activity", async () => {
  await tab(page, "Activity").click();
  await page.locator(".tx-list li").first().waitFor();
  await checkWidth(page, "Activity");
  await shot(page, "activity");
  await page.locator(".tx-list li").first().click();
  await page.locator(".sheet").waitFor();
  await back(page);
  if ((await sheets(page)) !== 0) fail("Back should close the transaction sheet on Activity");
  if (!(await tab(page, "Activity").getAttribute("class"))?.includes("active")) fail("Back from a sheet should stay on Activity");
  await back(page);
  if (!(await tab(page, "Overview").getAttribute("class"))?.includes("active")) fail("Back from Activity should return to the Overview");
  if (!page.url().startsWith(BASE)) fail(`Back left the app: now at ${page.url()}`);
});

for (const t of ["Add", "Ask", "Settings"]) {
  await step(t, async () => {
    await tab(page, t).click();
    await page.waitForTimeout(250);
    await checkWidth(page, t);
    await shot(page, t.toLowerCase());
  });
}

await step("Add by hand", async () => {
  await tab(page, "Add").click();
  await page.getByRole("button", { name: /Add by hand/ }).click();
  await page.getByPlaceholder("e.g. Pijaca, haircut").fill("Frizer");
  await page.locator('input[inputmode="decimal"]').first().fill("1.200");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.locator(".tx-list li", { hasText: "Frizer" }).first().waitFor();
  const amount = await page.locator(".tx-list li", { hasText: "Frizer" }).first().locator(".num").textContent();
  if (!amount?.includes("1.200")) fail(`Manual entry of "1.200" saved as ${amount}`);
});

await step("QR code from the gallery", async () => {
  // A made-up fiscal receipt QR: 1.234,56 RSD on 10 Dec 2026, receipt QRTEST01-QRTEST01-1001.
  const pick = async () => {
    await tab(page, "Add").click();
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: /Scan a QR code from the gallery/ }).click();
    await (await chooser).setFiles(new URL("./fiscal-qr.png", import.meta.url).pathname);
    await page.getByRole("heading", { name: "Fiscal receipt" }).waitFor({ timeout: 15000 });
  };
  await pick();
  await checkWidth(page, "QR receipt");
  await shot(page, "qr-receipt");
  const amount = await page.locator('input[inputmode="decimal"]').first().inputValue();
  if (amount !== "1234,56") fail(`QR receipt amount read as "${amount}", expected 1234,56`);
  const date = await page.locator('input[type="date"]').first().inputValue();
  if (date !== "2026-12-10") fail(`QR receipt date read as ${date}, expected 2026-12-10`);
  await page.getByPlaceholder("e.g. Maxi").fill("Lilly drogerija");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByRole("heading", { name: "Saved" }).waitFor();
  await page.getByRole("button", { name: "See transactions" }).click();
  await page.locator(".tx-list li", { hasText: "Lilly drogerija" }).first().waitFor();
  // The same receipt a second time is refused.
  await pick();
  await page.getByText(/You already saved this receipt/).waitFor();
  if (await page.getByRole("button", { name: "Save", exact: true }).isEnabled()) fail("Saving the same fiscal receipt twice should be blocked");
  await page.getByRole("button", { name: "Cancel" }).click();
});

if (INLINE) {
  const wanted = (process.env.E2E_INLINE_SHOTS ?? "month-budgets,month-categories,month-recurring,budget-sheet,transaction-sheet,drill-down").split(",");
  writeFileSync("e2e-inline.json", JSON.stringify(wanted.map((n) => inline.find(([m]) => m === n)).filter(Boolean)));
}

if (pageErrors.length) fail(`Errors in the page: ${[...new Set(pageErrors)].slice(0, 3).join(" | ")}`);

await browser.close();

if (failures.length) {
  console.log(`${failures.length} check(s) failed.`);
  process.exit(1);
}
console.log(`::notice title=e2e::All mobile checks passed (${notes.join(", ")}).`);
