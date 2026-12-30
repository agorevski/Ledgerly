# Financial data architecture

For developers. How data from files and connected institutions becomes entries in the ledger. The stored tables are described in
[financial-data-schema.md](financial-data-schema.md), and adding a source in
[provider-integration-guide.md](provider-integration-guide.md).

## Overview

```
 file ──► manual provider ──► formats / pdf ──┐
                                              ├──► SourceBatch ──► pipeline ──► writeFrom() ──► IndexedDB
 bank ──► Plaid ──► local service ──► plaid ──┘        ▲
                                     provider          │
                                                  sync engine (schedule, retry, checkpoint)
```

| Part | Path | Responsibility |
| --- | --- | --- |
| Contract | `src/integrations/core` | The provider interface, the source records and the registry |
| Providers | `src/integrations/providers` | Turn one source into a `SourceBatch`. They never touch the database |
| File readers | `src/integrations/formats`, `src/integrations/pdf` | Detect, parse and map files |
| Pipeline | `src/integrations/pipeline` | The only code that writes imported data |
| Sync engine | `src/integrations/sync` | Runs, retries, locks and schedules. Knows nothing about Plaid |
| Runtime | `src/app/sync.ts` | Connects the engine to the ledger and the registry |
| Local service | `server/` | Optional Node program that holds the Plaid keys. A separate package |
| Calculations | `src/engine` | Balances, lots, gains. Reads the ledger, knows nothing about sources |

The app works without the service, without a network and without any connection. Provider and synchronisation code is loaded when it is first
needed, and with no active connection nothing is requested.

## From source to ledger

`planImport` and `applyImport` in [`pipeline/store.ts`](../src/integrations/pipeline/store.ts) run these steps for files. `storeSync` runs
the same steps for synchronised data.

1. **Validation.** Dates, amounts and numbers must be valid. A bad row is rejected with its original values; the others continue.
2. **Normalisation.** Payees are cleaned and amounts become signed cents. The original is kept in a source record.
3. **Account matching.** An existing link between a source account and an account wins. Otherwise accounts are suggested by number,
   institution, type, name and shared rows. A suggestion is never applied without the user.
4. **Duplicate detection.** See below.
5. **Classification.** The user's rules, then the category named by the source, then earlier choices for the same payee, then built-in
   wording. Transfers between owned accounts are paired so that they count once.
6. **Persistence.** Rows, originals, batch, audit entry, checkpoint and sync run are written in one database transaction.
7. **Reconciliation.** Stated balances are compared with the ledger, with likely causes for a difference.

Planning is pure and changes nothing. Before saving, the plan is made again. If the ledger changed in between so that the plan is
different, nothing is saved and the new plan is shown. A synchronisation continues with the new plan.

### Duplicates

Rows are compared in this order, within one account:

1. The source's own id. Synchronised sources are trusted with it. Files reuse and change ids, and some banks number every
   file from 1, so there the amount, payee and date must agree too. A date may only differ when the file covers the old day without the row.
2. An exact fingerprint of date, amount and description, first within the same source, then across sources.
3. Likeness: the same amount within a few days. Those rows wait for review. The one exception is the missing side of a transfer that is
   already here: a row that is the only clear fit for it is matched.

Each existing entry answers for one incoming row at most, so two equal purchases stay two. A pending entry becomes the posted one by its id
when the source gives one, and is otherwise proposed. When it posts as several rows, one takes its place and the others are new. A removal
only reaches rows of the account that the source names, or of the same connection when it names none. A row the user deleted or declined does not come back.

### When nobody can be asked

A synchronisation runs unattended. Rows that need a decision, and rows of accounts that are not linked, are kept in review and are not part of
any balance. `planReview` turns them back into a batch, which goes through the same plan and decisions as an import. When the user links an account
on the integrations screen, the rows that waited only for that are brought in.

### Later changes

For each row the pipeline keeps what it last wrote. A later update changes only fields the user has not touched, and reports the rest as
conflicts. Reconciled entries keep their date and amount. When one side of a joined transfer is changed or withdrawn, the other side stays as
an entry of its own account.

### Undo

Undoing a batch removes or restores only what that batch did. Entries that were edited, reconciled or used elsewhere stay unless the user
decides otherwise. Rows that are already here are recorded as well, so an entry that another import or connection also contains stays and
from then on belongs to that import. Undoing both removes it, in either order. Imports by earlier versions only counted such rows, so undoing
an import from before asks about the entries a later one may contain, until that later file is imported again. The records and the audit entry remain, and the connection's checkpoint moves back if no later
run has moved it. A synchronisation that began before such a change is refused, and starts again from the checkpoint as it is then. Imports clear the ordinary undo history, so they are undone from the import history instead.

### Saving

An import, update, repair or undo is written to disk before it appears on screen (`writeFrom` in [`src/core/store.ts`](../src/core/store.ts)).
In one transaction it checks the ledger revision, import history and every row it is about to change against the snapshot used for planning.
The revision catches new rows, such as a matching purchase entered in another tab under a different ID.
If another tab changed them, nothing is written, and it is worked out again from what is on disk. If the disk refuses, nothing is kept for
later, so a change cannot be applied twice.

## Synchronisation

- One run at a time per connection, across tabs, through Web Locks where the browser has them.
- An explicit refresh can cost money, so it is attempted only once per run. A lost reply is reported rather than retried.
  If refresh is unsupported, the run warns the user and fetches the latest available data.
- Synchronisation gets up to 5 attempts for `network`, `rate-limited` and `not-ready`, with exponential backoff and jitter, never earlier than the source asked.
  A pause of more than 5 minutes is not waited for: the run ends, and the schedule tries again later. Other errors end the run at once.
- The checkpoint is saved only together with its data. After a failure the same data is fetched again.
- Schedules run only while Ledgerly is open, and only for providers that the user has turned on. They are checked at the start, every 5 minutes, when the tab becomes visible and when the network returns.
  After a failure the next scheduled run waits at least an hour.
- `moreExpected` in a batch plans a follow-up after 1 minute, then 2, 5, 15, 60 and 360. The last pause repeats, except for
  a connection that is updated only by hand.

Plaid cannot send webhooks to a local app, so Ledgerly polls.

## Investments

`activities` are the facts. Lots, average cost, gains and holdings are calculated each time by
[`src/engine/accounting.ts`](../src/engine/accounting.ts). Unknown cost stays unknown and makes the result incomplete rather than zero. When a
statement lists shares but no history, the pipeline creates an opening position whose cost is unknown unless it is stated. Such positions stand
in for activity that is missing. When real activity arrives, changes or is undone, they are worked out again so that every stated count holds.

**When shares were there.** A list of holdings alone only says that shares exist on that day, so that day is when tracking begins, not when they
were bought. A source that has read all activity since a day says so in `SourceBatch.activityFrom`. Shares that this activity does not explain
were then held before that day, and are placed just before it. Older history moves the day back. Neither changes a share count, the cash or
today's total: where the read is complete, the starting cash is worked back from the balance the source states. Shares, starting balances and
costs that the user changed are left alone.

**Ledgers from before this was known** are corrected from the stored records when the app opens (`repairHistory`), and further by the next
update. The repair runs once for each connection, and only for providers that set `readsAllActivity`. Each correction is an entry in the import history and can be undone there.

**A correction never moves a figure that was right.** Before a repair or an update is saved, its result is compared with the same change made
without the correction (`keepsToday` in [`src/engine/reconcile.ts`](../src/engine/reconcile.ts)). For each account, today's total and every share count must be the same, or become what the institution
stated. If not, only the dates are corrected where that is safe, and otherwise that account is left as it was. This happens for example when
the user entered or changed the starting balance, when rows wait for review, when no single balance was stated for the day, or when a price is
missing. The import history or the report of the update says what was changed, what was not, and why.

**Prices that are not known.** Before the first known price of a holding, `valueSteps` uses that price, adjusted for splits. Those values are
marked `estimated` up to the chart, where the line is dotted. They are never saved. A gain or return that would rest on one is not given.

**Newly tracked is not growth.** `worthChange` keeps apart what came into view during a period: the balance an account had when it was added,
shares already owned or only stated, and shares moved in from elsewhere. Dashboard, net worth, accounts and reports show it as "newly tracked".

## How it is tested

| What | Command |
| --- | --- |
| App: readers, pipeline, engine, providers | `npm test` |
| Local service against a mock Plaid server | `cd server && npm test` |
| PDF reading and OCR in a browser | `node src/integrations/pdf/e2e/run.mjs` |
| Connection screens with the real service and mock Plaid | `node src/pages/integrations/e2e/run.mjs` |

The browser scripts need Playwright's Chromium (`npx playwright install chromium`), and the last one also needs `npm install` in `server/`.

All test data is synthetic. No real statement, export or institution has been used, and there has been no run against the real Plaid.
The service's tests can also use Plaid's Sandbox. That part is skipped unless `PLAID_SANDBOX_CLIENT_ID` and `PLAID_SANDBOX_SECRET` are set.

## Known limits

- One currency per account. Other currencies are rejected or sent to review; nothing is converted.
- The checkpoint and pairing belong to one browser. There is no sync between devices.
