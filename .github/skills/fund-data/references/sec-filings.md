# SEC filings

Last checked: December 2026.

The SEC refuses programs without a contact email in the `User-Agent`, in the form `Ledgerly fund research (contact: <email>)`. Ask the user
which address to use, and never send theirs without asking. Otherwise use a browser. Make at most a few requests a second.

| Need | Address |
| --- | --- |
| Fund ticker to CIK and series | <https://www.sec.gov/files/company_tickers_mf.json> |
| Company ticker to CIK | <https://www.sec.gov/files/company_tickers.json> |
| All filings of a company, as JSON | `https://data.sec.gov/submissions/CIK<10 digits>.json` |
| A fund's holdings reports | `https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=<series id>&type=NPORT-P` |
| Search the text of filings | <https://www.sec.gov/edgar/search/>, only in a browser |

- **N-PORT** lists every holding of a mutual fund or ETF, with its country, share of the fund and currency. It has no GICS sectors. It is
  published about 60 days after the quarter. Add `&output=atom` to the address to get the list as XML.
- **Prospectus** (497K, 485BPOS): the cost of each share class.
- **10-K** (20-F for foreign companies): the business, head office and reporting currency of a single company.
