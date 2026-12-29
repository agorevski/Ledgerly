# Instructions for AI agents

Three uses: [install Ledgerly for a user](#install-ledgerly-for-a-user), [get published fund data](#get-published-fund-data), or
[change its code](#change-the-code).

## Install Ledgerly for a user

**Goal:** the app is built, running at `http://localhost:4173`, and open in the user's own browser. Everything stays
on their computer. No account, key, database or `.env` file is needed.

### Rules

- **Use exactly `http://localhost:4173`, every time.** Browser data belongs to that address. `127.0.0.1`, another
  port or `npm run dev` each show a separate, empty ledger.
- **Never clear the browser's site data, and never reset or delete a ledger.** That is the user's only copy unless they
  have a backup.
- **Never ask for, read or type** bank passwords, Plaid keys, pairing codes or statements. The user enters these.
- **Ask first** before installing or upgrading Node.js, using `sudo`, stopping a program you did not start, or making
  anything start automatically.
- Do not set up Plaid unless the user asks for automatic bank updates.

### 1. Check the requirements

```bash
git --version
node --version
npm --version
```

Node.js must be 22 (22.18 or newer) or 24. If it is missing or older, ask the user, then install the LTS version from
<https://nodejs.org/> or with the version manager they already use. Allow about 1 GB of free disk space.

### 2. Get the code

If the user named a location, use it. Otherwise, if you are already in a Ledgerly folder (`package.json` has
`"name": "ledgerly"`), use that, or else ask where to put it. The user's home folder is a good default:

```bash
git clone https://github.com/agorevski/Ledgerly.git
cd Ledgerly
```

### 3. Install and build

```bash
npm ci
npm run build
```

Use `npm ci`, not `npm install`, so the tested versions are used. The build must exit with code 0, print
`built in` and create `dist/index.html`. PWA lines after that are normal.

Deprecation, audit and chunk-size warnings are expected. Do not run `npm audit fix`, which changes the tested versions.

### 4. Start it

```bash
npm run preview
```

This keeps running, so it must outlive your session. Use your tool's option for detached processes, or on macOS and Linux:

```bash
nohup npm run preview > preview.log 2>&1 &
```

In Windows PowerShell:

```powershell
Start-Process npm.cmd -ArgumentList "run","preview" -WindowStyle Hidden
```

Check it from another shell:

```bash
curl -fsS http://localhost:4173 | grep -i "<title>Ledgerly"
```

In Windows PowerShell:

```powershell
(Invoke-WebRequest -UseBasicParsing http://localhost:4173).Content -match "<title>Ledgerly"
```

If the port is in use, the command stops with an error. If the check above already succeeds, Ledgerly is running and
there is nothing to start. Otherwise find out what uses the port and ask the user. Do not switch ports.

**To stop it,** end the process that listens on port 4173. Ending only the `npm` process can leave the server running. Make
sure that it is Ledgerly first.

```bash
lsof -nP -iTCP:4173 -sTCP:LISTEN
kill <PID>
```

```powershell
Get-NetTCPConnection -LocalPort 4173 -State Listen | Select-Object OwningProcess
Stop-Process -Id <PID>
```

### 5. Hand over to the user

Open `http://localhost:4173` in the browser they normally use, not a private window or an automated one. Then tell them:

1. Choose **Explore with sample data**, **Start fresh** or **Restore a backup**. This is their decision.
2. To install it as an app: the install icon in the address bar of Chrome or Edge, or File > Add to Dock in Safari.
3. After the first visit it also opens when the server is stopped. The server is needed again to update it.
4. Download a backup regularly from **Settings > Data and backup**. Clearing browser data deletes the ledger, and neither
   the ledger nor the backup is encrypted by Ledgerly.
5. Where the folder is, and how to start and stop the server.

You are done when the check in step 4 succeeds and the user confirms that they see the welcome page or their ledger.
If the user is away, report that their confirmation is still open.

### Update an existing installation

Ask the user to download a backup first, from **Settings > Data and backup**. Then, in the Ledgerly folder:

```bash
git status --short
git pull --ff-only
npm ci
npm run build
```

If `git status` lists changes, stop and ask. If `git pull` says `Already up to date` and the app works, you are finished.
Otherwise stop the old server, check that the port is free, start it again as in step 4, and have the user reload the page and accept
the update message if one appears.

### Optional: automatic bank updates

This uses a separate program in `server/` and the user's own Plaid account. The app is complete without it. Follow
[docs/plaid-setup.md](docs/plaid-setup.md) together with the user. They enter the pairing code and keys themselves.
Warn them that the free Plaid trial allows 10 connections in total and that removing one does not give it back.

### Problems

| What you see | What to do |
| --- | --- |
| `npm ci` reports an unsupported engine, or the build fails with a syntax error in a tool | Check `node --version` against step 1 |
| `npm ci` fails with a network error | Check the connection, or the user's proxy with `npm config get proxy`. Do not delete `package-lock.json` |
| `Port 4173 is already in use` | See step 4 |
| The page shows an old version | Reload once and accept the update message. Do not clear site data |
| The ledger looks empty | Check the address and the browser. It is almost always a different address, browser or profile |

## Get published fund data

Follow [.github/skills/fund-data/SKILL.md](.github/skills/fund-data/SKILL.md). In short:

- The data is in two tables with one row for each symbol: `data/exposure/stocks.csv` for single companies and `data/exposure/funds.csv` for everything else.
- Never edit them by hand. `publish.py` and `table.py` in `.github/skills/fund-data/scripts` insert and update rows, check them and stamp `updated_date`.
- A code that is not a listed ticker, such as a workplace plan's own, has `yes` in the column `local`, which keeps it out of the built app. It is still
  public once committed, and can hint at where the user works, so ask before you commit a new one. Never clear that mark.
- Known good sources are in `.github/skills/fund-data/references/`. Add new ones there.
- Python scripts in `.github/skills/fund-data/scripts` read the SEC filings and some issuers' files, and write the tables. They need `uv` and `EDGAR_IDENTITY`, a contact
  email for the SEC. Ask the user which one to use. You answer only the questions they leave open.
- Copy those answers from the issuer's documents. Never estimate.
- Run `npm run check:funds` afterwards. An open Exposure page picks up the change by itself, and **Refresh** there shows which holdings can use it.

## Change the code

- Read [docs/financial-data-architecture.md](docs/financial-data-architecture.md) before you change imports or connections. The
  [README](README.md#project-structure) lists what each folder contains.
- Money is integer cents. Dates are local `YYYY-MM-DD` strings, never `Date` objects or UTC timestamps.
- `amount` is a magnitude and `type` gives the sign. A negative expense is a refund.
- Transfers, including card and loan payments, are never income or expenses. Loan interest is an expense on the loan account.
- Splits add up exactly to the transaction amount, and category totals count splits.
- An investment account is worth its cash plus shares × latest price. Net worth is the sum of all account values.
- `src/engine` only calculates: no React, database access or clock. `today` is always a parameter.
- A page does not import another page. Move what two pages share to `src/app`, `src/ui`, `src/engine`, `src/data` or `src/core`.
  `npm run lint` checks this and the rule above.
- Show money through the shared components in `src/ui`, so that privacy mode hides it everywhere.
- Change the ledger only through the store in `src/core/store.ts`. Edits by the user go through `commit()`, which is atomic and can be undone.
  Only the import pipeline uses `writeFrom()`, and only restore, sample data, reset and first-run setup use `replaceAll()`. Both clear the undo history.
- Missing financial data stays unknown. Never invent it.
- Before you finish, run `npm run typecheck`, `npm run lint`, `npm test` and `npm run build`. For `server/`, also run `npm test` there.
  For `data/exposure`, run `npm run check:funds`.
  For the fund data scripts, run `uv run .github/skills/fund-data/scripts/tests/test_fund_data.py`.
- Never let two file names in a folder differ only in letter case (`signs.ts`, `Signs.tsx`): macOS and Windows treat them as one.
- This repository is public. Use synthetic data only, and never commit statements, backups, keys or tokens.
