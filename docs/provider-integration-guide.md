# Provider integration guide

For developers. How to add another source, such as a second aggregation service, without touching `src/engine`, the database or the import
pipeline. Read [financial-data-architecture.md](financial-data-architecture.md) first for the whole picture.

A complete working example is [`src/integrations/example.test.ts`](../src/integrations/example.test.ts). It defines a provider for an
invented service, registers it, and runs it through the app's real synchronisation runtime, pipeline and database. Run it with:

```bash
npx vitest run src/integrations/example.test.ts
```

It proves the data path. The screens are proven by a second small provider in
[`e2e/second-provider.ts`](../src/pages/integrations/e2e/second-provider.ts), with its own set-up, warning and wording. It is used by
`src/pages/integrations/second-provider.test.ts` and by the browser test `src/pages/integrations/e2e/run.mjs`.

## Steps

1. Create `src/integrations/providers/<id>/` with an object or class that implements `IntegrationProvider`.
2. Map the source's records to a `SourceBatch`.
3. Translate its failures to `ProviderError`.
4. Register the provider in [`src/main.tsx`](../src/main.tsx).
5. Decide where its keys live, and allow the network address it needs. See [Keys and network access](#keys-and-network-access).
6. Test it with synthetic data, using the example as a pattern.

## The contract

The types and their comments are in [`src/integrations/core/types.ts`](../src/integrations/core/types.ts). A provider returns records and
never writes to the database.

Only `id`, `name`, `capabilities` and `status()` are required. Add the rest when you declare the capability:

| Member | When | Notes |
| --- | --- | --- |
| `connect` | `connect` | Runs from a click, so open any window before the first `await`. Return a stable, unique `id`. With `reconnect`, return the same id |
| `disconnect` | `connect` | End access at the source. Throw if that failed, so that the user is not told it ended |
| `discoverAccounts` | `accounts` | For a connection whose accounts were not returned by `connect`, or that the user takes over from `SetupView.connections` |
| `synchronize` | `incremental` | Everything since `connection.checkpoint`, or the full history without one |
| `requestRefresh` | `refresh` | Asks the institution for newer data. Never called automatically, because it can cost money |
| `capabilitiesOf` | One connection offers less than the provider can | |
| `validateCredentials` | The provider has keys to check | The app does not call it at present |
| `readFile` | `files` | For file sources. The import screen uses only the built-in `manual` provider |
| `setup` | The user has to turn it on | See [Set-up and wording](#set-up-and-wording). Without it, `status()` alone decides whether the user can connect |
| `wording` | The general sentences do not fit | Texts for signing in, disconnecting, leaving and refreshing |

The remaining capabilities (`transactions`, `pending`, `balances`, `holdings`, `securities`, `activities`, `history`, `retirement`) say what a
batch can contain. Declare only what is true. There is no need to write stubs.

## Mapping records

Start from `emptyBatch()` and fill what the source has. Leave out what it does not say; never guess and never write zero for unknown.

- **`original`** on every record is the source's row, unchanged. It is kept for audit and shown to the user, so remove any secret from it.
- **Money** is whole cents. Convert from text with `toCents` in [`formats/numbers.ts`](../src/integrations/formats/numbers.ts), which says
  whether anything was lost. Do not multiply a float by 100.
- **Quantities and prices** are decimal text in currency units.
- **Signs** are seen from the account: negative is money out. Debt is a negative balance. Many services do the opposite.
- **`direction`** says whether the shares of a merger, spin-off or split came in or went out. A negative quantity means `out`. Leave it out when
  the source does not say. A merger or split that is unclear without it then waits for the user, and a spin-off counts as coming in.
- **`externalId`** must stay the same between runs. It is trusted as proof of identity for synchronised sources.
- **`accounts`** lists every account that the rows refer to, in every batch. If one is missing, its id is used as its name.
- **Pending entries** set `pending`. The posted version names the old id in `replaces`. Without `replaces` the user is asked.
- **Deleted entries** go in `removed` as ids. If ids are unique only inside one account, name the account of each in `removedAccounts`. Entries the user edited or reconciled are kept for a decision.
- **Balances** go in `balances` with the date they are valid for. If only `accounts[].balance` is set, a synchronisation records it as of today.
- **Holdings** need a quantity or a value. A value without a quantity is kept as a fact and creates no position. Leave out an unknown
  `costBasis`.
- **`activityFrom`** says for an investment account from which day the batch has all activity, together with everything held. Set it only when
  both were really read in full, and never for a part, such as an incremental run. Shares that nothing explains are then dated before that day.
  Without it they are known only from the day they are stated. A provider whose every update reads all activity sets `readsAllActivity`.
- **Activities** need `cash`, the signed effect on the account's cash. If the source does not say, leave it out and the row goes to review.
  Splits and transfers of shares do not need it, because they move no cash.
- **Options**: `quantity` counts contracts, `price` is per share, and `multiplier` is the number of shares per contract.
- **Doubt**: set `confidence` below 1 and add a `warnings` text. The row then waits for review.
- **Bad rows** go in `errors` with a message and the original. One bad row must not stop the rest.

## Checkpoints and paging

- `checkpoint` is text that only your provider reads, such as a cursor. It is saved in the same database transaction as the data.
- Read every page before returning. If something fails, throw and return nothing. The next run then starts from the same place.
- Returning the same rows again is safe. Skipping rows is not.
- Set `moreExpected` when the source is still preparing older data.

## Errors

Throw `ProviderError(code, message, retryAfterMs?)`. The message is shown to the user, so write it yourself and never copy the source's text,
which may contain private details.

| Code | Effect |
| --- | --- |
| `network`, `rate-limited`, `not-ready` | Tried up to 5 times with growing pauses. `retryAfterMs` is respected, and one of more than about 5 minutes ends the run |
| `needs-login` | The run ends, scheduled runs stop, and the user is asked to sign in again |
| `cancelled` | The run ends without marking the connection as faulty |
| `not-configured`, `service-unavailable`, `unsupported`, `unknown` | The run ends. A scheduled run tries again after an hour or more |

Any other exception becomes `unknown` with a general message. Pass `signal` on to your requests so that cancelling works.

## Set-up and wording

Every registered provider with the `connect` capability gets a card under **Settings > Integrations**. You supply data and text, not components:

- `setup.summary` and `setup.details` say what it is, what is shared with whom, and what it can cost. Be complete. The first
  group of `details` must be the one about sharing: it is also the privacy statement under **Settings > About and privacy**.
- `setup.enabled()` says whether the user turned it on in this browser. Schedules wait until then. It must not contact anything.
- `setup.interrupted()` gives the reason if an earlier set-up has ended. Its connections then show it.
- `setup.inspect()` returns a `SetupView`: a badge, a message, steps, a form, actions, and `advice` shown before connecting. Put any cost into
  `advice.warning`, which the user has to agree to. It must not contact anything unless `enabled()`.
- `SetupView.connections` lists everything that exists at the provider. What this ledger does not use is offered for use or removal, because it
  may cost money.
- `run` of an action is called directly from the click, so open a window before the first `await`. With `confirm`, it is called after the user
  has agreed.

All text is shown as plain text. [`plaid/setup.ts`](../src/integrations/providers/plaid/setup.ts) is a full example.

## Keys and network access

- **Never put a provider's secret keys in the app**: not in its code, a `Connection`, the ledger, `localStorage` or `original`. Browser
  extensions can read what is there, and the ledger goes into backups.
- If the provider needs a secret key, it needs a local service like `server/`, which keeps it in the credential store of the operating system.
  That service speaks only Plaid. Add a separate one, or give it its own routes. Reuse `auth.ts` and `vault.ts`, and read
  [security-model.md](security-model.md#the-local-service) first.
- A form in `setup` is for things like a pairing code. Do not ask for a secret key there.
- **Content Security Policy.** The built app may contact only its own address and `http://127.0.0.1:*`. For a provider that is called from the
  browser, add its exact `https://` address to `connect-src` in [`vite.config.ts`](../vite.config.ts). It must also allow the app's origin (CORS).
  `npm run dev` has no policy, so test the build.
- Do not load scripts from the provider into the app. Open its page in a separate window, as the Plaid provider does.
- Make no request before the user has turned the provider on.

## Registering

```ts
// src/main.tsx
registerProvider('example', async () => (await import('./integrations/providers/example')).createExampleProvider())
```

The loader keeps the code out of the first download until it is used. Plaid is registered in the same way by `registerPlaid`, which
[`src/app/sync.ts`](../src/app/sync.ts) calls. The id is stored in `connections.providerId`, so never change it later.

Nothing else is needed. The card, connecting, choosing accounts, schedules, signing in again and disconnecting use your provider through the
registry, by the `providerId` of each connection. Connection ids must be unique across providers: one that another provider uses is refused.

Tests can skip the screens, as the example does: save the connection and link its accounts with `connectAccounts` from
`@/integrations/pipeline`, then call `(await loadSync()).engine.sync(id)`.

## Testing

- Use invented names, numbers and answers only. Never put a real statement, key or token in the repository.
- Cover signs, a pending entry that posts, a removal, a bad row, a failure that keeps the checkpoint, and the same data twice.
- [`pipeline/fixtures.ts`](../src/integrations/pipeline/fixtures.ts) has helpers over the real store. `checked()` confirms that the saved
  ledger is valid and could be restored from a backup.
- Run `npm test` and `npm run typecheck`.
