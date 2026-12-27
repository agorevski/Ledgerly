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
We keep the first two, because they are what makes the app private and offline, and soften the
third with backup reminders and one-click backup and restore.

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

## 6. Later

Encrypted backups, optional price lookup, multiple currencies with exchange rates, receipt
attachments, and shared household files.
