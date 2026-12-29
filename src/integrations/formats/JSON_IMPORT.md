# JSON import format

Use this format to bring data from another program into Ledgerly. `jsonSchema()` in `json.ts` returns the same rules as a JSON Schema.

- The file is an object with `"format": "ledgerly-import"`, `"version": 1` and a list of `accounts`. The other lists are optional.
- **money** is in currency units with a point as the decimal mark, such as `"-12.34"`. **decimal** is the same with any number of digits. Write both as text; numbers are accepted, but some programs round them.
- **ratio** is from 0 to 1, written like a decimal. **date** is `YYYY-MM-DD`. **currency** is a three-letter code in capitals.
- **years** is a number from 0 to 100, not text. **text** has at most 2,000 characters. `vestingSchedule` and `sources` have at most 100 entries.
- Leave out what you do not know. Never write 0 for an unknown cost.
- A record with a mistake is reported by its path, such as `transactions[3].amount`, and the others are still imported.
- Fields and lists that are not described here are not used, and the user is told.

## Example

```json
{
  "format": "ledgerly-import",
  "version": 1,
  "accounts": [
    { "id": "checking-1", "name": "Everyday checking", "kind": "checking", "mask": "6789", "currency": "USD", "institution": "Example Bank" },
    { "id": "plan-1", "name": "Acme 401(k)", "kind": "investment", "currency": "USD" }
  ],
  "transactions": [
    { "account": "checking-1", "id": "t-1001", "date": "2026-01-14", "authorizedDate": "2026-01-13", "amount": "-12.34", "description": "CAFE & BAR", "category": "Dining" }
  ],
  "activities": [
    { "account": "plan-1", "id": "a-1", "date": "2026-01-15", "kind": "contribution", "contribution": "employer-match", "cash": "125.00", "description": "Employer match" },
    { "account": "plan-1", "id": "a-2", "date": "2026-01-15", "kind": "buy", "symbol": "AAPL", "quantity": "0.5", "price": "250.00", "cash": "-125.00", "description": "Buy AAPL" }
  ],
  "holdings": [
    { "account": "plan-1", "date": "2026-01-31", "symbol": "AAPL", "securityName": "Apple Inc", "securityKind": "stock", "securityCurrency": "USD", "quantity": "10.5", "price": "250.00", "value": "2625.00" }
  ],
  "balances": [
    { "account": "checking-1", "date": "2026-01-31", "balance": "1500.25", "role": "closing" }
  ],
  "retirement": [
    { "account": "plan-1", "asOf": "2026-01-31", "vestedRatio": "0.8", "matchFormula": "50% of the first 6% of pay",
      "vestingSchedule": [{ "years": 2, "ratio": "0.4" }, { "years": 3, "ratio": "1" }],
      "sources": [{ "source": "employee-traditional", "balance": "2000.00" }, { "source": "employer-match", "balance": "625.00" }] }
  ],
  "prices": [
    { "date": "2026-01-30", "symbol": "AAPL", "price": "249.5" }
  ]
}
```

## Fields

Fields marked * are required. Some records need more:

- The `amount` of a transaction cannot be zero.
- Holdings, securities and prices need a `symbol`, `cusip`, `isin` or `securityName`. Holdings also need a `quantity` or a `value`.
- Retirement records need at least one plan detail besides `account`, `id` and `asOf`.
- Activities of the kind `buy`, `sell` and `reinvest` without a security or quantity go to review. So does a `split` without a security, and a
  `capitalGain` on anything but a `dividend` or `reinvest`.

### accounts

| Field | Type | Meaning |
| --- | --- | --- |
| `id` * | text | Your id for the account. Keep it the same in every file. |
| `name` * | text | Shown to the user. |
| `kind` | `checking`, `savings`, `cash`, `credit`, `investment`, `loan`, `asset` | Account type. |
| `mask` | text | Last digits. |
| `currency` | currency | Three-letter code. |
| `owner` | text | Account owner. |
| `institution` | text | Institution name. |
| `balance` | money | Current balance. Negative when money is owed. |
| `available` | money | Available balance. |
| `creditLimit` | money | Credit limit. |

### transactions

| Field | Type | Meaning |
| --- | --- | --- |
| `account` * | text | The id of an entry in accounts. |
| `id` | text | Stable id from the source. Used to recognise the record again. |
| `date` * | date | YYYY-MM-DD. |
| `amount` * | money | Negative is money out of the account. |
| `description` * | text | As the bank states it. |
| `authorizedDate` | date | When the purchase was made. |
| `currency` | currency | When it differs from the account. |
| `merchant` | text | Merchant name. |
| `category` | text | Category name. |
| `memo` | text | Extra text. |
| `checkNumber` | text | Check number. |
| `pending` | boolean | Not posted yet. |
| `replaces` | text | Id of the pending transaction this one replaces. |
| `transferAccount` | text | Account on the other side of a transfer. |

### activities

| Field | Type | Meaning |
| --- | --- | --- |
| `account` * | text | The id of an entry in accounts. |
| `id` | text | Stable id from the source. Used to recognise the record again. |
| `date` * | date | YYYY-MM-DD. |
| `kind` * | `buy`, `sell`, `dividend`, `interest`, `reinvest`, `transfer-in`, `transfer-out`, `contribution`, `distribution`, `fee`, `split`, `merger`, `spin-off`, `return-of-capital`, `other` | What happened. |
| `symbol` | text | Ticker. |
| `cusip` | text | CUSIP. |
| `isin` | text | ISIN. |
| `securityName` | text | Full name. |
| `securityKind` | `stock`, `etf`, `mutual-fund`, `bond`, `cash`, `crypto`, `option`, `other` | Type of security. |
| `securityCurrency` | currency | Currency the security is priced in. |
| `assetClass` | `us-stock`, `intl-stock`, `bond`, `crypto`, `cash`, `real-estate`, `other` | Asset class. |
| `settlementDate` | date | Settlement date. |
| `quantity` | decimal | Shares. Always positive; kind gives the direction. |
| `direction` | `in`, `out` | Mergers, spin-offs and splits without a ratio: whether the shares arrived or left. |
| `price` | decimal | Per share, in currency units. |
| `fee` | money | Commission and fees, positive. |
| `cash` | money | Signed effect on the cash in the account. |
| `ratio` | decimal | Splits: new shares per old share. |
| `costBasis` | money | Cost of shares that arrived without a purchase. |
| `contribution` | `employee-traditional`, `employee-roth`, `after-tax`, `employer-match`, `employer-other`, `rollover` | Who contributed. |
| `currency` | currency | Currency of cash, fee and price, when it differs from the account. |
| `multiplier` | decimal | Options: shares per contract. The quantity counts contracts. |
| `capitalGain` | `short`, `long`, `unspecified` | Set on capital gain distributions. |
| `description` | text | As the source states it. |

### holdings

| Field | Type | Meaning |
| --- | --- | --- |
| `account` * | text | The id of an entry in accounts. |
| `id` | text | Stable id from the source. Used to recognise the record again. |
| `date` * | date | YYYY-MM-DD. |
| `symbol` | text | Ticker. |
| `cusip` | text | CUSIP. |
| `isin` | text | ISIN. |
| `securityName` | text | Full name. |
| `securityKind` | `stock`, `etf`, `mutual-fund`, `bond`, `cash`, `crypto`, `option`, `other` | Type of security. |
| `securityCurrency` | currency | Currency the security is priced in. |
| `assetClass` | `us-stock`, `intl-stock`, `bond`, `crypto`, `cash`, `real-estate`, `other` | Asset class. |
| `quantity` | decimal | Shares held. Leave out when only the value is known. |
| `price` | decimal | Per share. |
| `value` | money | Market value. |
| `costBasis` | money | Total cost. Leave out when unknown. |

### balances

| Field | Type | Meaning |
| --- | --- | --- |
| `account` * | text | The id of an entry in accounts. |
| `id` | text | Stable id from the source. Used to recognise the record again. |
| `date` * | date | YYYY-MM-DD. |
| `balance` * | money | Negative when money is owed. |
| `available` | money | Available balance. |
| `currency` | currency | Three-letter code. |
| `role` * | `opening`, `closing`, `current` | Which balance this is. |

### retirement

| Field | Type | Meaning |
| --- | --- | --- |
| `account` * | text | The id of an entry in accounts. |
| `id` | text | Stable id from the source. Used to recognise the record again. |
| `asOf` * | date | YYYY-MM-DD. |
| `vestedBalance` | money | Vested balance. |
| `vestedRatio` | ratio | Vested share from 0 to 1. Write 80 percent as 0.8. |
| `vestingSchedule` | list, see below | Steps of the plan. |
| `matchFormula` | text | How the employer matches, in words. |
| `sources` | list, see below | Balance per contribution source. |

Each entry of `vestingSchedule`:

| Field | Type | Meaning |
| --- | --- | --- |
| `years` * | years | Years of service. |
| `ratio` * | ratio | Vested share after those years. |

Each entry of `sources`:

| Field | Type | Meaning |
| --- | --- | --- |
| `source` * | `employee-traditional`, `employee-roth`, `after-tax`, `employer-match`, `employer-other`, `rollover` | Who contributed. |
| `balance` * | money | Balance from that source. |

### securities

| Field | Type | Meaning |
| --- | --- | --- |
| `symbol` | text | Ticker. |
| `cusip` | text | CUSIP. |
| `isin` | text | ISIN. |
| `securityName` | text | Full name. |
| `securityKind` | `stock`, `etf`, `mutual-fund`, `bond`, `cash`, `crypto`, `option`, `other` | Type of security. |
| `securityCurrency` | currency | Currency the security is priced in. |
| `assetClass` | `us-stock`, `intl-stock`, `bond`, `crypto`, `cash`, `real-estate`, `other` | Asset class. |

### prices

| Field | Type | Meaning |
| --- | --- | --- |
| `date` * | date | YYYY-MM-DD. |
| `symbol` | text | Ticker. |
| `cusip` | text | CUSIP. |
| `isin` | text | ISIN. |
| `securityName` | text | Full name. |
| `securityKind` | `stock`, `etf`, `mutual-fund`, `bond`, `cash`, `crypto`, `option`, `other` | Type of security. |
| `securityCurrency` | currency | Currency the security is priced in. |
| `assetClass` | `us-stock`, `intl-stock`, `bond`, `crypto`, `cash`, `real-estate`, `other` | Asset class. |
| `price` * | decimal | Per share. |
