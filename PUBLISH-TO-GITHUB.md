# Thodar — how to publish it on GitHub and connect Firebase

A step-by-step manual. No programming needed. Two routes are given:

- **Route A — the browser only.** Nothing to install. Recommended.
- **Route B — the command line.** Use this if you already have Git installed.

Do Part 1 and Part 2 in order. Part 3 (Firebase) is optional at first — the app
works without it, keeping your ledger in your own browser. Part 3 is what makes
your ledger follow you to your phone.

Total time: about 10 minutes for Parts 1–2, about 20 minutes for Part 3.

---

## Before you start

You need:

1. A **GitHub account** — free. https://github.com/signup
2. A **Google account** for Firebase — your existing Gmail is fine.
3. The file **`thodar.zip`**, unzipped into a folder on your computer.

Unzip it first. Inside you should see 19 items, including `index.html`,
`app.js`, `app.css`, `config.json`, and a hidden folder called `.github`.

> **Important about hidden files.** Two of the items start with a dot:
> `.github` (the folder that runs the automatic deployment) and `.firebaserc`.
> Windows and macOS hide these by default. You must make them visible before
> you upload, or the automatic deployment will not work.
>
> - **Windows:** open the folder, click **View** → tick **Hidden items**.
> - **macOS:** press **Cmd + Shift + .** (period) in Finder.

---

# PART 1 — Put the code on GitHub

## Route A — using only the browser

### Step 1. Create an empty repository

1. Sign in to https://github.com
2. Click the **+** at the top right → **New repository**.
3. Fill in:
   - **Repository name:** `thodar`
   - **Description:** `Net worth and investing habit tracker`
   - **Public** or **Private** — either works. Private is fine; Firebase
     Hosting will still serve the site publicly.
   - **Do NOT tick** "Add a README file".
   - **Do NOT** add a .gitignore or a licence — the zip already has both.
4. Click **Create repository**.

You now have an empty repository and a page that says
*"Get started by creating a new file or uploading an existing files"*.

### Step 2. Upload the files

1. On that page, click **uploading an existing file**.
   (If you have left the page: go to your repository → **Add file** →
   **Upload files**.)
2. Open the unzipped folder on your computer.
3. **Select everything inside it** — `Ctrl + A` on Windows, `Cmd + A` on
   macOS — and drag it all onto the GitHub page.
4. Wait for every file to finish uploading. You should see all of them listed,
   including `.github/workflows/firebase-deploy.yml`.
5. In the **Commit changes** box at the bottom, type:
   `Initial commit — Thodar net worth tracker`
6. Click **Commit changes**.

### Step 3. Check that the hidden folder arrived

This is the one thing worth verifying.

1. In your repository, look at the file list. You should see a folder named
   **`.github`**.
2. If it is **not** there, the drag-and-drop skipped it because it was hidden.
   Fix it like this:
   - Go to **Add file** → **Create new file**.
   - In the filename box type exactly:
     `.github/workflows/firebase-deploy.yml`
     (typing the slashes creates the folders automatically)
   - Open `firebase-deploy.yml` from your unzipped folder in Notepad or
     TextEdit, copy everything, and paste it into the GitHub editor.
   - Click **Commit changes**.
   - Repeat for `.github/workflows/preview.yml`.
   - Do the same for `.firebaserc` if that is missing too.

**Part 1 is done.** Your code is on GitHub.

---

## Route B — using the command line

Only if Git is already installed. Open Terminal (macOS) or Git Bash (Windows),
then run these one at a time. Replace `YOUR-USERNAME` with your GitHub username.

```bash
cd path/to/your/unzipped/thodar/folder

git init
git branch -M main
git add -A
git commit -m "Initial commit — Thodar net worth tracker"
git remote add origin https://github.com/YOUR-USERNAME/thodar.git
git push -u origin main
```

Create the empty repository on GitHub first (Step 1 of Route A), and do not
tick "Add a README file".

If `git push` asks for a password, GitHub no longer accepts your account
password. Create a token instead: GitHub → your photo → **Settings** →
**Developer settings** → **Personal access tokens** → **Tokens (classic)** →
**Generate new token**, tick the **repo** box, and paste the token where it
asks for the password.

Confirm the hidden files went up:

```bash
git ls-files | grep -E '^\.(github|firebaserc)'
```

You should see three lines. If you see none, run `git add -f .github .firebaserc`
then commit and push again.

---

# PART 2 — Open the app

You can already use it, two ways.

### The quick way — no setup at all

Double-click **`thodar-standalone.html`** from your unzipped folder. The whole
app is in that one file. It opens in your browser and works offline. Your data
stays in that browser.

### Turn on GitHub Pages — a free web address, in two minutes

This gives you a real link you can open on your phone, without Firebase.

1. In your repository, click **Settings** (top row).
2. In the left sidebar, click **Pages**.
3. Under **Build and deployment** → **Source**, choose **Deploy from a branch**.
4. Under **Branch**, choose **main**, folder **/ (root)**, and click **Save**.
5. Wait two or three minutes, then reload the page. It will show your address:
   `https://YOUR-USERNAME.github.io/thodar/`

What works on GitHub Pages: everything except Google sign-in and cloud sync.
Your ledger lives in each browser separately. For sync, do Part 3.

> If your repository is **Private**, GitHub Pages needs a paid plan. Either make
> the repository Public, or skip Pages and use Firebase Hosting in Part 3 —
> Firebase Hosting is free and works with a private repository.

---

# PART 3 — Connect Firebase (free Spark plan)

This gives you: Google sign-in, your ledger synced across your phone and
computer, and a proper web address on `web.app`.

Everything below stays inside the free Spark plan. You will not be asked for a
card, and you do not need to upgrade. See **What this costs** at the end for
the actual figures.

> **You will be working across two different websites.** Keep both open in
> separate browser tabs, and check which one a step belongs to before you start
> it — every step heading below says which.
>
> - **GitHub** — `github.com` — holds your code. Your repository is the one you
>   created in Part 1, named **`thodar`**, at
>   `https://github.com/YOUR-USERNAME/thodar`
> - **Firebase console** — `console.firebase.google.com` — holds your project,
>   your database and your web address.
>
> Wherever this manual says *"your repository"*, it means the `thodar`
> repository on GitHub — never the Firebase project.

## Step 1. Create the Firebase project — in the Firebase console

1. Go to https://console.firebase.google.com
2. Click **Create a project** (or **Add project**).
3. **Project name:** `thodar` — Firebase will show the real project id
   underneath, something like `thodar-4f2a1`. **Write that id down.** You need
   it twice later.
4. Google Analytics: you can switch it **off**. The app does not use it.
5. Click **Create project**, wait, then **Continue**.

## Step 2. Register a web app and copy the config — in the Firebase console

1. On the project home page, click the **web icon** — it looks like `</>`.
2. **App nickname:** `Thodar web`.
3. Leave *"Also set up Firebase Hosting"* **unticked** — the GitHub workflow
   handles hosting.
4. Click **Register app**.
5. Firebase now shows a block of code containing `const firebaseConfig = {`.
   **Copy the six values inside it.** They look like this:

   ```
   apiKey: "AIza..."
   authDomain: "thodar-4f2a1.firebaseapp.com"
   projectId: "thodar-4f2a1"
   storageBucket: "thodar-4f2a1.appspot.com"
   messagingSenderId: "123456789012"
   appId: "1:123456789012:web:abc123def456"
   ```

   Keep this tab open, or paste the values into Notepad for a minute.

> **These values are not secret.** Every Firebase web app sends them to every
> visitor's browser — that is how Firebase is designed. Your data is protected
> by the rules in `firestore.rules`, not by hiding these. Putting them in your
> repository is normal and correct, even a public one.

## Step 3. Turn on Google sign-in — in the Firebase console

1. Left sidebar → **Build** → **Authentication** → **Get started**.
2. In the **Sign-in method** tab, click **Google**.
3. Toggle **Enable**.
4. Choose a **support email** — your own address.
5. Click **Save**.

## Step 4. Create the Firestore database — in the Firebase console

1. Left sidebar → **Build** → **Firestore Database** → **Create database**.
2. Choose a **location**. For India, pick **`asia-south1` (Mumbai)** — it is the
   closest, so the app will feel faster. **This cannot be changed later.**
3. Choose **Start in production mode** — locked by default. Correct choice.
   The app ships its own rules, which you deploy in Step 9.
4. Click **Create**.

## Step 5. Put your config into the code — in GitHub

Back in your GitHub repository.

1. Click on the file **`firebase-config.js`**.
2. Click the **pencil icon** (Edit this file) at the top right.
3. Scroll to the bottom. Replace each `REPLACE_ME` with the matching value you
   copied in Step 2. Keep the quotation marks and the commas exactly as they are.

   After editing it should read like this — with your own values:

   ```js
   window.THODAR_FIREBASE = {
     apiKey:            "AIzaSyB...your-real-key...",
     authDomain:        "thodar-4f2a1.firebaseapp.com",
     projectId:         "thodar-4f2a1",
     storageBucket:     "thodar-4f2a1.appspot.com",
     messagingSenderId: "123456789012",
     appId:             "1:123456789012:web:abc123def456"
   };
   ```

4. Click **Commit changes** → **Commit changes**.

## Step 6. Put your project id into `.firebaserc` — in GitHub

1. In your repository, open the file **`.firebaserc`**.
   (If you cannot see it in the list, go straight to the address
   `https://github.com/YOUR-USERNAME/thodar/blob/main/.firebaserc`)
2. Click the **pencil icon**.
3. Replace `REPLACE-WITH-YOUR-FIREBASE-PROJECT-ID` with your real project id:

   ```json
   {
     "projects": {
       "default": "thodar-4f2a1"
     }
   }
   ```

4. **Commit changes**.

## Step 7. Give GitHub permission to deploy — both sites

Two things to add in GitHub: one **variable** (the project id) and one
**secret** (the deployment key). Both are needed — the workflow will not run
without them.

### 7a. The variable

1. Go to **`https://github.com/YOUR-USERNAME/thodar`** — your own repository,
   not the Firebase console.
2. Click **Settings** in the repository's top row of tabs. Take care: this is
   the repository's own Settings, *not* your GitHub account settings under
   your profile photo.
3. In the left sidebar, click **Secrets and variables** → **Actions**.
4. Click the **Variables** tab → **New repository variable**.
5. **Name:** `FIREBASE_PROJECT_ID`
   **Value:** your project id, e.g. `thodar-4f2a1`
6. Click **Add variable**.

### 7b. The secret

1. Back in Firebase console → click the **gear** next to *Project Overview* →
   **Project settings**.
2. Open the **Service accounts** tab.
3. Click **Generate new private key** → **Generate key**. A `.json` file
   downloads.
4. Open that `.json` file in Notepad or TextEdit and **copy the entire
   contents**, from the first `{` to the last `}`.
5. Go back to **`https://github.com/YOUR-USERNAME/thodar`** → **Settings** →
   **Secrets and variables** → **Actions** → the **Secrets** tab →
   **New repository secret**.
6. **Name:** `FIREBASE_SERVICE_ACCOUNT`
   **Secret:** paste the whole JSON.
7. Click **Add secret**.
8. **Delete the downloaded `.json` file from your computer.** This one *is* a
   real secret — unlike the web config, it can write to your project. Never put
   it in the repository, never email it, never paste it into a chat.

## Step 8. Deploy — in GitHub

This happens on **GitHub**, in the `thodar` repository you created in Part 1.
Nothing in this step is done in the Firebase console.

1. Go to **`https://github.com/YOUR-USERNAME/thodar`** — replacing
   `YOUR-USERNAME` with your GitHub username. This is the repository holding
   `index.html`, `app.js` and the rest.
2. Click the **Actions** tab, in the row of tabs across the top of the
   repository — next to *Code*, *Issues* and *Pull requests*.
3. In the left sidebar you will see a list of workflows. Click
   **Deploy to Firebase Hosting**.
4. On the right, click the **Run workflow** button, then **Run workflow**
   again in the small panel that drops down.
5. Wait about a minute, then reload the page. A green tick ✓ next to the run
   means it worked. A red cross ✗ means it failed — click the run to read why,
   and see **Troubleshooting** at the end of this manual.
6. Your app is now live at:
   `https://YOUR-PROJECT-ID.web.app`
   — for example `https://thodar-4f2a1.web.app`

From now on, **every change you commit to `main` deploys automatically.** Edit a
file in GitHub, commit, and the live site updates in about a minute.

## Step 9. Deploy the Firestore rules — in the Firebase console

**Do not skip this step.** Your database is currently locked to everybody,
including you. The rules in
`firestore.rules` open it to each signed-in person for their own ledger only.
GitHub Actions does not deploy rules, so do this once by hand.

**Easiest way — in the browser:**

1. Firebase console → **Build** → **Firestore Database** → **Rules** tab.
2. Open `firestore.rules` from your unzipped folder (or from GitHub) and copy
   all of it.
3. Delete what is in the Firebase editor and paste yours in. It should read:

   ```
   rules_version = '2';
   service cloud.firestore {
     match /databases/{database}/documents {
       match /ledgers/{uid} {
         allow read, write: if request.auth != null
                            && request.auth.uid == uid;
       }
       match /{document=**} {
         allow read, write: if false;
       }
     }
   }
   ```

4. Click **Publish**.

**Or by command line, if you have Node.js:**

```bash
npm install -g firebase-tools
firebase login
firebase deploy --only firestore:rules
```

## Step 10. Sign in and test — on your own site

1. Open `https://YOUR-PROJECT-ID.web.app`
2. Click the **Sign in** button at the top and choose your Google account.
3. Add one holding, then open the same address on your phone and sign in with
   the same Google account. Your holding should be there.

If it is, you are finished.

---

# What this costs

**Nothing.** Both sides of this — GitHub and Firebase Hosting — are free for
what this app does, by a very wide margin.

## Firebase, free "Spark" plan

Firebase's pricing page states plainly: **"No payment method needed."** You are
not asked for a card, so there is no instrument that could be charged.

Figures below were read from `https://firebase.google.com/pricing` on
**8 December 2026**. Google changes these from time to time, so check the page
before relying on them for anything larger than personal use.

| What | Free allowance | What it means here |
|---|---|---|
| Hosting — storage | 10 GB | The app is under 1 MB |
| Hosting — data transfer | 360 MB per day | About 2,400 visits a day |
| Custom domain & SSL | Included | Free HTTPS, free `.web.app` address |
| Firestore — stored data | 1 GiB | Your ledger is one small document |
| Firestore — reads | 50,000 per day | A visit uses one |
| Firestore — writes | 20,000 per day | One per change you save |
| Firestore — deletes | 20,000 per day | Rarely used |
| Firestore — network egress | 10 GiB per month | Not reachable in personal use |
| Authentication | 50,000 monthly active users | You are one |

**Where the "2,400 visits a day" comes from.** A fresh visit downloads
`index.html`, `app.js`, `app.css` and `config.json` — 150 KB in total. At
360 MB a day that is roughly 2,400 cold visits. Returning visits cost far less,
because `firebase.json` tells browsers to cache the JavaScript and CSS for an
hour.

The Firebase SDK itself is **not** served from your hosting — the app loads it
from Google's own CDN at `www.gstatic.com`. It does not touch your allowance.

**One caution.** The only way to be billed is to upgrade the project to the
**Blaze (pay-as-you-go)** plan yourself. Firebase will invite you to do so for
features this app does not use — Cloud Functions, Cloud Storage. **Decline.**
Nothing in this manual needs Blaze.

The pricing page does not state what happens if a Spark quota is exhausted.
With no payment method on the account there is nothing to charge, so the
consequence is a service that stops until the quota resets — not a bill. If you
want that confirmed in writing, Firebase's Hosting quota documentation covers
it.

## GitHub

- **Storing the code** — free, public or private, with no limit that this
  repository approaches.
- **GitHub Actions** (what performs the deployment) — free and unmetered for
  **public** repositories. For **private** repositories the GitHub Free plan
  includes a monthly allowance of minutes; each deployment here takes about one
  minute, so ordinary use stays well inside it. *The exact allowance is worth
  confirming on your own billing page — I could not verify GitHub's current
  figure.*
- **GitHub Pages** (Part 2, optional) — free for public repositories only. For a
  private repository it needs a paid plan. Firebase Hosting has no such
  restriction, which is why Part 3 is the better route if you want the
  repository private.

## In short

| | Cost |
|---|---|
| Keeping the code on GitHub | Free |
| Automatic deployment | Free |
| Firebase Hosting + HTTPS | Free |
| Google sign-in | Free |
| Cloud sync of your ledger | Free |
| Your own `.web.app` address | Free |
| A custom domain, if you buy one | Only what the domain registrar charges |

---

# Troubleshooting

**The Actions tab says the workflow failed with "`.firebaserc` still holds the
placeholder project id".**
Step 6 was missed, or committed with a typo. Open `.firebaserc` and check your
real project id is there.

**The workflow failed with an error about `FIREBASE_SERVICE_ACCOUNT`.**
Step 7b. Check the secret name is spelled exactly `FIREBASE_SERVICE_ACCOUNT`,
and that you pasted the whole JSON including both braces.

**The workflow failed saying the project could not be found.**
Step 7a — the `FIREBASE_PROJECT_ID` variable. Note it goes under the
**Variables** tab, not Secrets. Check the id matches Firebase exactly.

**There is no Actions tab, or the workflow never appears.**
The `.github` folder did not upload. Go back to Part 1, Step 3.

**Google sign-in says "unauthorized domain".**
Firebase console → **Authentication** → **Settings** → **Authorized domains**.
Your `.web.app` address should already be listed. Add
`YOUR-USERNAME.github.io` if you are using GitHub Pages as well.

**Google sign-in does nothing when I open `thodar-standalone.html` locally.**
Expected. Google will not sign in from a `file://` address. Use the hosted
address for sync; the standalone file for offline use.

**Prices are not updating.**
Open **Settings** in the app. Price fetching goes through a public relay, which
is listed and editable there. If one relay is down, try the next in the list.
This is the trade-off of a free, no-server app: there is no paid data feed
behind it.

**Gold and silver show "No rate yet" in rupees.**
The exchange rate has not loaded. Dollar-quoted bullion cannot honestly be
shown in rupees without it. Either wait for the rate, or open the gold card →
**Use your own rate** and type your jeweller's rate directly.

---

# What each file is for

| File | What it does |
|---|---|
| `index.html` | The page |
| `app.js` | All the logic |
| `app.css` | All the styling |
| `config.json` | The starting sample data — replace with your own |
| `firebase-config.js` | Your Firebase keys (Step 5) |
| `.firebaserc` | Your Firebase project id (Step 6) |
| `firebase.json` | Hosting settings — no change needed |
| `firestore.rules` | Who may read your data (Step 9) |
| `.github/workflows/firebase-deploy.yml` | Deploys on every push to `main` |
| `.github/workflows/preview.yml` | Gives each pull request a preview link |
| `thodar-standalone.html` | The whole app in one file, for offline use |
| `build-standalone.py` | Rebuilds that single file after you edit the others |
| `404.html` | The not-found page |

---

# One housekeeping suggestion

`preview.png` is about 2.6 MB and `thodar.zip` is about 2.7 MB. Neither is
needed by the running app. If you would rather keep the repository small,
delete them in GitHub (open the file → the **…** menu → **Delete file**) once
everything is working. Keep a copy of the zip on your own computer.
