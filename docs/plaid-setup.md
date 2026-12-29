# Connect your bank through Plaid

A complete walk-through for people who have never used a developer account. It takes you from "what is Plaid?" to your first automatic
update, and shows how to stop again without leftover costs.

**Read this first**

- **Ledgerly has not been tested with the real Plaid.** It was tested against an imitation of Plaid with made-up data. Do the practice run
  in step 5, and compare balances with your bank after the first real update.
- Plaid's pages were checked on **28 December 2026**. Plaid changes its website and prices, so trust Plaid if it says something else.
- Most of Plaid's website for account holders (the "Dashboard") is visible only after signing in, and was not seen while writing this. Names
  marked **(not confirmed)** may look different on your screen.

> **Keep your keys private.** Never put a Plaid key, a pairing code, a bank password or a real statement into the Ledgerly folder, a GitHub
> issue, an email or a chat, even if someone offers help. A screenshot of the page with your keys counts too.

## 1. Decide whether you need it

**What Plaid is.** Plaid is a company in the United States that connects apps to banks. You sign in to your bank through a Plaid window, and
Plaid passes your accounts and transactions on. Ledgerly has no Plaid account of its own, so you use yours.

**You do not need it.** Ledgerly is complete without Plaid. Downloading a file from your bank once or twice a month gives you the same
entries, free, with no account and no third party. See [Import files from your bank](manual-import-guide.md).

| Plaid suits you if | Files suit you better if |
| --- | --- |
| You have several accounts and want them updated often | You have one or two accounts, or want no third party |
| Your banks are in the United States or Canada | Your bank is elsewhere: the set-up page offers only these two countries |
| You are willing to follow about a dozen steps and keep a small program running | You want nothing to maintain |

**What Plaid sees.** For each bank you connect, Plaid receives the sign-in or permission you give, and your account details, balances,
transactions and, if you choose them, investments. Plaid keeps data under [its own privacy policy](https://plaid.com/legal/). What you type
into Ledgerly or import from files is not sent to Plaid. The makers of Ledgerly receive nothing.

**What it can cost**

| | Price | Good to know |
| --- | --- | --- |
| **Sandbox** | Free | Practice only, with invented banks and data |
| **Trial** | Free | Real banks, but only **10 connections in total**. Removing one does not give it back |
| **Pay-as-you-go** | A monthly fee for each connection | No minimum. Plaid shows the prices in the Dashboard before you submit the application, not on its public pages |

A "connection" is one sign-in at one bank, however many accounts it has. Bank transactions and investments are separate subscriptions. Plaid
counts investment holdings and investment transactions separately too, and Ledgerly uses both.

Sources: [plans and billing](https://plaid.com/docs/account/billing/), [prices](https://plaid.com/pricing/).

## 2. Create your Plaid account

1. Open <https://dashboard.plaid.com/signup>.
2. Fill in the form. The exact questions could not be checked. Expect your name, an email address and a password, and possibly a company or
   team name. If you have no company, use your own name, and answer truthfully that this is a personal project.
3. Open the email from Plaid with the subject "Confirm your email" and choose the link in it. Look in the spam folder if it does not arrive.
4. Turn on two-factor sign-in on the [Personal Security page](https://dashboard.plaid.com/personal/security). Plaid then shows a recovery
   code **once**. Write it down and keep it somewhere safe.

This is a developer account. It is not the same as a [Plaid Portal](https://my.plaid.com/) account, where people see which apps use their
bank data. You will use the Portal only if something goes wrong.

## 3. Find your keys

Open <https://dashboard.plaid.com/developers/keys>. You need:

| Name | What it is |
| --- | --- |
| **client_id** (not confirmed) | Identifies your account. The same for practice and real use |
| **Sandbox secret** (not confirmed) | A password for practice |
| **Production secret** (not confirmed) | A password for real banks. You can use it only after step 6 |

The two secrets are different and are not interchangeable. Leave the page open, or come back to it when you need a key. There is no need to
save the keys in a file.

## 4. Start the local service and enter your practice keys

Ledgerly does not talk to Plaid itself. A small program on your computer, the **local service**, does that and keeps your keys. You type its
commands into a **terminal**, a window for text commands:

- **Windows:** open the Start menu, type `cmd` and open **Command Prompt**. (In PowerShell, `npm` may be refused.)
- **macOS:** open **Terminal** from Applications > Utilities.
- **Linux:** open your terminal app.

Type one line at a time and press Enter after each. Wait until the previous command has finished.

**What you need**

- **Node.js**, version 22 (22.18 or newer) or 24. Check with `node --version`. If it is missing or older, install version 24 from
  <https://nodejs.org/en/download>, then open a new terminal.
- **A safe place for keys.** Windows (Credential Manager) and macOS (Keychain) have one. Neither has been tested with Ledgerly yet. Linux needs
  GNOME Keyring or KWallet, unlocked. Without one the service refuses to save keys.
- **A normal browser window.** Private windows can refuse to store the pairing.

**Start Ledgerly, if it is not running**

1. If you do not have Ledgerly's folder yet, open <https://github.com/agorevski/Ledgerly>, choose **Code**, then **Download ZIP**, and unpack it.
2. In the terminal, go to the folder: type `cd` and a space, drag the folder onto the terminal window and press Enter.
3. Run these. The first two are needed only once, and again after each update of Ledgerly:

   ```
   npm ci
   npm run build
   npm run preview
   ```

4. Leave this window open and open <http://localhost:4173> in your browser. Always use exactly this address: any other address has its own,
   empty ledger.

**Start the service**

1. Open a **second** terminal window and go to the same folder.
2. Run these. `npm ci` is needed only once, and again after each update:

   ```
   cd server
   npm ci
   npm start
   ```

3. The window shows a line like `Pairing code: ABCD-EFGH-JKMN-PQRS-TVWX-YZ12`. Leave it open too. Closing it stops the service.

**Pair Ledgerly with the service**

Pairing makes sure that only your browser can use the service, and that Ledgerly talks to the real one.

> **Practise in a second browser.** Test entries go into the ledger of the browser you pair. Use another browser, or another browser profile,
> choose **Explore with sample data** there, and keep your real ledger for step 7.

1. In Ledgerly, open **Settings > Integrations**. Find **Automatic updates through Plaid** and open **Set it up**.
2. Copy all 24 characters of the code into **Pairing code** and choose **Pair**. The code works once, for 10 minutes.
3. If the browser asks whether Ledgerly may reach this computer or your local network, allow it.

**Enter the practice keys**

1. Choose **Enter Plaid keys**. A window called **Plaid setup** opens. Its address must start with `http://127.0.0.1:47321`. If nothing opens,
   allow pop-ups for Ledgerly.
2. Under **Environment**, keep **Sandbox (test data, free)**.
3. Copy your **client_id** from Plaid's Keys page into **Client ID**, and the **Sandbox** secret into **Secret for this environment**.
4. Under **Where your institutions are**, choose your country. Leave **Redirect address (optional)** empty.
5. Choose **Check and save**. Wait for "Saved. You can close this window and return to Ledgerly."

Ledgerly now shows **Sandbox, test data**. This window is the only place for your keys. Never type them anywhere in Ledgerly itself.

## 5. Practise with a made-up bank

This is free and does not use up a connection.

1. Choose **Connect an institution**, then **Continue**. A window from the service opens.
2. Choose **Bank, card and loan accounts**, then **Continue to Plaid**.
3. Plaid's own window follows. Its screens could not be checked and may change. If it asks for a phone number, look for a way to continue
   without one.
4. Search for **First Platypus Bank** and select it.
5. Sign in with Plaid's published test login:

   | User name | Password | If a code is asked for |
   | --- | --- | --- |
   | `user_good` | `pass_good` | `1234`, or `123456` if you gave a phone number |

6. Choose some accounts and finish. The window says "Connected to First Platypus Bank. You can close this window."
7. Back in Ledgerly, **Accounts at First Platypus Bank** opens. Leave **Create a new account** for each one and choose **Save and synchronise**.
8. Wait. A message says that the bank is up to date and how many entries are new. If it says that the data is still being prepared, Ledgerly
   tries again by itself.
9. Look at the new entries under **Transactions** and the balances under **Accounts**.
10. Practise stopping too: open the **...** menu next to the bank, choose **Disconnect…**, then **Take its entries out**, then **Disconnect**.

A Sandbox connection that you keep asks you to sign in again after 30 days. That is part of Plaid's test.

Sources: Plaid's [test logins](https://plaid.com/docs/sandbox/test-credentials/), [test banks](https://plaid.com/docs/sandbox/institutions/) and
[Sandbox](https://plaid.com/docs/sandbox/).

## 6. Apply for real banks

Practise first. The free Trial is the right choice for almost everyone.

### The free Trial

You can have it if you are in the United States or Canada and your Plaid team was created on or after 15 April 2026.

1. Open <https://dashboard.plaid.com/trial-plan>, or use the button on the Dashboard's first page.
2. Fill in the application. Plaid verifies your identity and asks you to accept its services agreement and to confirm that you keep your
   account and data secure. Read these before you agree. If it asks what you are building, a truthful answer is: "Personal finance app on my
   own computer, for my own accounts only."
3. **Wait.** Plaid says that most applications are approved automatically, usually in under a minute. If yours is checked by a person, expect
   an email within 2 to 3 business days.
4. Go back to the [Keys page](https://dashboard.plaid.com/developers/keys). The Production secret can now be used.

You do **not** need to request products, because the Trial includes Transactions and Investments. You also do not need to complete the company
profile, the security questionnaire or a registration with each bank until you move to a paid plan.

Plaid's own help pages disagree on whether the Trial opens every bank or almost every bank. If your bank is missing or refuses, look at the
[OAuth institutions page](https://dashboard.plaid.com/activity/status/oauth-institutions). "OAuth" means that you sign in on the bank's own
website. Fidelity is the most likely to need extra access.

### A paid plan

You need one after 10 connections, or if you cannot have the Trial.

> **Before you apply:** Plaid says you cannot return to the Trial afterwards. Connections made during the Trial stay, and **start to cost money
> every month**. Disconnect the ones you do not want first.

1. Open <https://dashboard.plaid.com/overview/request-products>.
2. Choose **Transactions**, and **Investments** if you want investment or retirement accounts. After the change you keep only the products
   chosen here. Leave out everything else.
3. Choose **Pay-as-you-go**, and read the prices shown.
4. Enter the details Plaid asks for. It calls this verifying your business, and it includes the use of the app and your security practices.
   Then enter your payment details and submit.
5. **Wait** for the approval, which can take a few business days.
6. Complete the company profile, application profile and security questionnaire in the
   [compliance center](https://dashboard.plaid.com/settings/company/compliance). Chase and some other banks stay closed until this is done.
7. **Wait** for the banks. Most open within hours. Charles Schwab can take up to 5 business days. For Fidelity, choose **Request access** on the
   [OAuth institutions page](https://dashboard.plaid.com/activity/status/oauth-institutions).

Sources: [Trial and paid plans](https://plaid.com/docs/account/billing/), [banks with their own sign-in](https://plaid.com/docs/link/oauth/),
[investment institutions](https://plaid.com/docs/investments/), and Plaid's help articles on
[the Trial](https://support.plaid.com/hc/en-us/articles/39994173227159-What-is-the-Plaid-Trial-plan) and
[upgrading](https://support.plaid.com/hc/en-us/articles/39917307426967-How-do-I-upgrade-from-the-Trial-plan-to-a-paid-Production-plan).

## 7. Connect your first real bank

Use the browser with your real ledger from here on.

**Get ready**

1. Download a backup: **Settings > Data and backup > Download backup**.
2. Pair this browser if you practised in another one. The first code is used up, so stop the service with Ctrl+C in its window and run
   `npm start` again. Then enter the new code as in step 4.
3. Choose **Change Plaid keys**. In the window, set **Environment** to **Production (real accounts)**, enter your client ID and the
   **Production** secret, and choose **Check and save**. Ledgerly now shows **Ready** instead of **Sandbox, test data**.

**Connect**

1. Choose **Connect an institution**. Read the warning, tick **I understand and want to connect** and choose **Continue**.
2. Choose what to connect. Take only what you need, because bank data and investments are billed separately on a paid plan:
   - **Bank, card and loan accounts**
   - **Investment and retirement accounts, such as a brokerage, IRA or 401(k)**
   - **Both, at one institution that has bank accounts**
3. Tick **I understand and want to continue** and choose **Continue to Plaid**.
4. Find your bank and sign in. Many banks open their own website in another window for this. Check the address before you type a password.
5. Allow the accounts you want in Ledgerly, and let the bank share balances and transactions. Chase also asks how long the permission lasts.
6. Wait for "Connected to …" and return to Ledgerly.

> If the bank was connected but Ledgerly shows an error, do **not** connect again, because that can use another connection. Look for the bank
> under **Connections this browser does not use** and choose **Use here**.

**Choose where each account goes**

- If the account is already in Ledgerly, choose it under **Link to**. This avoids a second copy.
- If not, choose **Create a new account**.
- For accounts you do not want, choose **Do not use this account**.

Then choose **Save and synchronise**.

**First update and check**

1. The first update brings recent entries. Older ones, up to about 24 months, follow in the next minutes or hours. Investment history usually
   arrives within minutes too, but it can be late, so Ledgerly reads all of it again during the first week. Keep Ledgerly and the service open
   for a while.
   Shares you held before the oldest entry count from before it, and that day moves back as history arrives. Plaid sends no old prices, so
   earlier values are estimates and shown as a dotted line. Gain and return are **Not known** for periods that begin before the first price.
2. If the bank's card shows **Entries to review**, open it and decide about those rows. They do not count until then.
3. Compare each balance under **Accounts** with your bank's website. Pending payments can explain a small difference.
4. If a note says that an account "was left as it was" or its history "was not corrected in full", today's figures were not touched, but share
   counts or dates may be wrong. Open the holding and compare its shares with your broker's website.
5. If a balance is wrong, open the account and choose **Reconcile**. See [Check your balance](manual-import-guide.md#check-your-balance).

Connect the next bank only when the first one is right.

## 8. Everyday use

- **Each time:** start both windows from step 4 (`npm run preview` in Ledgerly's folder, `npm start` in `server`). You do not have to pair again.
- **Automatic updates** run once a day, but only while Ledgerly is open and the service is running. Change this under **Update automatically**:
  **Once a day**, **Twice a day** or **Only when I ask**. While older entries are still expected, and in the first week of an investment
  connection, Ledgerly also looks again by itself: a few times in the first hours, then every 6 hours. With **Only when I ask** it stops after
  the first few.
- **Update now:** choose **Synchronise now**. This fetches what Plaid already has. Plaid itself checks banks about one to four times a day.
- **Ask the bank for newer data…** in the **...** menu makes Plaid check at once. It costs money each time on a paid plan, where it is also an
  extra product to request.
- **Sign in again** appears when the bank wants a new permission. Choose it and sign in. It uses no new connection, and nothing is lost. Many
  banks ask once a year. Chase asks after the time you chose.

Never connect the same bank login a second time to repair it. At some banks, such as Chase, PNC and Charles Schwab, that can break the first
connection.

## 9. Disconnect and stop all costs

Do this for each bank you no longer want. The service must be running.

1. Open **Settings > Integrations**, open the **...** menu of the bank and choose **Disconnect…**.
2. Choose **Keep everything it brought in** or **Take its entries out**. Taking them out cannot be undone, so choose **Back up first** if you are
   not sure.
3. Choose **Disconnect** and wait for "… is disconnected."
4. Look at **Connections this browser does not use**, if it is shown, and disconnect what you do not need there.

These do **not** end a connection or its costs: closing Ledgerly, stopping the service, **Unpair**, erasing your data, restoring a backup or
deleting the folder. The means to end it is stored only on this computer, so disconnect **before** you reset it or give it away.

If you see **Stop using it here only**, disconnecting at Plaid failed. Start the service and try again. If you choose that button, the connection
goes on at Plaid. **Finish disconnecting** under **Disconnected** ends it later.

### Make sure nothing keeps billing

- Plaid bills by calendar month, in UTC, with no refund for part of a month. Disconnect a day or two before the month ends.
- Check the [Usage page](https://dashboard.plaid.com/activity/usage) and your next invoice.
- If you can no longer disconnect in Ledgerly, for example because the computer is lost, sign in to the [Plaid Portal](https://my.plaid.com/)
  and remove the connection there. Plaid says this also ends the subscription. Removing access on your bank's website may not.
- To leave Plaid completely, disconnect every bank first. Then open [Teams](https://dashboard.plaid.com/personal/teams), choose **...** next to
  your team, then **Delete Team**. This is permanent. An unpaid balance can block it, and on a Growth plan it takes effect only when the
  contract ends.

Source: [subscription fees](https://plaid.com/docs/account/billing/), [deleting a team](https://plaid.com/docs/account/teams/).

## 10. Replace or remove your keys

**Replace a secret**, for example because someone saw it:

1. On Plaid's [Keys page](https://dashboard.plaid.com/developers/keys), choose **Rotate** for that secret and copy the new one.
2. In Ledgerly, choose **Change Plaid keys** under **Settings > Integrations**. Choose the right **Environment**, enter the client ID and the new
   secret, and choose **Check and save**. Your connections stay.
3. Choose **Synchronise now** to test it.
4. Back on Plaid's page, choose **Delete** for the old secret. It keeps working until you do.

**Remove keys from this computer:**

1. Disconnect every bank that uses them (step 9). Without the keys they can no longer be ended from here.
2. Choose **Change Plaid keys**, choose the **Environment** and then **Delete saved keys**. Repeat for the other environment.
3. Choose **Unpair** in Ledgerly, then stop the service with Ctrl+C.

Source: [replacing keys](https://plaid.com/docs/account/security/).

## 11. If something goes wrong

Start with two checks: is the service's window still open, and is your address exactly `http://localhost:4173`?

**Starting**

| What you see | What to do |
| --- | --- |
| "running scripts is disabled on this system" (Windows) | Use Command Prompt instead of PowerShell |
| `npm` or `node` is not found | Install Node.js and open a new terminal |
| "Port 4173 is already in use" | Ledgerly is probably running in another window already. Open the address and see |
| "Port 47321 is in use. Is the service already running?" | Look for another service window and use that one, or close it. If another program needs the port, start the service with `npm start -- --port 47322`, choose **The service uses another port** when you pair, and enter `http://127.0.0.1:47322` |
| "Ledgerly could not use …" and the name of a key store | Unlock or install that store, then start the service again |

**Pairing**

| What you see | What to do |
| --- | --- |
| "Ledgerly could not reach the service. …" | Start the service. Allow access to this computer if the browser asks. If you open Ledgerly at another address, start the service with the command that Ledgerly shows |
| "The code has 24 letters and digits. …" | Copy the whole code |
| "That code is not right, or it has expired. …" | Use the newest code in the service's window |
| "Too many wrong codes. …" | Wait a minute, then use the new code |
| "The browser refused to store the pairing. …" | Use a normal window, not a private one |
| "The local service is from another version of Ledgerly. …" | Update Ledgerly, run `npm ci` in `server` again and restart the service |
| **Pair again** | Enter a new code. Your connections and entries are kept |
| **Not trusted**, or "Another program may be using the address of the local service: …" | Do not enter keys. Close the other program or restart the computer, then start the service |

**Keys and connecting**

| What you see | What to do |
| --- | --- |
| "Plaid did not accept these keys for this request. …" | Check that the secret belongs to the chosen environment and nothing is missing. For Production, check that the Trial or the product was approved |
| "The browser blocked the window. …" | Allow pop-ups for Ledgerly and try again |
| "This page has expired" | Close the window and open it again from Ledgerly |
| "Plaid Link could not be loaded from cdn.plaid.com. …" | Check the internet connection and switch off content blockers for this page |
| "You already have a connection to this institution. …" | Choose Cancel, unless you have a second login there |
| "Plaid could not complete the connection. …" | Try later. If it stays, the bank may need approval (step 6) or have a problem at Plaid |
| "The window was closed before it finished. Nothing was connected." | Try again and leave the window open until it says that it is finished |
| "This institution or account does not offer this data through Plaid. …" | Try the other kind of account, or use a file |

**Updating**

| What you see | What to do |
| --- | --- |
| **Not running**, or "The local service is not running on this computer. …" | Start the service, then choose **Check again** |
| "The institution wants you to sign in again. …" | Choose **Sign in again** |
| "The institution is still preparing your data. …" | Wait. Ledgerly tries again |
| "The institution, or the service that connects to it, could not be reached. …" | Check the internet connection, or try later |
| "The institution, or the service that connects to it, asked for a pause …" | Wait. Do not press the button repeatedly |
| "This connection no longer exists at Plaid. …" | Disconnect it in Ledgerly. Connecting again uses a new connection |
| "This service does not know that connection. …" | It was made on another computer or by another user of this one. Update and disconnect it there |

If you ask for help, copy only the message. Leave out codes, keys, account numbers and screenshots of your accounts.

## 12. When to use a file instead

Import a file when:

- your bank is not offered by Plaid, or the connection keeps failing
- you need entries older than about 24 months, which is the most Plaid delivers at first
- the cost of shares or vested amounts are missing, as they often are through Plaid
- you do not want to use up one of your 10 Trial connections

Both ways work together in one account. Rows that are already there are recognised, and doubtful ones wait for your decision. See
[Import files from your bank](manual-import-guide.md).
