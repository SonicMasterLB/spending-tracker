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

await step("Spending calendar", async () => {
  await page.getByRole("tab", { name: "Month" }).click();
  const cal = page.locator(".calendar");
  await cal.waitFor();
  const days = await cal.locator(".cal-day").count();
  if (days < 28 || days > 31) fail(`Calendar shows ${days} days`);
  await checkWidth(page, "Calendar");
  await shotAt(page, "month-calendar", ".calendar");
  // The busiest day opens its transactions; back closes them.
  await cal.locator(".cal-day.l4").first().click();
  await page.locator(".tx-list.drill li").first().waitFor();
  await shot(page, "calendar-day");
  await back(page);
  if ((await sheets(page)) !== 0) fail("Back should close the day's transactions");
});

await step("Charts", async () => {
  await page.getByRole("button", { name: "More charts" }).click();
  const screen = page.locator(".screen");
  await screen.waitFor();
  const cards = await screen.locator(".chart-card").count();
  if (cards < 7) fail(`Charts screen should show 7 charts, shows ${cards}`);
  await checkWidth(page, "Charts");
  await shotAt(page, "charts-top", ".screen .period-nav");
  // Tapping a month column reads out its amount.
  const months = screen.locator('[data-chart="months"]');
  await months.locator(".hit").last().click();
  if (!(await months.locator(".chart-readout").textContent())?.includes("RSD")) fail("Tapping a month should show its amount");
  await months.getByRole("button", { name: "Numbers" }).click();
  await months.locator(".num-table tbody tr").first().waitFor();
  // Tapping the running-total chart compares one day with last month.
  const pace = screen.locator('[data-chart="pace"]');
  await pace.locator("svg").click({ position: { x: 60, y: 60 } });
  if (!(await pace.locator(".chart-readout").textContent())?.includes("Day")) fail("Tapping the running total should show a day");
  for (const id of ["categories", "usual", "weekdays", "sizes", "inout"]) {
    if (!(await screen.locator(`[data-chart="${id}"]`).count())) fail(`Charts screen is missing the ${id} chart`);
  }
  if (!(await screen.locator('[data-chart="usual"] .diverging li').count())) fail("Against a usual month should list categories with 4 months of data");
  await shotAt(page, "charts-mid", '.screen [data-chart="categories"]');
  await shotAt(page, "charts-low", '.screen [data-chart="weekdays"]');
  await shotAt(page, "charts-end", '.screen [data-chart="inout"]');
  await back(page);
  await screen.waitFor({ state: "detached" });
  if (!(await tab(page, "Overview").getAttribute("class"))?.includes("active")) fail("Back from Charts should return to the Overview");
});

await step("Savings goal", async () => {
  await page.getByRole("button", { name: "Set a goal" }).click();
  await page.getByPlaceholder("e.g. New laptop").fill("Laptop");
  await page.getByPlaceholder("90.000").fill("90.000");
  await page.getByRole("button", { name: "Create goal" }).click();
  const row = page.locator(".goals li", { hasText: "Laptop" });
  await row.waitFor();
  await row.click();
  await page.getByLabel("Amount to move").fill("15.000");
  await page.getByRole("button", { name: "Put in", exact: true }).click();
  await page.locator(".goal-log li").first().waitFor();
  await checkWidth(page, "Goal sheet");
  await shot(page, "goal-sheet");
  await back(page);
  const text = await row.textContent();
  if (!text?.includes("15.000")) fail(`Goal row should show 15.000 saved, shows "${text}"`);
  await shotAt(page, "month-goals", ".goals");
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

await step("Split with a friend", async () => {
  await tab(page, "Activity").click();
  await page.locator(".tx-list li", { hasText: "Wolt" }).first().click();
  await page.getByRole("button", { name: /Split with friends/ }).click();
  await page.getByRole("button", { name: "Half each" }).click();
  await page.getByPlaceholder("e.g. Marko").fill("Marko");
  await page.getByPlaceholder("e.g. Marko").blur();
  await page.getByText(/Your share/).waitFor();
  await checkWidth(page, "Split");
  await shot(page, "split");
  await back(page);
  await tab(page, "Overview").click();
  const owed = page.locator(".owed li", { hasText: "Marko" });
  await owed.waitFor();
  await shotAt(page, "owed", ".owed");
  await owed.getByRole("button", { name: "Paid back" }).click();
  await owed.waitFor({ state: "detached" });
});

await step("Export to a spreadsheet", async () => {
  await tab(page, "Activity").click();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export", exact: true }).click();
  const file = await download;
  const text = await (await import("node:fs/promises")).readFile(await file.path(), "utf8");
  if (!text.startsWith("\ufeffDate;Place;Category;Amount (RSD)")) fail(`Export starts with "${text.slice(0, 40)}"`);
  const rows = text.trim().split("\r\n").length - 1;
  if (rows < 100) fail(`Export has only ${rows} rows`);
  notes.push(`exported ${rows} rows`);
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

/**
 * Makes every picture hold a made-up fiscal receipt, a refund unless told
 * otherwise: 500 RSD, today, QRTEST01-QRTEST01-<counter>. It stands in for the
 * phone's barcode reader, so each receipt doesn't need its own picture.
 */
async function picturesHoldReceipt(counter, { refund = true, invoiceType = 0 } = {}) {
  const vl = Buffer.alloc(600);
  vl.write("\x03QRTEST01QRTEST01", 0, "latin1");
  vl.writeUInt32LE(counter, 17);
  vl.writeBigUInt64LE(5_000_000n, 25);
  vl.writeBigUInt64LE(BigInt(Date.now()), 33);
  vl[41] = invoiceType;
  vl[42] = refund ? 1 : 0;
  await page.evaluate((rawValue) => {
    window.BarcodeDetector = class {
      detect = async () => [{ rawValue }];
    };
  }, `https://suf.purs.gov.rs/v/?vl=${encodeURIComponent(vl.toString("base64"))}`);
}

/** Picks a picture with one of the buttons on the Add screen. */
async function pickPicture(button) {
  await tab(page, "Add").click();
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: button }).click();
  await (await chooser).setFiles(new URL("./fiscal-qr.png", import.meta.url).pathname);
}

await step("Refund QR code, tapped twice", async () => {
  await picturesHoldReceipt(2002);
  const pick = async () => {
    await pickPicture(/Scan a QR code from the gallery/);
    await page.getByRole("heading", { name: "Refund receipt" }).waitFor({ timeout: 15000 });
  };
  await pick();
  await checkWidth(page, "QR refund");
  await page.getByPlaceholder("e.g. Maxi").fill("Zara");
  await page.getByRole("button", { name: "Save", exact: true }).evaluate((b) => {
    b.click();
    b.click();
  });
  await page.getByRole("heading", { name: "Saved" }).waitFor();
  await shot(page, "qr-refund-saved");
  await page.getByRole("button", { name: "See transactions" }).click();
  const rows = page.locator(".tx-list li", { hasText: "Zara" });
  await rows.first().waitFor();
  if ((await rows.count()) !== 1) fail(`A refund tapped twice was saved ${await rows.count()} times`);
  const amount = await rows.first().locator(".num.pos").textContent();
  if (!amount?.includes("500")) fail(`Refund of 500 shows as ${amount}`);
  await pick();
  await page.getByText(/You already saved this receipt/).waitFor();
  if (await page.getByRole("button", { name: "Save", exact: true }).isEnabled()) fail("Saving the same refund twice should be blocked");
  await page.getByRole("button", { name: "Cancel" }).click();
  await page.evaluate(() => delete window.BarcodeDetector);
});

await step("Refund receipt read by Claude", async () => {
  // A made-up key and answers: nothing is sent to Claude.
  await page.evaluate(async () => {
    await new Promise((resolve, reject) => {
      const req = indexedDB.open("spending");
      req.onerror = () => reject(req.error);
      req.onsuccess = () => {
        const t = req.result.transaction(["settings"], "readwrite");
        t.objectStore("settings").put({ key: "apiKey", value: "e2e-not-a-key" });
        t.oncomplete = () => resolve(req.result.close());
        t.onerror = () => reject(t.error);
      };
    });
    const realFetch = window.fetch;
    window.claude = { shop: "", calls: 0 };
    window.fetch = async (input, init) => {
      if (!String(input?.url ?? input).startsWith("https://api.anthropic.com/")) return realFetch(input, init);
      window.claude.calls++;
      const item = { name: "Majica", quantity: 1, unitPrice: 500, total: 500, categoryId: "shopping" };
      const receipt = { isReceipt: true, merchant: window.claude.shop, date: null, total: 500, paymentMethod: "card", items: [item] };
      const message = {
        id: "msg_e2e",
        type: "message",
        role: "assistant",
        model: "e2e",
        content: [{ type: "text", text: JSON.stringify(receipt) }],
        stop_reason: "end_turn",
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      };
      return new Response(JSON.stringify(message), { headers: { "content-type": "application/json" } });
    };
  });
  const claudeReads = (shop) => page.evaluate((shop) => void (window.claude.shop = shop), shop);
  const saveAndCheck = async (shop, how, refund = true) => {
    await page.getByRole("heading", { name: /^Check the/ }).waitFor({ timeout: 15000 });
    await checkWidth(page, `Receipt ${how}`);
    await page.getByRole("button", { name: /^Save (receipt|refund)$/ }).click();
    await page.getByRole("heading", { name: "Saved" }).waitFor();
    await page.getByRole("button", { name: "See transactions" }).click();
    const row = page.locator(".tx-list li", { hasText: shop }).first();
    await row.waitFor();
    const amount = row.locator(".num");
    const back = !!(await amount.getAttribute("class"))?.includes("pos");
    if (back !== refund) fail(`A 500 ${refund ? "refund" : "purchase"} ${how} is saved as ${await amount.textContent()}`);
  };

  await picturesHoldReceipt(2003);
  await claudeReads("Sport Vision");
  await pickPicture(/Scan a QR code from the gallery/);
  await page.getByRole("button", { name: /Let Claude read the shop and items/ }).click();
  await saveAndCheck("Sport Vision", "read by Claude from the QR screen");

  await picturesHoldReceipt(2004);
  await claudeReads("Planeta Sport");
  await pickPicture(/Scan a receipt/);
  await saveAndCheck("Planeta Sport", "photographed with Scan a receipt");

  // The same photo again is refused before Claude is asked to read it.
  const calls = await page.evaluate(() => window.claude.calls);
  await pickPicture(/Scan a receipt/);
  await page.getByText(/You already saved this receipt|Check the/).waitFor({ timeout: 15000 });
  if (!(await page.getByText(/You already saved this receipt/).count())) fail("The same refund photographed twice should be refused");
  if ((await page.evaluate(() => window.claude.calls)) !== calls) fail("A receipt that's already saved shouldn't be sent to Claude");
  await page.getByRole("button", { name: /^(Back|Cancel)$/ }).click();

  // A purchase stays a purchase, and its QR code is known afterwards.
  await picturesHoldReceipt(2005, { refund: false });
  await claudeReads("Knjizara Primer");
  await pickPicture(/Scan a receipt/);
  await saveAndCheck("Knjizara Primer", "photographed with Scan a receipt", false);
  await pickPicture(/Scan a QR code from the gallery/);
  await page.getByText(/You already saved this receipt/).waitFor({ timeout: 15000 });
  await page.getByRole("button", { name: "Cancel" }).click();

  // A till's training receipt isn't saved this way either.
  await picturesHoldReceipt(2006, { refund: false, invoiceType: 3 });
  await pickPicture(/Scan a receipt/);
  await page.getByText(/This is a training receipt/).waitFor({ timeout: 15000 });
  await page.getByRole("button", { name: "Back", exact: true }).click();

  // The same with a real picture: this one was saved from its QR code above.
  await page.evaluate(() => delete window.BarcodeDetector);
  await pickPicture(/Scan a receipt/);
  await page.getByText(/You already saved this receipt/).waitFor({ timeout: 15000 });
  await page.getByRole("button", { name: "Back", exact: true }).click();
});

if (INLINE) {
  const wanted = (process.env.E2E_INLINE_SHOTS ?? "charts-top,charts-mid,charts-low,charts-end,overview-month").split(",");
  writeFileSync("e2e-inline.json", JSON.stringify(wanted.map((n) => inline.find(([m]) => m === n)).filter(Boolean)));
}

if (pageErrors.length) fail(`Errors in the page: ${[...new Set(pageErrors)].slice(0, 3).join(" | ")}`);

await browser.close();

if (failures.length) {
  console.log(`${failures.length} check(s) failed.`);
  process.exit(1);
}
console.log(`::notice title=e2e::All mobile checks passed (${notes.join(", ")}).`);
