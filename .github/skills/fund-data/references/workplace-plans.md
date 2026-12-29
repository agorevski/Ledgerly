# Workplace plan funds

Last checked: December 2026. `<...>` is a placeholder.

Plans often hold collective trusts. These have no ticker, are not in SEC filings and rarely publish anything. The code in the plan is the
plan's own, so search for the fund's name. Look for these, in this order:

1. The trust's own page or fact sheet from its manager.
2. The funds inside it, if the manager publishes the mix. Use `"basis": "calculated"`.
3. A mutual fund with the same manager and index. Use `gather.py <CODE> --like <TICKER>`, which never copies its cost.

Confirm a match with something that can be checked, such as the price on one day. If you cannot, say so in the `note`.

## Vanguard trusts and institutional funds

- Page: `https://workplace.vanguard.com/investments/product-details/fund/<fund number>`. Target Retirement 2050 Trust II is 1480.
- The page loads its figures as JSON from `https://workplace.vanguard.com/investments/product-details/fund/api`:

  | Path | Has |
  | --- | --- |
  | `/exposures?portIds=<number>` | Countries, regions, currencies and sectors. For bonds, ratings and maturities. Empty for a target date fund, so ask for the funds inside it |
  | `/portfolio/holdings/<number>/<YYYY-MM-DD>` | Every holding at a month end |
  | `/portfolio/allocation-of-underlying-funds/<number>` | The funds inside a target date fund, and their numbers |
  | `/portfolio/fundamentals/<number>` | Counts and key figures |

- The sectors of stock funds are often ICB, with names such as Technology. Leave those out.
- Use the share of the fund, not of its stocks. In `data_source`, list the page of the fund and of each fund inside it.

## BlackRock LifePath

- LifePath Index 2050, mutual fund LIPIX:
  <https://www.blackrock.com/us/financial-professionals/products/227845/lifepath-index-2050-fund>. It shows the mix of funds inside it.
- It stands in for the LifePath Index trusts in workplace plans, which publish nothing. Other years have their own page.
- `--like LIPIX` does not work while the SEC's fund list lacks that ticker, as in December 2026. Use the page and the files below.
- For the stock funds inside, use the iShares holdings files in [fund-issuers.md](fund-issuers.md): IWB, IWM and IXUS.
