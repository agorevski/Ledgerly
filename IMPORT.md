# Engineering Mission: Build a Provider-Independent Financial Data Integration Platform

You are working on an ambitious personal finance application designed to compete with and surpass Quicken, Microsoft Money, Monarch Money, and similar financial management products.

Your assignment is to design and implement a production-quality financial data ingestion and integration subsystem.

The system must support:
1. Universal manual financial data imports.
2. Bank and credit card transaction imports.
3. Brokerage and investment account imports.
4. Retirement account and 401(k) imports.
5. Portfolio holdings and security imports.
6. Historical account balance imports.
7. Automated financial institution synchronization through external providers.
8. Plaid as an optional integration provider.
9. Future integration providers without requiring changes to the core financial engine.

The application should follow a local-first philosophy. Users should retain control of their financial data, with the ability to operate the application without any cloud backend or mandatory financial aggregation subscription.

## PHASE 1: INSPECT THE EXISTING APPLICATION

Before writing code:

1. Inspect the entire repository.
2. Understand the current application architecture, language, framework, database, ORM, and existing financial data models.
3. Identify existing transaction, account, investment, security, portfolio, and balance models.
4. Identify existing import functionality and determine whether it should be extended or replaced.
5. Identify existing authentication, settings, background processing, and database migration mechanisms.
6. Review the existing UI and design system.
7. Identify any functionality that would conflict with the proposed architecture.

Do not blindly introduce new frameworks or replace existing infrastructure.

Produce a concise architectural assessment and implementation plan.

Then proceed with implementation without waiting for approval unless you encounter a genuinely blocking architectural decision.

Preserve existing functionality.

## PHASE 2: DESIGN THE PROVIDER-INDEPENDENT ARCHITECTURE

Create a provider-independent integration framework.

The financial application must never directly depend on Plaid-specific concepts, API responses, identifiers, or data structures.

All integrations must communicate through standardized internal interfaces.

### 2.1 Integration provider interface

Define a common provider contract with capabilities such as:

- connect()
- disconnect()
- validateCredentials()
- getConnectionStatus()
- discoverAccounts()
- getAccountDetails()
- fetchTransactions()
- fetchAccountBalances()
- fetchHoldings()
- fetchSecurities()
- fetchInvestmentTransactions()
- fetchHistoricalData()
- synchronize()
- getSyncStatus()

Not every provider supports every capability.

Implement capability discovery so the UI knows which features are available for each provider.

Avoid requiring providers to implement unsupported functionality.

### 2.2 Provider implementations

Create separate provider adapters:

- ManualImportProvider
- PlaidProvider
- FutureProvider

Plaid must be optional and independently installable/configurable.

The manual import provider must always work without an external account or API credentials.

Design the architecture so that adding MX, Finicity, Yodlee, or another provider requires implementing an adapter rather than changing the financial engine.

### 2.3 Internal financial data models

Establish normalized internal representations for:

**Financial institutions**
- Institution ID
- Institution name
- Institution logo
- Institution type

**Financial accounts**
- Internal account ID
- Institution ID
- Provider ID
- Provider account ID
- Account name
- Account type
- Currency
- Current balance
- Available balance
- Credit limit
- Account owner
- Last synchronized timestamp
- Connection status

**Transactions**
- Internal transaction ID
- Account ID
- Provider transaction ID
- Posted date
- Authorized date
- Description
- Merchant
- Amount
- Currency
- Transaction type
- Category
- Subcategory
- Pending/posted status
- Check number
- Memo
- Original source data
- Import batch ID
- Transfer classification
- User modifications

**Investment holdings**
- Account ID
- Security ID
- Symbol
- Quantity
- Market price
- Market value
- Cost basis
- Unrealized gain/loss
- Asset class
- Snapshot date

**Investment transactions**
- Buy
- Sell
- Dividend
- Interest
- Reinvestment
- Transfer
- Contribution
- Distribution
- Fee
- Stock split
- Merger
- Other corporate actions

**Securities**
- CUSIP
- ISIN
- Ticker
- Name
- Security type
- Currency
- Asset class

**Balance snapshots**
- Account ID
- Snapshot date
- Balance
- Available balance
- Currency
- Source

**Retirement data**
- Employee contributions
- Employer contributions
- Employer matching
- Traditional contributions
- Roth contributions
- Vesting percentages
- Vesting schedules
- Contribution limits
- Distribution records

Use stable internal IDs independent of external providers.

Preserve source identifiers and original source data for auditing and reconciliation.

Do not assume every provider supplies cost basis, employer matching, or vesting information.

## PHASE 3: BUILD A UNIVERSAL MANUAL IMPORT SYSTEM

This is a critical component.

Users must be able to import financial information from virtually any financial institution, even when that institution does not support automatic synchronization.

Support the following formats:

### 3.1 Supported file formats

**Banking and transaction formats**
- CSV
- OFX
- QFX
- QIF

**Spreadsheet formats**
- XLSX
- XLS, if practical

**Statement formats**
- PDF
- OFX/QFX brokerage statements where applicable

**Other**
- JSON exports using a documented internal import schema

Use well-maintained parsing libraries where practical.

Do not implement complex financial file formats from scratch if reliable libraries already exist.

### 3.2 Intelligent CSV import

Build an intelligent CSV importer capable of handling arbitrary bank and brokerage CSV exports.

It must:

1. Detect delimiters.
2. Detect character encodings.
3. Identify headers.
4. Recognize common financial column names.
5. Identify date, amount, debit, credit, description, symbol, quantity, price, and balance columns.
6. Detect date formats.
7. Recognize US and international decimal formats.
8. Handle negative amounts and parentheses.
9. Handle currencies.
10. Handle files containing multiple transaction types.
11. Identify missing or malformed values.
12. Support files without headers through manual mapping.

Create a reusable column-mapping engine.

Examples of recognized column names:

Date:
- Date
- Transaction Date
- Posted Date
- Trade Date
- Settlement Date

Description:
- Description
- Memo
- Payee
- Merchant
- Transaction Details
- Activity

Amount:
- Amount
- Net Amount
- Transaction Amount
- Debit
- Credit

Investment fields:
- Symbol
- Ticker
- Security
- Quantity
- Shares
- Price
- Commission
- Fees
- Action

Persist reusable import templates.

If a user imports a Fidelity CSV once, subsequent Fidelity imports should automatically recognize its format.

### 3.3 Import wizard UI

Build a polished multi-step import wizard consistent with the application's existing design.

Step 1: Select financial institution.

Offer common presets:
- Fidelity
- Fidelity NetBenefits
- Charles Schwab
- Vanguard
- Merrill Lynch
- E*TRADE
- Morgan Stanley
- JPMorgan Chase
- Bank of America
- Wells Fargo
- Citibank
- American Express
- Discover
- Capital One
- Generic CSV
- Generic OFX/QFX
- Other

Step 2: Upload file.

Support drag and drop, file selection, and multiple files.

Step 3: Detect format.

Show the detected file type, institution, and probable data category.

Step 4: Map columns.

Provide a visual mapping interface with automatic field detection and manual overrides.

Step 5: Preview data.

Display representative imported records with:
- Dates
- Descriptions
- Amounts
- Account names
- Transaction types
- Securities
- Quantities
- Validation warnings

Step 6: Select destination account.

Allow users to select an existing account or create a new account.

Step 7: Detect duplicates.

Identify existing transactions and show which records will be imported, skipped, or require review.

Step 8: Import.

Show progress and a detailed completion report.

Step 9: Review.

Allow users to inspect imported records and correct classifications.

### 3.4 PDF statement extraction

Implement PDF statement ingestion where practical.

Support:
- Bank statements
- Brokerage statements
- Credit card statements
- 401(k) statements
- Retirement account statements

Extract:
- Account information
- Statement dates
- Opening balances
- Closing balances
- Transactions
- Holdings
- Contributions
- Employer matching
- Fees
- Investment performance

Use text extraction first.

Use OCR for scanned documents when needed.

For ambiguous data, provide a review interface instead of silently importing potentially incorrect information.

Never invent missing transaction values.

Maintain page references and extraction provenance when possible.

### 3.5 Import history and rollback

Every import must create an import batch.

Track:
- Original filename
- File hash
- Import date
- Import source
- Selected account
- Number of records processed
- Number of records imported
- Number of duplicates skipped
- Number of rejected records
- Validation errors

Allow users to inspect previous imports.

Implement safe rollback of an import batch.

Rollback must remove only records introduced by that batch and must not destroy records subsequently modified or relied upon without appropriate safeguards.

Preserve an audit trail.

## PHASE 4: FINANCIAL DATA NORMALIZATION

All imported and synchronized records must pass through a common normalization pipeline.

The pipeline should be:

Source adapter
→ Raw data
→ Validation
→ Normalization
→ Account matching
→ Duplicate detection
→ Classification
→ Database persistence
→ Reconciliation

Never allow an external provider to write directly into the primary financial database.

### 4.1 Transaction normalization

Normalize transaction descriptions, dates, amounts, currencies, and types.

Maintain both:
- Original imported values.
- Normalized values.

Never lose the original source information.

### 4.2 Transaction deduplication

Build robust deduplication.

Use the following matching hierarchy:

1. Exact provider transaction ID.
2. Exact source transaction ID.
3. Institution + account + date + amount + description fingerprint.
4. Fuzzy matching for likely duplicates.
5. User-assisted resolution for ambiguous matches.

Handle:
- Pending transactions becoming posted transactions.
- Transactions imported from multiple sources.
- Repeated imports of the same file.
- Overlapping historical imports.
- Transactions whose descriptions change.
- Duplicate transactions with slightly different dates.

Never automatically delete a potentially legitimate transaction just because it resembles another transaction.

### 4.3 Account reconciliation

Allow users to reconcile imported transactions against:
- Statement closing balances.
- Institution-reported account balances.
- Existing local account balances.

Report discrepancies and explain likely causes.

## PHASE 5: IMPLEMENT PLAID AS AN OPTIONAL PROVIDER

Implement Plaid behind the provider abstraction.

Do not make Plaid a mandatory application dependency.

Use the official Plaid SDK and current API documentation.

Documentation:
https://plaid.com/docs/

Support:

**Transactions**
- Checking
- Savings
- Credit cards
- Transaction history
- Pending transactions
- Transaction updates
- Categories
- Merchants

**Investments**
- Brokerage accounts
- Retirement accounts
- 401(k)
- 403(b)
- IRA
- Holdings
- Securities
- Investment transactions

Implement capability detection and graceful handling of unavailable data.

### 5.1 Bring-your-own-Plaid-credentials

Design an optional BYO-Plaid configuration.

The user may configure:
- Client ID
- Secret
- Environment
- Redirect URI, where applicable

Allow Sandbox, Development, and Production environments where the user's Plaid access permits them.

Do not assume a developer account is authorized for commercial production use.

The application must not bundle the developer's own Plaid credentials.

Store user credentials in the operating system's secure credential store where supported.

Never write credentials to application logs, analytics, crash reports, or plaintext configuration files.

### 5.2 Local Plaid service

Plaid requires server-side API operations.

For the desktop application, implement a small local backend service.

Responsibilities:
- Securely load credentials.
- Create Link tokens.
- Exchange public tokens.
- Manage access tokens.
- Fetch transactions.
- Fetch investment holdings.
- Fetch investment transactions.
- Handle synchronization.
- Manage refresh operations.

Use a localhost-only service with appropriate authentication and CSRF protections.

Do not expose this service to the public internet.

Validate OAuth redirect handling and use secure state verification.

Avoid embedding Plaid secrets in the frontend bundle.

### 5.3 Synchronization engine

Implement:
- Initial historical synchronization.
- Incremental synchronization.
- Transaction additions.
- Transaction modifications.
- Transaction removals.
- Account updates.
- Holdings refresh.
- Investment transaction refresh.
- Retry handling.
- Exponential backoff.
- Rate-limit handling.
- Sync history.
- Manual refresh.
- Scheduled refresh.

Maintain cursors and synchronization checkpoints.

Do not assume all Plaid products or institutions update at the same frequency.

Design polling as a fallback where webhooks are unavailable.

Do not require a centralized webhook server for the core application to function.

### 5.4 Plaid connection management UI

Create an integrations settings page.

Show:
- Connected institution.
- Connected accounts.
- Provider.
- Connection status.
- Last successful sync.
- Last error.
- Supported capabilities.
- Credential configuration.
- Disconnect option.
- Manual synchronization button.

Make it obvious which accounts are manually imported and which are automatically synchronized.

## PHASE 6: MULTIPLE PROVIDERS AND ACCOUNT LINKING

A user may connect the same institution through multiple methods.

For example:
- Fidelity through Plaid.
- Fidelity CSV imports.
- Fidelity NetBenefits PDF statements.

Do not create duplicate financial accounts unnecessarily.

Build an account-linking workflow.

Allow users to:
- Link two source accounts to one internal account.
- Merge duplicate accounts safely.
- Change the primary data source.
- Keep historical data from multiple sources.
- Resolve conflicting balances.
- View source provenance.

Maintain provider-specific account identifiers separately from internal account IDs.

## PHASE 7: AUTOMATED CLASSIFICATION

Build an extensible classification engine.

Support:
- Income
- Expenses
- Transfers
- Investments
- Dividends
- Interest
- Taxes
- Fees
- Contributions
- Distributions
- Loan payments

Create customizable transaction rules.

Examples:

- Merchant contains COSTCO → Shopping.
- Description contains PAYROLL → Income.
- Description contains DIVIDEND → Investment Income.
- Transaction is a transfer between owned accounts → Internal Transfer.

Avoid double-counting transfers in income and expenses.

Allow users to override automatic classifications.

Remember user corrections and apply them to future matching transactions.

## PHASE 8: INVESTMENT AND RETIREMENT ACCOUNTING

This is a major differentiator from basic budgeting software.

Build proper investment accounting rather than treating investments as ordinary bank transactions.

Support:
- Security positions.
- Quantity tracking.
- Average cost.
- Tax-lot tracking.
- Realized gains and losses.
- Unrealized gains and losses.
- Dividend income.
- Reinvested dividends.
- Stock splits.
- Transfers.
- Asset allocation.
- Historical portfolio valuation.

For retirement accounts, support:
- Employee contributions.
- Employer matching.
- Traditional contributions.
- Roth contributions.
- Vesting schedules.
- Employer stock.
- Historical account balances.
- Retirement plan fees.

Clearly distinguish imported facts from user-entered estimates.

Never infer missing cost basis or vesting data as if it were authoritative.

## PHASE 9: TESTING

Create comprehensive automated tests.

### Import tests

Include:
- CSV with standard headers.
- CSV without headers.
- Different delimiters.
- Different date formats.
- Negative numbers.
- Parenthesized amounts.
- Duplicate transactions.
- Missing fields.
- Large files.
- Malformed rows.
- UTF-8 and other common encodings.

### OFX/QFX/QIF tests

Use realistic sample files representing:
- Checking accounts.
- Savings accounts.
- Credit cards.
- Brokerage accounts.
- Investment transactions.

### Investment tests

Test:
- Buy.
- Sell.
- Dividend.
- Reinvestment.
- Stock split.
- Contribution.
- Distribution.
- Transfers.
- Missing cost basis.

### Integration tests

Use Plaid Sandbox.

Test:
- Initial account connection.
- Token exchange.
- Transaction synchronization.
- Duplicate prevention.
- Incremental updates.
- Disconnect.
- Expired credentials.
- Rate limits.
- Network failures.

### Security tests

Test:
- Credential encryption.
- No secrets in logs.
- Localhost service access restrictions.
- Malformed upload handling.
- File size limits.
- Malicious file handling.
- SQL injection.
- Path traversal.
- Import rollback.

Never use real customer financial credentials in automated tests.

## PHASE 10: DOCUMENTATION

Create:

- docs/financial-data-architecture.md
- docs/provider-integration-guide.md
- docs/manual-import-guide.md
- docs/plaid-setup.md
- docs/import-file-formats.md
- docs/security-model.md
- docs/financial-data-schema.md

Document how to build a new financial institution provider adapter.

A future developer should be able to implement another aggregation provider without modifying the financial database or financial application UI.

## PHASE 11: DEFINITION OF DONE

The project is not complete until:

1. A user can import a checking account CSV.
2. A user can import a credit card CSV.
3. A user can import Fidelity brokerage transactions.
4. A user can import investment holdings.
5. A user can import 401(k) contribution information.
6. A user can import OFX, QFX, and QIF files.
7. A user can import supported PDF statements.
8. Duplicate detection works across repeated imports.
9. Users can undo imports safely.
10. Users can reconcile account balances.
11. The entire application works without Plaid.
12. Plaid can be enabled independently.
13. Plaid data passes through the same normalization pipeline as manual imports.
14. Adding a new provider does not require changes to the core financial engine.
15. All tests pass.
16. Documentation is complete.

## ENGINEERING PRINCIPLES

- Prioritize correctness over speed.
- Prefer mature libraries over custom parsers.
- Avoid unnecessary dependencies.
- Keep the system modular.
- Preserve existing application conventions.
- Make migrations reversible where practical.
- Use explicit database transactions.
- Treat all financial amounts as exact decimal values, never floating-point approximations.
- Store timestamps consistently and preserve original transaction dates.
- Preserve original imported data.
- Make imports idempotent.
- Never silently discard financial records.
- Never silently fabricate missing financial information.
- Design for large historical datasets.
- Ensure local-first operation remains fully functional.

## EXECUTION STRATEGY

Work autonomously.

Inspect first, then implement.

Break the work into independently testable modules.

Do not produce a superficial prototype or merely create interface mockups.

Implement actual working functionality, database migrations, parsing, normalization, validation, persistence, synchronization, and tests.

Run the existing test suite before and after implementation.

At completion, provide:
1. Architecture overview.
2. Database changes.
3. New and modified files.
4. Supported import formats.
5. Implemented providers.
6. Test results.
7. Known limitations.
8. Instructions for configuring Plaid.
9. Remaining work required for production readiness.

The ultimate goal is a robust, extensible financial data integration platform capable of powering a serious commercial personal finance application.
