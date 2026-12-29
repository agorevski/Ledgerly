# Where to find fund figures

Good sources that were used for Ledgerly and worked. `gather.py` reads the SEC filings by itself, so these pages are for the questions it leaves
open. Read the page for your fund before you search the web.

| Fund | Read |
| --- | --- |
| A mutual fund or ETF with a ticker | [fund-issuers.md](fund-issuers.md) |
| A workplace plan's fund, such as a collective trust or target date trust | [workplace-plans.md](workplace-plans.md) |
| What the scripts read at the SEC, and its limits | [sec-filings.md](sec-filings.md) |

`company_tickers.json` and `company_tickers_mf.json` are unchanged copies of the SEC's lists, and `company_tickers.versions.json` holds their dates. The
scripts only read them, and keep newer downloads in their cache folder. Only `scripts/sec_tickers.py refresh --references` changes them.

## Adding a source

When a source you used is good and is not listed yet, add it to the right page in the same change. When a listed one has moved or stopped
working, correct it.

A source belongs here only if all of these hold:

- It comes from the issuer, the fund's manager or a regulator. No aggregators, blogs or forums.
- It is public, without a login, and you opened it and took figures from it.
- It will help with other funds too. A page for one fund belongs in that fund's `data_source`, not here.

For each one, say what it has, what it lacks, how to reach it, and the month you last checked it. Write addresses with placeholders, such as
`<TICKER>`. Never add anything about the user, their employer or their plan.
