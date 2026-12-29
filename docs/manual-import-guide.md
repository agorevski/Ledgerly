# Import files from your bank

This guide shows how to bring bank, card, investment and retirement files into Ledgerly. You need no account, no keys and no internet
connection. Files are read on your own computer and are never uploaded.

**Good to know first**

- Ledgerly has been tested with made-up files only. Compare the first import from each bank with the original before you rely on it.
- Nothing is saved until the last step, and an import can be undone.
- Make a backup first: **Settings > Data and backup > Download backup**.

> **Keep your files private.** Never put a real statement, export or backup into the Ledgerly project folder, a GitHub issue or a chat. If
> you report a problem, describe it or make up a similar file with invented names, numbers and amounts.

## Choose what to download

Look for "Download", "Export" or "Statements" on your bank's website. If you can choose, take the first one on this list that is offered:

1. **OFX or QFX**, also called "Quicken" or "Web Connect". It has the clearest data.
2. **CSV or Excel**. Good for almost everything. You may have to confirm what the columns mean.
3. **QIF**. Older and less exact.
4. **PDF statement**. Works for many statements, but you check each row against the page.

Download each account separately if you can. Overlapping dates are fine, because rows you already have are recognised.

More detail is in [import-file-formats.md](import-file-formats.md).

## Import step by step

Steps with nothing to decide are skipped.

1. Open **Transactions** and choose **Import**. On a phone it is under **More actions**.
2. Under **Where are the files from?** choose your bank, or leave **Detect it for me**.
3. Choose **Choose files, or drop them here**. You can add up to 25 files. They are checked one after another:
   choose **Check the first file**, and **Next file** after each report.
4. **Check the columns** (CSV and Excel). Ledgerly suggests what each column means. Look at three things:
   - Are the dates in the right order, day or month first?
   - Is money out negative? Some card files show purchases as positive. Ledgerly recognises this from payments, refunds and
     balances. When the file does not settle it, it shows a few rows read both ways and asks which is right, here or after
     you choose the account.
   - Is every column you need in use?

   If a file holds several tables or sheets, choose one under **Table in the file** or **Sheet**. Import the file again for the others.
   Under **What do these actions mean?** you can explain words that Ledgerly does not know. Rows you leave open wait for your decision.

   Leave **Remember this layout** on to skip this step next time. Then choose **Columns are right**.
5. **Preview.** Compare a few rows and the totals with the original. Choose **Looks right**, or **Change columns** to go back.
   A QIF file may first ask **Which comes first in the dates?**
6. **Which account is this?** Choose **Existing account** or **New account**. **Not now** keeps the rows for later.
   For a new account, enter the balance before the first row if you know it. Leave it empty if you do not.
   It is then worked out from balances in the file, or stays unknown if there are none.
7. **Check.** See what is new, what is already there and what needs your decision. The next section explains this screen.
8. Choose **Import** (the button also shows the number of rows), or **Finish** if there is nothing new. The report shows what was added, skipped and left out.
9. Choose **Choose categories for …** to fill in the ones that are missing. With **Remember my choices** on, the same merchants are sorted automatically next time.

## Decide about doubtful rows

Ledgerly does not guess. It asks when a row may be one you already have, when a value is unclear, or when something is missing.

| Choice | What happens |
| --- | --- |
| **It is the same entry** | The row is linked to the one you have. Nothing is added |
| **It is separate, add it** or **Import it** | The row is added |
| **Leave it out** | It is not added, and you are not asked about it again |
| **Decide later** | It waits under **Waiting for review**, and is not part of your balance |

**Transfers.** If money left one of your accounts and arrived in another, choose **One transfer**. It then counts as neither income nor
spending.

**How should earlier entries count?** This appears when a file goes further back than your account does. Look at the two resulting balances and
choose the one that matches your bank.

## PDF statements

PDFs have their own screen instead of the columns and preview steps.

1. If the PDF has a password, enter it and choose **Open**. It is not stored.
2. The page is shown next to the rows that were read. Compare them, then choose **Confirm** for each row, or confirm the clear ones together.
3. Use the pencil to correct a row. Use **Add** for a line that was not read.
4. Choose **Continue**. Rows you did not confirm are not imported now.

Scanned pages take longer, and digits can be misread, so check every amount. Scans must be upright and in English. The first PDF
and the first scan need the Ledgerly address to be reachable, because the reading tools are loaded then. Afterwards they work offline.

## Investments and retirement plans

- Import activity (buys, sells, dividends, contributions) and holdings as two files if your broker offers both.
- A holdings file must say which day it is for. If it does not, you are asked.
- A holdings file does not say when you bought. Without activity, the shares count from the day of the file, as **newly tracked** and not as a gain.
- Import older activity, or type a purchase under **Add activity**, and it takes the place of as many of those shares. The total stays the same.
- A dotted line in a chart means that prices from then are not known, so the nearest known price is used. Add a price to replace it. Gain and
  return show **Not known** where they would rest on such a price.
- If the cost of shares or your vested share is not in the file, Ledgerly shows it as unknown. You can enter it yourself.
- If an activity file has a cash balance column, a new account gets its starting cash from it.
- **Share counts that do not agree** means that the file and the recorded activity differ. **Keep the activity** changes nothing.
  **Use the file** sets the count to what the file states.

## Check your balance

After an import, the report says whether your balance agrees with the one in the file. If it does not:

1. Open **Accounts**, choose the account, then **Reconcile**.
2. Enter the date and balance from your statement and choose **Start**. Or choose **Use** next to a balance that came with a file.
3. Tick each entry that is on your statement. When everything matches, choose **Finish**.

## Undo an import

1. Open **Transactions > More actions > Import history** and choose the import.
2. Choose **Undo import**. You first see what will be removed, put back and kept.
3. Entries you changed, reconciled or also have from elsewhere are kept unless you choose otherwise.
4. Confirm with **Undo import**.

The ordinary Undo button does not undo an import.

## If something goes wrong

| What you see | What to do |
| --- | --- |
| "The file is named .ofx but its content is something else. Download it again." | The download failed, or the bank sent a web page. Sign in again and download once more |
| "This is a web page without a table." | Your bank session ended. Sign in and download again |
| "This is the same file as …" | You added one file twice. Nothing is wrong |
| "The workbook is protected by a password." | Remove the password in Excel, save and try again |
| "Binary workbooks (.xlsb) are not supported. …" | Open the file in Excel, save it as .xlsx and import that |
| "The workbook has far more formatting or links than a bank export. …" | Save the data as CSV in Excel and import that |
| "The file is larger than …", "The file has more than …" or "The file took too long to read. …" | Download a shorter period, for example one year at a time |
| "The file names more than 1,000 accounts. …" | If the columns step appears, check which column is used as **Account number** |
| "This PDF holds far more text than a statement. …" or "Working out what the lines mean took too long. …" | Download a single statement instead of several in one file |
| "The cash balances in the file do not follow from the amounts, so they were not used. …" | Your entries are imported. Enter the starting cash of the account yourself, or check whether rows are missing |
| "That password does not open this PDF." | Check the hint in your bank's message. It is often part of an account number or a birth date |
| "This PDF does not look like a bank, card, brokerage or retirement statement" | This layout is not supported. Use CSV or OFX, or enter the rows by hand |
| Income and spending are swapped | Undo the import, import again, and change **Money in and out** on the columns step |
| Dates are in the wrong month | Undo the import, import again, and change **Order of dates** |
| Accented letters look wrong | On the columns step, open **More ways to read this file** and change **Character set** |
| Two accounts for one real account | Open the account, then **More actions > Merge with another account…**. It shows entries that are in both, what differs between them, and the resulting share counts. Balances of other accounts never change. Only accounts of the same type can be merged. Merging cannot be undone, so choose **Download a backup first** |

## What about automatic updates?

Ledgerly can also fetch data through Plaid. It is optional, takes more setting up, and may cost money. See
[plaid-setup.md](plaid-setup.md).
