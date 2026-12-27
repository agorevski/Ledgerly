# Security model

For developers and careful users. What Ledgerly protects, how, and what it does not. For setting Plaid up, see
[plaid-setup.md](plaid-setup.md).

## Never share real data

Never put a real statement, export, backup, key, token or pairing code in the repository, an issue or a chat. Tests use invented data only.

## In short

| Where data is | Protected by | Not protected against |
| --- | --- | --- |
| Ledger, in the browser profile | The browser's separation of websites, and your operating system account | Anyone who can use the profile or read the disk. **The app does not encrypt it** |
| Backups and CSV exports | Nothing | Anyone who gets the file. A backup contains every entry and the original rows |
| Plaid keys and access tokens | The credential store of the operating system | Programs that run as the same user |
| Data at Plaid, for connected banks | Plaid | Outside Ledgerly's control. See [Plaid's policies](https://plaid.com/legal/) |

Use disk encryption (BitLocker, FileVault or LUKS), lock the screen, and keep backups somewhere private.

## What leaves the computer

- Ledgerly has no online account, no server on the internet and no tracking. Without a Plaid connection the app requests nothing except its own files from
  the address it is served from.
- Imported files are read in the browser and never uploaded. The PDF and text recognition tools come from the app's own address.
- With Plaid, the bank's data goes to Plaid and from there to the local service. Entries from files or by hand are not sent.

## Imported files

Files are treated as hostile.

- Text from a file is shown as text. The app has no code that inserts HTML.
- Workbook formulas are never evaluated. Only saved results are read.
- PDFs are read without the scripting engine of pdf.js, which is not shipped, and without interactive (XFA) forms.
- A PDF password is held in memory while that file is being imported and never saved.
- CSV exports put an apostrophe before text that a spreadsheet would run as a formula.
- A backup is checked field by field before anything is replaced.

- Size, rows, separate values, pages and time are limited, so that a harmful or broken file cannot use up the memory or freeze the app. A workbook
  is unpacked and counted before the workbook library sees it. The numbers are under [Limits](import-file-formats.md#limits).
- Files are read in workers, which are stopped when the time is up. A file over a limit is refused, and nothing from it is saved.

## The local service

Used only with Plaid. It holds the Plaid keys and access tokens, so the app never has them.

| Threat | Protection |
| --- | --- |
| Other computers | It listens on `127.0.0.1` only. There is no option to change that |
| Other websites | Exact lists of allowed `Origin` and `Host`. No cookies. After pairing, the app's requests are signed |
| A program that takes the service's port | The service proves its identity before each request. The pairing code and key are never sent. An answer without a valid signature is not used |
| Replayed or changed requests | Each challenge works once, for 30 seconds, and the signature covers method, path and body |
| Leaks | Plaid keys and access tokens are never in an answer. Logs hold method, area, status and time |
| A reply that opens another site | The service returns a one-time ticket. The app builds the address from fixed paths |
| Mixed-up bank sign-ins | A return works once, only in the window that started it |

Plaid keys are typed on the service's own page, which carries a one-page secret and checks that the service is still the same before it sends
anything. The window for connecting works the same way. It also loads Plaid's script from `cdn.plaid.com`, as Plaid requires.

If no credential store works, nothing is saved elsewhere and Plaid stays off. Pairing and signatures are described in
[server/README.md](../server/README.md#how-the-app-and-the-service-recognise-each-other).

## Content Security Policy

`npm run build` writes a policy into the page. Scripts and styles come only from the app's own address or are listed by hash, `eval` is off, and
connections go only to that address and `http://127.0.0.1:*`.

- `npm run dev` has no policy. Use the build for real data.
- **It does not cover framing.** A policy inside a page cannot forbid other sites to embed it. If you host Ledgerly, send
  `Content-Security-Policy: frame-ancestors 'none'` as a header.
- **It does not cover what worker scripts do.** They follow only headers sent with their own files, and the preview server sends none.
- It allows every port on `127.0.0.1`, because the service's port can be changed.

The service's own pages get their policy as a header and cannot be framed.

## Remaining risks

- **Administrators, and malware running as you, can read everything**: the ledger, the credential store, the keys and the traffic between app and
  service, which is not encrypted. They can also change Ledgerly. Nothing here protects against them. A browser extension that may read the page
  can read the ledger.
- **Another user of this computer can hold the service's port** while the service is stopped. That program learns the pairing id, the address of
  Ledgerly and when it asks. It cannot reuse what it saw. If the service stops right after proving itself, that program could read the one request
  that follows. Usually that is a path and a sync position. On the set-up page it would be the Plaid keys being saved.
- **Whoever holds Ledgerly's own port (4173 or 5173) while its server is stopped becomes Ledgerly to your browser.** That program could read the
  ledger and use the pairing. On a shared computer, open Ledgerly from an HTTPS address that you control, and start the service with `--origin`
  and that address.
- **In Sandbox, a program on `[::1]` can intercept the return from a bank's sign-in**, if you entered the `localhost` redirect address. It gets
  Plaid's state id, which is useless without the window that started the sign-in, but it could show a false page. Sandbox has only test data, and
  Production needs HTTPS.
- **Installed packages are trusted.** `npm ci` installs the versions in the lock file, but a harmful one would run with your rights.

## Not tested

- The real Plaid, in Sandbox or Production. The service was tested against a mock server.
- macOS Keychain and Windows Credential Manager. The code for them exists and has not been run.
- Real files from any institution.
