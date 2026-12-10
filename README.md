# Thodar

**தொடர் — an unbroken series.**

A personal net worth ledger for Indian and global markets, built around the one
variable you actually control: whether you invested this month.

Most portfolio apps lead with the money. This one leads with the streak, because
returns are the market's business and showing up is yours. The net worth figure is
reported underneath, not celebrated.

---

## What it does

- **A separate book per market.** Indian holdings (NSE `.NS`, BSE `.BO`) sit in
  their own section and are counted in **rupees**. US holdings sit in theirs and
  are counted in **dollars**. Each book carries its own invested total, current
  value and gain, in its own currency — nothing is mixed, nothing is converted
  inside a book. Add a London or Tokyo holding and it gets its own book too.
- **Conversion happens once, at the net worth.** The strip at the foot of each
  book shows exactly what it contributes and the exact rate used — for example
  *"Enters your net worth as ₹4,57,346, converted at ₹88.4000 per $1"* — with the
  source and age of that rate. That is the only place a holding is ever converted.
- **Set the exchange rate yourself if you want to.** Settings has a box per
  currency: leave it empty and the rate is fetched for you, type a number and
  yours is used for every conversion on the page until you clear it. Useful when
  you want the rate your bank actually gave you, or when the feed is down. Every
  place a converted figure appears says which rate it used.
- **Any display currency.** Fourteen built in. It sets the currency of your net
  worth and the roll-ups; the books keep reporting in their own. Indian digit
  grouping (lakh and crore) or international, your choice.
- **A contribution streak.** The months you invested, as a chain you can see. Current
  run, longest run, and your twelve-month record.
- **Gold and silver, held by weight.** A price board for both metals — the rate per
  gram at every Indian hallmark purity (24K/999, 22K/916, 21K/875, 18K/750, 14K/585
  for gold; 999, 925, 900 for silver), per 10 g, per kg, and the troy-ounce price it
  came from. Your own holdings go in as **grams and purity**, never as a rupee figure
  that goes stale, so they revalue themselves every time the rate moves. Value follows
  pure metal content, which is what a buy-back actually pays.
- **Your jeweller's rate, if you prefer it.** Converted international spot is *not* the
  Indian retail rate — import duty, GST and making charges sit on top of it. Type the
  rate off the board or off the bill, say which purity and unit it is quoted in
  (per gram, per 10 g, per kg), and every other figure is worked back from it.
- **Everything a price feed cannot see.** EPF, PPF, NPS, deposits,
  property, cash — plus the loans that come off the total. That is the difference
  between portfolio value and net worth.
- **The discipline share.** What percentage of your net worth is money you chose to
  save rather than market return. Early on this number is high, which is the point.
- **A projection you set the assumptions for.** Clearly labelled as an assumption,
  never as a forecast.
- **Nudges that do not nag.** When prices are below your average cost, the app talks
  about what this month's money buys — not about your loss.
- **Money in and out.** An optional income and expense log by category, month by month,
  with a budget per category, six months of income against spending, and what you
  invested that month pulled from the investment list.
- **A health check.** Emergency-fund runway, savings rate, term and health cover, and
  debt load, each scored out of ten, plus roughly how many years until 25 years of
  spending is covered. It reads your logged months, or a short profile until there are any.
- **Goals.** A target, a date and what counts towards it — net worth, one asset class,
  or an amount you enter — with the monthly sum it takes to get there on time.
- **Ten calculators.** XIRR, SIP with step-up, lumpsum, CAGR, EMI with a year-by-year
  schedule, inflation, future cost, retirement, SWP with rising withdrawals, and FD.
  Worked out in the browser, never saved.
- **Deposits that value themselves.** Give a fixed deposit its principal, rate,
  compounding and dates, and its value accrues every day until maturity.
- **Add anything, the right way.** One picker with every kind of asset an Indian investor
  holds — stocks, ETFs, mutual funds, FD, RD, PPF, EPF, NPS, SSY, bonds, property, REITs,
  gold, crypto, savings — and every kind of loan. Each type opens the form that fits it:
  units and NAV for a fund, rate and dates for a deposit, EMI and rate for a loan (the
  outstanding then falls by itself every month).
- **Sync from any broker.** Drop in the holdings download (CSV or Excel) from Zerodha,
  Groww, Upstox, Angel One, ICICI Direct, HDFC Securities, Kotak, Dhan and the rest. The
  account is made to match the file: new positions added, changed quantities updated,
  sold ones removed. Securities are matched on ISIN, then ticker, then name, and the
  preview shows every change before anything is applied — re-syncing the same file
  changes nothing, so nothing is ever entered twice. The same stock at two brokers stays
  one row per account. Mutual funds are priced from AMFI's daily NAV, and stocks that
  arrive with only an ISIN have their NSE ticker looked up.
- **CSV import.** Bulk-add holdings, assets, debts and metal (a Zerodha holdings export
  works as it is), or a bank statement of income and spending, with duplicates skipped.

All of this lives in `features.js`, loaded after `app.js`, and is saved in the same
ledger document — locally, or in Firestore when you sign in.

---

## Running it

**Quickest look:** double-click **`thodar-standalone.html`**. One file, everything
inlined, no server. The streak, net worth, currencies, charts and all the editing
work straight away. Live prices will not — browsers block network calls from
`file://` URLs — so the seeded holdings show **sample prices**, labelled as such in
the table, until you serve it.

**The real thing:**

```bash
python3 -m http.server 8777
```

Open <http://localhost:8777>. This is the version that deploys.

`thodar-standalone.html` is generated, not hand-maintained. After editing
`app.js`, `app.css`, `index.html` or `config.json`, rebuild it:

```bash
python3 build-standalone.py
```

Edit `config.json` to seed your own holdings, or just use the buttons in the app —
after the first load, the app stops reading `config.json` and keeps your ledger in
the browser (or in Firestore once you sign in).

---

## Putting it on GitHub and Firebase

### 1. Push it

```bash
git init
git add .
git commit -m "Thodar: net worth and investing streak ledger"
git branch -M main
git remote add origin https://github.com/YOUR-NAME/YOUR-REPO.git
git push -u origin main
```

### 2. Make the Firebase project

In the [Firebase console](https://console.firebase.google.com), create a project.
The free **Spark** plan is enough for everything here.

Then turn on two things:

- **Build → Authentication → Sign-in method → Google** — enable it.
- **Build → Firestore Database → Create database** — choose production mode and a
  region near you (`asia-south1` is Mumbai).

### 3. Paste your keys in

**Project settings (gear) → General → Your apps → Web app → Config.** Copy that
object into `firebase-config.js`, replacing the `REPLACE_ME` values. Put the same
project id into `.firebaserc`.

These keys are not secret. Firebase web config ships to every visitor's browser by
design — your data is protected by `firestore.rules`, which lets each signed-in
person read and write only their own document, and nothing else at all.

### 4. Connect GitHub to Firebase

```bash
npm install -g firebase-tools
firebase login
firebase init hosting:github
```

That command asks for your repository and sets up the deploy secret in GitHub for
you. The workflows in `.github/workflows/` are already written:

- `firebase-deploy.yml` — every push to `main` goes live.
- `preview.yml` — every pull request gets its own temporary URL for seven days.

### 5. Push the rules and deploy

```bash
firebase deploy --only firestore:rules
git push
```

The push triggers the deploy. After the first one, add your live domain under
**Authentication → Settings → Authorised domains**, or Google sign-in will refuse
to open.

---

## Motion

One orchestrated moment on load: the streak chain forges link by link, because
that chain is what the app is about. After that, nothing moves unless something
changed:

- a figure **rolls** to its new total when you log an investment or a price moves
  — but **snaps** when you switch currency, since easing between rupees and
  dollars would put figures on screen that were never true
- a month you just funded gets **one stamp**, then is left alone
- a price that ticked **flashes** in the direction it moved
- a chart **traces** its lines the first time it appears, once
- a run reaching 3, 6, 12, 24, 36 or 60 months gets **one ring**, not confetti

All of it is off under `prefers-reduced-motion`, and the page is complete and
readable without any of it. Entrance animations are tracked so they fire once —
the chain does not re-forge itself every time prices refresh.

---

## The honest part

**Prices are delayed and unofficial.** Firebase's free plan has no Cloud Functions,
so there is no server to sit between your browser and the quote feed. The browser
fetches quotes through a public CORS relay instead. That means:

- NSE and BSE quotes typically run about **15 minutes behind**. Real-time Indian
  market data is licensed and paid for; nothing free is live.
- Public relays are unreliable by nature. If quotes stop arriving, change the relay
  list in **Settings**, or set a price by hand on any holding — that always wins over
  the feed.
- Some symbols will not resolve. When one does not, the app falls back to your cost
  basis and marks the row **No quote** rather than showing a confident wrong number.

If you would rather have reliable quotes, the fix is a paid data API plus either the
Blaze plan (for a Cloud Function) or any small server of your own. The relay list in
Settings is where that would plug in.

**A book is chosen by the currency a holding trades in**, not by its symbol
suffix — so a US-listed stock quoted in dollars goes to the US book even without
a suffix, and the quote feed's own currency wins over whatever you typed. Set the
currency on the holding to control it.

**Sample prices are marked.** The seeded demo holdings carry a `samplePrice` so
the dashboard is explorable before any feed connects. Every such row says
**Sample price** in the table and the footer says it too. Delete the
`samplePrice` fields in `config.json` once you put your own holdings in.

**You can override any rate.** Settings, under Exchange rates. A rate you type
beats the fetched one and survives reloads and cloud sync; clearing the box hands
that currency back to the feed. The footer lists any currency you have overridden,
and each book's conversion line says *"a rate you set by hand"* rather than naming
a source it did not use.

**Bullion spot is not a shop rate, and the app says so.** Gold and silver are priced
from the international spot contract (`GC=F` / `SI=F`, falling back to `XAUUSD=X` /
`XAGUSD=X`) in US dollars per troy ounce, divided by exactly 31.1034768 g and
converted at your exchange rate. An Indian jeweller charges more than that and pays
less. The section says this in plain words, and the **Use your own rate** button on
each card is the fix — set the rate you would really transact at and everything
follows it. Making charges are never counted, because you do not get them back.

**Metal you hold but cannot price is declared, not counted as zero.** If no spot
price has loaded and you have set no rate, the card says *No rate yet*, the row says
*No rate* instead of showing ₹0, a warning says your net worth is understated by
that amount, and nothing is written to your history until it is resolved. The seeded
`sampleSpot` in `config.json` is illustrative only — it is labelled **Sample rate**
wherever it appears and is likewise barred from your saved history.

**A missing exchange rate stops the page rather than fudging it.** If rates cannot
be fetched, the app will not quietly relabel ₹1,65,000 as $165,000 — it says so at
the top of the page, names the pair it could not convert, and refuses to save that
reading to your history.

**Nothing here is investment advice.** It is a record-keeping tool. Your broker's
statement and your fund house's account are the actual record; every figure in this
app is indicative.

---

## The files

| File | What it is |
|---|---|
| `thodar-standalone.html` | the whole app in one file — generated, double-clickable |
| `build-standalone.py` | regenerates that file from the sources below |
| `index.html` | the page |
| `app.css` | all styling |
| `app.js` | all logic — state, prices, currency, bullion, streaks, charts |
| `config.json` | seed data, read once on first load |
| `firebase-config.js` | your Firebase web keys |
| `firebase.json` | Hosting configuration |
| `.firebaserc` | your Firebase project id |
| `firestore.rules` | one document per person, closed to everyone else |
| `.github/workflows/` | deploy on push, preview on pull request |

No dependencies, no build step, no `node_modules`. The only things loaded from
elsewhere are two fonts and — once you sign in — the Firebase SDK.

---

MIT licensed. Built on the idea behind
[building-with-kali-portfolio](https://github.com/buildingwithkali/building-with-kali-portfolio),
rebuilt for two markets, many currencies, the metal in the locker, and the habit
rather than the holdings.
