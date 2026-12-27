# Ledgerly

A private, offline-first personal finance app: a modern take on Microsoft Money that runs in your
browser and installs on Windows, macOS and Linux. Your data stays on your device.

> **Status: in development.** The calculation engine, sample data, file importers, charts and app shell
> are in this repository. The app's pages are still being built, so **`npm run build` fails and the app
> does not run from a fresh clone yet**. This notice will be removed when it does.

## Features

Planned for the first release:

- **Overview:** customizable dashboard, transaction register with split transactions, accounts and reconciliation
- **Planning:** budgets, financial calendar, recurring payments and subscriptions, savings goals
- **Wealth:** investments, net worth, debt repayment planner
- **Insights:** twelve reports, cash flow forecast, what-if simulator
- **Your data:** CSV, OFX/QFX and QIF import, CSV export, JSON backup and restore
- **Comfort:** light and dark themes, accent colors, privacy mode, keyboard shortcuts, undo and redo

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
| `src/pages` | One folder per section (in progress) |

Built with React, TypeScript, Vite, Dexie and Zustand. Money is stored as whole cents to avoid rounding errors.

## Roadmap

1. **First release:** finish and test the pages listed above.
2. **Financial data integration (planned, not started):** a guided import wizard with institution presets,
   Excel and PDF statements, import history with rollback, reconciliation, investment and retirement
   accounting, and optional bank sync through your own Plaid credentials. Ledgerly will keep working fully without it.

See the [implementation plan](IMPLEMENTATION_PLAN.md) and the [integration requirements](IMPORT.md).

## Current limits

- No automatic bank sync, and investment prices are updated by hand.
- One currency per ledger, and no sync between devices.
