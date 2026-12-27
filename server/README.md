# Ledgerly local service (optional)

Connects Ledgerly to [Plaid](https://plaid.com/docs/) with your own Plaid keys. The app builds and runs without it.

## Start

Needs Node 22.18 or later and an operating system credential store: macOS Keychain, Windows Credential Manager, or a
Secret Service keyring on Linux (GNOME Keyring, KWallet). Without one the service refuses to save keys.

```
cd server
npm install
npm start
```

1. Enter the pairing code from the terminal in Ledgerly. Codes last 10 minutes and work once.
2. Open the set-up page from Ledgerly and enter your Plaid client ID and secret there, never in the app.
3. Connect an institution from Ledgerly.

Options: `npm start -- --port 47321 --origin http://localhost:5173`. Repeat `--origin` for every address Ledgerly is opened
from. The defaults cover ports 5173 and 4173 on this computer. If Ledgerly is served from a public address, Chrome may
block or ask about access to the local network.

## Before you use Production

- Plaid offers Sandbox (test data) and Production. Its Development environment has ended.
- The free Trial allows 10 Production connections in total, and removing one does not give it back.
- On paid plans, transactions and investments are billed monthly until you disconnect in Ledgerly.
- Some institutions need approval in your Plaid Dashboard first.
- Leave the redirect address empty on a desktop: bank sign-in opens a pop-up. Production redirects must be HTTPS, so they
  need a page you host that forwards to `http://127.0.0.1:47321/oauth/return` with its query unchanged.

## Security

| Risk | Control |
| --- | --- |
| Stolen files | Keys and access tokens are only in the credential store. Linux is pinned to Secret Service, not the in-memory kernel keyring. |
| Other websites | Loopback only, exact `Host` and `Origin` lists, and a pairing token tied to one origin and stored as a hash. |
| Request forgery | No cookies. Local pages carry a one-page secret and must be same-origin JSON requests. |
| OAuth mix-ups | The return works once, only in the window that started it. |
| Leaks | Responses never contain keys or access tokens. Logs hold only method, area, status and timing. |

Other programs running as you can usually read your credential store. This service cannot protect against them.

## Data limits

- Up to 24 months of history. Plaid checks institutions about one to four times a day and may be late.
- Ledgerly polls, because a local app cannot receive webhooks. Investment history is requested in full for the first week,
  since Plaid can deliver it late without saying so.
- Cost basis and vesting are often missing and are then shown as unknown.

## Tests

`npm test` uses a mock Plaid server over HTTP. Live Sandbox tests run only when both variables are set, and otherwise say
they were not run:

```
PLAID_SANDBOX_CLIENT_ID=... PLAID_SANDBOX_SECRET=... npm test
```
