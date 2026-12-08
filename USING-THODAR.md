# Thodar — a working cookbook

How to clear the sample data, use the app week to week, get reports out, and
change the app in future without breaking it.

---

# PART 1 — Clear the sample data

The app ships with a sample ledger so the screens are not blank on the first
visit. Removing it is now one button.

## The quick way

1. Open your app and scroll to the bottom section, **Your copy of the ledger**.
2. Click **Download as JSON** first. Thirty seconds of insurance.
3. Click **Start fresh** (the red button on the right).
4. A dialog lists exactly what will go — holdings, gold and silver, other
   assets, debts, contributions, months of history — with a count beside each.
   Read it.
5. Click **Remove everything**.

Your settings survive: display currency, monthly target, goal, refresh
interval, relays, and any rate you set by hand. Only records are removed.

> **If you are signed in, this also clears the copy in Firebase**, on every
> device. The dialog says so before you commit. It cannot be undone from
> inside the app — which is why step 2 exists.

## Make it permanent

`config.json` is the seed file. It is only read when a browser has no saved
ledger at all — a brand-new device, or after you clear browsing data. Until you
empty it, the sample can come back on a fresh device.

To retire it for good, edit `config.json` in GitHub and replace the whole file
with:

```json
{
  "settings": {},
  "holdings": [],
  "metals": [],
  "manualAssets": [],
  "liabilities": [],
  "contributions": [],
  "snapshots": []
}
```

Commit. One minute later the live site serves the empty seed.

**Better idea:** once you have entered your own holdings, click
**Download as JSON**, open the downloaded file, and paste its contents into
`config.json` instead. Then a fresh device starts with *your* portfolio
structure rather than nothing.

---

# PART 2 — The working rhythm

Four habits. The whole app is built around the fourth.

## Every month — log what you invested

This is the point of the app. Everything else is bookkeeping.

1. **Add a contribution** in the contributions section.
2. Date, amount, currency, and what it went into (SIP name, NPS, RD).
3. That month's square turns gold and your streak extends.

A contribution is a *transfer*, not new wealth, so your net worth does not jump
when you log one. That is correct, and deliberate. What moves is **Invested** —
the number that measures you rather than the market.

## When you buy or sell — update the holding

- **Bought more:** open the holding, update **quantity** and **average cost**.
- **Sold out completely:** open it and press **Remove**.
- **New stock or fund:** **Add holding**. Indian symbols end `.NS` (NSE) or
  `.BO` (BSE). US symbols are plain: `VOO`, `MSFT`.

Indian holdings stay in rupees, US holdings in dollars, each book totalled in
its own currency. Only the net worth roll-up converts.

## When you buy gold or silver — record weight, never rupees

Enter **grams and purity**, not a rupee value. A rupee figure is stale the next
day; 96 g at 916 revalues itself forever.

Value follows pure metal content, which is what a buy-back pays. Making charges
are excluded because you do not get them back.

If the international rate does not match your jeweller, use **Use your own
rate** on the gold or silver card and type the rate off their board.

## Once a quarter — a tidy-up

- Check **other assets** — EPF, PPF, property, cash — still reflect reality.
- Check debts.
- Take a report (Part 3) and file it.
- Download a JSON backup.

---

# PART 3 — Getting data out

**Your copy of the ledger** → **Create a report**.

Choose a period, then a format.

## The periods

| Preset | What it covers |
|---|---|
| This month | 1st to today |
| FY 2026–27 | 1 April to 31 March, the Indian financial year |
| Last 12 months | A rolling year |
| This year | 1 January to today |
| Everything | Every record |

Or set **From** and **To** by hand for any custom range.

The period filters **contributions** and **net-worth history**. It does not
filter holdings, gold, assets or debts — those have no date; they are what you
hold *now*. Every report says so on its face, so a reader cannot mistake today's
portfolio for last year's.

## The formats

**PDF** — opens a print view. Choose **Save as PDF** as the destination in your
browser's print dialog. It goes through printing on purpose: that is the only
route that renders ₹ and lakh/crore grouping correctly without the app
shipping a font file.

**Excel** — downloads a real `.xlsx` workbook, seven sheets: Summary,
Contributions, By month, History, Holdings, Gold and silver, Assets and debts.
Numbers are stored as numbers, so `SUM` works. No conversion warning.

**Markdown** — downloads a `.md` file. For pasting into a note, an email, or a
document.

All three carry the same figures. If a rate was missing when you ran it, every
format says so at the top rather than quietly printing a wrong total.

## Backups versus reports

They are different things.

- **Download as JSON** is a *backup*. It restores. Keep these.
- A **report** is a statement. It reads. It does not restore.

Keep a JSON backup after any significant change. Restore with **Load from a
file**.

---

# PART 4 — Changing the app in future

Every push to `main` deploys automatically in about a minute. You never touch
Firebase again.

## Route A — edit in the browser (for small changes)

1. Go to `https://github.com/YOUR-USERNAME/thodar`
2. Click the file.
3. Click the **pencil** icon.
4. Make the change.
5. **Commit changes** — write what you changed, so the history is useful.
6. **Actions** tab → watch for the green tick.
7. Hard-reload the live site: **Ctrl + Shift + R**.

Best for one-line edits: `config.json`, a label, a colour.

## Route B — test before you publish (for anything real)

Editing straight on `main` publishes your mistakes too. For anything beyond a
one-liner:

1. In GitHub, click the **branch** button (it says `main`) and type a new name,
   e.g. `try-new-colour`. Click **Create branch**.
2. Make your edits on that branch.
3. Open a **Pull request**.
4. The preview workflow posts a **temporary URL** into the pull request. Open
   it. That is your change, live, without touching the real site.
5. Happy? **Merge pull request**. It deploys to the live site.
6. Not happy? Close the pull request. Nothing reached the live site.

Preview links expire after 7 days.

## The three files you are most likely to touch

| File | What changes | Risk |
|---|---|---|
| `config.json` | The starting data for a new device | Low |
| `app.css` | Colours, spacing, type | Low — visual only |
| `app.js` | Behaviour and calculations | High — test on a branch |

## What not to touch

- `.github/workflows/` — the deployment. Break it and nothing publishes.
- `firebase.json`, `.firebaserc` — already correct.
- `firestore.rules` — only if you deliberately change who may read your data.
  Remember Actions does **not** deploy this; publish it in the Firebase console.
- `thodar-standalone.html` — **generated**, not written. Editing it by hand is
  wasted work: it is overwritten by `build-standalone.py`.

## Rebuilding the standalone file

After editing `index.html`, `app.js`, `app.css` or `config.json`, the offline
single-file version is out of date until you rebuild it:

```bash
python3 build-standalone.py
```

Only needed if you actually use `thodar-standalone.html`. The live site does not
depend on it.

## If a deploy fails

**Actions** tab → click the red run → click the failed step → read the message.
The workflow checks `.firebaserc` first and fails with a plain-English message
if the project id is wrong, so most failures explain themselves.

A failed deploy never damages the live site. The previous version keeps serving.

---

# PART 5 — Quick answers

| Problem | Cause | Fix |
|---|---|---|
| Prices not updating | The public relay is down | Settings → try the next relay in the list |
| Gold shows "No rate yet" | No USD→INR rate loaded | Wait, or set your own rate on the card |
| Net worth looks wrong | A missing rate, declared at the top of the page | Read the warning; it names what is missing |
| Sign-in fails, "unauthorized-domain" | Domain not authorised | Firebase → Authentication → Settings → Authorized domains |
| Signed in but phone shows nothing | Firestore rules not published | Firebase → Firestore → Rules → Publish |
| Sample data came back | A fresh browser re-read `config.json` | Empty `config.json` (Part 1) |
| Edited the live site by mistake | No branch used | Edit the file again and commit the correction |

---

# One rule worth keeping

The app never invents a number. If an exchange rate is missing, it says so and
leaves the figure out rather than guessing. If gold cannot be priced, it says
your net worth is understated rather than counting it as zero. History is not
written on a day when anything was missing.

So when a warning appears, it is telling you something real. Read it rather
than reloading past it.
