# Ledgerly

A private, offline-first personal finance app: a modern take on Microsoft Money that runs in your
browser and installs on Windows, macOS and Linux. Your data stays on your device.

> The import and bank connection features are new. Download a backup from **Settings > Data and backup** before you update,
> and compare balances with your bank after the first import.

![Ledgerly dashboard](docs/screenshots/dashboard.png)

## Features

- **Overview:** customizable dashboard, transaction register with split transactions, accounts and reconciliation
- **Planning:** budgets, financial calendar, recurring payments and subscriptions, savings goals
- **Wealth:** investments, net worth, debt repayment planner
- **Retirement:** compare saved lifetime plans, withdrawal rules, portfolio shocks, household benefits, healthcare and optional US tax estimates
- **Insights:** thirteen reports, portfolio exposure, cash flow forecast, what-if simulator
- **Import:** CSV, Excel, OFX, QFX, QIF, JSON and PDF statements, including scans, with duplicate checks, history and undo
- **Investment accounting:** tax lots, dividends, splits, retirement contributions and vesting
- **Bank connection (optional):** automatic updates through your own Plaid account
- **Your data:** CSV export, JSON backup and restore
- **Comfort:** light and dark themes, accent colors, privacy mode, keyboard shortcuts, undo and redo

| What-if simulator | Portfolio exposure |
| --- | --- |
| ![What-if simulator](docs/screenshots/what-if.png) | ![Portfolio exposure](docs/screenshots/exposure.png) |
| **Savings goals** | **Budgets, dark theme** |
| ![Savings goals](docs/screenshots/goals.png) | ![Budgets in the dark theme](docs/screenshots/budgets.png) |

### Retirement planning

Open **Wealth > Retirement**. Review the example ages and market assumptions, enter annual take-home pay
and living costs in today's money, then save a plan. Saved plans use live balances unless you choose custom
balances. Save a copy to compare alternatives. Plans are included in ledger backups.

**Scenarios** compares simulated outcomes and replays historical US stock and Treasury returns
([NYU Stern, 1928–2025](https://pages.stern.nyu.edu/~adamodar/pc/datasets/histretSP.xls)) or your own series.
Success measures pooled spending and legacy funding, not access to specific accounts. Check the income bridge
and withdrawal schedule separately. Optional US taxes use a fixed-budget, mean-return illustration, not a tax
calculation for each simulated path. Projections are estimates; the planner never trades or moves money.

## Build and launch

You need [Git](https://git-scm.com/), [Node.js](https://nodejs.org/) 22 (22.18 or newer) or 24, and npm (included with Node.js).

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

Then open <http://localhost:4173>. If that port is in use, the command stops rather than using another address.

**Run in development mode**, with live reload:

```bash
npm run dev
```

Then open the address it prints, normally <http://localhost:5173>.

Data belongs to the exact address you use, so the two modes keep separate data. Use the same one each
time for your real finances.

On first launch you can explore a sample household, start your own ledger, or restore a backup.

<details>
<summary><strong>Agent installation</strong> (for AI coding agents installing Ledgerly for someone)</summary>

If you are an AI agent, read **[AGENTS.md](AGENTS.md)** before running anything
([plain text](https://raw.githubusercontent.com/agorevski/Ledgerly/main/AGENTS.md)). It covers requirements,
installation, checks, updates and handing over to the user. In short:

```bash
git clone https://github.com/agorevski/Ledgerly.git
cd Ledgerly
npm ci
npm run build
npm run preview
```

- Leave `npm run preview` running in the background, then open `http://localhost:4173` in the user's own browser.
- Always use that exact address. Another port or `127.0.0.1` shows a separate, empty ledger.
- Never clear the browser's site data. It holds the user's only copy of their ledger.
- Never ask for bank passwords, Plaid keys or statements.

**If you are a person,** give your agent this request:

> Install Ledgerly for me from https://github.com/agorevski/Ledgerly. Read the README and AGENTS.md first.

</details>

### Install it as a desktop app

With the production build open in Chrome or Edge, choose the install icon in the address bar. In Safari
on macOS, choose File > Add to Dock. After the first visit, the app also opens without the server running.

### Other commands

| Command | Purpose |
| --- | --- |
| `npm test` | Run the unit tests |
| `npm run typecheck` | Check types only |
| `npm run lint` | Check hook dependencies and which folders may import which (oxlint, `.oxlintrc.json`) |
| `npm run check:funds` | Check the published fund data |

## Privacy and backups

- Data is stored in your browser's IndexedDB. There is no online account, no server on the internet and no tracking.
- If you choose to connect a bank through Plaid, Plaid receives your bank data. See the [security model](docs/security-model.md).
- If you choose to get published fund data, your AI provider receives fund tickers and names, never balances.
- Clearing your browser's site data deletes your ledger. Download a backup regularly.
- The app does not encrypt its data or backups. Use disk encryption, such as BitLocker or FileVault.

## Project structure

| Path | Contents |
| --- | --- |
| `src/core` | Data types, dates, money and the local store |
| `src/engine` | Financial calculations, with no interface code |
| `src/data` | Sample data, categories, export, backup and reading the fund data |
| `data/exposure` | Published data for stocks and funds, in two CSV tables with one row per symbol |
| `src/integrations` | File readers, import pipeline, connections and sync |
| `server` | Optional local service for Plaid |
| `src/ui`, `src/charts`, `src/styles` | Interface components, SVG charts and design tokens |
| `src/app` | Navigation, search, notifications and first-run setup |
| `src/pages` | One folder per section |
| `tools` | Checker for the fund data, and the part of the local server that reads it and gives the command for your AI tool |
| `.github/skills` | Instructions for AI tools that look up fund data |

Built with React, TypeScript, Vite, Dexie and Zustand. Money is stored as whole cents to avoid rounding errors.

## Portfolio exposure

Exposure looks through funds to what they hold: companies, fund overlap, region, country, sector, industry,
currency, company size and style, bond quality and maturity, tax treatment, institution and fund costs.

Enter a breakdown yourself, or use published figures. Ledgerly includes them for common index funds and about 100 large companies, taken from
SEC filings and issuer documents and labelled with date and source. For other funds, or newer figures:

1. Install and sign in to GitHub Copilot CLI, Claude Code or OpenCode, and install [uv](https://docs.astral.sh/uv/). Ledgerly must be
   running from this folder. The SEC requires a contact email, so add `export EDGAR_IDENTITY="Ledgerly fund research <email>"` to your shell's startup file and
   start Ledgerly from a new terminal. On Windows, set it as a user environment variable.
2. On the Exposure page, choose **Get published data** for a fund, or **Update all**, and run the command it shows in a terminal. Your AI tool
   runs scripts that calculate the figures from SEC filings and the files of some issuers. It then looks in the issuer's documents for what is missing.
3. When it has finished, choose **Refresh** to see which holdings can use the new figures.

You can also open the tool in this folder yourself and ask, for example, "Get the fund data for VOO and BND".

The AI provider sees the tickers and names of the funds, never your balances or transactions. The SEC sees your contact email and which
filings are read. Figures for funds
are saved in `data/exposure/funds.csv`, and those for single companies in `data/exposure/stocks.csv`. Git tracks
both, so anything you commit there and push is public. A workplace plan's fund can hint at where you work. Such funds are marked in
the column `local` and are not built into the app. Each row records when it was last updated (`updated_date`) and every source (`data_source`).
The Exposure page reads both tables while it is open, so new figures arrive by themselves. You can open the tables in a spreadsheet, but do not
save them from there, because it changes dates and numbers. `.github/skills/fund-data/scripts/table.py` makes changes safely.

Published figures age and are often incomplete, and an AI tool can make mistakes, so compare important ones with the
linked source. Anything not classified is shown as unknown. Ledgerly warns when a company's figures come from an annual report (10-K, 20-F
or 40-F) that is more than a year old. It estimates the filing date from the period the report covers, so the warning starts 15 to 16 months after that period ends.

## Import and connect your accounts

- **[Import files from your bank](docs/manual-import-guide.md):** works offline with no account anywhere. Files are read on your
  computer, and nothing is saved until you have checked it.
- **[Connect your bank through Plaid](docs/plaid-setup.md):** an optional, step-by-step tutorial, from creating a free Plaid
  developer account to your first automatic update.

Never put real statements, backups or keys in this folder's Git history, an issue or a chat.

## Documentation

| For | Read |
| --- | --- |
| Everyone | [Importing files](docs/manual-import-guide.md), [Plaid tutorial](docs/plaid-setup.md), [Security model](docs/security-model.md) |
| Developers | [Architecture](docs/financial-data-architecture.md), [Data schema](docs/financial-data-schema.md), [File formats](docs/import-file-formats.md), [Adding a provider](docs/provider-integration-guide.md), [Local service](server/README.md) |
| AI agents | [AGENTS.md](AGENTS.md) |

## Current limits

- Imports were tested with made-up files only. Compare the first import from each bank with the original.
- The Plaid connection was tested against an imitation of Plaid, not the real service.
- Investment prices come from your files or connection, or are entered by hand. There is no price lookup.
- One currency per ledger, and no sync between devices.
- Forecasts and simulations are estimates based on your history, not financial advice.
