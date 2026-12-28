# Ledgerly implementation plan

An offline-first personal finance app in the spirit of Microsoft Money, based on the
[XDA article](https://www.xda-developers.com/asked-claude-code-to-build-an-offline-alternative-to-microsoft-money-it-puts-paid-apps-to-shame/)
and its screenshots (published Dec 26, 2026).

## 1. What the reference shows

| Source | Observed |
| --- | --- |
| Dashboard | Greeting with budget summary, net worth chart with range picker, month-to-date income and expenses against the same day last month, savings rate bars, spending donut, budget bars, upcoming bills, recent transactions, insights, goals. "Customize" button. |
| Transactions | Register with search, category, account, type and advanced filters, totals strip, bulk selection, sortable columns, status, tags, notes and repeat markers, undo, import. |
| Transaction dialog | Expense, income or transfer; large amount field; merchant, category, account, date, status; notes, tags and repeat; delete. The article also mentions splits. |
| Budgets | Gauge with a safe daily amount, pace chart against last month, daily spending heatmap, category cards (On track, Close, Over) with a time-elapsed marker, planned vs actual view, templates. |
| Calendar | Month, week and agenda views; colour-coded events; day panel with balance, overdue, expected income and upcoming items with one-click completion. |
| Savings goals | Illustrated cards, progress ring, projected finish and months ahead or behind. |
| Reports | 12 reports in Spending, Progress and Highlights groups, date range, export. |
| What-if simulator | Stackable decisions with sliders, two projections, before and after metrics, goal finish-date shifts, saved scenarios. |
| Shell | Grouped collapsible sidebar, Ctrl/Cmd+K search, month or range picker, privacy toggle, appearance menu (theme, accent, density), notifications. |
| Named, not shown | Accounts, recurring payments, investments, net worth, debt planner, cash flow, settings. These are our own design. |

**Stated limits of the original:** no bank sync, manual investment prices, manual backups.
The base app keeps the first two, because they are what makes it private and offline, and softens the
third with backup reminders and one-click backup and restore. Stage 2 (section 6) adds optional bank sync.

**Deliberate differences:** original artwork, and monogram tiles instead of company logos.

## 2. Architecture

- **React, TypeScript, Vite**, installed as a **PWA** with a precached app shell. No server, no telemetry, no runtime network requests; fonts are bundled.
- **IndexedDB** (Dexie) is the source of truth. A Zustand store holds the data in memory and writes through in atomic batches, which also provides undo and redo. Tabs stay in sync through `BroadcastChannel`.
- **Pure calculation engine** with no React, database or clock access; `today` is always a parameter.
- **Hand-written SVG charts** themed with CSS variables.

```
src/core     types, money, dates, store        src/ui      components, icons
src/engine   calculations (unit tested)        src/charts  SVG charts
src/data     sample data, categories, import   src/app     shell, router, dialogs
src/pages    one folder per section            src/styles  design tokens
```

### Rules every module follows

1. Money is integer cents. Dates are local `YYYY-MM-DD` strings, never `Date` or UTC timestamps.
2. `amount` is a magnitude and `type` gives the sign. A negative expense is a refund.
3. Transfers, including card and loan payments, are never income or expenses. Loan interest is an expense on the loan account.
4. Splits sum exactly to the transaction amount, and category totals count splits.
5. Investment account value = cash + shares × latest price. Net worth = the sum of all account values.
6. Money is rendered through the shared component so privacy mode hides it everywhere.
7. All writes go through `commit()`, so they are atomic and can be undone.

## 3. Work breakdown

| Phase | Work | Runs |
| --- | --- | --- |
| 0 | Types, store, money and dates, design tokens, tooling | first |
| 1 | Engine; sample data and file formats; UI kit and shell; charts and goal artwork | in parallel |
| 2 | Dashboard; Transactions; Budgets, Calendar, Recurring; Goals, What-if, Cash flow; Accounts, Investments, Net worth, Debt; Reports, Settings | in parallel |
| 3 | Integration, browser testing, review, fixes | last |

## 4. Acceptance criteria

- Every sidebar section works on real data, with useful empty states.
- Create, edit, delete and undo work and survive a reload.
- Import of CSV, OFX/QFX and QIF with preview and duplicate detection; export to CSV; JSON backup restores identically.
- The same figure agrees everywhere it appears (dashboard, budgets, reports).
- The simulator baseline equals the cash flow forecast when no decision is enabled.
- The app loads and works with the network disabled after the first visit.
- Light and dark themes, keyboard operation, visible focus, reduced motion, and layouts from 390px to wide desktop.
- Type check, unit tests and production build pass, with no console errors in the browser.

## 5. Risks

| Risk | Response |
| --- | --- |
| Browser clears site data | Request persistent storage, remind about backups, one-click restore |
| Forecasts look more certain than they are | State assumptions beside the chart |
| Large ledgers slow the register | Windowed rows, memoised calculations |
| Bank CSV formats vary | Column mapping and a preview before anything is saved |
| Data is not encrypted at rest | Say so in Settings; rely on OS disk encryption |

### Added after the initial plan: Exposure

A page under Insights showing what the whole portfolio is really exposed to, looking through funds to
what they hold.

- **Dimensions:** asset class, region, country, sector, industry, currency, company, market cap, style, bond credit quality and maturity, tax treatment, account and institution, and fund costs.
- **Scope:** investments only, or all net worth including cash, property and other assets.
- **Concentration:** largest companies across funds and direct shares, overlap between funds, and user-set limits.
- **Honesty:** each breakdown states how much of the portfolio is classified. Unclassified value is shown as unknown and is never spread over known categories.
- **Data:** breakdowns come from the user or from two dated and sourced tables with one row per symbol: `data/exposure/stocks.csv` for single companies and `data/exposure/funds.csv` for everything else. Each row has `updated_date` and `data_source`. Only the scripts of the fund-data skill write them. Rows are built into the app, except those of unlisted funds, which are marked in the column `local`. The local server reads every row live, and an open Exposure page picks up changes by itself.
- **Updating the data:** the app never looks up funds itself. On request it opens the user's own AI tool, which gets only tickers and names and follows `.github/skills/fund-data/SKILL.md`. `npm run check:funds` checks the tables.
- **Required views, each checked against sample data before release:**
  1. Single company, looking inside funds
  2. Fund overlap
  3. Country, and US, developed and emerging markets
  4. Sector, with industries such as semiconductors
  5. Company size and style
  6. Bond quality and maturity
  7. Tax treatment
  8. Account and institution
  9. Fund costs per year
- **Later:** factor exposure, stress tests, and revenue-based geography, which need licensed data.

## 6. Stage 2: financial data integration platform

Full requirements: [IMPORT.md](IMPORT.md). Built after the base app (sections 1 to 4). IMPORT.md remains the authority on scope; this section records how it fits this codebase.

### 6.1 Assessment of the existing app

| Area | Today | Change |
| --- | --- | --- |
| Runtime | Browser PWA, no backend | Unchanged for everything except Plaid, which needs an optional local service |
| Database | IndexedDB through Dexie, schema version 1 | Additive version 2 migration, with a backup offered before upgrading |
| Import | CSV, OFX/QFX and QIF parsers with fingerprints and duplicate checks in `src/data` | Extend, and move behind the pipeline |
| Transactions | One `importId`, no source record | Add provenance, posted and authorised dates, provider IDs, batch ID |
| Investments | Buy and sell, average cost, floating-point shares | Full activity types, tax lots, exact decimal quantities and prices |
| Rules | Payee substring to category | Extend to conditions, types and learned corrections |
| Authentication, jobs | None | None in the app; pairing and scheduling live in the local service |

**Conflicts to resolve:** the app promises no network requests. That stays true by default. Enabling
Plaid allows requests to the local service only, and the UI says that Plaid then receives the bank data.

### 6.2 Design

```
Source adapter → raw data → validation → normalisation → account matching
  → duplicate detection → classification → persistence → reconciliation
```

- `src/integrations/core`: provider contract with declared capabilities, canonical records, registry. The engine and pages never import a provider.
- `src/integrations/providers/{manual,plaid}`: adapters that only return raw records. The same contract tests run against each adapter, including a fake third provider that proves extensibility.
- `src/integrations/pipeline`: the only code that writes imported data, in one database transaction per batch.
- `src/integrations/formats`: CSV, XLSX/XLS, OFX/QFX, QIF, JSON and PDF, loaded on demand.
- `server/`: optional Node service with its own `package.json`, so Plaid is never a dependency of the app.

**New tables:** institutions, connections, sourceAccounts (many to one internal account), sourceRecords
(original values), securities, investmentActivities, balanceSnapshots, retirementDetails, importBatches,
importTemplates, syncRuns, auditLog.

### 6.3 Key decisions

| Topic | Decision |
| --- | --- |
| Exact values | Money stays in integer cents. Quantities and prices become exact decimals, not floats. |
| Duplicates | Provider ID, source ID, fingerprint, fuzzy match, then the user decides. Fuzzy matches are never dropped automatically. |
| Pending to posted | Linked by provider ID where available, otherwise proposed for review; user edits are kept. |
| Rollback | Removes only the batch's untouched records. Edited, reconciled or linked records are listed for a decision. |
| Missing data | Unknown cost basis, match or vesting is stored and shown as unknown. Estimates are labelled. |
| PDF | Text extraction first, on-device OCR for scans, always reviewed before saving, with page references. |
| Plaid credentials | User supplied, held in the OS credential store by the local service, never sent to the browser. If there is no credential store, the service refuses to save them. |
| Local service | Binds to 127.0.0.1. Pairing agrees on a shared key that is never sent. The service proves its identity before each request, and requests and answers are signed. Origin and Host checks, CSRF protection and OAuth state verification. |
| Sync | Cursor based, polled, with backoff. The cursor is saved only after the batch is stored. |
| Untrusted files | Size and row limits, parsing in a worker, no formula evaluation, filenames treated as text. |

### 6.4 Work breakdown

| Step | IMPORT.md phases | Work | Runs |
| --- | --- | --- | --- |
| A | 1, 2 | Contracts, canonical schema, migration, test fixtures | first |
| B1 | 3.1, 3.2 | File formats, mapping engine, templates and institution presets | in parallel |
| B2 | 3.4 | PDF extraction and OCR | in parallel |
| B3 | 3.5, 4, 6, 7 | Pipeline, duplicates, batches and rollback, linking, reconciliation, classification | in parallel |
| B4 | 8 | Tax lots, corporate actions, retirement accounting | in parallel |
| B5 | 5.1 to 5.3 | Local service, Plaid adapter, sync engine | in parallel |
| C | 3.3, 5.4, 6 | Import wizard, history, reconciliation, linking and integrations screens | after B |
| D | 9, 10, 11 | End-to-end and security tests, seven documents, definition-of-done audit | last |

### 6.5 Needed from the project owner, and limits

- **Plaid Sandbox keys** are needed for live integration tests. Without them, the adapter is tested against recorded-shape mock responses and the live tests are skipped and reported as not run.
- **Plaid environments** will be checked against current Plaid documentation when built, including whether Development is still offered.
- **Institution presets** will be built from documented or synthetic layouts. Real, redacted exports are needed to confirm each one.
- **PDF layouts** vary by institution. Unrecognised layouts go to manual review rather than being guessed.

### 6.6 Acceptance criteria

The 16 items in IMPORT.md phase 11, each traced to an automated test or a recorded manual check.
All base app acceptance criteria must still pass, including offline use without the local service.

## 7. Later

Encrypted backups, optional price lookup, multiple currencies with exchange rates, receipt
attachments, and shared household files.
