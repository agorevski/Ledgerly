# Import file formats

For developers, and for anyone preparing a file for Ledgerly. For step-by-step use of the app, see
[manual-import-guide.md](manual-import-guide.md).

**Tested with synthetic files only.** No file from a real bank, broker or plan has been used. Layouts of real institutions are either
described by their users in public or not known at all; see [Institution layouts](#institution-layouts).

## Formats

The content decides the format. The file name matters only when the content fits several.

| Format | Contains | Notes |
| --- | --- | --- |
| CSV, TSV, text tables | Any one kind of record | Delimiter, encoding, titles, date order and decimal mark are detected and can be changed |
| XLSX, XLS | The same as CSV | One sheet at a time. Formulas are never evaluated; the saved results are used. HTML and XML tables named `.xls` work too |
| OFX, QFX | Bank, card, brokerage and 401(k) statements | OFX 1 and 2 |
| QIF | Bank, card, cash and investment registers, securities, prices | Other sections are left out |
| PDF | Bank, card, brokerage and retirement statements | Read as text first, then by OCR if the page is a scan. Always reviewed by the user |
| JSON | Everything | Ledgerly's own documented format: [JSON_IMPORT.md](../src/integrations/formats/JSON_IMPORT.md) |

Password-protected PDFs work with the password, which is not stored. Password-protected workbooks do not.
Binary workbooks (`.xlsb`) are refused. Save them as `.xlsx`.

## Tables: CSV and Excel

A table holds one of these kinds of data. Each needs at least one column from every group:

| Kind | Needed columns |
| --- | --- |
| Transactions | Date; amount, debit or credit; description, merchant or memo |
| Investment activity | Date; action; amount, debit, credit or quantity |
| Holdings | Symbol, CUSIP, ISIN or security name; quantity or value |
| Balances | Balance |
| Retirement | Date; an amount, quantity, balance, vesting, match or contribution column |

Holdings, balances and plan data also need a date. It can come from a column, from a line such as "as of" near the table, from the file name,
or from the user. Today is never assumed.

Recognised titles are the `TITLES` list in [`fields.ts`](../src/integrations/formats/fields.ts). Capitals, punctuation and text in brackets
are ignored, so `Price ($)` equals `price`. Unknown titles are mapped by the user.

**How values are read**

- Numbers: `1,234.56`, `1.234,56`, `1 234,56`, `(12.34)`, `12.34-` and currency signs. One decimal mark is chosen for the whole file. If the
  evidence is unclear, the user is asked.
- Dates: month first, day first or year first, chosen from the whole file. If every date fits two orders, the user is asked.
- Direction: a minus sign, separate debit and credit columns, a debit or credit word, or the action. Some card files list purchases as positive.
  That is recognised from the wording, the running balance and what most rows are. If they do not settle it, the user is asked.
- Encodings: UTF-8, UTF-16 and, when the text is neither, the one the file states or else Western European. Others can be chosen.
- Lines above the titles, repeated titles, totals and footers are skipped and reported.
- If a file holds several tables, or a workbook several sheets, one is read at a time.
- A running balance gives the closing balance of the file, but only if every balance follows from the amounts. Otherwise the user is warned.

**Remembered layouts.** After an import the layout can be saved. It is found again by its titles, also when the columns have moved, and for
files without titles by the kind of value in each column.

## Institution layouts

All presets are unverified. `evidence` in [`presets.ts`](../src/integrations/formats/presets.ts) says what each is based on.

| Institution | Built-in layout | Based on |
| --- | --- | --- |
| Fidelity | Activity CSV | Public descriptions by users |
| Charles Schwab | Activity CSV | Public descriptions by users |
| JPMorgan Chase | Card CSV | Public descriptions by users |
| Capital One | Card CSV | Public descriptions by users |
| Fidelity NetBenefits, Vanguard, Merrill Lynch, E*TRADE, Morgan Stanley, Bank of America, Wells Fargo, Citibank, American Express, Discover | None | The columns are worked out from their titles |

## OFX and QFX

- Read: posted and pending bank and card entries, balances, trades, income, transfers, positions, security lists and prices, 401(k) sources,
  balances, vesting and match.
- Unclosed elements are accepted. If a file ends early, what is readable is kept and the user is warned.
- An entry in another currency than the statement keeps that currency and is not converted.
- Kept only in the original record: margin balances, year-to-date plan totals, and vesting dates that are not exact anniversaries.
- Short positions, reversals and option events go to review.
- An entry that the institution withdraws is removed, and a corrected one takes the place of the one imported before. Doubtful cases go to review.

## QIF

- QIF does not say the order of day and month. If it is unclear, the user must choose.
- Splits and transfers to named accounts are read. Categories are matched by name.
- Memorised transactions, budgets, and lists of categories, classes and tags are left out without a message. Other unknown sections are named.
- Stock splits are read as new shares per ten old ones, as Quicken writes them, and go to review.

## PDF statements

Each row keeps its page and position, so it can be compared with the page. No row ever counts as certain before the user confirms it. Printed
totals are used to check the rows, and a mismatch lowers confidence.

A PDF is imported only if it looks like a statement and shows an account number, a balance or a period.

The tests use one invented layout each for a bank, card, brokerage and retirement statement, plus variations such as separate debit and credit
columns, a running balance, two accounts in one file and decimal commas.

**Not supported, or left for the user**

- Pages whose text is sideways are not read. Scan or export them upright.
- Scans in languages other than English. The OCR data is English only.
- Lines without a direction, a year or an amount. They are listed as not read, with the reason, and can be added by hand.
- Tables where two columns have the same heading and nothing says which is current.
- Two lists of transactions printed side by side. Their lines are listed as not read.
- Tax forms and trade confirmations have no reader. Invoices are recognised as not being a statement.
- Forms that exist only as interactive fields (XFA).

**Not tested:** photographs and handwriting.

Even a supported kind of statement can fail, because layouts differ between institutions and change. Institution names are recognised from the
letterhead, but no institution's layout has been checked.

## Investment and plan data

- Quantities and prices keep all their digits. Money is rounded to cents only with a warning.
- Unknown cost stays unknown.
- **Starting cash.** If an activity table has a cash balance column, a new account gets its starting cash from it. This needs at least two printed
  balances, and each must follow from the one before it and the rows in between. Otherwise the balances are not used, the starting cash stays
  unknown and the user is warned. A starting balance that the user enters always wins.
- Bond prices quoted per 100 are divided by 100, always in OFX and otherwise when the total proves it.
- Contributions are employee traditional, employee Roth, after-tax, employer match, other employer money or rollover. If the file does not say,
  the source stays unspecified.

## Limits

A file over a limit is refused as a whole, with the reason, and nothing from it is saved.

| What | Limit |
| --- | --- |
| Files at once | 25 |
| CSV, text, OFX, QFX, QIF and JSON | 50 MB |
| XLSX, XLS, and HTML and XML tables | 25 MB. XLSX: 300 MB unpacked, 5,000 parts in the archive |
| Records | 250,000 |
| Columns | 300 |
| Separate values | 4,000,000: cells in a table, elements in OFX, lines in QIF, objects and lists in JSON |
| Text in one sheet | 50 MB |
| Styles, links and other parts of a workbook that are not cells | 1,000,000 |
| Merged cells in an HTML table | 10,000 |
| Accounts in one file | 1,000 |
| Time for a file that is not a PDF | 2 minutes |
| PDF | 50 MB, 200 pages, 200,000 characters per page, 400,000 words |
| PDF time | 20 seconds per text page, 2 minutes per scanned page, 30 seconds to work out what the lines mean |

Only the first 40 scanned pages of a PDF are read. The others are reported as not read, and the rest of the file is kept.

The numbers are in [`errors.ts`](../src/integrations/formats/errors.ts), [`sheet.ts`](../src/integrations/formats/sheet.ts),
[`read.ts`](../src/integrations/formats/read.ts), [`pdf/read.ts`](../src/integrations/pdf/read.ts) and, for files at once,
[`flow.ts`](../src/pages/import/flow.ts).

## Rows that cannot be read

They are listed with their line or page and the reason, kept with their original values in the import history, and never dropped silently.
