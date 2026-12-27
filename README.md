# Spending

A personal spending tracker that installs on an Android phone as an app. It reads NLB Serbia statement PDFs and photos of shop receipts with Claude, sorts spending into categories, shows daily, weekly, monthly and yearly reports, suggests what to cut, and answers questions about your own data.

All data stays on the phone (browser storage). The only thing that leaves it is what you send to Claude: a statement, a receipt photo, a spending summary or a chat question.

## What it does

- **NLB statements.** Pick or share the monthly PDF from NLB Klik. Claude reads every row, then the app checks its reading against the bank's own numbers: opening balance + money in − money out must equal the closing balance, and every row's running balance (Saldo) must follow from the row before. A misread digit or a skipped row shows up as "Doesn't add up", with the bad rows marked. Importing the same statement twice adds nothing.
- **Receipts.** Take a photo. Claude reads the shop, date, total, payment method and each item (Cyrillic or Latin). A card receipt is matched to its bank row (same amount, within 4 days) so it counts once, whichever arrives first. Cash receipts count as spending; ATM withdrawals don't. The app reads the QR code on the receipt too, so a refund is saved as money back and the same receipt isn't saved twice. A card refund is matched to its bank row when the shop and amount are the same, the bank has it within two weeks, and nothing else fits; otherwise the app leaves both and says so.
- **Categories.** Claude guesses; you correct. Change a category once and that merchant goes there from then on (or change just the one transaction). Rename messy bank names ("MAXI 0123 BEOGRAD" to "Maxi") everywhere at once. Remembered choices are listed in Settings.
- **Reports.** Day, week, month and year views with a per-day (or per-month) chart, where the money went (with each category compared to its usual level), top places, income and what's left over, and a comparison with your usual level at the same point in the period. Tap a category or a place to see the transactions behind it. Claude can write a short report for any period.
- **Budgets.** A monthly limit overall and per category, filled in from your recent months if you like. The month view shows progress, what's left per day and where the month is heading; tips warn you before a budget runs over. Subscriptions and bills count once rather than as a daily pace, and the ones still due this month are set aside before the per-day figure.
- **Savings goals.** Set what you're saving for, how much and (if you like) by when. Add or take out money as you go; the app shows how much is left and what to put aside each month to make the date.
- **Split with friends.** On any payment, mark the part friends owe you back (half each, three ways, or any amount). Only your share counts in reports and budgets, and the Overview lists who still owes you until you mark it paid back.
- **Spending calendar.** The month as a calendar, each day shaded by what it cost, with your no-spend days and how many you've had in a row. Bills and subscriptions that come out on their own don't break a no-spend day. Tap a day to see what you bought.
- **Charts.** A Charts screen (More charts on the Overview) shows spending month by month, this month's running total against last month, categories month by month, changes against a usual month, the day of the week, purchase sizes, and money in against money out. Every chart has a Numbers table.
- **Spreadsheet export.** Activity's Export saves what's on screen (all of it, or the month, category or search you picked) as a CSV that Excel and Google Sheets open directly, with Cyrillic intact.
- **Recurring charges.** Subscriptions and bills are found automatically, with the next charge date and the ones due this week. Mark one cancelled and the app warns you if it charges again; dismiss anything that isn't really recurring.
- **Suggestions.** Rule-based tips (budgets at risk, categories running high, frequent small purchases, recurring charges) plus on-demand suggestions from Claude with concrete cheaper alternatives.
- **Ask.** Chat with Claude about your spending. Claude looks up the numbers itself with read-only tools over your data; it never gets the full history in one go.
- **Backup.** Export and restore everything (including receipt photos) as one JSON file. The API key is never included.
- **Fixing mistakes.** If a statement import went wrong, remove it in Settings and import the PDF again; matched receipts are kept, and your splits, notes and category choices come back with the import. Scanned and hand-entered amounts and dates can be corrected.
- **Android.** Installs from Chrome, takes PDFs and photos from the share menu, and the back button closes sheets and steps back to the Overview instead of closing the app.

## Setup

### 1. Claude API key

1. On claude.ai, go to **Settings → Billing** and claim the Max plan's monthly API credit into a Console organization.
2. In that organization on [console.anthropic.com](https://console.anthropic.com), create an API key.
3. Optional but sensible: set a monthly spend limit for the organization so nothing can go past the free credit.

The key is entered in the app's Settings screen and stored only on the phone.

### 2. Host it (free)

The app is a static site, so any static host works. With Vercel:

1. Sign in at [vercel.com](https://vercel.com) with GitHub.
2. **Add New → Project**, import `spending-tracker`. Vercel detects Vite; keep the defaults (build `npm run build`, output `dist`).
3. Deploy. Every push to `main` redeploys automatically.

The site's address is public, but anyone opening it gets an empty app: your data and key live only on your phone.

### 3. Install on the phone

Open the site in Chrome on the phone, then **⋮ → Add to Home screen → Install**. After that it opens like a normal app, works offline for viewing, and shows up in Android's share menu for PDFs and images.

## Development

```
npm install
npm run dev      # local server, also reachable from the phone on the same Wi-Fi
npm test         # unit tests
npm run build    # type-check and production build into dist/
```

Stack: Vite, React, TypeScript, Dexie (IndexedDB), vite-plugin-pwa, and the Anthropic TypeScript SDK called directly from the browser with the user's own key. Model: Claude Opus 5.5, with the API's server-side refusal fallback turned on. Statement reading streams its answer, because a month of rows can be longer than the SDK allows for a single non-streaming request.

GitHub Actions (`.github/workflows/ci.yml`) type-checks, tests and builds every push.

## Costs

Each statement, receipt, suggestion refresh or chat question is one or a few API calls. Typical personal use should stay well inside the $100 monthly credit, but this is an estimate, not a measurement: the Console's usage page shows the real figure.
