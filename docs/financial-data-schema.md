# Financial data schema

For developers. What Ledgerly stores, where, and the rules each table follows. The types are in
[`src/core/types.ts`](../src/core/types.ts) and the database is in [`src/core/store.ts`](../src/core/store.ts); this page explains
what they do not say. For how data gets here, see [financial-data-architecture.md](financial-data-architecture.md).

## Database

- IndexedDB, through Dexie, in the browser profile. The database is called `ledgerly` and belongs to one exact web address.
- Schema version 3. Version 1 had the tables under [Ledger](#ledger) except `activities`, `balanceSnapshots` and `retirementDetails`, and
  kept purchases and sales in a table `trades`. Version 2 only adds empty tables, so version 1 data is not rewritten. Version 3 moves every
  trade into `activities` once, in the upgrade transaction, with the same id and figures; a sale keeps `method: 'average'`
  and, as before, sells no more than was held then ([`legacy.ts`](../src/core/legacy.ts)). Trades whose holding is missing, and sales
  made while nothing was held, counted towards nothing and stay in `trades`, which is no longer read.
- All tables except `sourceRecords` and `auditLog` are also held in memory. Those two can be large, are read on demand, and must be
  written with `writeFrom()`, or with `commit()` and `{ undoable: false }`.
- Every write goes through the store, which saves all its changes in one IndexedDB transaction. `commit()` is for edits and shows them before
  they are saved. The import pipeline uses `writeFrom()`, which saves first. `updateSettings()` changes settings, and `replaceAll()` replaces
  every table for a restore, sample data or a reset.
- The `settings` table also holds a local `revision` row. The store advances it in the same transaction as each write so an
  import can detect changes from another tab. It is not a preference and is not included in backups.
- Nothing is encrypted by the app. See [security-model.md](security-model.md).

## Value rules

| Value | Stored as | Example |
| --- | --- | --- |
| Money (`Cents`) | Whole number of cents | `-1234` is -12.34 |
| Quantity, activity price, ratio (`Decimal`) | Base-10 text, in currency units, never cents | `"12.3456"` |
| `Holding.prices[].price` | Number, in **cents** per share, may be fractional | `24950` is 249.50 |
| Date (`ISODate`) | Local calendar date | `"2026-01-31"` |
| Moment (`createdAt`, `lastSyncAt`, `at`) | Milliseconds since 1970 | `1767225600000` |
| Unknown | The field is left out, never zero | no `costBasis` |

Signs:

- `Transaction.amount` is a magnitude and `type` gives the direction. A negative expense is a refund.
- `Activity.quantity` is positive and `kind` gives the direction. `Activity.cash` is signed. For mergers, spin-offs and splits `direction` (`in` or `out`) does. Without it,
  a merger removes shares only when just one reading is possible, and otherwise changes nothing and says so.
- Account balances are negative when money is owed.

## Tables

### Ledger

| Table | Holds |
| --- | --- |
| `accounts` | The user's accounts. `primarySource` is `manual` or a connection id, and decides which stated balance is preferred |
| `transactions` | Bank, card and loan entries, and transfers. A transfer is one row with `toAccountId` |
| `categories`, `rules` | Categories, and the rules that choose them. `learned` marks rules made from corrections |
| `holdings` | One security in one account, with its price history. `exposure` says what it is made of, and `exposure.source` whether that was published or entered by the user |
| `activities` | Investment events with exact quantities. A sale uses the lots it names, else first in, first out, or average cost with `method: 'average'` |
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

Each row of a batch normally leaves one record, also when it is already here (`duplicate`), so that undoing one import keeps what another also
has. Some repeats are only counted, such as rows the user deleted or declined, and activity that a connection sends again and again. A
synchronisation that brings nothing new leaves no batch and no records, only its row in `syncRuns`.

| Field | Meaning |
| --- | --- |
| `original` | The row as the source gave it, untouched. Its shape depends on the source |
| `externalId` | The source's own id |
| `location` | File, row and page |
| `fingerprint` | `sourceAccountId`, date, a type letter and the values, joined by a vertical bar. Rows that could not be read start with `invalid`. Built and read only in [`pipeline/fingerprint.ts`](../src/integrations/pipeline/fingerprint.ts) |
| `outcome` | `created`, `updated`, `matched`, `duplicate`, `review`, `rejected` or `removed` |
| `targetId` | The transaction, activity, holding, balance or plan detail it became |
| `applied` | What the pipeline last wrote. If the target differs, the user has edited it |

`applied` holds different things. For transactions and activities it is the written row plus the source's values, and `chosen` names the fields
the user set while importing. For balances and plan details it is the written row. For holdings it is the
stated share count, value and cost, with `since` when the same import had all activity from that day on. For rows in review it is the row itself, so that it can be replayed.
A repeat of a row that is in review elsewhere has the id of that record in `waitsFor`. The types are in
[`pipeline/types.ts`](../src/integrations/pipeline/types.ts). The value is stored without a tag, so code reads it only through `appliedOf` in
[`pipeline/applied.ts`](../src/integrations/pipeline/applied.ts), which tells the shapes apart.

A record with outcome `removed` and **no** `targetId` was rolled back, or withdrawn by the source while it was still in review. With a
`targetId`, the source withdrew an entry that was in the ledger.

## Ids with a meaning

The first three are built and read only in [`core/ids.ts`](../src/core/ids.ts).

| Prefix | Table | Meaning |
| --- | --- | --- |
| `opening-<accountId>` | `balanceSnapshots` | The balance known for the day before tracking began. Not a statement, so reconciliation skips it |
| `position-` | `activities` | Shares taken from a stated position, not from a recorded purchase. The date is the first day they are known to be there |
| `rec:<recurringId>:<date>` | `transactions` | The payment of one occurrence of a recurring item. The date is the scheduled one, even when it was paid late |
| `merge-` | `auditLog` | A merge or joined transfer. Undo reads these to follow replaced ids |

An import batch with the format `history` is a correction of older data by Ledgerly itself. Nothing was fetched for it.

Audit actions: `import.applied`, `import.rolled-back`, `import.inherited`, `connection.added`, `source.linked`, `source.primary`,
`accounts.merged` and `transfer.joined`. `import.inherited` is written when an import is undone but another one confirms a change it made. The
other import then takes that change back when it is undone.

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
| `localStorage`, `ledgerly:published-funds` | The last good copy of the published fund data that the Exposure page read from the local web server |
| `localStorage`, `ledgerly:fund-tool` | The AI tool chosen on the Exposure page |
| IndexedDB, `ledgerly-service` | The pairing key, as a `CryptoKey` that cannot be exported. Kept apart so that backups, restores and undo never touch it |

Plaid keys and access tokens are never in the browser. They are in the credential store of the operating system, with the service's copy of the
pairing key.

## Backups

A backup is one JSON file with `format: "ledgerly-backup"`, `version: 3` and every table, including original rows. It contains connection
rows but no pairing key, Plaid keys or access tokens. Version 1 and 2 files are still accepted; their `trades` become activities as in the
database, and trades whose holding is missing, or sales made while nothing was held, are removed only as part of a repair the user agrees to. A restore checks each field and the references between rows in
[`validate.ts`](../src/data/export/validate.ts) before anything is replaced. The rules for one row, such as a transfer needing another account and
splits adding up to the amount, are in [`core/schema.ts`](../src/core/schema.ts). `commit()` and `writeFrom()` check every row they write
with the same rules and save nothing of a batch with a bad row, so a ledger in use always restores. The `targetId` of a source record is not checked, because its entry
may have been deleted. When every problem can be repaired, a repaired copy is offered ([`repair.ts`](../src/data/export/repair.ts)).

## Changing the schema

1. Add or extend the type in `src/core/types.ts`. Make new fields optional.
2. For a new table, add it to `Tables`. The type check then asks for it in `HOT` in `core/ledger.ts`, or in `COLD_TABLES` there and in `ColdTable` if it is large. Add a new `this.version(n)` line in
   `store.ts`; never edit an old one. Version 2 is made from `ALL`, which the new table changes, so first give it a fixed list like `V1`.
3. Describe its fields in `SCHEMA` and `LABEL` in `core/schema.ts`. Raise `BACKUP_VERSION` if older apps could not read the result, and fill in
   the missing table for older files in `backup.ts`.
4. Run `npm test` and `npm run typecheck`.

A new provider needs none of this. See [provider-integration-guide.md](provider-integration-guide.md).
