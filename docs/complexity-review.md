# Ledgerly complexity review

Baseline: `b73c2c6`. This review covers financial calculations, transaction and account workflows, imports, sync, persistence and build tooling. It prioritizes observable inconsistencies over file size. It is not an exhaustive audit. Findings and line references below describe the original code, before the fixes.

**Start with paid refreshes and transaction deletion.** Both have small, well-defined fixes. Then address financial results that vary depending on which screen or date range the user chooses. The recurring pattern is that two entry points implement almost the same decision, but only one applies all the rules.

## Fix first

### 1. A retry can repeat a paid bank refresh

[`fetchBatch`](../src/integrations/sync/engine.ts#L51-L90) puts refresh and sync inside the same retry loop. It marks refresh complete only after the call returns. If the service accepts the request but the reply times out, [the client reports a network error](../src/integrations/providers/plaid/client.ts#L154-L159). The loop can send [the billable request](../src/integrations/providers/plaid/provider.ts#L167-L170) again. Repeated billing is a risk, not an observed charge.

**Simplify:** Attempt an explicit refresh once before the retry loop. Preserve the unsupported-provider warning. If the outcome is uncertain, tell the user rather than silently resending. Retry only synchronization. This removes the `refreshed` flag.

**Regression:** Simulate an accepted refresh followed by a lost reply. Expect one refresh call. Separately, fail sync twice after a successful refresh and expect three sync calls but still only one refresh.

### 2. Deleting a duplicate bypasses balance and reconciliation rules

[Investments](../src/pages/investments/History.tsx#L80-L97) deletes a suspected duplicate directly. [Transactions](../src/pages/transactions/TransactionDialog.tsx#L151-L155) confirms reconciled deletions and [recalculates opening entries](../src/pages/transactions/shared.tsx#L21-L36). The same non-transfer transaction can therefore disappear without a warning or change a balance the user asked Ledgerly to preserve.

**Simplify:** Move the confirmation and deletion operation into `src/app`. Both pages should pass transaction IDs to it. Resolve current rows, confirm when needed, and commit deletions and opening adjustments together. Keep the existing transfer restriction in Investments.

**Regression:** Delete a reconciled duplicate dated before a remembered balance from either screen. Cancel must change nothing; confirmation must preserve the remembered balance; one undo must restore both the row and adjustment.

### 3. An unknown investment gain can appear as zero

[Period return](../src/engine/investments.ts#L230-L242) treats estimated cash flows as a reason not to report gain. [The series](../src/engine/investments.ts#L250-L263) sums the flows but retains only valuation uncertainty. [Monthly reporting](../src/engine/reports.ts#L233-L241) then checks just the two endpoints. A known closing price does not establish the value of shares on the day they arrived.

**Simplify:** Carry an `estimatedFlow` flag for each interval while traversing the already sorted flows. Use one rule for gain availability in both reports. Do not carry a past interval's uncertainty into every subsequent month.

**Regression:** Transfer shares January 10 with the first quote January 22. January gain should be unknown in both views, not zero. February should be measurable if its prices and flows are known.

### 4. A one-time purchase can delay a goal indefinitely

[`goalShifts`](../src/engine/forecast.ts#L344-L359) averages the final three months of scenario changes and repeats that average after the chart ends. A $300 purchase in the last month of a six-month projection can become a continuing $100 monthly cost. Extending the chart to twelve months moves that purchase outside the average.

**Simplify:** Apply each dated expense once. After the chart ends, carry forward only continuing effects, respecting installment end dates. Use the scenario schedule rather than inferring recurrence from totals.

**Regression:** With a fixed budget, no spare cash and a single June purchase, compare six- and twelve-month projections. The purchase should reduce available savings by $300 total and produce the same goal date.

## Remove competing implementations

| Area | What can go wrong | Smaller design and regression case |
| --- | --- | --- |
| Autopay | [Manual posting](../src/engine/recurring.ts#L135-L147) skips prepaid dates. [Autopay](../src/engine/recurring.ts#L154-L165) advances past today, even if the next date is already paid. Separately, [the transaction dialog](../src/pages/transactions/TransactionDialog.tsx#L142-L147) saves a new series without [the recurring editor's catch-up step](../src/app/recurring.ts#L48-L62). | Use `skipPosted` after advancing. Share a change builder for series creation, including the initial transaction and all opening adjustments in one commit. Prepay February's final installment, then autopay January: the series should finish. Creating a backdated series should post due entries once, without a reload. |
| Manual copies | [Duplicate](../src/pages/transactions/TransactionDialog.tsx#L156-L159) strips `importId` but leaves `batchId`. [Form conversion](../src/pages/transactions/form.ts#L84-L100) preserves it, so [source counts](../src/app/sources.ts#L39-L50) can attribute a manual copy to a bank. | Copy only editable fields, not the stored record minus exceptions. Duplicate a synced split transaction into a manual account; expect fresh IDs, no source linkage and one more manual entry. Editing the original must retain its linkage. |
| Account deletion | [Preview counts](../src/data/accounts.ts#L21-L31) omit account-specific rules and subscription cancellation scenarios, but [the deletion plan](../src/data/accounts.ts#L114-L132) changes both. A rule limited to this account can be deleted without appearing in the preview. | Return a human-readable impact summary alongside the changes from the same planner. Compare preview and committed changes for a rule-only account, a shared rule, and a scenario with two subscriptions where only one is removed. |
| Fund builds | [Build validation and bundling](../tools/exposure-server.ts#L218-L225) read the tables separately. A missing directory [returns no entries](../tools/exposure-server.ts#L53-L60). With a synthetic empty root, the build assertion passed with zero funds while [the checker](../tools/check-funds.ts#L29-L38) reported both tables missing. | Read and validate one snapshot per production build, then bundle only its non-local rows. Require both files for production; keep the live server's intentional empty-folder behavior. Test missing directory, missing file, malformed public row and excluded local row separately. |

## Investigate before a larger refactor

**Cross-tab import matching.** [Planning](../src/integrations/pipeline/plan.ts#L292-L308) compares incoming rows with existing transactions. [The disk guard](../src/core/store.ts#L169-L180) checks import history and IDs being written, while [the in-memory guard](../src/core/store.ts#L247-L262) checks whether the tab has seen a change. A manual matching row inserted under a different ID in another tab could escape both checks before notification arrives. This is a timing risk, not a confirmed duplicate in a running browser.

First write a two-client test that delays notification and inserts a matching row between planning and commit. If it reproduces, compare a ledger revision read with the planning snapshot and incremented atomically by every relevant writer. Reject stale plans and reuse the existing replan path. Do not remove the existing checks until the replacement covers edits, undo, imports and restores.

## Low-risk removals

- [`balanceChecks` and `BalanceCheck`](../src/engine/retirement.ts#L105-L115) have no production caller in this checkout. The only call is an [accounting test](../src/engine/accounting.test.ts#L235). Move that statement-difference assertion to the reconciliation path the app actually uses, then remove the unused API. Preserve the separate quantity checks.
- Replace [`monthsBefore`](../tools/check-funds.ts#L22-L26) with [`addMonths(today, -6)`](../src/core/dates.ts#L36-L45). Both clamp to month end. Keep the August 31 to February 28 case and add a leap-year case.

Avoid deleting features solely because a TypeScript search finds no caller. For example, [`putRow`](../src/data/fund-table.ts#L206) is called from [Python tooling](../.github/skills/fund-data/scripts/repo.py#L133-L137). Likewise, keep import rollback separate from ordinary undo: it must account for later edits and entries shared by multiple imports.

## Delivery order

Make each numbered fix independently, starting with its failing regression case. Follow with the shared workflow changes, one at a time. Keep the cross-tab experiment separate from those fixes. Judge each change by whether it removes a competing decision and preserves the financial invariant, not by lines deleted.
