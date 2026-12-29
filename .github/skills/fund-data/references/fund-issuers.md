# Fund issuers

Last checked: December 2026. `<...>` is a placeholder. `gather.py` reads the files of iShares and State Street by itself.

| Issuer | Best source | Has | Lacks |
| --- | --- | --- | --- |
| iShares | Product page and holdings file | Region, country, sector, currency, companies, cost. For bonds, quality and maturity | Company size and style |
| Vanguard | Fact sheet (PDF) | Countries or regions, top 10 companies, cost. For bonds, quality and maturity, in wider groups than Ledgerly's | Currency. Its sectors are often ICB, not GICS |
| Fidelity | Institutional fund page | Region, country, sector, currency, companies, cost | |
| State Street (SPDR) | Fact sheet (PDF), at the end of each quarter | Sector, companies, cost. For bonds, quality and maturity | Country, for US funds |

## iShares

- Product page: `https://www.ishares.com/us/products/<ID>/<name>`. Find it from the
  [product list](https://www.ishares.com/us/products/etf-investments). Some known ids: IVV 239726, ITOT 239724, AGG 239458, IWB 239707,
  IWM 239710, IXUS 244048, IEFA 244049, IEMG 244050.
- Holdings as CSV, for any trading day, with the sector, location and currency of each one:
  `https://www.blackrock.com/varnish-api/blk-one01-product-data/product-data/api/v1/get-fund-document?appType=PRODUCT_PAGE&appSubType=ISHARES&targetSite=us-ishares&locale=en_US&portfolioId=<ID>&component=holdings&userType=individual&asOfDate=<YYYYMMDD>`
- `Location` is where the company is based. `Market Currency` is where the share trades, so receipts such as ADRs show dollars.
- Add up `Market Value`, not the weights. Those are rounded, so the many small holdings of a large fund count as nothing.
- For a weekend the file has no holdings. Take the Friday before.
- Find an id by ticker in the [list that the product page loads](https://www.ishares.com/us/product-screener/product-screener-v3.1.jsn?dcrPath=/templatedata/config/product-screener-v3/data/en/us-ishares/ishares-product-screener-backend-config&siteEntryPassthrough=true).
- In `data_source`, list the product page. Add the CSV address too when you calculated from it.

## Vanguard

- Fact sheets: `https://fund-docs.vanguard.com/F<fund number>.pdf`. Known numbers: VTI F0970, VOO F0968, VXUS F3369, VEA F0936, VWO F0964,
  VT F3141, BND F0928.
- Find a fund number on its page in the [fund list](https://investor.vanguard.com/investment-products/list/mutual-funds).
- Mutual funds and trusts in workplace plans have more detail. See [workplace-plans.md](workplace-plans.md).

## Fidelity

- Institutional page: `https://institutional.fidelity.com/app/funds-and-products/<ID>/<name>-<ticker>.html`. FSKAX is 2361, FSGGX is 2348.
  Its figures need a rendered browser.
- [Fund research](https://fundresearch.fidelity.com) finds a fund by ticker. It needs one too.

## State Street (SPDR)

- Fact sheet: `https://www.ssga.com/library-content/products/factsheets/etfs/us/factsheet-us-en-<ticker in lower case>.pdf`
- Holdings: `https://www.ssga.com/us/en/intermediary/library-content/products/fund-data/etfs/us/holdings-daily-us-en-<ticker in lower case>.xlsx`. Its sector column is empty.
- [Fund finder](https://www.ssga.com/us/en/intermediary/fund-finder)

## Others

These official sites opened, but no figures have been taken from them yet, so check what they offer:
[T. Rowe Price](https://www.troweprice.com/personal-investing/tools/fund-research),
[Dimensional](https://www.dimensional.com/us-en/funds),
[Capital Group (American Funds)](https://www.capitalgroup.com/individual/investments.html) and
[Janus Henderson](https://www.janushenderson.com).

Schwab, Invesco, PIMCO, WisdomTree and VanEck refused scripts. Use a rendered browser, or their SEC filings.
