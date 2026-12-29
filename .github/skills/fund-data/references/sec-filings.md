# SEC filings

Last checked: December 2026.

`scripts/gather.py` reads these with [edgartools](https://github.com/dgunning/edgartools). You rarely need to open them yourself.

The SEC refuses programs without a contact email. The scripts take it from `EDGAR_IDENTITY`. Ask the user which address to use, and
never send theirs without asking.

| Need | Source | Used by |
| --- | --- | --- |
| Company ticker to CIK | <https://www.sec.gov/files/company_tickers.json> | `sec_tickers.py` |
| Fund ticker to CIK, series and share class | <https://www.sec.gov/files/company_tickers_mf.json> | `sec_tickers.py` |
| Every holding of a fund | N-PORT | `gather.py` |
| Cost of each share class | XBRL data in the prospectus (485BPOS) | `gather.py` |
| Head office, reporting currency and business of a company | 10-K, 20-F or 40-F | `gather.py` |
| Search the text of filings | <https://www.sec.gov/edgar/search/>, only in a browser | you |

```bash
python3 .github/skills/fund-data/scripts/sec_tickers.py lookup VOO BRK.B   # local copy first, downloads only on a miss
python3 .github/skills/fund-data/scripts/sec_tickers.py refresh            # downloads now, if the SEC has a newer list
```

## Limits

- **Most ETFs and mutual funds are only in the `_mf` list.** `company_tickers.json` has companies and a few trusts, such as SPY and GLD.
- **N-PORT** is published about 60 days after the quarter. It has no sectors and no ratings, and money market funds do not file it.
- **Its country is where an issuer is registered,** not where it does business. Tencent and Alibaba are in the Cayman Islands, which Ledgerly
  has no key for. For funds with many Chinese shares, use the issuer's own country table. Some filers, such as Vanguard, write Hong Kong for
  every share traded there. The script corrects those with the ISIN, and uses the countries of iShares for its funds.
- **A head office can mislead too.** Alibaba's is in Hong Kong and PDD's in Ireland. The script asks when the reporting currency belongs elsewhere.
- **Currency hedges:** when a fund hedges, the currency of its holdings is not its exposure, so the script leaves it out.
- **Mortgage and other asset-backed bonds** are left out of the maturities, because their final date says little about when they are repaid.
- **SPY** and other unit trusts, and closed-end funds, have no share class id, so their cost is an open question. For SPY it comes from its fact sheet.
- The summary prospectus (497K) is not used: its tables could not be read for iShares, and Vanguard files one for each share class.
