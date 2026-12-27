# Financial data schema

For developers. What Ledgerly stores, where, and the rules each table follows. The types are in
[`src/core/types.ts`](../src/core/types.ts) and the database is in [`src/core/store.ts`](../src/core/store.ts); this page explains
what they do not say. For how data gets here, see [financial-data-architecture.md](financial-data-architecture.md).

## Database

- IndexedDB, through Dexie, in the browser profile. The database is called `ledgerly` and belongs to one exact web address.
- Schema version 2. Version 1 had the tables under [Ledger](#ledger) except `activities`, `balanceSnapshots` and `retirementDetails`.
  Version 2 only adds empty tables, so version 1 data is not rewritten.
- All tables except `sourceRecords` and `auditLog` are also held in memory. Those two can be large, are read on demand, and must be
  written with `{ undoable: false }`.
- Every write goes through `commit()`, which saves all its changes in one IndexedDB transaction.
- Nothing is encrypted by the app. See [security-model.md](security-model.md).

## Value rules

| Value | Stored as | Example |
| --- | --- | --- |
| Money (`Cents`) | Whole number of cents | `-1234` is -12.34 |
| Quantity, activity price, ratio (`Decimal`) | Base-10 text, in currency units, never cents | `"12.3456"` |
| `Holding.prices[].price`, `Trade.price` | Number, in **cents** per share, may be fractional | `24950` is 249.50 |
| Date (`ISODate`) | Local calendar date | `"2026-01-31"` |
| Moment (`createdAt`, `lastSyncAt`, `at`) | Milliseconds since 1970 | `1767225600000` |
| Unknown | The field is left out, never zero | no `costBasis` |

Signs:

- `Transaction.amount` is a magnitude and `type` gives the direction. A negative expense is a refund.
- `Activity.quantity` is positive and `kind` gives the direction. For mergers, spin-offs and splits `direction` (`in` or `out`) does. Without it,
  a merger removes shares only when just one reading is possible, and otherwise changes nothing and says so.
- Account balances are negative when money is owed.
- `Activity.quantity` is positive and `kind` gives the direction. `Activity.cash` is signed.

## Tables

### Ledger

| Table | Holds |
| --- | --- |
| `accounts` | The user's accounts. `primarySource` is `manual` or a connection id, and decides which stated balance is preferred |
| `transactions` | Bank, card and loan entries, and transfers. A transfer is one row with `toAccountId` |
| `categories`, `rules` | Categories, and the rules that choose them. `learned` marks rules made from corrections |
| `holdings` | One security in one account, with its price history |
| `activities` | Investment events with exact quantities |
| `trades` | The older buy and sell record. Still read; a trade and an activity with one id are the same event, and the activity wins |
| `balanceSnapshots` | Balances that somebody stated: a statement, a provider or the user |
| `retirementDetails` | Vesting, match and limit facts. `origin` keeps imported facts apart from the user's estimates |
| `recurring`, `budgets`, `goals`, `reminders`, `scenarios`, `settings` | Planning and preferences |

### Where data came from

| Table | Holds |
| --- | --- |
| `institutions` | Name and kind |
| `connections` | One configured source: provider id, status, schedule, last error, and an opaque `checkpoint`. Never a secret |
| `sourceAccounts` | An account as one source knows it. Several can point to one row of `accounts` |
| `securities` | Identifiers and names. Matched to holdings by CUSIP, ISIN, symbol or name; there is no security id on a holding |
| `importBatches` | One file or synchronisation: name, SHA-256 hash, format, counts, warnings, status |
| `importTemplates` | Remembered column layouts. `mapping` is checked again whenever it is used |
| `syncRuns` | Synchronisation history, including failures |
| `sourceRecords` | The original of each row, and what became of it |
| `auditLog` | What was done, and what is needed to undo it |

Files have no row in `connections`. Their connection id is the constant `manual`.

### Indexes

`transactions`: `date`. `sourceRecords`: `batchId`, `fingerprint`, `targetId`, `[sourceAccountId+externalId]`. `auditLog`: `at`, `batchId`.
All other tables have only their `id`.

## Source records

Each row of a batch normally leaves one record. A row that exactly repeats what the same source already gave is counted in the batch but
not stored again.

| Field | Meaning |
| --- | --- |
| `original` | The row as the source gave it, untouched. Its shape depends on the source |
| `externalId` | The source's own id |
| `location` | File, row and page |
| `fingerprint` | `sourceAccountId`, date, a type letter and the values, joined by a vertical bar. Rows that could not be read start with `invalid` |
| `outcome` | `created`, `updated`, `matched`, `duplicate`, `review`, `rejected` or `removed` |
| `targetId` | The transaction, activity, holding, balance or plan detail it became |
| `applied` | What the pipeline last wrote. If the target differs, the user has edited it |

`applied` holds different things. For transactions and activities it is the written row plus the source's values. For holdings it is the
stated share count, with `since` when the same import had all activity from that day on. For rows in review it is the row itself, so that it can be replayed. The types are in
[`pipeline/types.ts`](../src/integrations/pipeline/types.ts).

A record with outcome `removed` and **no** `targetId` was rolled back. With a `targetId`, the source withdrew the row.

## Ids with a meaning

| Prefix | Table | Meaning |
| --- | --- | --- |
| `opening-<accountId>` | `balanceSnapshots` | The balance known for the day before tracking began. Not a statement, so reconciliation skips it |
| `position-` | `activities` | Shares taken from a stated position, not from a recorded purchase. The date is the first day they are known to be there |
| `merge-` | `auditLog` | A merge or joined transfer. Undo reads these to follow replaced ids |

An import batch with the format `history` is a correction of older data by Ledgerly itself. Nothing was fetched for it.

Audit actions: `import.applied`, `import.rolled-back`, `connection.added`, `source.linked`, `source.primary`, `accounts.merged` and
`transfer.joined`.

## What is calculated or left out

These are asked for by the requirements but are not columns:

| Item | Where it is |
| --- | --- |
| Current balance, market value, gains | Calculated by `src/engine` from entries and prices |
| Provider account and transaction ids | `sourceAccounts.externalId`, `sourceRecords.externalId` |
| Available balance | `balanceSnapshots.available` |
| Account owner | `sourceAccounts.owner` |
| Last synchronised, connection status | `connections` |
| Subcategory, institution logo | Not stored |
| Balance per contribution source | Only in `sourceRecords.original` |
| Tax lots | Worked out from `activities`; a sale can name its lots in `lots` |

## Outside the database

| Where | What |
| --- | --- |
| `localStorage`, `ledgerly:appearance` | The look of the app |
| `localStorage`, `ledgerly.sync-again` | Planned follow-up synchronisations |
| `localStorage`, `ledgerly.plaid-service` | The address of the local service and whether this browser is paired. Not secret |
| IndexedDB, `ledgerly-service` | The pairing key, as a `CryptoKey` that cannot be exported. Kept apart so that backups, restores and undo never touch it |

Plaid keys and access tokens are never in the browser. They are in the credential store of the operating system, with the service's copy of the
pairing key.

## Backups

A backup is one JSON file with `format: "ledgerly-backup"`, `version: 2` and every table, including original rows. It contains connection
rows but no pairing key, Plaid keys or access tokens. Version 1 files are still accepted. A restore checks each field and every reference in
[`validate.ts`](../src/data/export/validate.ts) before anything is replaced.

## Changing the schema

1. Add or extend the type in `src/core/types.ts`. Make new fields optional.
2. For a new table, add it to `TABLES`, or to `COLD` if it is large. Add a new `this.version(n)` line in `store.ts`; never edit an old one.
3. Describe its fields in `SCHEMA` and `LABEL` in `validate.ts`. Raise `BACKUP_VERSION` if older apps could not read the result, and fill in
   the missing table for older files in `backup.ts`.
4. Run `npm test` and `npm run typecheck`.

A new provider needs none of this. See [provider-integration-guide.md](provider-integration-guide.md).
