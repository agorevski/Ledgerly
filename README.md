# Ledgerly

A private, offline-first personal finance app: a modern take on Microsoft Money that runs in your
browser and installs on Windows, macOS and Linux. Your data stays on your device.

![Ledgerly dashboard](docs/screenshots/dashboard.png)

## Features

- **Overview:** customizable dashboard, transaction register with split transactions, accounts and reconciliation
- **Planning:** budgets, financial calendar, recurring payments and subscriptions, savings goals
- **Wealth:** investments, net worth, debt repayment planner
- **Insights:** twelve reports, portfolio exposure, cash flow forecast, what-if simulator
- **Your data:** CSV, OFX/QFX and QIF import, CSV export, JSON backup and restore
- **Comfort:** light and dark themes, accent colors, privacy mode, keyboard shortcuts, undo and redo

| What-if simulator | Portfolio exposure |
| --- | --- |
| ![What-if simulator](docs/screenshots/what-if.png) | ![Portfolio exposure](docs/screenshots/exposure.png) |
| **Savings goals** | **Budgets, dark theme** |
| ![Savings goals](docs/screenshots/goals.png) | ![Budgets in the dark theme](docs/screenshots/budgets.png) |

## Build and launch

You need [Git](https://git-scm.com/), [Node.js](https://nodejs.org/) 22 (22.12 or newer) or 24, and npm (included with Node.js).

```bash
git clone https://github.com/agorevski/Ledgerly.git
cd Ledgerly
npm ci
```

**Run the production build** (recommended for everyday use; supports offline use and installation):

```bash
npm run build
npm run preview
```

Then open <http://localhost:4173>.

**Run in development mode**, with live reload:

```bash
npm run dev
```

Then open the address it prints, normally <http://localhost:5173>.

Data belongs to the exact address you use, so the two modes keep separate data. Use the same one each
time for your real finances.

On first launch you can explore a sample household, start your own ledger, or restore a backup.

### Install it as a desktop app

With the production build open in Chrome or Edge, choose the install icon in the address bar. In Safari
on macOS, choose File > Add to Dock. After the first visit, the app also opens without the server running.

### Other commands

| Command | Purpose |
| --- | --- |
| `npm test` | Run the unit tests |
| `npm run typecheck` | Check types only |

## Privacy and backups

- Data is stored in your browser's IndexedDB. There is no account, server or tracking.
- Clearing your browser's site data deletes your ledger. Download a backup regularly.
- The app does not encrypt its data or backups. Use disk encryption, such as BitLocker or FileVault.

## Project structure

| Path | Contents |
| --- | --- |
| `src/core` | Data types, dates, money and the local store |
| `src/engine` | Financial calculations, with no interface code |
| `src/data` | Sample data, import, export and backup |
| `src/ui`, `src/charts` | Interface components and SVG charts |
| `src/app` | Navigation, search, notifications and first-run setup |
| `src/pages` | One folder per section |

Built with React, TypeScript, Vite, Dexie and Zustand. Money is stored as whole cents to avoid rounding errors.

## Portfolio exposure

Exposure looks through funds to what they hold: companies, fund overlap, region, country, sector, industry,
currency, company size and style, bond quality and maturity, tax treatment, institution and fund costs.

Ledgerly works offline, so it cannot look up a fund. Enter a breakdown yourself, or copy one from the small
built-in set of common index funds, taken from issuer documents and labelled with date and source. These
copies age and are incomplete: none includes industry, company size or style. Anything not classified is
shown as unknown.

## Roadmap

**Financial data integration (planned, not built yet):** a guided import wizard with institution presets,
Excel and PDF statements, import history with rollback, investment and retirement accounting, and optional
bank sync through your own Plaid credentials. Ledgerly will keep working fully without it.

See the [implementation plan](IMPLEMENTATION_PLAN.md) and the [integration requirements](IMPORT.md).

## Current limits

- No automatic bank sync, and investment prices are updated by hand.
- One currency per ledger, and no sync between devices.
- Forecasts and simulations are estimates based on your history, not financial advice.
