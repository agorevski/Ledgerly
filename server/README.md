# Ledgerly local service (optional)

Connects Ledgerly to [Plaid](https://plaid.com/docs/) with your own Plaid keys. The app builds and runs without it.

## Start

Needs Node 22.18 or later and an operating system credential store: macOS Keychain, Windows Credential Manager, or a
Secret Service keyring on Linux (GNOME Keyring, KWallet). Without one the service refuses to save keys.

```
cd server
npm ci
npm start
```

1. Enter the 24-character pairing code from the terminal in Ledgerly. Codes last 10 minutes and work once.
   Pairings made before the service had to prove its identity have ended, so pair again after updating.
2. Open the set-up page from Ledgerly and enter your Plaid client ID and secret there, never in the app.
3. Connect an institution from Ledgerly.

Options: `npm start -- --port 47321 --origin http://localhost:5173`. Repeat `--origin` for every address Ledgerly is opened
from. The defaults cover ports 5173 and 4173 on this computer, and any `--origin` replaces them all. For another port, choose
**The service uses another port** in Ledgerly when you pair. If Ledgerly is served from a public address, Chrome may
block or ask about access to the local network. In Ledgerly the service's address is always `http://127.0.0.1:` and the
port, never `localhost`, which can also mean `[::1]`, where the service does not listen and another program may.

## Before you use Production

- Plaid offers Sandbox (test data) and Production. Its Development environment has ended.
- The free Trial allows 10 Production connections in total, and removing one does not give it back.
- On paid plans, transactions and investments are billed monthly until you disconnect in Ledgerly.
- Some institutions need approval in your Plaid Dashboard first.
- Leave the redirect address empty on a desktop: bank sign-in opens a pop-up. Production redirects must be HTTPS, so they
  need a page you host that forwards to `http://127.0.0.1:47321/oauth/return` with its query unchanged.
- Any redirect address must also be under [Allowed redirect URIs](https://dashboard.plaid.com/developers/api) in your Plaid
  Dashboard.
- In Sandbox the redirect address can be `http://localhost:47321/oauth/return`, the only plain HTTP name Plaid allows. The
  service answers it only by forwarding to `127.0.0.1`.

## Security

| Risk | Control |
| --- | --- |
| Stolen files | The service keeps Plaid keys, access tokens and its pairing keys only in the credential store. The browser's copy of its pairing key is in the browser profile. Linux is pinned to Secret Service, not the in-memory kernel keyring. |
| Other websites | Loopback only, exact `Host` and `Origin` lists, and a pairing key tied to one origin and one address. |
| A program that takes the port | The service proves its identity before the app or a page sends anything sensitive. See below. |
| Request forgery | No cookies. Local pages carry a one-page secret and must be same-origin JSON requests. |
| A window sent elsewhere | The service returns only a one-time ticket. The app builds the address from fixed paths. |
| OAuth mix-ups | The return works once, only in the window that started it. |
| Leaks | Responses never contain keys or access tokens. Logs hold only method, area, status, error code and timing. The pairing code is shown in the terminal. |

### How the app and the service recognise each other

Any program can hold a loopback port while the service is stopped, so neither side trusts the address. The code is in
[`src/auth.ts`](src/auth.ts) and [`client.ts`](../src/integrations/providers/plaid/client.ts).

1. **Pairing.** Both sides exchange P-256 keys and prove with HMAC-SHA-256 that they know the code. The code itself is never
   sent. It has 120 random bits, so it cannot be guessed from what a false service sees. HKDF then gives both the same
   key, which is never sent either. The browser keeps it in IndexedDB as a key that cannot be exported. After 5 wrong
   codes the service makes a new one and waits a minute. It keeps the 8 newest pairings.
2. **Each request.** The app sends its pairing id and a random value. The service signs them together with a challenge of
   its own. Only then does the app send the request, signed over the challenge, time, method, path and body. A challenge
   works once, for 30 seconds. The answer is signed as well.
3. **The service's pages** check in the same way that the service which opened them is still there before they send keys.

### What remains possible

- **A program on the port while the service is stopped** learns the pairing id, the app's address and when it asks. It can
  say that the service is unknown or not running, but it cannot read data or reuse what it saw. If the service stops in the
  instant between its proof and the next request, that one request can be read: a path and sync position, a one-time
  ticket that has become useless, or, on the set-up page, the Plaid keys being saved.
- **Traffic is not encrypted.** An administrator can read it, along with everything else on this computer.
- **Another user of this computer** cannot read the credential store or your browser, but can keep the port busy. The
  address of Ledgerly itself is just as unprotected: a program that takes port 4173 or 5173 while Ledgerly's own server is
  stopped is Ledgerly to your browser, and could read the ledger and use the pairing. On a shared computer, open Ledgerly
  from an HTTPS address you control.
- **In Sandbox**, a program on `[::1]` can receive the bank's return in place of the service. It gets Plaid's state id,
  which is useless without the window that started the sign-in, and it could show a false page. Production uses HTTPS.
- **Programs running as you** can usually read your credential store and browser profile, or change Ledgerly. This service
  cannot protect against them.

## Data limits

- Up to 50 connections, and 250,000 records of each kind in one synchronisation.
- Up to 24 months of history. Plaid checks institutions about one to four times a day and may be late.
- Ledgerly polls, because a local app cannot receive webhooks. Investment history is requested in full for the first week,
  since Plaid can deliver it late without saying so. While more is expected, Ledgerly asks again after 1, 2, 5, 15 and 60
  minutes, then every 6 hours, or not after that when updates are set to **Only when I ask**.
- Cost basis and vesting are often missing and are then shown as unknown.

## Tests

`npm test` uses a mock Plaid server over HTTP. Live Sandbox tests run only when both variables are set, and otherwise say
they were not run:

```
PLAID_SANDBOX_CLIENT_ID=... PLAID_SANDBOX_SECRET=... npm test
```
