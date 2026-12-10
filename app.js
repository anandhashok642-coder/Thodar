/* ===========================================================================
   Thodar — net worth and investing-streak ledger
   No framework, no build step, no bundler. Plain ES modules-free script so it
   runs from any static host, Firebase Hosting included.

   Data lives in Firestore when you sign in, and in this browser's local
   storage when you have not. Either way the page works offline: the last
   known price for every holding is cached, so a failed quote never blanks
   the dashboard.
   =========================================================================== */
'use strict';

/* --------------------------------------------------------------- constants */

const CURRENCIES = {
  INR: { symbol: '₹', name: 'Indian rupee',        grouping: 'indian' },
  USD: { symbol: '$',      name: 'US dollar',           grouping: 'western' },
  EUR: { symbol: '€', name: 'Euro',                grouping: 'western' },
  GBP: { symbol: '£', name: 'Pound sterling',      grouping: 'western' },
  AED: { symbol: 'AED ',   name: 'UAE dirham',          grouping: 'western' },
  SGD: { symbol: 'S$',     name: 'Singapore dollar',    grouping: 'western' },
  AUD: { symbol: 'A$',     name: 'Australian dollar',   grouping: 'western' },
  CAD: { symbol: 'C$',     name: 'Canadian dollar',     grouping: 'western' },
  JPY: { symbol: '¥', name: 'Japanese yen',        grouping: 'western' },
  CHF: { symbol: 'CHF ',   name: 'Swiss franc',         grouping: 'western' },
  HKD: { symbol: 'HK$',    name: 'Hong Kong dollar',    grouping: 'western' },
  MYR: { symbol: 'RM',     name: 'Malaysian ringgit',   grouping: 'western' },
  LKR: { symbol: 'Rs ',    name: 'Sri Lankan rupee',    grouping: 'western' },
  SAR: { symbol: 'SAR ',   name: 'Saudi riyal',         grouping: 'western' }
};

/* The validated categorical order. Asset classes take slots in this order and
   keep their slot even when the list is filtered, so colour follows the
   entity and never its rank. Every bar is also labelled by name, so identity
   never rests on colour alone. */
const SERIES = ['#338ced', '#e76624', '#00a888', '#d28e05',
                '#e24d8b', '#0aac23', '#9887ef', '#eb6263'];

const ASSET_CLASS_ORDER = [
  'Indian equity', 'Global equity', 'Mutual funds', 'Silver', 'Gold',
  'Fixed income', 'Retirement', 'Crypto', 'Cash', 'Property', 'Other'
];

/* Public CORS relays, tried in order. Firebase's free Spark plan has no Cloud
   Functions, so the browser has to reach the quote feed itself and a relay is
   the only way around the feed's missing CORS headers. Public relays come and
   go — add your own in Settings if these stop answering. */
const DEFAULT_RELAYS = [
  'https://api.allorigins.win/raw?url=',
  'https://api.codetabs.com/v1/proxy?quest=',
  'https://corsproxy.io/?url='
];

const QUOTE_URL = 'https://query1.finance.yahoo.com/v8/finance/chart/';

/* Bullion. Spot is quoted per troy ounce of pure metal; India thinks in grams,
   so everything below converts through this exact constant. */
const TROY_OZ_G = 31.1034768;

/* Tried in order. The futures contract is the reliable one; the spot pair is
   the fallback. Either is close enough for a personal ledger, and neither is
   the Indian retail rate - see the note the section carries. */
const METAL_SYMBOLS = {
  gold:   ['GC=F', 'XAUUSD=X'],
  silver: ['SI=F', 'XAGUSD=X']
};

/* Indian hallmark purities. Value follows pure-metal content, which is how a
   jeweller computes a buy-back - making charges are not recoverable. */
const PURITIES = {
  gold: [
    { k: '999', label: '24K \u00b7 999', fine: 0.999 },
    { k: '916', label: '22K \u00b7 916', fine: 0.916 },
    { k: '875', label: '21K \u00b7 875', fine: 0.875 },
    { k: '750', label: '18K \u00b7 750', fine: 0.750 },
    { k: '585', label: '14K \u00b7 585', fine: 0.585 }
  ],
  silver: [
    { k: '999', label: 'Fine \u00b7 999',     fine: 0.999 },
    { k: '925', label: 'Sterling \u00b7 925', fine: 0.925 },
    { k: '900', label: 'Coin \u00b7 900',     fine: 0.900 }
  ]
};
const METAL_LABEL = { gold: 'Gold', silver: 'Silver' };

function purityOf(metal, k) {
  const list = PURITIES[metal] || PURITIES.gold;
  return list.find(x => x.k === String(k)) || list[0];
}
const FX_PRIMARY = 'https://api.frankfurter.app/latest';
const FX_BACKUP  = 'https://open.er-api.com/v6/latest/';

const LS_KEY    = 'thodar.ledger.v1';
const LS_PRICES = 'thodar.prices.v1';
const LS_FX     = 'thodar.fx.v1';
const LS_METAL  = 'thodar.metals.v1';

/* ------------------------------------------------------------------- state */

let state = {
  settings: {
    displayCurrency: 'INR',
    numberFormat: 'indian',
    monthlyTarget: 25000,
    targetCurrency: 'INR',
    refreshSeconds: 60,
    assumedAnnualReturn: 10,
    projectionYears: 15,
    relays: DEFAULT_RELAYS.slice(),
    /* Rates you typed in yourself, as units per 1 USD. Anything in here wins
       over the fetched table, and nothing clears it but you. */
    manualRates: {},
    /* Per gram of pure metal, in the currency you entered it in. Set this to
       your jeweller's or IBJA's rate when the converted spot is not what you
       would actually transact at. */
    manualMetalRates: {},
    goal: { label: 'First crore', amount: 10000000, currency: 'INR' }
  },
  holdings: [],
  metals: [],
  sampleSpot: {},
  manualAssets: [],
  liabilities: [],
  contributions: [],
  snapshots: [],
  /* Money in and out, and what you are saving towards. */
  transactions: [],
  goals: []
};

let prices = {};        /* symbol -> { price, currency, time, exchange, delay } */
let fx = { base: 'USD', rates: { USD: 1 }, time: 0 };
let metalSpot = {};     /* metal -> { usdPerOz, time, symbol } */
let sampleSpot = {};    /* illustrative seed only, never a quote */
let user = null;        /* Firebase user, when signed in */
let db = null;          /* Firestore handle, when configured */
let fbAuth = null;
let refreshTimer = null;
let saveTimer = null;

const $  = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

/* --------------------------------------------------------------- formatting */

function groupNumber(n, style, maxFrac) {
  const locale = style === 'indian' ? 'en-IN' : 'en-US';
  return Number(n).toLocaleString(locale, {
    minimumFractionDigits: 0,
    maximumFractionDigits: maxFrac === undefined ? 0 : maxFrac
  });
}

/** Full figure with the currency symbol, e.g. ₹42,18,560 */
function money(n, ccy, frac) {
  const code = ccy || state.settings.displayCurrency;
  const meta = CURRENCIES[code] || { symbol: code + ' ', grouping: 'western' };
  const style = state.settings.numberFormat === 'indian' && code === 'INR' ? 'indian' : 'western';
  const neg = n < 0;
  /* When a caller asks for decimals it wants all of them: a price written
     4,204.6 reads like a different number from 4,204.60. */
  const body = Number(Math.abs(n)).toLocaleString(
    style === 'indian' ? 'en-IN' : 'en-US',
    { minimumFractionDigits: frac || 0, maximumFractionDigits: frac || 0 });
  return (neg ? '-' : '') + meta.symbol + body;
}

/** Short figure for tight spaces: ₹42.19 L, ₹4.22 Cr, $1.24M */
function moneyShort(n, ccy) {
  const code = ccy || state.settings.displayCurrency;
  const meta = CURRENCIES[code] || { symbol: code + ' ' };
  const a = Math.abs(n);
  const sign = n < 0 ? '-' : '';
  const useIndian = state.settings.numberFormat === 'indian' && code === 'INR';
  let v, suffix;
  if (useIndian) {
    if (a >= 1e7)      { v = a / 1e7; suffix = ' Cr'; }
    else if (a >= 1e5) { v = a / 1e5; suffix = ' L'; }
    else if (a >= 1e3) { v = a / 1e3; suffix = 'k'; }
    else               { v = a;       suffix = ''; }
  } else {
    if (a >= 1e9)      { v = a / 1e9; suffix = 'B'; }
    else if (a >= 1e6) { v = a / 1e6; suffix = 'M'; }
    else if (a >= 1e3) { v = a / 1e3; suffix = 'k'; }
    else               { v = a;       suffix = ''; }
  }
  const dp = suffix === '' ? 0 : (v < 10 ? 2 : (v < 100 ? 1 : 0));
  return sign + meta.symbol + v.toFixed(dp) + suffix;
}

function pct(n, dp) { return (n >= 0 ? '+' : '−') + Math.abs(n).toFixed(dp === undefined ? 1 : dp) + '%'; }

function monthKey(d) { return String(d).slice(0, 7); }
function todayISO()  { return new Date().toISOString().slice(0, 10); }

const MONTH_SHORT = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
function monthLabel(key) {
  const [y, m] = key.split('-');
  return MONTH_SHORT[Number(m) - 1] + ' ' + y;
}
function shiftMonth(key, delta) {
  const [y, m] = key.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return d.toISOString().slice(0, 7);
}
function relTime(ts) {
  if (!ts) return 'never';
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 10) return 'just now';
  if (s < 60) return s + 's ago';
  if (s < 3600) return Math.round(s / 60) + 'm ago';
  if (s < 86400) return Math.round(s / 3600) + 'h ago';
  return Math.round(s / 86400) + 'd ago';
}
function esc(s) {
  return String(s === undefined || s === null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/* --------------------------------------------------------- currency maths */

/* Pairs we were asked to convert but had no rate for. Reset at the start of
   every compute(). A missing rate is never silently ignored: passing the
   number through unchanged would relabel 165,000 rupees as 165,000 dollars,
   so anything in here raises a warning in the interface. */
let fxMisses = new Set();

/** Is this currency's rate one you typed in? */
function rateIsManual(ccy) {
  if (ccy === 'USD') return false;                 /* USD is the base, always 1 */
  const v = (state.settings.manualRates || {})[ccy];
  return v !== undefined && v !== null && v !== '' && isFinite(Number(v)) && Number(v) > 0;
}

/** The rate actually in force for a currency, in units per 1 USD. A rate you
    set wins over the fetched one, and keeps winning until you clear it. */
function rateOf(ccy) {
  if (ccy === 'USD') return 1;
  if (rateIsManual(ccy)) return Number(state.settings.manualRates[ccy]);
  return fx.rates[ccy];
}

/** Where the rate between two currencies came from, in words. */
function rateSource(a, b) {
  if (rateIsManual(a) || rateIsManual(b)) return 'a rate you set by hand';
  return (fx.source || 'a cached rate') + (fx.time ? ', ' + relTime(fx.time) : '');
}

/** Convert between any two currencies through the rate table's base. */
function convert(amount, from, to) {
  if (!amount) return 0;
  const f = from || 'USD', t = to || state.settings.displayCurrency;
  if (f === t) return amount;
  const rf = rateOf(f), rt = rateOf(t);
  if (!rf || !rt) { fxMisses.add(f + ' to ' + t); return amount; }
  return amount * (rt / rf);
}
function toDisplay(amount, from) { return convert(amount, from, state.settings.displayCurrency); }
function fxKnown(code) { return code === 'USD' || !!rateOf(code); }

/* ------------------------------------------------- what a gram is worth */

/* How many grams one entered unit covers, so a rate can be typed the way the
   board outside the shop writes it. */
const RATE_UNITS = { g: { label: 'per gram', grams: 1 },
                     '10g': { label: 'per 10 grams', grams: 10 },
                     kg: { label: 'per kilogram', grams: 1000 } };

function manualMetal(metal) {
  const m = (state.settings.manualMetalRates || {})[metal];
  if (!m) return null;
  const v = Number(m.value);
  if (!isFinite(v) || v <= 0) return null;
  return {
    value: v,
    currency: m.currency || state.settings.displayCurrency || 'INR',
    purity: String(m.purity || (metal === 'gold' ? '916' : '999')),
    unit: RATE_UNITS[m.unit] ? m.unit : 'g'
  };
}
function metalRateIsManual(metal) { return !!manualMetal(metal); }

/** One gram of PURE metal, in the display currency. A rate you set by hand
    wins over the feed. Returns null when neither is usable, so a caller can
    say "not known" instead of printing a zero. */
function metalPerGram(metal) {
  const want = state.settings.displayCurrency;
  const man = manualMetal(metal);
  if (man) {
    if (!fxKnown(man.currency) || !fxKnown(want)) return null;
    const fine = purityOf(metal, man.purity).fine;
    const grams = RATE_UNITS[man.unit].grams;
    /* A board rate is for metal of a stated purity. Divide the fineness out
       to get the pure-metal price every other figure is built on. */
    const pure = (man.value / grams) / fine;
    return {
      perGram: convert(pure, man.currency, want), currency: want,
      manual: true, purity: man.purity, unit: man.unit,
      entered: man.value, enteredIn: man.currency, time: 0, symbol: null
    };
  }
  const s = metalSpot[metal];
  if (!s || !(s.usdPerOz > 0)) {
    /* A seeded sample so the board is explorable before any relay answers. It
       is labelled a sample everywhere it shows, and it is not allowed into
       saved history - see takeSnapshot. */
    const samp = sampleSpot[metal];
    if (samp > 0 && fxKnown(want)) {
      return {
        perGram: convert(samp / TROY_OZ_G, 'USD', want), currency: want,
        manual: false, sample: true, usdPerOz: samp, time: 0, symbol: null
      };
    }
    return null;
  }
  if (!fxKnown(want)) return null;
  return {
    perGram: convert(s.usdPerOz / TROY_OZ_G, 'USD', want), currency: want,
    manual: false, usdPerOz: s.usdPerOz, prevUsdPerOz: s.prevUsdPerOz,
    prevPerGram: convert(s.prevUsdPerOz / TROY_OZ_G, 'USD', want),
    time: s.time, symbol: s.symbol
  };
}

/** One holding of physical metal, valued on its pure content - which is how a
    jeweller computes a buy-back. Making charges are not in here, because you
    do not get them back. */
function computeMetal(m) {
  const p = purityOf(m.metal, m.purity);
  const r = metalPerGram(m.metal);
  const grams = Number(m.grams) || 0;
  const fineGrams = grams * p.fine;
  return {
    item: m, metal: m.metal, purity: p, grams: grams, fineGrams: fineGrams,
    rate: r, known: !!r,
    perGramAtPurity: r ? r.perGram * p.fine : null,
    value: r ? fineGrams * r.perGram : 0
  };
}

/** Every currency this ledger actually touches, so the rate form only asks
    about the ones that matter. */
function currenciesInUse() {
  const set = new Set([state.settings.displayCurrency, state.settings.targetCurrency]);
  state.holdings.forEach(h => {
    set.add(h.currency);
    const q = prices[h.symbol];
    if (q && q.currency) set.add(q.currency);
  });
  state.manualAssets.forEach(a => set.add(a.currency));
  state.liabilities.forEach(l => set.add(l.currency));
  state.contributions.forEach(c => set.add(c.currency));
  Object.keys(state.settings.manualRates || {}).forEach(k => set.add(k));
  set.delete('USD');
  return Array.from(set).filter(Boolean).sort();
}

/* ------------------------------------------------------------- persistence */

function localSave() {
  try { localStorage.setItem(LS_KEY, JSON.stringify(state)); } catch (e) { /* quota or private mode */ }
}
function localLoad() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    state = mergeState(parsed);
    return true;
  } catch (e) { return false; }
}
function cachePrices() {
  try { localStorage.setItem(LS_PRICES, JSON.stringify(prices)); } catch (e) {}
}
function cacheFx() {
  try { localStorage.setItem(LS_FX, JSON.stringify(fx)); } catch (e) {}
}
function cacheMetals() {
  try { localStorage.setItem(LS_METAL, JSON.stringify(metalSpot)); } catch (e) {}
}
function loadCaches() {
  try { const p = localStorage.getItem(LS_PRICES); if (p) prices = JSON.parse(p); } catch (e) {}
  try { const f = localStorage.getItem(LS_FX); if (f) { const v = JSON.parse(f); if (v && v.rates) fx = v; } } catch (e) {}
  try { const m = localStorage.getItem(LS_METAL); if (m) metalSpot = JSON.parse(m); } catch (e) {}
}

/** Fill in anything a stored or seeded ledger is missing, and stamp ids. */
function mergeState(incoming) {
  const s = incoming || {};
  const out = {
    settings: Object.assign({}, state.settings, s.settings || {}),
    holdings:      (s.holdings      || []).map(normHolding),
    metals:        (s.metals        || []).map(normMetal),
    manualAssets:  (s.manualAssets  || []).map(normSimple),
    liabilities:   (s.liabilities   || []).map(normSimple),
    contributions: (s.contributions || []).map(normContribution),
    snapshots:     (s.snapshots     || []).slice(),
    transactions:  (s.transactions  || []).map(normTxn),
    goals:         (s.goals         || []).map(normGoal),
    /* Illustrative spot, carried the same way a holding carries samplePrice:
       part of the seed, kept so the board is not blank, never called a quote. */
    sampleSpot:    Object.assign({}, state.sampleSpot, s.sampleSpot || {})
  };
  out.settings.goal = Object.assign({}, state.settings.goal, (s.settings && s.settings.goal) || {});
  if (!Array.isArray(out.settings.relays) || !out.settings.relays.length) {
    out.settings.relays = DEFAULT_RELAYS.slice();
  }
  if (!out.settings.manualRates || typeof out.settings.manualRates !== 'object') {
    out.settings.manualRates = {};
  }
  if (!out.settings.manualMetalRates || typeof out.settings.manualMetalRates !== 'object') {
    out.settings.manualMetalRates = {};
  }
  /* Budgets per spending category, and the financial profile the health
     check falls back on before there is a month of spending logged. */
  if (!out.settings.budgets || typeof out.settings.budgets !== 'object') out.settings.budgets = {};
  out.settings.profile = Object.assign({}, DEFAULT_PROFILE, state.settings.profile || {},
    (s.settings && s.settings.profile) || {});
  return out;
}

const DEFAULT_PROFILE = {
  currency: 'INR', monthlyIncome: 0, monthlyExpense: 0, dependents: 0,
  termCover: 0, healthCover: 0, inflation: 6
};

function normTxn(t) {
  return {
    id: t.id || uid(),
    type: t.type === 'income' ? 'income' : 'expense',
    date: (t.date || todayISO()).slice(0, 10),
    amount: Math.abs(Number(t.amount) || 0),
    currency: t.currency || 'INR',
    category: t.category || 'Other',
    note: t.note || ''
  };
}
function normGoal(g) {
  return {
    id: g.id || uid(),
    name: g.name || 'Goal',
    icon: g.icon || '🎯',
    target: Number(g.target) || 0,
    currency: g.currency || 'INR',
    date: (g.date || '').slice(0, 10),
    trackBy: g.trackBy || 'networth',
    saved: Number(g.saved) || 0,
    inflate: !!g.inflate,
    created: (g.created || todayISO()).slice(0, 10)
  };
}
function normHolding(h) {
  return {
    id: h.id || uid(),
    symbol: String(h.symbol || '').trim().toUpperCase(),
    name: h.name || h.symbol || '',
    assetClass: h.assetClass || 'Other',
    quantity: Number(h.quantity) || 0,
    avgCost: Number(h.avgCost) || 0,
    currency: h.currency || 'INR',
    manualPrice: h.manualPrice === undefined || h.manualPrice === null || h.manualPrice === ''
      ? null : Number(h.manualPrice),
    /* Only ever present on seeded demo rows. Used when no quote has arrived,
       and always labelled in the table as a sample rather than a real price. */
    samplePrice: h.samplePrice === undefined || h.samplePrice === null ? null : Number(h.samplePrice),
    note: h.note || '',
    /* What kind of holding it is, the security's ISIN, and the broker
       account it sits in. The account is what a broker sync matches on, so
       one stock held at two brokers stays two rows and never doubles. */
    type: h.type || '',
    isin: String(h.isin || '').trim().toUpperCase(),
    account: h.account || '',
    /* The price printed in the last broker file, used only when neither the
       feed nor the NAV table has answered - better than falling back to cost. */
    filePrice: h.filePrice === undefined || h.filePrice === null || h.filePrice === '' ? null : Number(h.filePrice),
    filePriceDate: h.filePriceDate || ''
  };
}
function normMetal(m) {
  const metal = (m.metal === 'silver') ? 'silver' : 'gold';
  return {
    id: m.id || uid(),
    name: m.name || '',
    metal: metal,
    purity: String(m.purity || (metal === 'gold' ? '916' : '925')),
    grams: Number(m.grams) || 0,
    note: m.note || ''
  };
}

function normSimple(a) {
  return {
    id: a.id || uid(),
    name: a.name || '',
    assetClass: a.assetClass || 'Other',
    value: Number(a.value) || 0,
    currency: a.currency || 'INR',
    note: a.note || '',
    /* A fixed deposit can carry its terms, so its value keeps itself current. */
    fd: normFd(a.fd),
    type: a.type || '',
    /* Money put in, for anything entered by hand (EPF, PPF, property ...),
       so a gain can be shown against it. Optional. */
    invested: a.invested === undefined || a.invested === null || a.invested === '' ? null : Number(a.invested),
    /* A loan can carry its terms, so the amount outstanding falls by itself
       with every EMI. */
    loan: normLoan(a.loan)
  };
}
function normLoan(l) {
  if (!l || typeof l !== 'object' || !(Number(l.principal) > 0)) return null;
  return {
    principal: Number(l.principal) || 0, rate: Number(l.rate) || 0, emi: Number(l.emi) || 0,
    start: l.start ? String(l.start).slice(0, 10) : '', firstEmi: l.firstEmi ? String(l.firstEmi).slice(0, 10) : '',
    auto: l.auto !== false
  };
}

/** Outstanding on a loan today: the principal grown at the loan rate, less
    every EMI paid so far. EMIs start a month after the loan unless a first
    EMI date is given. */
function loanOutstanding(l, onISO) {
  if (!l || !(l.principal > 0) || !(l.emi > 0) || !l.start) return null;
  const on = new Date(onISO || todayISO());
  const first = l.firstEmi ? new Date(l.firstEmi) : (() => { const d = new Date(l.start); d.setMonth(d.getMonth() + 1); return d; })();
  let k = 0;
  if (on >= first) {
    k = (on.getFullYear() - first.getFullYear()) * 12 + (on.getMonth() - first.getMonth()) + 1;
    if (on.getDate() < first.getDate()) k -= 1;
  }
  const r = l.rate / 1200;
  const bal = r ? l.principal * Math.pow(1 + r, k) - l.emi * (Math.pow(1 + r, k) - 1) / r
                : l.principal - l.emi * k;
  return Math.max(0, bal);
}
/** What a debt stands at today. */
function debtValue(a) {
  const l = a && a.loan;
  if (l && l.auto) { const v = loanOutstanding(l); if (v !== null) return v; }
  return Number(a && a.value) || 0;
}
function normFd(f) {
  if (!f || typeof f !== 'object') return null;
  const comp = Number(f.compounding);
  return {
    kind: f.kind === 'rd' ? 'rd' : 'fd',
    principal: Number(f.principal) || 0,
    rate: Number(f.rate) || 0,
    compounding: [0, 1, 2, 4, 12].indexOf(comp) > -1 ? comp : 4,
    start: f.start ? String(f.start).slice(0, 10) : '',
    maturity: f.maturity ? String(f.maturity).slice(0, 10) : '',
    auto: f.auto !== false
  };
}

/** Value of a deposit on a date: compound at the stated frequency, or simple
    when compounding is 0. Accrual stops at maturity. */
function fdValueOn(principal, ratePct, compounding, startISO, onISO, maturityISO) {
  const P = Number(principal) || 0, r = (Number(ratePct) || 0) / 100;
  if (!P || !startISO) return P;
  let end = onISO || todayISO();
  if (maturityISO && end > maturityISO) end = maturityISO;
  const days = (Date.parse(end) - Date.parse(startISO)) / 86400000;
  if (!(days > 0)) return P;
  const t = days / 365;
  const n = Number(compounding) || 0;
  return n ? P * Math.pow(1 + r / n, n * t) : P * (1 + r * t);
}

/** What a hand-entered asset is worth today. A deposit with its terms filled
    in and auto-update on is worked out from them; anything else is the figure
    you typed. */
/** A recurring deposit: one instalment a month from the start date, each
    compounding from the day it went in, until maturity. */
function rdValueOn(installment, ratePct, compounding, startISO, onISO, maturityISO) {
  if (!(installment > 0) || !startISO) return 0;
  let end = onISO || todayISO();
  if (maturityISO && end > maturityISO) end = maturityISO;
  let total = 0;
  for (let k = 0; k < 1200; k++) {
    const d = new Date(startISO); d.setMonth(d.getMonth() + k);
    const iso = d.toISOString().slice(0, 10);
    if (iso > end || (maturityISO && iso >= maturityISO)) break;
    total += fdValueOn(installment, ratePct, compounding, iso, end, maturityISO);
  }
  return total;
}

function assetValue(a) {
  const f = a && a.fd;
  if (f && f.kind === 'rd' && f.auto && f.principal > 0 && f.rate > 0 && f.start) {
    return rdValueOn(f.principal, f.rate, f.compounding, f.start, todayISO(), f.maturity);
  }
  if (f && f.auto && f.principal > 0 && f.rate > 0 && f.start) {
    return fdValueOn(f.principal, f.rate, f.compounding, f.start, todayISO(), f.maturity);
  }
  return Number(a && a.value) || 0;
}
function normContribution(c) {
  return {
    id: c.id || uid(),
    date: (c.date || todayISO()).slice(0, 10),
    amount: Number(c.amount) || 0,
    currency: c.currency || 'INR',
    destination: c.destination || '',
    note: c.note || ''
  };
}

/** Save to wherever this ledger lives. Debounced — typing in a form is cheap. */
function save(immediate) {
  localSave();
  if (!db || !user) return;
  clearTimeout(saveTimer);
  const push = async () => {
    try {
      const { doc, setDoc } = window.THODAR_FS;
      await setDoc(doc(db, 'ledgers', user.uid), {
        payload: JSON.stringify(state),
        updatedAt: Date.now()
      });
    } catch (e) {
      toast('Saved on this device. Cloud sync failed: ' + (e && e.code ? e.code : 'unknown'));
    }
  };
  if (immediate) push(); else saveTimer = setTimeout(push, 1200);
}

/* ------------------------------------------------------- fetching the data */

/** Try each relay in turn; return the first JSON that parses. */
async function viaRelay(targetUrl) {
  const relays = state.settings.relays || DEFAULT_RELAYS;
  let lastErr = null;
  for (const r of relays) {
    try {
      const res = await fetch(r + encodeURIComponent(targetUrl), { cache: 'no-store' });
      if (!res.ok) { lastErr = new Error('relay ' + res.status); continue; }
      const text = await res.text();
      return JSON.parse(text);
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('no relay answered');
}

/** One quote. Returns null rather than throwing, so one bad symbol cannot
    take the whole refresh down. */
async function fetchQuote(symbol) {
  try {
    const data = await viaRelay(QUOTE_URL + encodeURIComponent(symbol) + '?interval=1d&range=5d');
    const r = data && data.chart && data.chart.result && data.chart.result[0];
    if (!r || !r.meta) return null;
    const m = r.meta;
    const px = m.regularMarketPrice != null ? m.regularMarketPrice : m.previousClose;
    if (typeof px !== 'number') return null;
    return {
      price: px,
      previousClose: typeof m.previousClose === 'number' ? m.previousClose : px,
      currency: m.currency || null,
      exchange: m.fullExchangeName || m.exchangeName || '',
      delay: typeof m.exchangeDataDelayedBy === 'number' ? m.exchangeDataDelayedBy : null,
      time: Date.now()
    };
  } catch (e) { return null; }
}

/** Spot for one metal, in US dollars per troy ounce. Tries the futures
    contract first, then the spot pair. Returns null rather than throwing. */
async function fetchMetalSpot(metal) {
  for (const sym of (METAL_SYMBOLS[metal] || [])) {
    const q = await fetchQuote(sym);
    /* Both symbols quote dollars per troy ounce. If one ever comes back in
       another currency the reading is not what this code assumes, so drop it
       rather than silently mis-scale a locker full of gold. */
    if (!q || !(q.price > 0)) continue;
    if (q.currency && q.currency !== 'USD') continue;
    return {
      usdPerOz: q.price,
      prevUsdPerOz: q.previousClose > 0 ? q.previousClose : q.price,
      time: Date.now(), symbol: sym
    };
  }
  return null;
}

/** Both metals. Runs whether or not anything is held, because the section is
    a price board as much as a holdings list. */
async function refreshMetals() {
  const want = ['gold', 'silver'];
  const res = await Promise.all(want.map(async m => [m, await fetchMetalSpot(m)]));
  let got = 0;
  res.forEach(([m, spot]) => { if (spot) { metalSpot[m] = spot; got++; } });
  if (got) cacheMetals();
  return got;
}

async function refreshPrices(showToast) {
  const symbols = Array.from(new Set(state.holdings
    .filter(h => h.symbol && h.manualPrice === null)
    .map(h => h.symbol)));

  setFeed('working', 'Fetching');

  /* Metal spot runs alongside the equity quotes, not after them - and so do
     mutual fund NAVs and any ISIN still waiting for its ticker. */
  const metalJob = Promise.all([refreshMetals(),
    typeof refreshNavs === 'function' ? refreshNavs().catch(() => 0) : 0]);

  if (!symbols.length) {
    await metalJob;
    setFeed(prices && Object.keys(prices).length ? 'ok' : 'idle');
    render(); return;
  }

  const results = await Promise.all(symbols.map(async s => [s, await fetchQuote(s)]));
  await metalJob;
  let got = 0;
  results.forEach(([s, q]) => {
    if (q) { prices[s] = q; got++; }
  });
  cachePrices();

  if (got === 0)                 setFeed('down', 'No quotes');
  else if (got < symbols.length) setFeed('partial', got + ' of ' + symbols.length);
  else                           setFeed('ok');

  if (showToast) {
    toast(got === 0
      ? 'No relay answered. Showing the last known prices — set a price by hand on any holding to be certain of it.'
      : 'Updated ' + got + ' of ' + symbols.length + ' prices.');
  }
  takeSnapshot();
  render();
}

async function refreshFx() {
  const want = Object.keys(CURRENCIES).join(',');
  try {
    const d = await fetch(FX_PRIMARY + '?from=USD&to=' + want, { cache: 'no-store' }).then(r => r.json());
    if (d && d.rates) {
      fx = { base: 'USD', rates: Object.assign({ USD: 1 }, d.rates), time: Date.now(), source: 'frankfurter.app (ECB)' };
      cacheFx(); return true;
    }
  } catch (e) { /* fall through */ }
  try {
    const d = await fetch(FX_BACKUP + 'USD', { cache: 'no-store' }).then(r => r.json());
    if (d && d.rates) {
      fx = { base: 'USD', rates: Object.assign({ USD: 1 }, d.rates), time: Date.now(), source: 'open.er-api.com' };
      cacheFx(); return true;
    }
  } catch (e) { /* fall through */ }
  try {
    const d = await viaRelay(FX_PRIMARY + '?from=USD&to=' + want);
    if (d && d.rates) {
      fx = { base: 'USD', rates: Object.assign({ USD: 1 }, d.rates), time: Date.now(), source: 'frankfurter.app via relay' };
      cacheFx(); return true;
    }
  } catch (e) { /* give up and keep whatever is cached */ }
  return false;
}

/* --------------------------------------------------------------- the maths */

/** Price actually used for a holding, and where it came from. */
function priceFor(h) {
  if (h.manualPrice !== null && !isNaN(h.manualPrice)) {
    return { price: h.manualPrice, currency: h.currency, source: 'manual', time: null };
  }
  const q = prices[h.symbol];
  if (q) {
    return {
      price: q.price, previousClose: q.previousClose,
      currency: q.currency || h.currency,
      source: 'feed', time: q.time, exchange: q.exchange, delay: q.delay
    };
  }
  /* A mutual fund (or anything with an ISIN) priced from the AMFI NAV table. */
  const nav = (typeof navFor === 'function') ? navFor(h) : null;
  if (nav) return { price: nav.nav, currency: 'INR', source: 'nav', time: nav.time, navDate: nav.date };
  /* The price printed in the broker file you last synced. */
  if (h.filePrice !== null && h.filePrice > 0) {
    return { price: h.filePrice, currency: h.currency, source: 'file', time: null, fileDate: h.filePriceDate };
  }
  /* A seeded demo row carries a sample price so the dashboard is explorable
     before any feed connects. It is labelled as a sample, never as a quote. */
  if (h.samplePrice !== null && !isNaN(h.samplePrice)) {
    return { price: h.samplePrice, currency: h.currency, source: 'sample', time: null };
  }
  /* Nothing yet: fall back to cost so the ledger still adds up, and say so. */
  return { price: h.avgCost, currency: h.currency, source: 'cost', time: null };
}

function computeHolding(h) {
  const p = priceFor(h);

  /* The book currency is whatever the holding actually trades in. An Indian
     holding is measured in rupees and a US one in dollars, full stop - only
     the net worth roll-up ever converts. */
  const bookCcy   = p.currency || h.currency;
  const costBook  = convert(h.avgCost * h.quantity, h.currency, bookCcy);
  const valueBook = p.price * h.quantity;
  const gainBook  = valueBook - costBook;

  const costNative   = h.avgCost * h.quantity;
  const valueNative  = p.price * h.quantity;
  const cost  = toDisplay(costNative,  h.currency);
  const value = toDisplay(valueNative, p.currency || h.currency);
  const gain  = value - cost;
  const dayMove = (p.previousClose && p.source === 'feed')
    ? toDisplay((p.price - p.previousClose) * h.quantity, p.currency || h.currency) : null;
  return {
    holding: h, price: p, cost, value, gain,
    bookCcy, costBook, valueBook, gainBook,
    gainBookPct: costBook ? (gainBook / costBook) * 100 : 0,
    dayBook: (p.previousClose && p.source === 'feed')
      ? (p.price - p.previousClose) * h.quantity : null,
    gainPct: cost ? (gain / cost) * 100 : 0,
    dayMove,
    dayPct: (p.previousClose && p.source === 'feed' && p.previousClose)
      ? ((p.price - p.previousClose) / p.previousClose) * 100 : null
  };
}

/* Books, in the order a rupee investor reads them: home market first, then
   the US, then anything else. A book is the holdings that trade in one
   currency, totalled in that currency and nothing else. */
const BOOK_META = {
  INR: { label: 'Indian market', note: 'NSE and BSE, counted in rupees', rank: 0 },
  USD: { label: 'US market',     note: 'Counted in dollars',             rank: 1 },
  GBP: { label: 'UK market',     note: 'Counted in pounds',              rank: 2 },
  EUR: { label: 'Europe',        note: 'Counted in euro',                rank: 3 },
  JPY: { label: 'Japan',         note: 'Counted in yen',                 rank: 4 },
  SGD: { label: 'Singapore',     note: 'Counted in Singapore dollars',   rank: 5 },
  HKD: { label: 'Hong Kong',     note: 'Counted in Hong Kong dollars',   rank: 6 },
  AED: { label: 'UAE',           note: 'Counted in dirhams',             rank: 7 }
};

function buildBooks(rows) {
  const by = {};
  rows.forEach(r => { (by[r.bookCcy] = by[r.bookCcy] || []).push(r); });

  return Object.keys(by).map(ccy => {
    const list = by[ccy];
    const meta = BOOK_META[ccy] ||
      { label: (CURRENCIES[ccy] || {}).name || ccy, note: 'Counted in ' + ccy, rank: 50 };
    const invested = list.reduce((a, r) => a + r.costBook, 0);
    const value    = list.reduce((a, r) => a + r.valueBook, 0);
    const day      = list.reduce((a, r) => a + (r.dayBook || 0), 0);
    return {
      currency: ccy, label: meta.label, note: meta.note, rank: meta.rank,
      rows: list, invested, value, day,
      gain: value - invested,
      gainPct: invested ? ((value - invested) / invested) * 100 : 0,
      valueInDisplay: toDisplay(value, ccy),
      converts: ccy !== state.settings.displayCurrency,
      rateKnown: fxKnown(ccy) && fxKnown(state.settings.displayCurrency)
    };
  }).sort((a, b) => a.rank - b.rank || b.value - a.value);
}

function compute() {
  fxMisses = new Set();
  const rows = state.holdings.map(computeHolding);

  const marketValue = rows.reduce((a, r) => a + r.value, 0);
  const marketCost  = rows.reduce((a, r) => a + r.cost, 0);
  const dayMove     = rows.reduce((a, r) => a + (r.dayMove || 0), 0);

  const manualTotal = state.manualAssets.reduce((a, m) => a + toDisplay(assetValue(m), m.currency), 0);
  const debts       = state.liabilities.reduce((a, l) => a + toDisplay(debtValue(l), l.currency), 0);

  const metalRows  = state.metals.map(computeMetal);
  const metalTotal = metalRows.reduce((a, r) => a + r.value, 0);
  /* Metal held but not priced means net worth is understated by whatever it is
     worth. That is the same class of lie as a missing exchange rate, so it is
     tracked the same way and it stops history being written. */
  /* One entry per metal, not per holding - otherwise the warning reads
     "you hold gold and gold and silver". */
  const metalUnpriced = ['gold', 'silver']
    .filter(mt => metalRows.some(r => r.metal === mt && !r.known && r.grams > 0))
    .map(mt => METAL_LABEL[mt]);

  const assets   = marketValue + manualTotal + metalTotal;
  const netWorth = assets - debts;

  /* Money the person chose to put in, as logged. This is the number the app
     treats as the achievement, because it is the only one they control. */
  const contributed = state.contributions.reduce((a, c) => a + toDisplay(c.amount, c.currency), 0);

  /* Allocation by asset class, holdings and manual assets together. */
  const byClass = {};
  const add = (cls, v) => { byClass[cls] = (byClass[cls] || 0) + v; };
  rows.forEach(r => add(r.holding.assetClass || 'Other', r.value));
  state.manualAssets.forEach(m => add(m.assetClass || 'Other', toDisplay(assetValue(m), m.currency)));
  /* Physical metal lands in the same slice as a gold ETF, which is right: it is
     the same exposure however you hold it. */
  metalRows.forEach(r => add(METAL_LABEL[r.metal], r.value));

  const allocation = Object.keys(byClass)
    .map(k => ({ name: k, value: byClass[k], pct: assets ? (byClass[k] / assets) * 100 : 0 }))
    .filter(a => a.value > 0)
    .sort((a, b) => b.value - a.value);

  /* Exposure by currency — the thing a single-currency dashboard hides. */
  const byCcy = {};
  rows.forEach(r => {
    const c = (r.price.currency || r.holding.currency);
    byCcy[c] = (byCcy[c] || 0) + r.value;
  });
  state.manualAssets.forEach(m => { byCcy[m.currency] = (byCcy[m.currency] || 0) + toDisplay(assetValue(m), m.currency); });
  /* Same rule as everything else here: attribute to the currency the price was
     quoted in. Spot bullion is quoted in dollars. */
  metalRows.forEach(r => {
    if (!r.value) return;
    const code = (r.rate && r.rate.manual) ? r.rate.enteredIn : 'USD';
    byCcy[code] = (byCcy[code] || 0) + r.value;
  });
  const currencies = Object.keys(byCcy)
    .map(k => ({ code: k, value: byCcy[k], pct: assets ? (byCcy[k] / assets) * 100 : 0 }))
    .sort((a, b) => b.value - a.value);

  return {
    rows, marketValue, marketCost, dayMove,
    marketGain: marketValue - marketCost,
    marketGainPct: marketCost ? ((marketValue - marketCost) / marketCost) * 100 : 0,
    manualTotal, debts, assets, netWorth, contributed,
    metalRows, metalTotal, metalUnpriced,
    metalSampled: metalRows.some(r => r.grams > 0 && r.rate && r.rate.sample),
    metalGrams: {
      gold:   metalRows.filter(r => r.metal === 'gold').reduce((a, r) => a + r.grams, 0),
      silver: metalRows.filter(r => r.metal === 'silver').reduce((a, r) => a + r.grams, 0)
    },
    metalPrice: { gold: metalPerGram('gold'), silver: metalPerGram('silver') },
    /* share of net worth traceable to deliberate saving rather than returns */
    disciplineShare: netWorth > 0 ? Math.min(100, (contributed / netWorth) * 100) : 0,
    allocation, currencies,
    books: buildBooks(rows),
    fxMisses: Array.from(fxMisses),
    streak: computeStreak(),
    goalPct: state.settings.goal && state.settings.goal.amount
      ? Math.min(100, (netWorth / toDisplay(state.settings.goal.amount, state.settings.goal.currency)) * 100) : 0
  };
}

/** Months with at least one logged contribution, newest first, plus the runs. */
function computeStreak() {
  const months = {};
  state.contributions.forEach(c => {
    const k = monthKey(c.date);
    months[k] = (months[k] || 0) + toDisplay(c.amount, c.currency);
  });

  const thisMonth = monthKey(todayISO());
  const target = toDisplay(state.settings.monthlyTarget || 0, state.settings.targetCurrency);
  const thisMonthTotal = months[thisMonth] || 0;
  const thisMonthFunded = thisMonthTotal > 0;

  /* Grace: on the 3rd of the month, an unfunded current month is pending,
     not a broken run. Count back from the last month that could have closed. */
  let cursor = thisMonthFunded ? thisMonth : shiftMonth(thisMonth, -1);
  let current = 0;
  while (months[cursor] > 0) { current++; cursor = shiftMonth(cursor, -1); }

  /* Longest run across everything logged. */
  const keys = Object.keys(months).filter(k => months[k] > 0).sort();
  let longest = 0, run = 0, prev = null;
  keys.forEach(k => {
    run = (prev && shiftMonth(prev, 1) === k) ? run + 1 : 1;
    if (run > longest) longest = run;
    prev = k;
  });

  /* The twelve cells the hero draws: oldest on the left, this month on the right. */
  const cells = [];
  for (let i = 11; i >= 0; i--) {
    const k = shiftMonth(thisMonth, -i);
    const amt = months[k] || 0;
    cells.push({
      key: k,
      amount: amt,
      state: amt <= 0 ? 'miss' : (target && amt < target ? 'part' : 'hit'),
      isNow: k === thisMonth
    });
  }

  const last12 = cells.filter(c => c.amount > 0).length;
  const d = new Date();
  const daysLeft = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate() - d.getDate();

  return {
    months, current, longest, cells, last12,
    consistency: Math.round((last12 / 12) * 100),
    thisMonth, thisMonthTotal, thisMonthFunded, target, daysLeft,
    shortfall: Math.max(0, target - thisMonthTotal)
  };
}

/** Future value of the current habit. An assumption, labelled as one. */
function project(netWorth) {
  const years = Math.max(1, Number(state.settings.projectionYears) || 15);
  const annual = Number(state.settings.assumedAnnualReturn) || 0;
  const r = annual / 100 / 12;
  const n = years * 12;
  const monthly = toDisplay(state.settings.monthlyTarget || 0, state.settings.targetCurrency);

  const series = [];
  let corpus = netWorth, paid = netWorth;
  for (let m = 0; m <= n; m++) {
    if (m > 0) { corpus = corpus * (1 + r) + monthly; paid += monthly; }
    if (m % 12 === 0) series.push({ year: m / 12, total: corpus, paid });
  }
  return { years, annual, monthly, series, final: corpus, totalPaid: paid };
}

/** Keep one net-worth reading per day so the trend chart has something real
    to plot. Nothing is simulated — the chart only ever shows days you opened
    the app. */
function takeSnapshot() {
  const c = compute();
  if (!isFinite(c.netWorth) || c.netWorth === 0) return;
  /* A net worth that leaned on a missing rate is not a reading worth keeping. */
  if (c.fxMisses.length) return;
  /* Nor one that counts a locker full of gold as nothing, nor one leaning on
     the illustrative sample rate. */
  if (c.metalUnpriced.length || c.metalSampled) return;
  const today = todayISO();
  const ccy = state.settings.displayCurrency;
  state.snapshots = (state.snapshots || []).filter(s => s.date !== today);
  state.snapshots.push({
    date: today,
    netWorth: Math.round(c.netWorth),
    contributed: Math.round(c.contributed),
    currency: ccy
  });
  state.snapshots.sort((a, b) => a.date < b.date ? -1 : 1);
  if (state.snapshots.length > 760) state.snapshots = state.snapshots.slice(-760);
  save();
}

/* ------------------------------------------------------------- the tooltip */

const tip = (() => {
  let el = null;
  function node() {
    if (!el) { el = document.createElement('div'); el.className = 'tip'; document.body.appendChild(el); }
    return el;
  }
  return {
    show(html, x, y) {
      const n = node();
      n.innerHTML = html;
      n.classList.add('show');
      const r = n.getBoundingClientRect();
      let left = x + 14, top = y - r.height - 12;
      if (left + r.width > innerWidth - 10) left = x - r.width - 14;
      if (top < 10) top = y + 18;
      n.style.left = Math.max(8, left) + 'px';
      n.style.top = top + 'px';
    },
    hide() { if (el) el.classList.remove('show'); }
  };
})();

function toast(msg) {
  let t = $('#toast');
  if (!t) { t = document.createElement('div'); t.id = 'toast'; t.className = 'toast'; document.body.appendChild(t); }
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(t._h);
  t._h = setTimeout(() => t.classList.remove('show'), 4200);
}

function setFeed(mode, label) {
  const dot = $('#feedDot'), txt = $('#feedText');
  if (!dot || !txt) return;
  dot.className = 'dot ' + (mode === 'working' ? 'working' : mode === 'ok' ? 'live'
    : mode === 'down' ? 'off' : mode === 'partial' ? 'warn' : 'off');
  const newest = Object.values(prices).reduce((a, p) => Math.max(a, p.time || 0), 0);
  const tracked = state.holdings.filter(h => h.symbol && h.manualPrice === null).length;
  txt.textContent = label || (mode === 'ok' ? relTime(newest)
    : mode === 'idle' ? (tracked ? 'No prices yet' : 'Nothing to price')
    : mode === 'down' ? 'Feed down' : relTime(newest));
}

/* ----------------------------------------------------------- chart helpers */

/** Multi-series line chart with a crosshair, a legend and direct end labels. */
function lineChart(opts) {
  const w = opts.width || 680, h = opts.height || 220;
  const pad = { t: 14, r: 56, b: 26, l: 8 };
  const series = opts.series;             /* [{name, colour, points:[{x,label,y}]}] */
  const n = series[0].points.length;
  if (n < 2) return '<div class="empty">Two readings are needed before a trend can be drawn. Open the app on another day and this fills in.</div>';

  const all = series.flatMap(s => s.points.map(p => p.y));
  let lo = Math.min.apply(null, all), hi = Math.max.apply(null, all);
  if (lo === hi) { lo = lo * 0.95; hi = hi * 1.05 || 1; }
  const span = hi - lo;
  lo = Math.max(0, lo - span * 0.12); hi = hi + span * 0.12;

  const px = i => pad.l + (i / (n - 1)) * (w - pad.l - pad.r);
  const py = v => pad.t + (1 - (v - lo) / (hi - lo)) * (h - pad.t - pad.b);

  let g = '';
  /* recessive gridlines, four of them */
  for (let k = 0; k <= 3; k++) {
    const v = lo + (k / 3) * (hi - lo), y = py(v);
    g += `<line class="gridline" x1="${pad.l}" y1="${y.toFixed(1)}" x2="${w - pad.r}" y2="${y.toFixed(1)}"/>`;
    g += `<text class="ax" x="${w - pad.r + 7}" y="${(y + 3.5).toFixed(1)}">${esc(moneyShort(v))}</text>`;
  }

  /* the band between the two series reads as "what the market added" */
  if (opts.band && series.length >= 2) {
    const top = series[0].points.map((p, i) => `${px(i).toFixed(1)},${py(p.y).toFixed(1)}`);
    const bot = series[1].points.map((p, i) => `${px(i).toFixed(1)},${py(p.y).toFixed(1)}`).reverse();
    g += `<polygon points="${top.concat(bot).join(' ')}" fill="${opts.band}" />`;
  }

  series.forEach(s => {
    const d = s.points.map((p, i) => (i ? 'L' : 'M') + px(i).toFixed(1) + ' ' + py(p.y).toFixed(1)).join(' ');
    g += `<path d="${d}" fill="none" stroke="${s.colour}" stroke-width="2"
            stroke-linecap="round" stroke-linejoin="round"${s.dash ? ` stroke-dasharray="${s.dash}"` : ' data-draw="1"'}/>`;
    /* direct end label, so the line names itself without hunting the legend */
    const last = s.points[s.points.length - 1];
    g += `<circle cx="${px(n - 1).toFixed(1)}" cy="${py(last.y).toFixed(1)}" r="3.5"
            fill="${s.colour}" stroke="var(--card)" stroke-width="2"/>`;
  });

  /* x labels: first, middle, last only — never one per point */
  [0, Math.floor((n - 1) / 2), n - 1].filter((v, i, a) => a.indexOf(v) === i).forEach(i => {
    const anchor = i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle';
    g += `<text class="ax" x="${px(i).toFixed(1)}" y="${h - 8}" text-anchor="${anchor}">${esc(series[0].points[i].label)}</text>`;
  });

  g += `<line class="baseline" x1="${pad.l}" y1="${h - pad.b}" x2="${w - pad.r}" y2="${h - pad.b}"/>`;

  /* invisible hover columns drive the crosshair */
  const cols = series[0].points.map((p, i) => {
    const payload = esc(JSON.stringify({
      label: p.label,
      rows: series.map(s => [s.name, moneyShort(s.points[i].y)])
    }));
    return `<rect x="${(px(i) - (w / n) / 2).toFixed(1)}" y="${pad.t}" width="${(w / n).toFixed(1)}"
      height="${h - pad.t - pad.b}" fill="transparent" class="hovcol" data-tip="${payload}"
      data-cx="${px(i).toFixed(1)}"/>`;
  }).join('');

  /* Uniform scaling: with preserveAspectRatio left at its default the chart
     resizes by aspect ratio and the axis text never stretches. */
  return `<svg class="chart" viewBox="0 0 ${w} ${h}"
    role="img" aria-label="${esc(opts.aria || 'Line chart')}" style="width:100%;height:auto">
      <line id="xhair" class="baseline" x1="0" y1="${pad.t}" x2="0" y2="${h - pad.b}"
        stroke="var(--brass)" stroke-dasharray="3 3" opacity="0"/>
      ${g}${cols}
    </svg>`;
}

function wireChartHover(root) {
  $$('.hovcol', root).forEach(c => {
    c.addEventListener('mousemove', ev => {
      let d; try { d = JSON.parse(c.dataset.tip); } catch (e) { return; }
      const svg = c.closest('svg'), hair = $('#xhair', svg);
      if (hair) { hair.setAttribute('x1', c.dataset.cx); hair.setAttribute('x2', c.dataset.cx); hair.setAttribute('opacity', '1'); }
      tip.show('<b>' + esc(d.label) + '</b><dl>' +
        d.rows.map(r => '<dt>' + esc(r[0]) + '</dt><dd>' + esc(r[1]) + '</dd>').join('') +
        '</dl>', ev.clientX, ev.clientY);
    });
    c.addEventListener('mouseleave', () => {
      tip.hide();
      const hair = $('#xhair', c.closest('svg'));
      if (hair) hair.setAttribute('opacity', '0');
    });
  });
}

/* --------------------------------------------------------------- rendering */

function render() {
  const c = compute();
  renderFxWarning(c);
  renderRail(c);
  renderHero(c);
  renderNudge(c);
  renderBooks(c);
  renderMetals(c);
  renderAllocation(c);
  renderTrend(c);
  renderProjection(c);
  renderContributions(c);
  renderFooter(c);
  renderDashboard(c);
  /* Money, health, goals and calculators live in features.js. Fenced, so a
     problem there can never stop the ledger drawing. */
  if (typeof renderExtras === 'function') {
    try { renderExtras(c); } catch (e) { console.error('Extras:', e); }
  }
  wireChartHover(document);
}

/** When a rate is missing, the figures on screen are not in one currency.
    That has to be said out loud, not buried. */
function renderFxWarning(c) {
  const box = $('#fxWarn');
  if (!box) return;
  if (!c.fxMisses.length) { box.hidden = true; box.innerHTML = ''; return; }
  box.hidden = false;
  box.innerHTML = `<div class="nudge" style="border-left-color:var(--loss)">
    <div class="nudge-ico" aria-hidden="true">!</div>
    <div><h3>Exchange rates have not loaded, so these totals are not comparable</h3>
    <p>No rate was available for ${esc(c.fxMisses.join(', '))}. Amounts in those currencies are being
       shown at their face value instead of converted, which makes every total on this page wrong.
       Figures are not being saved to your history until rates come back.</p>
    <div style="display:flex;gap:9px;flex-wrap:wrap;margin-top:11px">
      <button class="ctl" id="fxRetry">Try fetching rates again</button>
      <button class="ctl primary" id="fxManual">Enter a rate by hand</button>
    </div></div></div>`;
  const mb = $('#fxManual');
  if (mb) mb.addEventListener('click', () => openSettings('rates'));
  const r = $('#fxRetry');
  if (r) r.addEventListener('click', async () => {
    r.disabled = true; r.textContent = 'Fetching';
    const got = await refreshFx();
    toast(got ? 'Rates loaded.' : 'Still no answer from either rate source.');
    render();
  });
}

function renderRail(c) {
  $('#ccyPick').value = state.settings.displayCurrency;
  const b = $('#authBtn');
  if (!db) { b.textContent = 'Local only'; b.disabled = true; b.title = 'Add your Firebase keys to firebase-config.js to sync across devices'; }
  else if (user) { b.textContent = 'Sign out'; b.disabled = false; b.title = 'Signed in as ' + (user.email || user.uid); }
  else { b.textContent = 'Sign in'; b.disabled = false; b.title = 'Sync this ledger across your devices'; }
  setFeed(Object.keys(prices).length ? 'ok' : 'idle');
}

function renderHero(c) {
  const s = c.streak;
  const n = s.current;

  const words = ['no months yet', 'one month', 'two months', 'three months', 'four months', 'five months',
                 'six months', 'seven months', 'eight months', 'nine months', 'ten months', 'eleven months', 'twelve months'];
  const phrase = n === 0 ? 'Start the run' : (n <= 12 ? words[n] : n + ' months');

  $('#heroLine').innerHTML = n === 0
    ? 'Start the run <em>this month.</em>'
    : esc(phrase) + ',<br><em>unbroken.</em>';

  $('#heroEyebrow').textContent = n === 0
    ? 'Nothing logged yet'
    : 'Your investing run, ' + monthLabel(s.cells[0].key) + ' to ' + monthLabel(s.thisMonth);

  $('#heroSub').innerHTML = n === 0
    ? 'Log the first investment and this becomes a chain you will not want to break.'
    : 'Longest run so far ' + s.longest + ' month' + (s.longest === 1 ? '' : 's') +
      '. You funded ' + s.last12 + ' of the last 12 months, which is a ' + s.consistency + '% record.';

  $('#chain').innerHTML = s.cells.map(cell => {
    const label = monthLabel(cell.key);
    const t = esc(JSON.stringify({ label: label, amount: cell.amount, st: cell.state }));
    return `<button class="lnk ${cell.state === 'miss' ? '' : cell.state} ${cell.isNow ? 'now' : ''}"
      data-month="${cell.key}" data-cell="${t}"
      aria-label="${esc(label)}: ${cell.amount > 0 ? money(cell.amount) : 'nothing logged'}">
      <i aria-hidden="true"></i><b>${MONTH_SHORT[Number(cell.key.slice(5)) - 1].charAt(0)}</b></button>`;
  }).join('');

  /* The one orchestrated moment on load: the chain forges, link by link. */
  const chainEl = $('#chain');
  if (!ANIM.chainForged && !reducedMotion()) {
    ANIM.chainForged = true;
    chainEl.classList.add('forging');
    $$('#chain .lnk').forEach((b, i) => {
      b.querySelector('i').style.animationDelay = (i * 0.045) + 's';
      b.querySelector('b').style.animationDelay = (i * 0.045 + 0.12) + 's';
    });
    setTimeout(() => chainEl.classList.remove('forging'), 1500);
  }

  /* A month funded during this session is stamped once, then left alone. */
  if (ANIM.justFunded) {
    const cell = $('#chain .lnk[data-month="' + ANIM.justFunded + '"]');
    ANIM.justFunded = null;
    if (cell && !reducedMotion()) {
      cell.classList.add('just-funded');
      setTimeout(() => cell.classList.remove('just-funded'), 820);
    }
  }
  if (ANIM.celebrate) { ANIM.celebrate = 0; setTimeout(celebrate, 150); }

  $$('#chain .lnk').forEach(b => {
    b.addEventListener('mouseenter', ev => {
      const d = JSON.parse(b.dataset.cell);
      const verdict = d.st === 'hit' ? 'Target met' : d.st === 'part' ? 'Below target' : 'Nothing logged';
      tip.show('<b>' + esc(d.label) + '</b><dl><dt>Invested</dt><dd>' +
        esc(d.amount > 0 ? money(d.amount) : '—') + '</dd><dt>Status</dt><dd>' + esc(verdict) + '</dd></dl>',
        ev.clientX, ev.clientY);
    });
    b.addEventListener('mouseleave', tip.hide);
    b.addEventListener('click', () => openContribution(null, b.dataset.month));
  });

  const dayTxt = c.dayMove === 0 ? ''
    : `<div class="delta ${c.dayMove >= 0 ? 'up' : 'down'}">${c.dayMove >= 0 ? '▲' : '▼'} ${esc(money(Math.abs(c.dayMove)))} today</div>`;

  $('#figures').innerHTML = `
    <div class="fig"><dt>Net worth</dt>
      <dd class="num" id="figNet">${esc(moneyShort(c.netWorth))}</dd>
      <div class="delta" style="color:var(--ink-dim)" id="figNetFull">${esc(money(c.netWorth))}</div></div>
    <div class="fig"><dt>Money you put in</dt>
      <dd class="num" id="figIn">${esc(moneyShort(c.contributed))}</dd>
      <div class="delta" style="color:var(--ink-dim)">${state.contributions.length} entries logged</div></div>
    <div class="fig"><dt>What the market added</dt>
      <dd class="num ${c.marketGain >= 0 ? 'up' : 'down'}" id="figGain">${esc((c.marketGain >= 0 ? '+' : '−') + moneyShort(Math.abs(c.marketGain)))}</dd>
      <div class="delta ${c.marketGain >= 0 ? 'up' : 'down'}">${esc(pct(c.marketGainPct))} on invested cost</div>
      ${dayTxt}</div>`;

  /* The figures roll from what they were showing to what they now are, so a
     currency switch or a fresh quote reads as a change, not a redraw. */
  rollFigure('figNet',     c.netWorth,    v => moneyShort(v));
  rollFigure('figNetFull', c.netWorth,    v => money(v));
  rollFigure('figIn',      c.contributed, v => moneyShort(v));
  rollFigure('figGain',    c.marketGain,  v => (v >= 0 ? '+' : '\u2212') + moneyShort(Math.abs(v)));

  const share = Math.round(c.disciplineShare);
  $('#reframe').innerHTML = c.contributed <= 0
    ? 'Log what you invest each month and this line will show how much of your net worth you built on purpose.'
    : `<b>${share}%</b> of your net worth is money you decided to save. The market handled the rest — ` +
      `and it only had something to work with because you kept showing up.`;

  const g = state.settings.goal;
  if (g && g.amount > 0) {
    $('#goalWrap').hidden = false;
    const bar = $('#goalBar');
    bar.style.width = c.goalPct.toFixed(1) + '%';
    if (!ANIM.goalFilled) { ANIM.goalFilled = true; bar.classList.add('goal-fill-in'); }
    $('#goalText').innerHTML = esc(g.label) + ' — ' + esc(moneyShort(c.netWorth)) + ' of ' +
      esc(moneyShort(toDisplay(g.amount, g.currency))) + ' (' + c.goalPct.toFixed(1) + '%)';
  } else { $('#goalWrap').hidden = true; }
}

function renderNudge(c) {
  const s = c.streak;
  const box = $('#nudge');
  let ico = '◆', head = '', body = '', cta = 'Log an investment';

  const marketDown = c.marketGain < 0 || (c.dayMove < 0 && Math.abs(c.dayMove) > c.netWorth * 0.005);

  if (!state.contributions.length) {
    head = 'Nothing logged yet';
    body = 'Log one investment and the run starts at one month. The chain above is the whole point of this ledger.';
  } else if (s.thisMonthFunded && s.shortfall <= 0) {
    ico = '✓';
    head = monthLabel(s.thisMonth) + ' is funded';
    body = 'You put in ' + money(s.thisMonthTotal) + ' this month, which clears your ' +
           money(s.target) + ' target. The run stands at ' + s.current + ' month' + (s.current === 1 ? '' : 's') + '.';
    cta = 'Log another investment';
  } else if (s.thisMonthFunded) {
    head = money(s.shortfall) + ' short of this month’s target';
    body = 'You have logged ' + money(s.thisMonthTotal) + ' of ' + money(s.target) + '. ' +
           s.daysLeft + ' day' + (s.daysLeft === 1 ? '' : 's') + ' left in the month.';
    cta = 'Top it up';
  } else if (marketDown) {
    /* Deliberately not "your portfolio is down". Down months are when the
       habit pays, so the copy talks about what the money buys, not the loss. */
    head = 'Prices are lower than your average cost';
    body = 'That means this month’s ' + money(s.target) + ' buys more than it did when you were up. ' +
           s.daysLeft + ' day' + (s.daysLeft === 1 ? '' : 's') + ' left to keep the run going.';
  } else if (s.current > 0) {
    head = monthLabel(s.thisMonth) + ' is still open';
    body = money(s.target) + ' keeps the run at ' + (s.current + 1) + ' month' + (s.current + 1 === 1 ? '' : 's') +
           '. ' + s.daysLeft + ' day' + (s.daysLeft === 1 ? '' : 's') + ' left.';
  } else {
    head = 'The run ended at ' + s.longest;
    body = 'No blame in it. One investment this month puts the count back at one, and the longest run on record stays yours.';
  }

  box.innerHTML = `<div class="nudge-ico" aria-hidden="true">${ico}</div>
    <div><h3>${esc(head)}</h3><p>${esc(body)}</p>
    <button class="ctl primary" id="nudgeCta">${esc(cta)}</button></div>`;
  $('#nudgeCta').addEventListener('click', () => openContribution());
}

/** The exact rate in play between two currencies, written out in full. */
function rateLine(from, to) {
  const r = convert(1, from, to);
  const fs = (CURRENCIES[from] || {}).symbol || (from + ' ');
  const ts = (CURRENCIES[to]   || {}).symbol || (to + ' ');
  const dp = r >= 100 ? 2 : r >= 1 ? 4 : 6;
  return ts + r.toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp })
       + ' per ' + fs + '1';
}

/** One panel per market. Everything inside a panel is in that market's own
    currency, unconverted. The conversion happens once, in the strip at the
    foot of the panel, where the book joins your net worth - and that strip
    names the rate it used. */
function renderBooks(c) {
  const host = $('#books');
  if (!c.books.length) {
    host.innerHTML = `<div class="panel"><div class="empty"><b>No holdings yet</b>
      Indian symbols end in <b>.NS</b> or <b>.BO</b> and are counted in rupees.
      US symbols are counted in dollars. Each market gets its own section.<br><br>
      <button class="ctl primary" onclick="window.__thodar.openHolding()">Add a holding</button></div></div>`;
    return;
  }
  host.innerHTML = c.books.map(bk => bookPanel(bk, c)).join('');
  $$('[data-edit-holding]').forEach(b =>
    b.addEventListener('click', () => openHolding(b.dataset.editHolding)));
}

function bookPanel(bk, c) {
  const cy = bk.currency;
  const m  = v => money(v, cy);
  const m2 = v => money(v, cy, 2);
  const up = bk.gain >= 0;

  const body = bk.rows.map(r => {
    const h = r.holding, p = r.price;
    const mag = Math.min(100, Math.abs(r.gainBookPct)) / 2;
    const rowUp = r.gainBook >= 0;
    const srcChip = p.source === 'manual'
      ? '<span class="chip">Set by hand</span>'
      : p.source === 'sample'
        ? '<span class="chip stale">Sample price</span>'
        : p.source === 'cost'
          ? '<span class="chip stale">No quote</span>'
          : p.source === 'nav'
            ? '<span class="chip">NAV ' + esc(p.navDate || '') + '</span>'
            : p.source === 'file'
              ? '<span class="chip stale">Price from broker file' + (p.fileDate ? ' ' + esc(p.fileDate) : '') + '</span>'
              : (p.delay ? '<span class="chip">' + p.delay + 'm delayed</span>' : '');
    return `<tr>
      <td>
        <div class="sym">${esc(h.symbol || h.name)}</div>
        <div class="sym-name">${h.symbol && h.name && h.name !== h.symbol ? esc(h.name) : esc(h.isin || h.type || '')}${h.note ? ' · ' + esc(h.note) : ''}</div>
        <div style="margin-top:5px;display:flex;gap:6px;flex-wrap:wrap">
          <span class="chip"><i style="background:${classColour(h.assetClass, c)}"></i>${esc(h.type || h.assetClass)}</span>
          ${h.account ? '<span class="chip acct">' + esc(h.account) + '</span>' : ''}
          ${srcChip}
        </div>
      </td>
      <td class="num">${esc(groupNumber(h.quantity, 'western', 4))}</td>
      <td class="num">${esc(m2(convert(h.avgCost, h.currency, cy)))}</td>
      <td class="num ${tickClass(h.symbol, p.price)}">${esc(m2(p.price))}
        ${r.dayPct !== null ? `<div class="sym-name ${r.dayPct >= 0 ? 'up' : 'down'}">${esc(pct(r.dayPct, 2))} today</div>` : ''}</td>
      <td class="num">${esc(m(r.valueBook))}</td>
      <td>
        <div class="pl">
          <span class="pl-bar" aria-hidden="true"><span class="${rowUp ? 'up' : 'down'}" style="width:${mag.toFixed(1)}%"></span></span>
          <span class="${rowUp ? 'up' : 'down'} num">${esc((rowUp ? '+' : '−') + moneyShort(Math.abs(r.gainBook), cy))}
            <div class="sym-name ${rowUp ? 'up' : 'down'}">${esc(pct(r.gainBookPct))}</div></span>
        </div>
      </td>
      <td><button class="ctl quiet" data-edit-holding="${h.id}" aria-label="Edit ${esc(h.symbol || h.name)}">Edit</button></td>
    </tr>`;
  }).join('');

  const roll = !bk.converts
    ? `<div class="book-roll">Already in ${esc(cy)}, so it enters your net worth as it stands.</div>`
    : bk.rateKnown
      ? `<div class="book-roll">Enters your net worth as <b>${esc(money(bk.valueInDisplay))}</b>,
           converted at ${esc(rateLine(cy, state.settings.displayCurrency))}
           <span style="color:var(--ink-dim)">· ${esc(rateSource(cy, state.settings.displayCurrency))}</span></div>`
      : `<div class="book-roll missing">No ${esc(cy)} to ${esc(state.settings.displayCurrency)} rate has loaded,
           so this book cannot be counted into your net worth yet.</div>`;

  const dayLine = bk.day
    ? ` <span class="${bk.day >= 0 ? 'up' : 'down'}">${bk.day >= 0 ? '▲' : '▼'} ${esc(m(Math.abs(bk.day)))} today</span>`
    : '';

  return `<div class="panel book">
    <div class="book-head">
      <h3>${esc(bk.label)}</h3>
      <span class="book-ccy">${esc((CURRENCIES[cy] || {}).symbol || cy)} ${esc(cy)}</span>
      <p>${esc(bk.note)}${dayLine}</p>
    </div>
    <div class="scroll-x">
      <table class="ledger">
        <thead><tr>
          <th scope="col">Holding</th><th scope="col">Quantity</th><th scope="col">Avg cost</th>
          <th scope="col">Price</th><th scope="col">Value</th><th scope="col">Gain or loss</th>
          <th scope="col"><span class="sr">Actions</span></th>
        </tr></thead>
        <tbody>${body}</tbody>
        <tfoot><tr>
          <td>${bk.rows.length} holding${bk.rows.length === 1 ? '' : 's'}</td>
          <td></td>
          <td class="num"><span class="foot-k">Invested</span>${esc(m(bk.invested))}</td>
          <td></td>
          <td class="num"><span class="foot-k">Now worth</span>${esc(m(bk.value))}</td>
          <td class="num ${up ? 'up' : 'down'}"><span class="foot-k">Gain or loss</span>
            ${esc((up ? '+' : '−') + m(Math.abs(bk.gain)))}
            <span style="font-size:12px">(${esc(pct(bk.gainPct))})</span></td>
          <td></td>
        </tr></tfoot>
      </table>
    </div>
    ${roll}
  </div>`;
}

function classColour(name, c) {
  const list = (c && c.allocation ? c.allocation.map(a => a.name) : []);
  const ordered = ASSET_CLASS_ORDER.filter(k => list.indexOf(k) !== -1)
    .concat(list.filter(k => ASSET_CLASS_ORDER.indexOf(k) === -1).sort());
  const i = ordered.indexOf(name);
  return SERIES[(i < 0 ? 0 : i) % SERIES.length];
}

/* ---------------------------------------------------- gold and silver */

/** Weight, written the way a jeweller writes it. */
function grams(g) {
  if (!g) return '0 g';
  if (g >= 1000) return groupNumber(g / 1000, 'western', 3) + ' kg';
  return groupNumber(g, 'western', g < 10 ? 3 : (g < 100 ? 2 : 1)) + ' g';
}

/** The price board for one metal: a headline rate per gram, the purity ladder
    beneath it, and a line that says exactly where the number came from. */
function metalCard(metal, c) {
  const r = c.metalPrice[metal];
  const name = METAL_LABEL[metal];
  const list = PURITIES[metal];
  const head = list[0];                       /* 999 for both metals */
  const cy = state.settings.displayCurrency;

  if (!r) {
    return `<div class="metal-card">
      <div class="metal-top"><h3>${esc(name)}</h3>
        <span class="chip stale">No rate yet</span></div>
      <div class="metal-none">No spot price has loaded and you have not set a rate
        by hand, so ${esc(name.toLowerCase())} cannot be valued.
        <button class="ctl quiet" data-metal-rate="${esc(metal)}">Set the rate yourself</button></div>
    </div>`;
  }

  const dp = r.perGram >= 1000 ? 0 : 2;
  const ladder = list.map(p => {
    const v = r.perGram * p.fine;
    return `<div class="purity-row${p.k === head.k ? ' lead' : ''}">
      <span class="purity-k">${esc(p.label)}</span>
      <span class="purity-v num">${esc(money(v, cy, v >= 1000 ? 0 : 2))}<i>/g</i></span>
    </div>`;
  }).join('');

  /* Day move only means something against a fetched close. A hand-set rate has
     nothing to compare against, and pretending otherwise would be invention. */
  let move = '';
  if (!r.manual && r.prevPerGram > 0) {
    const d = ((r.perGram - r.prevPerGram) / r.prevPerGram) * 100;
    if (Math.abs(d) >= 0.005) {
      move = `<span class="metal-move ${d >= 0 ? 'up' : 'down'}">${d >= 0 ? '▲' : '▼'} ${esc(pct(d, 2))} today</span>`;
    }
  }

  const bulk = metal === 'silver'
    ? money(r.perGram * head.fine * 1000, cy, 0) + ' per kg'
    : money(r.perGram * head.fine * 10, cy, 0) + ' per 10 g';

  const prov = r.sample
    ? `Illustrative figure so the board is not blank &mdash; <b>not a quote</b>.
       A real spot price replaces it the moment a relay answers, or set your own rate above.`
    : r.manual
    ? `Your own rate: ${esc(money(r.entered, r.enteredIn, r.entered >= 1000 ? 0 : 2))}
       ${esc(RATE_UNITS[r.unit].label)} at ${esc(purityOf(metal, r.purity).label)}`
    : `${esc(money(r.usdPerOz, 'USD', 2))} per troy ounce
       <span class="metal-sym">${esc(r.symbol)}</span>
       ${cy === 'USD' ? '' : '· ' + esc(rateLine('USD', cy))}
       · ${esc(relTime(r.time))}`;

  const held = c.metalGrams[metal];

  return `<div class="metal-card ${esc(metal)}">
    <div class="metal-top">
      <h3>${esc(name)}</h3>
      ${r.manual ? '<span class="chip">Rate set by hand</span>'
                 : r.sample ? '<span class="chip stale">Sample rate</span>'
                 : '<span class="chip">International spot</span>'}
    </div>
    <div class="metal-big">
      <span class="num">${esc(money(r.perGram * head.fine, cy, dp))}</span>
      <span class="metal-unit">per gram<br>${esc(head.label)}</span>
      ${move}
    </div>
    <div class="purity-ladder">${ladder}</div>
    <div class="metal-foot">
      <span>${esc(bulk)}</span>
      <button class="ctl quiet" data-metal-rate="${esc(metal)}">${r.manual ? 'Change your rate' : 'Use your own rate'}</button>
    </div>
    <div class="metal-prov">${prov}</div>
    ${held ? `<div class="metal-held">You hold ${esc(grams(held))} of ${esc(name.toLowerCase())}</div>` : ''}
  </div>`;
}

function renderMetals(c) {
  const box = $('#metalBoard');
  if (box) {
    box.innerHTML = metalCard('gold', c) + metalCard('silver', c);
    /* Wired here, before any early return, so the "use your own rate" button
       works even when nothing is held yet. */
    $$('[data-metal-rate]', box).forEach(b =>
      b.addEventListener('click', () => openMetalRate(b.getAttribute('data-metal-rate'))));
  }

  const warn = $('#metalWarn');
  if (warn) {
    if (c.metalUnpriced.length) {
      warn.hidden = false;
      warn.innerHTML = `<div class="book-roll missing">You hold
        ${esc(c.metalUnpriced.join(' and ').toLowerCase())} that has no rate, so it is
        counted as nothing and your net worth is understated. Set a rate on the
        card above and it will be counted. History is not being written until then.</div>`;
    } else { warn.hidden = true; warn.innerHTML = ''; }
  }

  const body = $('#metalBody');
  if (!body) return;
  const foot = $('#metalFoot');

  if (!state.metals.length) {
    body.innerHTML = `<tr><td colspan="5">
      <div class="empty">Nothing recorded yet. Add the gold and silver you actually hold —
      by weight and purity, not by a rupee figure that goes stale — and it will be
      revalued every time the rate moves.
      <button class="ctl primary" onclick="window.__thodar.openMetal()">Add metal you hold</button>
      </div></td></tr>`;
    if (foot) foot.innerHTML = '';
    return;
  }

  const cy = state.settings.displayCurrency;
  const rows = state.metals.map(computeMetal)
    .sort((a, b) => b.value - a.value || b.grams - a.grams);

  body.innerHTML = rows.map(r => {
    const m = r.item;
    return `<tr>
      <td>
        <div class="sym">${esc(m.name || METAL_LABEL[r.metal])}</div>
        <div class="sym-name">${esc(r.purity.label)}${m.note ? ' · ' + esc(m.note) : ''}</div>
        <div style="margin-top:5px"><span class="chip"><i style="background:${classColour(METAL_LABEL[r.metal], c)}"></i>${esc(METAL_LABEL[r.metal])}</span></div>
      </td>
      <td class="num">${esc(grams(r.grams))}
        <div class="sym-name">${esc(grams(r.fineGrams))} pure</div></td>
      <td class="num">${r.known ? esc(money(r.perGramAtPurity, cy, r.perGramAtPurity >= 1000 ? 0 : 2)) + '<i style="color:var(--ink-dim);font-style:normal">/g</i>' : '<span class="chip stale">No rate</span>'}</td>
      <td class="num">${r.known ? esc(money(r.value, cy, 0)) : '—'}</td>
      <td><button class="ctl quiet" data-edit-metal="${esc(m.id)}" aria-label="Edit ${esc(m.name || METAL_LABEL[r.metal])}">Edit</button></td>
    </tr>`;
  }).join('');

  const totG = c.metalGrams.gold, totS = c.metalGrams.silver;
  const bits = [];
  if (totG) bits.push(grams(totG) + ' gold');
  if (totS) bits.push(grams(totS) + ' silver');
  if (foot) {
    foot.innerHTML = `<tr>
      <td>${esc(bits.join(' · '))}</td>
      <td class="num"><span class="foot-k">Pure content</span>${
        esc(grams(rows.reduce((a, r) => a + r.fineGrams, 0)))}</td>
      <td></td>
      <td class="num"><span class="foot-k">Worth today</span>${esc(money(c.metalTotal, cy, 0))}</td>
      <td></td>
    </tr>`;
  }

  $$('[data-edit-metal]', body).forEach(b =>
    b.addEventListener('click', () => openMetal(b.getAttribute('data-edit-metal'))));
}

function renderAllocation(c) {
  const box = $('#alloc');
  if (!c.allocation.length) {
    box.innerHTML = '<div class="empty">Add a holding or an asset and the split shows here.</div>';
    $('#ccySplit').innerHTML = '';
    return;
  }
  const max = c.allocation[0].pct || 1;
  const grow = (!ANIM.allocGrown && !reducedMotion()) ? 'growing' : '';
  ANIM.allocGrown = true;
  box.innerHTML = c.allocation.map((a, i) => {
    const col = classColour(a.name, c);
    return `<div class="alloc-row">
      <div class="alloc-name"><i style="background:${col}"></i>${esc(a.name)}</div>
      <div class="alloc-val num">${esc(moneyShort(a.value))}<em>${a.pct.toFixed(1)}%</em></div>
      <div class="alloc-track"><span class="${grow}" style="width:${((a.pct / max) * 100).toFixed(1)}%;background:${col};animation-delay:${(i * 0.06).toFixed(2)}s"></span></div>
    </div>`;
  }).join('');

  $('#ccySplit').innerHTML = c.currencies.length < 2 ? '' :
    `<div style="margin-top:22px;padding-top:18px;border-top:1px solid var(--rule)">
      <div style="font-size:13px;color:var(--ink-dim);margin-bottom:11px">
        Your assets sit in ${c.currencies.length} currencies. Shown in ${esc(state.settings.displayCurrency)},
        so a move in the exchange rate moves these figures too.</div>
      ${c.currencies.map(x => `<div class="alloc-row" style="margin-bottom:9px">
        <div class="alloc-name">${esc(x.code)} · ${esc((CURRENCIES[x.code] || {}).name || '')}</div>
        <div class="alloc-val num">${esc(moneyShort(x.value))}<em>${x.pct.toFixed(1)}%</em></div>
      </div>`).join('')}
    </div>`;
}

function renderTrend(c) {
  const snaps = (state.snapshots || []).filter(s => s.currency === state.settings.displayCurrency);
  const box = $('#trend');
  if (snaps.length < 2) {
    box.innerHTML = `<div class="empty"><b>The trend starts filling today</b>
      This chart only plots readings taken on days you actually opened the ledger — nothing is estimated or back-filled.
      ${snaps.length === 1 ? 'One reading so far.' : ''}</div>`;
    $('#trendLegend').innerHTML = '';
    return;
  }
  const take = snaps.slice(-120);
  box.innerHTML = lineChart({
    height: 230,
    band: 'rgba(83,197,86,0.10)',
    aria: 'Net worth and money invested over time',
    series: [
      { name: 'Net worth', colour: '#338ced',
        points: take.map(s => ({ label: s.date, y: s.netWorth })) },
      { name: 'Money you put in', colour: 'var(--brass)', dash: '5 4',
        points: take.map(s => ({ label: s.date, y: s.contributed })) }
    ]
  });
  animateChart('#trend', 'trend');
  $('#trendLegend').innerHTML =
    `<span><i class="line" style="background:#338ced"></i>Net worth</span>
     <span><i class="line" style="background:var(--brass)"></i>Money you put in</span>
     <span><i style="background:rgba(83,197,86,0.35)"></i>The gap is what the market added</span>`;
}

function renderProjection(c) {
  const p = project(c.netWorth);
  $('#projBox').innerHTML = lineChart({
    height: 210,
    band: 'rgba(83,197,86,0.10)',
    aria: 'Projected value if the current monthly habit continues',
    series: [
      { name: 'If you keep this up', colour: '#338ced',
        points: p.series.map(s => ({ label: '+' + s.year + 'y', y: s.total })) },
      { name: 'Your contributions alone', colour: 'var(--brass)', dash: '5 4',
        points: p.series.map(s => ({ label: '+' + s.year + 'y', y: s.paid })) }
    ]
  });
  animateChart('#projBox', 'proj');
  $('#projLegend').innerHTML =
    `<span><i class="line" style="background:#338ced"></i>If you keep this up</span>
     <span><i class="line" style="background:var(--brass)"></i>Your contributions alone</span>`;

  $('#projNote').innerHTML =
    `Keeping up ${esc(money(p.monthly))} a month for ${p.years} years, at an assumed
     ${p.annual}% a year, reaches <b style="color:var(--brass)">${esc(moneyShort(p.final))}</b> — of which
     ${esc(moneyShort(p.totalPaid))} is money you put in yourself.
     <br><span style="color:var(--ink-dim)">That return is an assumption you set, not a forecast and not a promise.
     Real markets do not deliver a steady rate. Change it in Settings.</span>`;
}

function renderContributions(c) {
  const list = (state.contributions || []).slice().sort((a, b) => a.date < b.date ? 1 : -1).slice(0, 14);
  const box = $('#contribBody');
  if (!list.length) {
    $('#contribWrap').innerHTML = `<div class="empty"><b>No investments logged</b>
      This is the list the streak is built from. Log one each time you invest.<br><br>
      <button class="ctl primary" onclick="window.__thodar.openContribution()">Log an investment</button></div>`;
    return;
  }
  box.innerHTML = list.map(x => `<tr>
    <td><div class="sym">${esc(x.destination || 'Investment')}</div>
        <div class="sym-name">${esc(x.date)}${x.note ? ' · ' + esc(x.note) : ''}</div></td>
    <td class="num">${esc(money(x.amount, x.currency))}</td>
    <td class="num" style="color:var(--ink-dim)">${esc(x.currency)}</td>
    <td><button class="ctl quiet" data-edit-contrib="${x.id}">Edit</button></td>
  </tr>`).join('');
  $$('[data-edit-contrib]').forEach(b =>
    b.addEventListener('click', () => openContribution(b.dataset.editContrib)));
}

function renderFooter(c) {
  const newest = Object.values(prices).reduce((a, p) => Math.max(a, p.time || 0), 0);
  const usingSamples = c.rows.some(r => r.price.source === 'sample');
  const sampleNote = usingSamples ? `
    <p style="color:var(--brass)">Some rows are still showing <b>sample prices</b> from the seed file,
       not real quotes. They are marked in the table, and a live price replaces them the moment one
       arrives. Replace the sample holdings with your own and they disappear.</p>` : '';

  const offDisk = location.protocol === 'file:' ? `
    <p style="color:var(--brass)">You opened this file directly, so the browser will not let it
       reach the price feed. Everything else works: your streak, your net worth, currencies, and any
       price you set by hand. For live quotes, serve the folder
       (<b>python3 -m http.server 8777</b>) or put it on Firebase Hosting.</p>` : '';

  $('#foot').innerHTML = offDisk + sampleNote + `
    <p>Prices come from Yahoo Finance's public endpoint through a public relay, because Firebase's free plan
       has no server to put in between. They are <b>unofficial and delayed</b> — NSE and BSE quotes
       typically run about 15 minutes behind, and some symbols will not resolve at all.
       Treat every figure here as indicative. Your broker's statement is the record.</p>
    <p>Exchange rates: ${esc(fx.source || 'cached')}${fx.time ? ', updated ' + esc(relTime(fx.time)) : ''}${
      currenciesInUse().some(rateIsManual)
        ? ' — set by hand for ' + esc(currenciesInUse().filter(rateIsManual).join(', '))
        : ''}.
       Prices last updated ${esc(relTime(newest))}.
       ${db ? (user ? 'Synced to your Firebase project.' : 'Sign in to sync across devices.')
            : 'Stored in this browser only — add your Firebase keys to sync.'}</p>
    <p>A personal record-keeping tool. Nothing here is investment advice or a recommendation to buy or sell anything.</p>`;
}

/* ------------------------------------------------------------------ modals */

function openModal(id) {
  const m = $(id);
  m.classList.add('show');
  const f = m.querySelector('input,select,textarea,button');
  if (f) setTimeout(() => f.focus(), 60);
}
function closeModal(id) { $(id).classList.remove('show'); }

function ccyOptions(sel) {
  return Object.keys(CURRENCIES).map(k =>
    `<option value="${k}"${k === sel ? ' selected' : ''}>${k} — ${esc(CURRENCIES[k].name)}</option>`).join('');
}
function classOptions(sel) {
  return ASSET_CLASS_ORDER.map(k =>
    `<option value="${esc(k)}"${k === sel ? ' selected' : ''}>${esc(k)}</option>`).join('');
}

/** Add or edit a market-priced holding. `preset` comes from the type picker:
    { type, cls, ccy, mf (units and NAV wording), symPh, namePh }. */
function openHolding(id, preset) {
  const h = id ? state.holdings.find(x => x.id === id) : null;
  const pr = preset || {};
  const type = h ? h.type : (pr.type || '');
  const mf = h ? (/fund|mf/i.test(h.type) || (!h.symbol && /^INF/.test(h.isin))) : !!pr.mf;
  const accounts = Array.from(new Set(state.holdings.map(x => x.account).filter(Boolean))).sort();
  $('#holdingTitle').textContent = h ? 'Edit ' + (type || 'holding') : 'Add ' + (type || 'a holding');
  $('#holdingForm').innerHTML = `
    <div class="field-row">
      <div class="field"><label for="hSym">${mf ? 'Symbol (optional)' : 'Symbol'}</label>
        <input id="hSym" value="${esc(h ? h.symbol : '')}" placeholder="${esc(pr.symPh || (mf ? 'Leave empty for most funds' : 'RELIANCE.NS'))}" autocomplete="off">
        <div class="hint">${mf ? 'Funds are priced by their <b>ISIN</b> from the AMFI NAV table. A symbol is only needed for an ETF.'
          : 'NSE ends in <b>.NS</b>, BSE in <b>.BO</b>. US symbols have no suffix. Crypto is like <b>BTC-USD</b>.'}</div></div>
      <div class="field"><label for="hName">${mf ? 'Scheme name' : 'Name'}</label>
        <input id="hName" value="${esc(h ? h.name : '')}" placeholder="${esc(pr.namePh || (mf ? 'Parag Parikh Flexi Cap - Direct Growth' : 'Reliance Industries'))}"></div>
    </div>
    <div class="field-row">
      <div class="field"><label for="hQty">${mf ? 'Units held' : 'Quantity'}</label>
        <input id="hQty" type="number" step="any" value="${h ? h.quantity : ''}" placeholder="${mf ? '1250.375' : '40'}"></div>
      <div class="field"><label for="hCost">${mf ? 'Average NAV you paid' : 'Average cost per unit'}</label>
        <input id="hCost" type="number" step="any" value="${h ? h.avgCost : ''}" placeholder="${mf ? '62.40' : '2380'}"></div>
    </div>
    <div class="field-row">
      <div class="field"><label for="hIsin">ISIN${mf ? '' : ' (optional)'}</label>
        <input id="hIsin" value="${esc(h ? h.isin : '')}" placeholder="${mf ? 'INF879O01027' : 'INE002A01018'}" autocomplete="off" style="text-transform:uppercase">
        <div class="hint">On every statement. A broker sync matches on it, so the same stock is never added twice.</div></div>
      <div class="field"><label for="hAcct">Broker account (optional)</label>
        <input id="hAcct" list="hAcctList" value="${esc(h ? h.account : (pr.account || ''))}" placeholder="Zerodha">
        <datalist id="hAcctList">${accounts.concat(BROKER_NAMES.filter(b => accounts.indexOf(b) < 0)).map(a => `<option value="${esc(a)}">`).join('')}</datalist></div>
    </div>
    <div class="field-row">
      <div class="field"><label for="hCcy">Currency it trades in</label>
        <div class="ctl-wrap" style="width:100%"><select id="hCcy" style="width:100%">${ccyOptions(h ? h.currency : (pr.ccy || 'INR'))}</select></div></div>
      <div class="field"><label for="hClass">Asset class</label>
        <div class="ctl-wrap" style="width:100%"><select id="hClass" style="width:100%">${classOptions(h ? h.assetClass : (pr.cls || 'Indian equity'))}</select></div></div>
    </div>
    <div class="field"><label for="hManual">${mf ? 'NAV set by hand (optional)' : 'Price set by hand (optional)'}</label>
      <input id="hManual" type="number" step="any" value="${h && h.manualPrice !== null ? h.manualPrice : ''}" placeholder="Leave empty to use the live feed">
      <div class="hint">Fill this in for anything the feed cannot price — an unlisted fund, a scheme with no ISIN, or a quote you do not trust.</div></div>
    <div class="field"><label for="hNote">Note (optional)</label>
      <input id="hNote" value="${esc(h ? h.note : '')}" placeholder="Why you hold it"></div>`;

  $('#holdingDelete').hidden = !h;
  delete $('#holdingSave').dataset.confirmTwin;
  $('#holdingSave').onclick = () => {
    const rec = normHolding(Object.assign({}, h || {}, {
      id: h ? h.id : null,
      symbol: $('#hSym').value, name: $('#hName').value,
      quantity: $('#hQty').value, avgCost: $('#hCost').value,
      currency: $('#hCcy').value, assetClass: $('#hClass').value,
      manualPrice: $('#hManual').value, note: $('#hNote').value,
      isin: $('#hIsin').value, account: $('#hAcct').value.trim(), type
    }));
    if (!rec.symbol && !rec.name) { toast('A symbol or a name is needed.'); return; }
    /* Same security in the same account is the same holding: say so instead
       of quietly keeping two rows that double the value. */
    const twin = typeof findSameHolding === 'function'
      ? findSameHolding(rec, state.holdings.filter(x => x.id !== rec.id && (x.account || '') === (rec.account || ''))) : null;
    if (twin && !$('#holdingSave').dataset.confirmTwin) {
      $('#holdingSave').dataset.confirmTwin = '1';
      toast((twin.symbol || twin.name) + ' is already in ' + (rec.account || 'the ledger') +
        '. Press Save again to keep both, or Cancel and edit the one you have.');
      return;
    }
    delete $('#holdingSave').dataset.confirmTwin;
    if (h) state.holdings[state.holdings.findIndex(x => x.id === h.id)] = rec;
    else state.holdings.push(rec);
    save(true); closeModal('#holdingModal'); render(); refreshPrices();
  };
  $('#holdingDelete').onclick = () => {
    state.holdings = state.holdings.filter(x => x.id !== h.id);
    save(true); closeModal('#holdingModal'); render();
    toast('Removed ' + (h.symbol || h.name) + '.');
  };
  openModal('#holdingModal');
}

function openContribution(id, presetMonth) {
  const x = id ? state.contributions.find(k => k.id === id) : null;
  const d = x ? x.date : (presetMonth ? presetMonth + '-' + String(new Date().getDate()).padStart(2, '0') : todayISO());
  $('#contribTitle').textContent = x ? 'Edit investment' : 'Log an investment';
  $('#contribForm').innerHTML = `
    <div class="field-row">
      <div class="field"><label for="cDate">Date</label>
        <input id="cDate" type="date" value="${esc(d)}"></div>
      <div class="field"><label for="cAmt">Amount</label>
        <input id="cAmt" type="number" step="any" value="${x ? x.amount : (state.settings.monthlyTarget || '')}"></div>
    </div>
    <div class="field-row">
      <div class="field"><label for="cCcy">Currency</label>
        <div class="ctl-wrap" style="width:100%"><select id="cCcy" style="width:100%">${ccyOptions(x ? x.currency : state.settings.targetCurrency)}</select></div></div>
      <div class="field"><label for="cDest">Where it went</label>
        <input id="cDest" value="${esc(x ? x.destination : '')}" placeholder="Index fund SIP"></div>
    </div>
    <div class="field"><label for="cNote">Note (optional)</label>
      <input id="cNote" value="${esc(x ? x.note : '')}" placeholder="Bonus month, top-up, lump sum"></div>
    <div class="hint" style="color:var(--ink-dim);font-size:13px">
      This list is what the streak counts. Log it when the money leaves your account — the holdings table
      tracks what things are worth, this tracks that you showed up.</div>`;

  $('#contribDelete').hidden = !x;
  $('#contribSave').onclick = () => {
    const rec = normContribution({
      id: x ? x.id : null, date: $('#cDate').value, amount: $('#cAmt').value,
      currency: $('#cCcy').value, destination: $('#cDest').value, note: $('#cNote').value
    });
    if (!rec.amount) { toast('An amount is needed.'); return; }
    const before = computeStreak().current;
    if (x) state.contributions[state.contributions.findIndex(k => k.id === x.id)] = rec;
    else state.contributions.push(rec);
    save(true); closeModal('#contribModal');
    const after = computeStreak().current;
    if (monthKey(rec.date) === monthKey(todayISO())) ANIM.justFunded = monthKey(rec.date);
    if (after > before && [3, 6, 12, 24, 36, 60].indexOf(after) > -1) ANIM.celebrate = after;
    render();
    if (after > before) {
      const milestones = { 3: 'Three months.', 6: 'Six months.', 12: 'A full year.', 24: 'Two years.', 36: 'Three years.', 60: 'Five years.' };
      toast(milestones[after] ? milestones[after] + ' The run is at ' + after + ' months.' : 'Logged. The run is at ' + after + ' months.');
    } else { toast('Logged.'); }
  };
  $('#contribDelete').onclick = () => {
    state.contributions = state.contributions.filter(k => k.id !== x.id);
    save(true); closeModal('#contribModal'); render(); toast('Entry removed.');
  };
  openModal('#contribModal');
}

/** Add or edit something entered by hand, or something owed. `preset` comes
    from the type picker: { type, cls, form ('plain' | 'fd' | 'rd' | 'loan'),
    namePh, investedLabel }. */
function openAsset(id, kind, preset) {
  const isDebt = kind === 'debt';
  const pool = isDebt ? state.liabilities : state.manualAssets;
  const a = id ? pool.find(x => x.id === id) : null;
  const pr = preset || {};
  const type = a ? a.type : (pr.type || '');
  const form = a ? (a.fd ? a.fd.kind : (isDebt ? 'loan' : 'plain')) : (pr.form || (isDebt ? 'loan' : 'plain'));
  $('#assetTitle').textContent = a ? 'Edit ' + (type || (isDebt ? 'what you owe' : 'asset'))
                                   : (type ? 'Add ' + type : (isDebt ? 'Add something you owe' : 'Add an asset'));
  $('#assetBlurb').textContent = isDebt
    ? 'Loans and balances owed. These are subtracted from your net worth.'
    : (form === 'fd' || form === 'rd')
      ? 'Give the deposit its terms and its value keeps itself current every day.'
      : 'Anything the price feed cannot reach — EPF, PPF, NPS, property, cash, a savings account.';
  const showInvested = !isDebt && form === 'plain';
  $('#assetForm').innerHTML = `
    <div class="field"><label for="aName">Name</label>
      <input id="aName" value="${esc(a ? a.name : '')}" placeholder="${esc(pr.namePh || (isDebt ? 'Home loan' : 'EPF balance'))}"></div>
    <div class="field-row">
      <div class="field"><label for="aVal">${isDebt ? 'Amount outstanding' : 'Current value'}</label>
        <input id="aVal" type="number" step="any" value="${a ? (isDebt ? Math.round(debtValue(a)) : a.value) : ''}"></div>
      <div class="field"><label for="aCcy">Currency</label>
        <div class="ctl-wrap" style="width:100%"><select id="aCcy" style="width:100%">${ccyOptions(a ? a.currency : state.settings.displayCurrency)}</select></div></div>
    </div>
    ${showInvested ? `<div class="field"><label for="aInv">${esc(pr.investedLabel || 'Amount put in (optional)')}</label>
      <input id="aInv" type="number" step="any" min="0" value="${a && a.invested !== null ? a.invested : ''}">
      <div class="hint">Lets the ledger show your gain against what you contributed.</div></div>` : ''}
    ${isDebt ? '' : `<div class="field"><label for="aClass">Asset class</label>
      <div class="ctl-wrap" style="width:100%"><select id="aClass" style="width:100%">${classOptions(a ? a.assetClass : (pr.cls || 'Fixed income'))}</select></div></div>`}
    ${isDebt ? loanFields(a && a.loan, form === 'loan' && !/credit card|friends|family|other/i.test(type)) : ''}
    ${!isDebt && (form === 'fd' || form === 'rd' || (a && a.fd)) ? fdFields(a && a.fd, form === 'rd' ? 'rd' : 'fd') : ''}
    ${!isDebt && form === 'plain' ? fdFields(null, 'fd', true) : ''}
    <div class="field"><label for="aNote">Note (optional)</label>
      <input id="aNote" value="${esc(a ? a.note : '')}" placeholder="Where the figure came from"></div>`;

  if (!isDebt) wireFdFields(); else wireLoanFields();

  $('#assetDelete').hidden = !a;
  $('#assetSave').onclick = () => {
    const fd = isDebt ? null : readFdFields();
    const loan = isDebt ? readLoanFields() : null;
    let value = $('#aVal').value;
    if (fd && fd.auto && fd.principal > 0 && fd.rate > 0 && fd.start) {
      value = fd.kind === 'rd' ? rdValueOn(fd.principal, fd.rate, fd.compounding, fd.start, todayISO(), fd.maturity)
                               : fdValueOn(fd.principal, fd.rate, fd.compounding, fd.start, todayISO(), fd.maturity);
    }
    if (loan && loan.auto) { const o = loanOutstanding(loan); if (o !== null) value = o; }
    const rec = normSimple({
      id: a ? a.id : null, name: $('#aName').value.trim(), value,
      currency: $('#aCcy').value, note: $('#aNote').value,
      assetClass: isDebt ? 'Debt' : $('#aClass').value,
      fd, loan, type,
      invested: $('#aInv') ? $('#aInv').value : (a ? a.invested : null)
    });
    if (!rec.name) { toast('A name is needed.'); return; }
    const target = isDebt ? state.liabilities : state.manualAssets;
    /* the same name twice is almost always the same thing entered twice */
    const twin = target.find(x => x.id !== rec.id && x.name.trim().toLowerCase() === rec.name.toLowerCase());
    if (twin && !a && !$('#assetSave').dataset.confirmTwin) {
      $('#assetSave').dataset.confirmTwin = '1';
      toast('"' + twin.name + '" is already in the ledger. Press Save again to add a second one, or Cancel and edit the first.');
      return;
    }
    delete $('#assetSave').dataset.confirmTwin;
    if (a) target[target.findIndex(x => x.id === a.id)] = rec; else target.push(rec);
    save(true); closeModal('#assetModal'); render(); renderOther();
    toast(a ? 'Updated.' : 'Added ' + rec.name + '.');
  };
  delete $('#assetSave').dataset.confirmTwin;
  $('#assetDelete').onclick = () => {
    if (isDebt) state.liabilities = state.liabilities.filter(x => x.id !== a.id);
    else state.manualAssets = state.manualAssets.filter(x => x.id !== a.id);
    save(true); closeModal('#assetModal'); render(); renderOther(); toast('Removed.');
  };
  openModal('#assetModal');
}

/* ------------------------------------------ a deposit that values itself */

const COMPOUNDING = [[12, 'Monthly'], [4, 'Quarterly'], [2, 'Half-yearly'], [1, 'Yearly'], [0, 'Simple interest']];

function fdFields(f, kind, collapsed) {
  const rd = (f ? f.kind : kind) === 'rd';
  const on = !collapsed;
  const comp = f ? f.compounding : 4;
  return `<details class="fd-box" id="fdBox" data-kind="${rd ? 'rd' : 'fd'}"${on ? ' open' : ''}>
      <summary>${collapsed ? 'This is a fixed deposit &mdash; keep its value updated from the rate'
        : rd ? 'Recurring deposit terms' : 'Deposit terms'}</summary>
      <div class="field-row" style="margin-top:12px">
        <div class="field"><label for="fdP">${rd ? 'Monthly instalment' : 'Principal deposited'}</label>
          <input id="fdP" type="number" step="any" value="${f && f.principal ? f.principal : ''}" placeholder="${rd ? '5000' : '200000'}"></div>
        <div class="field"><label for="fdR">Interest rate, % a year</label>
          <input id="fdR" type="number" step="any" value="${f && f.rate ? f.rate : ''}" placeholder="7.1"></div>
      </div>
      <div class="field-row">
        <div class="field"><label for="fdS">${rd ? 'First instalment on' : 'Deposited on'}</label>
          <input id="fdS" type="date" value="${esc(f ? f.start : '')}"></div>
        <div class="field"><label for="fdM">Matures on${rd ? '' : ' (optional)'}</label>
          <input id="fdM" type="date" value="${esc(f ? f.maturity : '')}"></div>
      </div>
      <div class="field-row">
        <div class="field"><label for="fdC">Compounding</label>
          <div class="ctl-wrap" style="width:100%"><select id="fdC" style="width:100%">${
            COMPOUNDING.map(([n, l]) => `<option value="${n}"${n === comp ? ' selected' : ''}>${l}</option>`).join('')}</select></div></div>
        <div class="field"><label class="check"><input id="fdA" type="checkbox"${!f || f.auto ? ' checked' : ''}>
          Update the value every day</label>
          <div class="hint" id="fdPrev"></div></div>
      </div>
    </details>`;
}
function readFdFields() {
  const box = $('#fdBox');
  if (!box) return null;
  const P = Number($('#fdP').value);
  if (!(P > 0)) return null;
  return normFd({ kind: box.dataset.kind, principal: P, rate: $('#fdR').value, compounding: $('#fdC').value,
                  start: $('#fdS').value, maturity: $('#fdM').value, auto: $('#fdA').checked });
}
function wireFdFields() {
  const box = $('#fdBox');
  if (!box) return;
  const upd = () => {
    const f = readFdFields(), prev = $('#fdPrev');
    if (!f || !(f.rate > 0) || !f.start) { prev.textContent = 'Fill in the amount, rate and date to see today’s value.'; return; }
    const ccy = $('#aCcy').value;
    const val = d => f.kind === 'rd' ? rdValueOn(f.principal, f.rate, f.compounding, f.start, d, f.maturity)
                                     : fdValueOn(f.principal, f.rate, f.compounding, f.start, d, f.maturity);
    const now = val(todayISO());
    const mat = f.maturity ? val(f.maturity) : null;
    prev.textContent = 'Worth ' + money(now, ccy) + ' today' + (mat ? ', ' + money(mat, ccy) + ' at maturity' : '') + '.';
    if (f.auto) $('#aVal').value = Math.round(now);
  };
  $$('#fdBox input, #fdBox select, #aCcy').forEach(el => el.addEventListener('input', upd));
  $$('#fdBox select, #aCcy').forEach(el => el.addEventListener('change', upd));
  upd();
}

/* --------------------------------------------- a loan that pays itself down */

function loanFields(l, open) {
  return `<details class="fd-box" id="loanBox"${open || l ? ' open' : ''}>
      <summary>Loan terms &mdash; let the amount outstanding fall with every EMI</summary>
      <div class="field-row" style="margin-top:12px">
        <div class="field"><label for="lnP">Amount borrowed</label>
          <input id="lnP" type="number" step="any" min="0" value="${l ? l.principal : ''}" placeholder="3000000"></div>
        <div class="field"><label for="lnR">Interest rate, % a year</label>
          <input id="lnR" type="number" step="any" min="0" value="${l ? l.rate : ''}" placeholder="8.5"></div>
      </div>
      <div class="field-row">
        <div class="field"><label for="lnE">Monthly EMI</label>
          <input id="lnE" type="number" step="any" min="0" value="${l ? l.emi : ''}" placeholder="26035"></div>
        <div class="field"><label for="lnS">Loan taken on</label>
          <input id="lnS" type="date" value="${esc(l ? l.start : '')}"></div>
      </div>
      <div class="field-row">
        <div class="field"><label for="lnF">First EMI on (optional)</label>
          <input id="lnF" type="date" value="${esc(l ? l.firstEmi : '')}">
          <div class="hint">Only if it was more than a month after the loan, so the schedule matches your bank's.</div></div>
        <div class="field"><label class="check"><input id="lnA" type="checkbox"${!l || l.auto ? ' checked' : ''}>
          Update the outstanding every month</label>
          <div class="hint" id="lnPrev"></div></div>
      </div>
    </details>`;
}
function readLoanFields() {
  if (!$('#loanBox')) return null;
  return normLoan({ principal: $('#lnP').value, rate: $('#lnR').value, emi: $('#lnE').value,
                    start: $('#lnS').value, firstEmi: $('#lnF').value, auto: $('#lnA').checked });
}
function wireLoanFields() {
  if (!$('#loanBox')) return;
  const upd = () => {
    const l = readLoanFields(), prev = $('#lnPrev');
    if (!l || !(l.emi > 0) || !l.start) {
      const P = Number($('#lnP').value), r = Number($('#lnR').value);
      prev.textContent = P > 0 && r >= 0 && !(Number($('#lnE').value) > 0)
        ? 'Put in the EMI from your loan statement.' : 'Fill in amount, rate, EMI and date to work out what is left.';
      return;
    }
    const o = loanOutstanding(l);
    const r = l.rate / 1200;
    if (r && l.emi <= l.principal * r) { prev.textContent = 'That EMI does not cover the interest, so the loan would never shrink — check the figures.'; return; }
    const n = r ? Math.ceil(-Math.log(1 - (o * r) / l.emi) / Math.log(1 + r)) : Math.ceil(o / l.emi);
    prev.textContent = money(o, $('#aCcy').value) + ' outstanding today' + (o > 0 && isFinite(n) ? ', about ' + n + ' EMIs left.' : '.');
    if (l.auto) $('#aVal').value = Math.round(o);
  };
  $$('#loanBox input, #aCcy').forEach(el => { el.addEventListener('input', upd); el.addEventListener('change', upd); });
  upd();
}

function purityOptions(metal, sel) {
  return PURITIES[metal].map(p =>
    `<option value="${p.k}"${p.k === String(sel) ? ' selected' : ''}>${esc(p.label)}</option>`).join('');
}
function unitOptions(sel) {
  return Object.keys(RATE_UNITS).map(k =>
    `<option value="${k}"${k === sel ? ' selected' : ''}>${esc(RATE_UNITS[k].label)}</option>`).join('');
}

/** Add or edit a piece of physical metal. Weight and purity, never a rupee
    figure — so it revalues itself instead of going stale. */
function openMetal(id) {
  const m = id ? state.metals.find(x => x.id === id) : null;
  let metal = m ? m.metal : 'gold';

  $('#metalTitle').textContent = m ? 'Edit what you hold' : 'Add gold or silver you hold';

  const form = () => `
    <div class="field-row">
      <div class="field"><label for="mMetal">Metal</label>
        <div class="ctl-wrap" style="width:100%"><select id="mMetal" style="width:100%">
          <option value="gold"${metal === 'gold' ? ' selected' : ''}>Gold</option>
          <option value="silver"${metal === 'silver' ? ' selected' : ''}>Silver</option>
        </select></div></div>
      <div class="field"><label for="mPurity">Purity</label>
        <div class="ctl-wrap" style="width:100%"><select id="mPurity" style="width:100%">${
          purityOptions(metal, m && m.metal === metal ? m.purity : (metal === 'gold' ? '916' : '925'))
        }</select></div></div>
    </div>
    <div class="field-row">
      <div class="field"><label for="mName">What it is</label>
        <input id="mName" value="${esc(m ? m.name : '')}" placeholder="${metal === 'gold' ? 'Wedding jewellery' : 'Silver articles'}"></div>
      <div class="field"><label for="mGrams">Weight in grams</label>
        <input id="mGrams" type="number" step="any" min="0" value="${m ? m.grams : ''}" placeholder="85"></div>
    </div>
    <div class="field"><label for="mNote">Note (optional)</label>
      <input id="mNote" value="${esc(m ? m.note : '')}" placeholder="Bank locker, HUID, receipt number"></div>
    <p class="hint">Gross weight, as on the bill or the hallmark receipt. Value is worked out on
      pure metal content at the purity above, which is what a buy-back pays. Stones and making
      charges are not counted, because you do not get those back.</p>`;

  const paint = () => {
    $('#metalForm').innerHTML = form();
    $('#mMetal').onchange = () => {
      metal = $('#mMetal').value;
      const keepName = $('#mName').value, keepG = $('#mGrams').value, keepN = $('#mNote').value;
      paint();
      $('#mName').value = keepName; $('#mGrams').value = keepG; $('#mNote').value = keepN;
    };
  };
  paint();

  $('#metalDelete').hidden = !m;
  $('#metalSave').onclick = () => {
    const rec = normMetal({
      id: m ? m.id : null, name: $('#mName').value, metal: $('#mMetal').value,
      purity: $('#mPurity').value, grams: $('#mGrams').value, note: $('#mNote').value
    });
    if (!(rec.grams > 0)) { toast('A weight in grams is needed.'); return; }
    if (!rec.name) rec.name = METAL_LABEL[rec.metal] + ' ' + purityOf(rec.metal, rec.purity).k;
    if (m) state.metals[state.metals.findIndex(x => x.id === m.id)] = rec;
    else state.metals.push(rec);
    save(true); closeModal('#metalModal'); render();
  };
  $('#metalDelete').onclick = () => {
    state.metals = state.metals.filter(x => x.id !== m.id);
    save(true); closeModal('#metalModal'); render(); toast('Removed.');
  };
  openModal('#metalModal');
}

/** Set the rate yourself. The honest answer to the fact that converted
    international spot is not what a shop in Salem charges or pays. */
function openMetalRate(metal) {
  metal = metal === 'silver' ? 'silver' : 'gold';
  const name = METAL_LABEL[metal];
  const cur = manualMetal(metal);
  const spot = metalSpot[metal];
  const cy = state.settings.displayCurrency;

  $('#mrTitle').textContent = 'Your own ' + name.toLowerCase() + ' rate';

  /* What the feed implies, offered as a starting point — clearly labelled as
     spot, not as a shop rate. */
  let implied = '';
  if (spot && spot.usdPerOz > 0 && fxKnown(cy)) {
    const perG = convert(spot.usdPerOz / TROY_OZ_G, 'USD', cy);
    implied = `International spot works out to about
      ${esc(money(perG * 0.999, cy, 2))} per gram at ${esc(PURITIES[metal][0].label)}
      (${esc(money(spot.usdPerOz, 'USD', 2))} per troy ounce). A shop's rate will be higher
      than that, and its buy-back lower.`;
  } else {
    implied = 'No spot price has loaded, so there is nothing to compare against.';
  }

  $('#mrForm').innerHTML = `
    <div class="field-row">
      <div class="field"><label for="mrVal">Rate</label>
        <input id="mrVal" type="number" step="any" min="0" value="${cur ? cur.value : ''}"
               placeholder="${metal === 'gold' ? '11850' : '152'}"></div>
      <div class="field"><label for="mrCcy">Currency</label>
        <div class="ctl-wrap" style="width:100%"><select id="mrCcy" style="width:100%">${
          ccyOptions(cur ? cur.currency : cy)}</select></div></div>
    </div>
    <div class="field-row">
      <div class="field"><label for="mrUnit">Quoted</label>
        <div class="ctl-wrap" style="width:100%"><select id="mrUnit" style="width:100%">${
          unitOptions(cur ? cur.unit : (metal === 'gold' ? 'g' : 'g'))}</select></div></div>
      <div class="field"><label for="mrPurity">For which purity</label>
        <div class="ctl-wrap" style="width:100%"><select id="mrPurity" style="width:100%">${
          purityOptions(metal, cur ? cur.purity : (metal === 'gold' ? '916' : '999'))}</select></div></div>
    </div>
    <p class="hint" id="mrEcho"></p>
    <p class="hint">${implied}</p>
    <p class="hint">Type the rate exactly as the board or the bill writes it, then say which
      purity and unit it is for. Everything else — the other purities, your holdings, your net
      worth — is worked back from it. Leave the rate empty to go back to the live spot price.</p>`;

  /* Say out loud what the typed rate means, so a wrong unit is obvious. */
  const echo = () => {
    const v = Number($('#mrVal').value);
    const box = $('#mrEcho');
    if (!(v > 0)) { box.textContent = 'Nothing set, so the live spot price is used.'; return; }
    const u = $('#mrUnit').value, pk = $('#mrPurity').value, c2 = $('#mrCcy').value;
    const p = purityOf(metal, pk);
    const pure = (v / RATE_UNITS[u].grams) / p.fine;
    const list = PURITIES[metal];
    const other = list.filter(x => x.k !== pk).slice(0, 2)
      .map(x => x.label + ' ' + money(pure * x.fine, c2, pure * x.fine >= 1000 ? 0 : 2) + '/g')
      .join(' · ');
    const lead = pure * p.fine;
    box.textContent = 'Reads as ' + money(lead, c2, lead >= 1000 ? 0 : 2) + ' per gram at ' + p.label
      + (other ? ', which makes ' + other : '') + '.';
  };
  ['#mrVal', '#mrUnit', '#mrPurity', '#mrCcy'].forEach(sel => {
    const e = $(sel); e.oninput = echo; e.onchange = echo;
  });
  echo();

  $('#mrClear').hidden = !cur;
  $('#mrSave').onclick = () => {
    const v = Number($('#mrVal').value);
    if (!$('#mrVal').value.trim() || !(v > 0)) {
      delete state.settings.manualMetalRates[metal];
    } else {
      state.settings.manualMetalRates[metal] = {
        value: v, currency: $('#mrCcy').value,
        unit: $('#mrUnit').value, purity: $('#mrPurity').value
      };
    }
    save(true); closeModal('#metalRateModal'); render();
    toast(v > 0 ? 'Using your own ' + name.toLowerCase() + ' rate.'
                : 'Back to the live ' + name.toLowerCase() + ' spot price.');
  };
  $('#mrClear').onclick = () => {
    delete state.settings.manualMetalRates[metal];
    save(true); closeModal('#metalRateModal'); render();
    toast('Back to the live ' + name.toLowerCase() + ' spot price.');
  };
  openModal('#metalRateModal');
}

function renderOther() {
  const fdLine = a => {
    const f = a.fd;
    if (!f || !(f.principal > 0) || !(f.rate > 0)) return '';
    const matured = f.maturity && todayISO() >= f.maturity;
    return ' · ' + esc(f.rate + '% ' + (f.kind === 'rd' ? 'RD of ' + money(f.principal, a.currency) + ' a month' : 'on ' + money(f.principal, a.currency))) +
      (f.maturity ? esc((matured ? ', matured ' : ', matures ') + f.maturity) : '') +
      (f.auto && f.start ? ' · <span style="color:var(--brass)">updates itself daily</span>' : '');
  };
  const loanLine = a => {
    const l = a.loan;
    if (!l) return '';
    return ' · ' + esc((l.rate ? l.rate + '%, ' : '') + (l.emi ? 'EMI ' + money(l.emi, a.currency) : '')) +
      (l.auto && l.emi && l.start ? ' · <span style="color:var(--brass)">falls with every EMI</span>' : '');
  };
  const gainLine = a => {
    if (a.invested === null || !(a.invested > 0) || a.fd) return '';
    const g = assetValue(a) - a.invested;
    return ` <div class="sym-name ${g >= 0 ? 'up' : 'down'}">${esc((g >= 0 ? '+' : '−') + money(Math.abs(g), a.currency) + ' on ' + money(a.invested, a.currency) + ' put in')}</div>`;
  };
  const rows = (pool, kind) => pool.map(a => `<tr>
      <td><div class="sym">${esc(a.name)}</div>
          <div class="sym-name">${esc(a.type || (kind === 'debt' ? 'Owed' : a.assetClass))}${kind === 'debt' ? loanLine(a) : fdLine(a)}${a.note ? ' · ' + esc(a.note) : ''}</div></td>
      <td class="num"${kind === 'debt' ? ' style="color:var(--loss)"' : ''}>${kind === 'debt' ? '−' : ''}${esc(money(kind === 'debt' ? debtValue(a) : assetValue(a), a.currency))}${kind === 'debt' ? '' : gainLine(a)}</td>
      <td class="num" style="color:var(--ink-dim)">${esc(a.currency)}</td>
      <td><button class="ctl quiet" data-edit-asset="${a.id}" data-kind="${kind}">Edit</button></td>
    </tr>`).join('');

  const all = rows(state.manualAssets, 'asset') + rows(state.liabilities, 'debt');
  $('#otherBody').innerHTML = all || `<tr><td colspan="4" style="text-align:left;color:var(--ink-dim);padding:22px 14px">
    Nothing added. Your EPF, PPF, NPS, deposits, gold and property belong here — they are part of your
    net worth and no price feed can see them.</td></tr>`;

  $$('[data-edit-asset]').forEach(b =>
    b.addEventListener('click', () => openAsset(b.dataset.editAsset, b.dataset.kind)));
}

function openSettings(focus) {
  const s = state.settings;
  $('#settingsForm').innerHTML = `
    <div class="field-row">
      <div class="field"><label for="sCcy">Show everything in</label>
        <div class="ctl-wrap" style="width:100%"><select id="sCcy" style="width:100%">${ccyOptions(s.displayCurrency)}</select></div>
        <div class="hint">Every figure is converted into this currency at today’s rate.</div></div>
      <div class="field"><label for="sFmt">Number grouping</label>
        <div class="ctl-wrap" style="width:100%"><select id="sFmt" style="width:100%">
          <option value="indian"${s.numberFormat === 'indian' ? ' selected' : ''}>Indian — 42,18,560 and lakh / crore</option>
          <option value="western"${s.numberFormat === 'western' ? ' selected' : ''}>International — 4,218,560 and K / M</option>
        </select></div></div>
    </div>
    <div class="field-row">
      <div class="field"><label for="sTarget">Monthly investing target</label>
        <input id="sTarget" type="number" step="any" value="${s.monthlyTarget}">
        <div class="hint">The streak counts a month as funded when you log at least this much.</div></div>
      <div class="field"><label for="sTargetCcy">Target currency</label>
        <div class="ctl-wrap" style="width:100%"><select id="sTargetCcy" style="width:100%">${ccyOptions(s.targetCurrency)}</select></div></div>
    </div>
    <div class="field-row">
      <div class="field"><label for="sGoalLabel">Goal name</label>
        <input id="sGoalLabel" value="${esc(s.goal.label)}" placeholder="First crore"></div>
      <div class="field"><label for="sGoalAmt">Goal amount</label>
        <input id="sGoalAmt" type="number" step="any" value="${s.goal.amount}"></div>
    </div>
    <div class="field-row">
      <div class="field"><label for="sReturn">Assumed yearly return for the projection</label>
        <input id="sReturn" type="number" step="any" value="${s.assumedAnnualReturn}">
        <div class="hint">Your assumption, not a forecast. 10–12% is a common long-run equity guess for India; use what you believe.</div></div>
      <div class="field"><label for="sYears">Projection length, in years</label>
        <input id="sYears" type="number" step="1" value="${s.projectionYears}"></div>
    </div>
    <div class="field"><label for="sRefresh">Refresh prices every, in seconds</label>
      <input id="sRefresh" type="number" step="1" value="${s.refreshSeconds}">
      <div class="hint">Below about 30 seconds the public relays start refusing. 60 is comfortable.</div></div>
    <div class="field"><label for="sRelays">Price relays, one per line</label>
      <textarea id="sRelays" style="min-height:84px">${esc((s.relays || DEFAULT_RELAYS).join('\n'))}</textarea>
      <div class="hint">Each line is a URL that the quote address gets appended to. Tried top to bottom until one answers.
        Public relays are unreliable by nature — if quotes stop arriving, change these or set prices by hand.</div></div>

    <div class="rates" id="rateBox">
      <h4>Exchange rates</h4>
      <p class="hint" style="margin:0 0 12px">Leave a box empty and that rate is fetched for you.
         Type a number and yours is used instead, for every conversion on the page, until you clear it.</p>
      ${currenciesInUse().map(k => {
        const meta = CURRENCIES[k] || { name: k, symbol: k + ' ' };
        const mine = (s.manualRates || {})[k];
        const live = fx.rates[k];
        return `<div class="rate-row">
          <label for="rate_${k}">1 US dollar in ${esc(k)}</label>
          <input id="rate_${k}" type="number" step="any" min="0" inputmode="decimal"
                 value="${mine !== undefined && mine !== null && mine !== '' ? esc(mine) : ''}"
                 placeholder="${live ? Number(live).toFixed(4) : 'not fetched'}">
          <span class="rate-now">${esc(meta.name)} · ${live
            ? (rateIsManual(k) ? 'fetched rate is ' + Number(live).toFixed(4) + ', yours is in use'
                               : 'fetched rate is ' + Number(live).toFixed(4))
            : (rateIsManual(k) ? 'nothing fetched, yours is in use'
                               : 'no rate fetched')}</span>
        </div>`;
      }).join('')}
      ${currenciesInUse().length ? '' :
        '<p class="hint" style="margin:0">Everything you hold is already in US dollars, so there is nothing to convert.</p>'}
    </div>

    <div class="rates" id="metalRateBox">
      <h4>Gold and silver rates</h4>
      <p class="hint" style="margin:0 0 12px">Spot is used unless you set your own. A shop&rsquo;s rate
         and spot are not the same number, so if you want the figure you would really transact at,
         set it here.</p>
      ${['gold', 'silver'].map(mt => {
        const man = manualMetal(mt);
        const live = metalSpot[mt];
        const head = PURITIES[mt][0];
        return `<div class="rate-row">
          <label>${esc(METAL_LABEL[mt])}</label>
          <button class="ctl quiet" type="button" data-metal-rate="${esc(mt)}">${
            man ? 'Change your rate' : 'Set your own rate'}</button>
          <span class="rate-now">${man
            ? esc(money(man.value, man.currency, man.value >= 1000 ? 0 : 2) + ' '
                  + RATE_UNITS[man.unit].label + ' at ' + purityOf(mt, man.purity).label
                  + ' \u00b7 yours is in use')
            : (live && live.usdPerOz > 0
                ? esc('spot is ' + money(live.usdPerOz, 'USD', 2) + ' per troy ounce ('
                      + head.label + ') \u00b7 ' + relTime(live.time))
                : 'no spot price fetched')}</span>
        </div>`;
      }).join('')}
    </div>`;

  $('#settingsSave').onclick = () => {
    s.displayCurrency = $('#sCcy').value;
    s.numberFormat = $('#sFmt').value;
    s.monthlyTarget = Number($('#sTarget').value) || 0;
    s.targetCurrency = $('#sTargetCcy').value;
    s.goal.label = $('#sGoalLabel').value || 'Goal';
    s.goal.amount = Number($('#sGoalAmt').value) || 0;
    s.goal.currency = s.targetCurrency;
    s.assumedAnnualReturn = Number($('#sReturn').value) || 0;
    s.projectionYears = Math.max(1, Number($('#sYears').value) || 15);
    s.refreshSeconds = Math.max(15, Number($('#sRefresh').value) || 60);
    s.relays = $('#sRelays').value.split('\n').map(x => x.trim()).filter(Boolean);

    /* A rate you typed wins; an empty box hands that currency back to the feed. */
    const mr = {};
    currenciesInUse().forEach(k => {
      const el = document.getElementById('rate_' + k);
      if (!el) return;
      const v = String(el.value).trim();
      if (v !== '' && isFinite(Number(v)) && Number(v) > 0) mr[k] = Number(v);
    });
    const changed = JSON.stringify(mr) !== JSON.stringify(s.manualRates || {});
    s.manualRates = mr;
    save(true); closeModal('#settingsModal'); startTimer(); render(); renderOther();
    const n = Object.keys(mr).length;
    toast(changed && n ? 'Settings saved. Using your own rate for ' + Object.keys(mr).join(', ') + '.'
        : changed ? 'Settings saved. Rates are being fetched again.'
        : 'Settings saved.');
  };
  $$('#metalRateBox [data-metal-rate]').forEach(b => b.addEventListener('click', () => {
    closeModal('#settingsModal');
    openMetalRate(b.getAttribute('data-metal-rate'));
  }));

  openModal('#settingsModal');

  if (focus === 'rates') {
    const box = $('#rateBox');
    if (box) {
      box.scrollIntoView({ block: 'center', behavior: reducedMotion() ? 'auto' : 'smooth' });
      const first = box.querySelector('input');
      if (first) setTimeout(() => first.focus(), 260);
    }
  }
}

/* ------------------------------------------------------- import and export */

function exportLedger() {
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'thodar-ledger-' + todayISO() + '.json';
  a.click();
  URL.revokeObjectURL(a.href);
  toast('Downloaded a copy of your ledger.');
}

function importLedger(file) {
  const r = new FileReader();
  r.onload = () => {
    try {
      state = mergeState(JSON.parse(r.result));
      save(true); render(); renderOther(); refreshPrices();
      toast('Ledger loaded.');
    } catch (e) { toast('That file could not be read as a Thodar ledger.'); }
  };
  r.readAsText(file);
}

/** Clear every record but keep the settings. The sample ledger exists to show
    what the app does; once it has done that, it should go without a trace —
    including the illustrative spot prices, which would otherwise linger on an
    empty board. */
function startFresh() {
  const keep = state.settings;
  state = mergeState({});
  state.settings = keep;
  state.sampleSpot = {};
  sampleSpot = { gold: 0, silver: 0 };
  save(true);
  render(); renderOther(); refreshPrices();
}

/** Say exactly what is about to be destroyed, and where. A count the person
    can check is worth more than a warning they cannot. */
function openFresh() {
  const rows = [
    ['Holdings',            state.holdings.length],
    ['Gold and silver',     state.metals.length],
    ['Other assets',        state.manualAssets.length],
    ['Debts',               state.liabilities.length],
    ['Contributions',       state.contributions.length],
    ['Income and expenses', (state.transactions || []).length],
    ['Goals',               (state.goals || []).length],
    ['Months of history',   state.snapshots.length]
  ].filter(r => r[1] > 0);

  $('#freshCount').innerHTML = rows.length
    ? '<ul class="fresh-list">' + rows.map(r =>
        '<li><span>' + esc(r[0]) + '</span><b>' + groupNumber(r[1], 'western', 0) + '</b></li>'
      ).join('') + '</ul>'
    : '<p class="fresh-none">There is nothing recorded, so there is nothing to remove.</p>';

  $('#freshCloud').textContent = (db && user)
    ? 'You are signed in, so this also replaces the copy in your Firebase project, on every device. It cannot be undone from inside the app.'
    : 'This clears the ledger on this device only. It cannot be undone from inside the app.';

  $('#freshBackup').onclick = exportLedger;
  $('#freshGo').disabled = !rows.length;
  $('#freshGo').onclick = () => {
    startFresh();
    closeModal('#freshModal');
    toast('Cleared. The ledger is yours to fill now.');
  };
  openModal('#freshModal');
}

/* ------------------------------------------------------- reports and export

   Three ways out of the app, over any period you choose. The period only
   bounds what is dated — contributions and history. Positions (holdings,
   metal, assets, debts) have no date: they are what you hold now, and every
   report says so rather than implying they were the holdings back then.
---------------------------------------------------------------------------- */

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

function saveBlob(blob, filename) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

/* Indian financial year: 1 April to 31 March. */
function fyBounds(d) {
  const y = d.getFullYear(), start = d.getMonth() >= 3 ? y : y - 1;
  return { from: start + '-04-01', to: (start + 1) + '-03-31', label: 'FY ' + start + '–' + String(start + 1).slice(2) };
}

function periodPresets() {
  const now = new Date(), iso = todayISO(), ym = iso.slice(0, 7);
  const fy = fyBounds(now);
  const last12 = shiftMonth(ym, -11) + '-01';
  return [
    { k: 'month', label: 'This month',   from: ym + '-01', to: iso },
    { k: 'fy',    label: fy.label,       from: fy.from,    to: fy.to },
    { k: 'y12',   label: 'Last 12 months', from: last12,   to: iso },
    { k: 'cy',    label: 'This year',    from: now.getFullYear() + '-01-01', to: iso },
    { k: 'all',   label: 'Everything',   from: '1900-01-01', to: '2999-12-31' }
  ];
}

/** Everything a report needs, gathered once. */
function buildReport(from, to, label) {
  const c  = compute();
  const st = computeStreak();
  const cy = state.settings.displayCurrency;

  const contributions = (state.contributions || [])
    .filter(x => x.date >= from && x.date <= to)
    .slice().sort((a, b) => a.date < b.date ? -1 : 1);

  const snaps = (state.snapshots || [])
    .filter(s => s.date >= from && s.date <= to)
    .slice().sort((a, b) => a.date < b.date ? -1 : 1);

  const byMonth = {};
  contributions.forEach(x => {
    const k = x.date.slice(0, 7);
    byMonth[k] = (byMonth[k] || 0) + toDisplay(x.amount, x.currency);
  });
  const monthKeys = Object.keys(byMonth).sort();
  const totalIn = contributions.reduce((a, x) => a + toDisplay(x.amount, x.currency), 0);

  /* Months the period actually spans, so "funded 9 of 12" means something. */
  let spanMonths = 0;
  if (from > '1900-01-01' && contributions.length + snaps.length >= 0) {
    const a = from.slice(0, 7), b = (to > todayISO() ? todayISO() : to).slice(0, 7);
    let k = a; spanMonths = 0;
    while (k <= b && spanMonths < 1200) { spanMonths++; k = shiftMonth(k, 1); }
  }
  if (!spanMonths && monthKeys.length) spanMonths = monthKeys.length;

  const opening = snaps.length ? snaps[0] : null;
  const closing = snaps.length ? snaps[snaps.length - 1] : null;

  return {
    period: { from, to, label },
    currency: cy,
    generated: new Date(),
    contributions, snaps, byMonth, monthKeys, totalIn, spanMonths,
    txns: (state.transactions || []).filter(t => t.date >= from && t.date <= to)
      .slice().sort((a, b) => a.date < b.date ? -1 : 1),
    monthsFunded: monthKeys.filter(k => byMonth[k] > 0).length,
    opening, closing,
    change: (opening && closing) ? closing.netWorth - opening.netWorth : null,
    c, st,
    caveats: [].concat(
      c.fxMisses && c.fxMisses.length
        ? ['No exchange rate for ' + c.fxMisses.join(', ') + ', so those holdings are not counted in the totals.'] : [],
      c.metalUnpriced && c.metalUnpriced.length
        ? ['No rate for ' + c.metalUnpriced.join(' and ').toLowerCase() + ' you hold, so the totals understate it.'] : [],
      c.metalSampled
        ? ['A sample bullion rate is in use, not a live quote.'] : []
    )
  };
}

function periodTitle(rep) {
  if (rep.period.label) return rep.period.label;
  return rep.period.from + ' to ' + rep.period.to;
}
/** "1900-01-01 to 2999-12-31" is a true but useless way to say "everything". */
function isAllTime(rep) {
  return rep.period.from <= '1900-01-01' && rep.period.to >= '2999-12-31';
}
function periodLine(rep) {
  return isAllTime(rep)
    ? 'Covering every record in the ledger'
    : 'Period ' + rep.period.from + ' to ' + rep.period.to;
}
function fileStem(rep) {
  return 'thodar-' + (rep.period.label || (isAllTime(rep) ? 'all' : rep.period.from + '_' + rep.period.to))
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') + '-' + todayISO();
}

/* ------------------------------------------------------------ the tables
   One definition of each table, rendered three ways. n = numeric. */
function reportTables(rep) {
  const cy = rep.currency, m = v => Math.round(v * 100) / 100;
  const T = [];

  T.push({
    name: 'Summary',
    cols: [{ t: 'Item' }, { t: 'Value', n: false }],
    rows: [
      ['Period', periodTitle(rep)],
      ['From', isAllTime(rep) ? 'the first record' : rep.period.from],
      ['To',   isAllTime(rep) ? 'the last record'  : rep.period.to],
      ['Reported in', cy],
      ['Prepared', rep.generated.toISOString().slice(0, 16).replace('T', ' ') + ' UTC'],
      ['', ''],
      ['Net worth now', money(rep.c.netWorth, cy, 0)],
      ['Assets now', money(rep.c.assets, cy, 0)],
      ['Debts now', money(rep.c.debts, cy, 0)],
      ['', ''],
      ['Invested in this period', money(rep.totalIn, cy, 0)],
      ['Contributions logged', String(rep.contributions.length)],
      ['Months funded', rep.monthsFunded + ' of ' + rep.spanMonths],
      ['Opening net worth', rep.opening ? money(rep.opening.netWorth, rep.opening.currency, 0) : 'no reading'],
      ['Closing net worth', rep.closing ? money(rep.closing.netWorth, rep.closing.currency, 0) : 'no reading'],
      ['Change over the period', rep.change === null ? 'not available' : money(rep.change, cy, 0)],
      ['', ''],
      ['Current streak', rep.st.current + ' month' + (rep.st.current === 1 ? '' : 's')],
      ['Longest streak', rep.st.longest + ' month' + (rep.st.longest === 1 ? '' : 's')],
      ['Last 12 months funded', rep.st.last12 + ' of 12']
    ]
  });

  T.push({
    name: 'Contributions',
    note: 'Every amount you logged inside the period.',
    cols: [{ t: 'Date' }, { t: 'Amount (' + cy + ')', n: true }, { t: 'As entered', n: true },
           { t: 'Currency' }, { t: 'Into' }, { t: 'Note' }],
    rows: rep.contributions.map(x => [
      x.date, m(toDisplay(x.amount, x.currency)), m(x.amount), x.currency,
      x.destination || '', x.note || ''
    ]),
    total: rep.contributions.length
      ? ['Total', m(rep.totalIn), '', '', '', ''] : null
  });

  T.push({
    name: 'By month',
    cols: [{ t: 'Month' }, { t: 'Invested (' + cy + ')', n: true }, { t: 'Target met' }],
    rows: rep.monthKeys.map(k => [
      monthLabel(k), m(rep.byMonth[k]),
      rep.st.target ? (rep.byMonth[k] >= rep.st.target ? 'yes' : 'short') : '-'
    ])
  });

  const inc = rep.txns.filter(t => t.type === 'income').reduce((a, t) => a + toDisplay(t.amount, t.currency), 0);
  const out = rep.txns.filter(t => t.type === 'expense').reduce((a, t) => a + toDisplay(t.amount, t.currency), 0);
  T.push({
    name: 'Income and expenses',
    note: 'Money in and out logged inside the period.',
    cols: [{ t: 'Date' }, { t: 'Type' }, { t: 'Category' }, { t: 'Amount (' + cy + ')', n: true },
           { t: 'As entered', n: true }, { t: 'Currency' }, { t: 'Note' }],
    rows: rep.txns.map(t => [
      t.date, t.type === 'income' ? 'Income' : 'Expense', t.category,
      m((t.type === 'income' ? 1 : -1) * toDisplay(t.amount, t.currency)), m(t.amount), t.currency, t.note || ''
    ]),
    total: rep.txns.length ? ['Left over', '', 'income ' + m(inc) + ' less spending ' + m(out), m(inc - out), '', '', ''] : null
  });

  T.push({
    name: 'History',
    note: 'Net worth as recorded on each day the app took a reading.',
    cols: [{ t: 'Date' }, { t: 'Net worth', n: true }, { t: 'Invested to date', n: true }, { t: 'Currency' }],
    rows: rep.snaps.map(s => [s.date, m(s.netWorth), m(s.contributed), s.currency])
  });

  T.push({
    name: 'Holdings',
    note: 'Positions as they stand today, not as they stood during the period.',
    cols: [{ t: 'Symbol' }, { t: 'Name' }, { t: 'Class' }, { t: 'Account' }, { t: 'ISIN' }, { t: 'Quantity', n: true },
           { t: 'Avg cost', n: true }, { t: 'Price', n: true }, { t: 'Traded in' },
           { t: 'Value (' + cy + ')', n: true }, { t: 'Cost (' + cy + ')', n: true },
           { t: 'Gain (' + cy + ')', n: true }, { t: 'Gain %', n: true }],
    rows: rep.c.rows.map(r => [
      r.holding.symbol, r.holding.name, r.holding.assetClass, r.holding.account || '', r.holding.isin || '',
      m(r.holding.quantity), m(r.holding.avgCost),
      r.price && r.price.price ? m(r.price.price) : '',
      r.bookCcy, m(r.value), m(r.cost), m(r.gain), m(r.gainPct)
    ])
  });

  T.push({
    name: 'Gold and silver',
    note: 'Valued on pure metal content, which is what a buy-back pays.',
    cols: [{ t: 'What it is' }, { t: 'Metal' }, { t: 'Purity' }, { t: 'Grams', n: true },
           { t: 'Pure grams', n: true }, { t: 'Rate per gram', n: true },
           { t: 'Value (' + cy + ')', n: true }],
    rows: rep.c.metalRows.map(r => [
      r.item.name || METAL_LABEL[r.metal], METAL_LABEL[r.metal], r.purity.label,
      m(r.grams), m(r.fineGrams),
      r.known ? m(r.perGramAtPurity) : '', r.known ? m(r.value) : ''
    ])
  });

  T.push({
    name: 'Assets and debts',
    note: 'Things entered by hand rather than priced from a market.',
    cols: [{ t: 'Kind' }, { t: 'Name' }, { t: 'Class' }, { t: 'Amount', n: true },
           { t: 'Currency' }, { t: 'In ' + cy, n: true }, { t: 'Note' }],
    rows: (state.manualAssets || []).map(a => [
      'Asset', a.name, a.assetClass, m(assetValue(a)), a.currency, m(toDisplay(assetValue(a), a.currency)), a.note || ''
    ]).concat((state.liabilities || []).map(l => [
      'Debt', l.name, l.assetClass, m(debtValue(l)), l.currency, m(toDisplay(debtValue(l), l.currency)), l.note || ''
    ]))
  });

  return T;
}

/* ------------------------------------------------------------- markdown */
function reportMarkdown(rep) {
  const T = reportTables(rep), L = [];
  L.push('# Thodar — ' + periodTitle(rep));
  L.push('');
  L.push(periodLine(rep) + '. All figures in **' + rep.currency +
         '** unless a column says otherwise.');
  L.push('Prepared ' + rep.generated.toISOString().slice(0, 16).replace('T', ' ') + ' UTC.');
  L.push('');
  if (rep.caveats.length) {
    L.push('> **Read this first.**');
    rep.caveats.forEach(c => L.push('> - ' + c));
    L.push('');
  }
  T.forEach(t => {
    L.push('## ' + t.name); L.push('');
    if (t.note) { L.push('*' + t.note + '*'); L.push(''); }
    if (!t.rows.length) { L.push('Nothing recorded.'); L.push(''); return; }
    L.push('| ' + t.cols.map(c => c.t).join(' | ') + ' |');
    L.push('|' + t.cols.map(c => c.n ? ' ---: |' : ' --- |').join(''));
    t.rows.forEach(r => L.push('| ' + r.map(v =>
      String(v === null || v === undefined ? '' : v).replace(/\|/g, '\\|')).join(' | ') + ' |'));
    if (t.total) L.push('| ' + t.total.map(v => v === '' ? '' : '**' + v + '**').join(' | ') + ' |');
    L.push('');
  });
  L.push('---');
  L.push('');
  L.push('Positions are as at the date this was prepared. Prices come from a public ' +
         'feed and may be delayed. This is a personal record, not a broker statement.');
  return L.join('\n');
}

/* ----------------------------------------------------------------- xlsx
   A real .xlsx, built here: it is a zip of XML. Stored, not deflated, so no
   compression library is needed and every spreadsheet app still opens it. */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}
function zipStore(files) {
  const enc = new TextEncoder();
  const parts = [], central = [];
  let offset = 0;
  const u16 = n => [n & 255, (n >> 8) & 255];
  const u32 = n => [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255];

  files.forEach(f => {
    const name = enc.encode(f.name);
    const data = enc.encode(f.data);
    const crc = crc32(data);
    const local = new Uint8Array([].concat(
      [0x50, 0x4B, 0x03, 0x04], u16(20), u16(0), u16(0), u16(0), u16(0),
      u32(crc), u32(data.length), u32(data.length), u16(name.length), u16(0)));
    parts.push(local, name, data);
    central.push(new Uint8Array([].concat(
      [0x50, 0x4B, 0x01, 0x02], u16(20), u16(20), u16(0), u16(0), u16(0), u16(0),
      u32(crc), u32(data.length), u32(data.length), u16(name.length),
      u16(0), u16(0), u16(0), u16(0), u32(0), u32(offset))), name);
    offset += local.length + name.length + data.length;
  });
  let cdSize = 0;
  central.forEach(p => cdSize += p.length);
  const eocd = new Uint8Array([].concat(
    [0x50, 0x4B, 0x05, 0x06], u16(0), u16(0), u16(files.length), u16(files.length),
    u32(cdSize), u32(offset), u16(0)));
  return new Blob(parts.concat(central, [eocd]), { type: XLSX_MIME });
}
function colLetter(i) {
  let s = '';
  for (i += 1; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s;
  return s;
}
function xmlEsc(s) {
  return String(s).replace(/[<>&"']/g, ch =>
    ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[ch]))
    /* control characters are not legal in XML at all */
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');
}
function sheetXml(table) {
  const rows = [];
  let n = 0;
  const cell = (ri, ci, v, bold) => {
    const ref = colLetter(ci) + ri;
    const num = typeof v === 'number' && isFinite(v);
    const st = bold ? ' s="1"' : '';
    if (v === '' || v === null || v === undefined) return '<c r="' + ref + '"' + st + '/>';
    return num
      ? '<c r="' + ref + '"' + st + '><v>' + v + '</v></c>'
      : '<c r="' + ref + '"' + st + ' t="inlineStr"><is><t xml:space="preserve">' + xmlEsc(v) + '</t></is></c>';
  };
  const push = (vals, bold) => {
    n++;
    rows.push('<row r="' + n + '">' + vals.map((v, i) => cell(n, i, v, bold)).join('') + '</row>');
  };
  if (table.note) { push([table.note], false); push([]); }
  push(table.cols.map(c => c.t), true);
  table.rows.forEach(r => push(r, false));
  if (table.total) push(table.total, true);
  const widths = table.cols.map((c, i) =>
    '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' +
    Math.min(42, Math.max(10, c.t.length + 4)) + '" customWidth="1"/>').join('');
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<cols>' + widths + '</cols><sheetData>' + rows.join('') + '</sheetData></worksheet>';
}
function reportXlsx(rep) {
  const T = reportTables(rep);
  const files = [];
  files.push({ name: '[Content_Types].xml', data:
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
    '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
    T.map((t, i) => '<Override PartName="/xl/worksheets/sheet' + (i + 1) +
      '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>').join('') +
    '</Types>' });
  files.push({ name: '_rels/.rels', data:
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
    '</Relationships>' });
  files.push({ name: 'xl/workbook.xml', data:
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
    'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' +
    T.map((t, i) => '<sheet name="' + xmlEsc(t.name.slice(0, 31)) + '" sheetId="' + (i + 1) +
      '" r:id="rId' + (i + 1) + '"/>').join('') + '</sheets></workbook>' });
  files.push({ name: 'xl/_rels/workbook.xml.rels', data:
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    T.map((t, i) => '<Relationship Id="rId' + (i + 1) +
      '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet' +
      (i + 1) + '.xml"/>').join('') +
    '<Relationship Id="rId' + (T.length + 1) +
    '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
    '</Relationships>' });
  files.push({ name: 'xl/styles.xml', data:
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font>' +
    '<font><b/><sz val="11"/><name val="Calibri"/></font></fonts>' +
    '<fills count="2"><fill><patternFill patternType="none"/></fill>' +
    '<fill><patternFill patternType="gray125"/></fill></fills>' +
    '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
    '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs>' +
    '</styleSheet>' });
  T.forEach((t, i) => files.push({ name: 'xl/worksheets/sheet' + (i + 1) + '.xml', data: sheetXml(t) }));
  return zipStore(files);
}

/* -------------------------------------------------------------------- pdf
   Through the browser's own print dialog, where "Save as PDF" is a
   destination. That is deliberate: it is the only route that renders the
   rupee sign and Indian digit grouping correctly without shipping a font. */
function reportPrintHtml(rep) {
  const T = reportTables(rep);
  const head = '<meta charset="utf-8"><title>' + xmlEsc('Thodar - ' + periodTitle(rep)) + '</title>';
  const css = `
    @page { size: A4; margin: 16mm 14mm; }
    * { box-sizing: border-box; }
    body { font: 11px/1.5 -apple-system,"Segoe UI",Roboto,Arial,sans-serif; color:#14181f; margin:0; }
    h1 { font-size:20px; margin:0 0 4px; }
    h2 { font-size:13px; margin:20px 0 6px; padding-top:7px; border-top:1px solid #d8dde5;
         break-after:avoid; page-break-after:avoid; }
    .lede { color:#5a6475; margin:0 0 3px; }
    .note { color:#6b7585; font-style:italic; margin:0 0 5px; }
    .warn { border:1px solid #e4c58a; background:#fdf8ef; border-left:3px solid #8a5a0b;
            padding:8px 10px; margin:10px 0; border-radius:3px; }
    .warn b { color:#8a5a0b; }
    .warn ul { margin:4px 0 0; padding-left:16px; }
    table { width:100%; border-collapse:collapse; margin:0 0 6px; }
    th { text-align:left; font-size:9px; text-transform:uppercase; letter-spacing:.06em;
         color:#6b7585; border-bottom:1px solid #14181f; padding:0 6px 3px 0; }
    td { padding:3px 6px 3px 0; border-bottom:1px solid #e7eaf0; vertical-align:top; }
    tr { break-inside:avoid; page-break-inside:avoid; }
    .n { text-align:right; font-variant-numeric:tabular-nums; white-space:nowrap; }
    tfoot td { font-weight:700; border-top:1px solid #14181f; border-bottom:0; }
    .empty { color:#6b7585; font-style:italic; margin:0 0 8px; }
    .foot { margin-top:22px; padding-top:8px; border-top:1px solid #d8dde5;
            color:#6b7585; font-size:9.5px; }
    @media print { .noprint { display:none !important; } }
    .noprint { position:sticky; top:0; background:#14181f; color:#fff; padding:10px 14px;
               margin:-16px -14px 16px; font-size:12px; }
    .noprint button { font:inherit; padding:5px 12px; border-radius:99px; border:0;
               background:#E8A33D; color:#1a1205; font-weight:600; cursor:pointer; margin-left:8px; }
  `;
  const body = [];
  body.push('<div class="noprint">Choose <b>Save as PDF</b> as the destination.' +
            '<button onclick="window.print()">Print / Save as PDF</button></div>');
  body.push('<h1>Thodar — ' + xmlEsc(periodTitle(rep)) + '</h1>');
  body.push('<p class="lede">' + xmlEsc(periodLine(rep)) +
            '. Figures in ' + xmlEsc(rep.currency) + ' unless a column says otherwise.</p>');
  body.push('<p class="lede">Prepared ' +
            rep.generated.toISOString().slice(0, 16).replace('T', ' ') + ' UTC.</p>');
  if (rep.caveats.length) {
    body.push('<div class="warn"><b>Read this first.</b><ul>' +
      rep.caveats.map(c => '<li>' + xmlEsc(c) + '</li>').join('') + '</ul></div>');
  }
  T.forEach(t => {
    body.push('<h2>' + xmlEsc(t.name) + '</h2>');
    if (t.note) body.push('<p class="note">' + xmlEsc(t.note) + '</p>');
    if (!t.rows.length) { body.push('<p class="empty">Nothing recorded.</p>'); return; }
    const num = i => t.cols[i] && t.cols[i].n;
    body.push('<table><thead><tr>' +
      t.cols.map(c => '<th class="' + (c.n ? 'n' : '') + '">' + xmlEsc(c.t) + '</th>').join('') +
      '</tr></thead><tbody>' +
      t.rows.map(r => '<tr>' + r.map((v, i) =>
        '<td class="' + (num(i) ? 'n' : '') + '">' +
        xmlEsc(typeof v === 'number' ? groupNumber(v, state.settings.numberFormat, 2) : (v === null || v === undefined ? '' : v)) +
        '</td>').join('') + '</tr>').join('') +
      '</tbody>' + (t.total ? '<tfoot><tr>' + t.total.map((v, i) =>
        '<td class="' + (num(i) ? 'n' : '') + '">' +
        xmlEsc(typeof v === 'number' ? groupNumber(v, state.settings.numberFormat, 2) : v) + '</td>').join('') +
        '</tr></tfoot>' : '') + '</table>');
  });
  body.push('<p class="foot">Positions are as at the date this was prepared, not as at the end ' +
            'of the period. Prices come from a public feed and may be delayed. A personal ' +
            'record, not a broker statement.</p>');
  return '<!DOCTYPE html><html><head>' + head + '<style>' + css + '</style></head><body>' +
         body.join('\n') + '</body></html>';
}
function reportPdf(rep) {
  const w = window.open('', '_blank');
  if (!w) { toast('Your browser blocked the report window. Allow pop-ups for this site and try again.'); return false; }
  w.document.open(); w.document.write(reportPrintHtml(rep)); w.document.close();
  setTimeout(() => { try { w.focus(); w.print(); } catch (e) {} }, 600);
  return true;
}

/* ------------------------------------------------------------- the dialog */
function openExport() {
  const pres = periodPresets();
  let from = pres[2].from, to = pres[2].to, label = pres[2].label, active = 'y12';

  const paint = () => {
    $('#exFrom').value = from;
    $('#exTo').value = to;
    $$('#exPresets .ctl').forEach(b =>
      b.classList.toggle('on', b.getAttribute('data-p') === active));
    const rep = buildReport(from, to, label);
    $('#exCount').innerHTML =
      '<ul class="fresh-list">' +
      '<li><span>Contributions in this period</span><b>' + rep.contributions.length + '</b></li>' +
      '<li><span>Invested in this period</span><b>' + esc(money(rep.totalIn, rep.currency, 0)) + '</b></li>' +
      '<li><span>Net worth readings</span><b>' + rep.snaps.length + '</b></li>' +
      '<li><span>Positions held today</span><b>' +
        (rep.c.rows.length + rep.c.metalRows.length +
         state.manualAssets.length + state.liabilities.length) + '</b></li>' +
      '</ul>';
    return rep;
  };

  $('#exPresets').innerHTML = pres.map(p =>
    '<button class="ctl" data-p="' + p.k + '">' + esc(p.label) + '</button>').join('');
  $$('#exPresets .ctl').forEach(b => b.onclick = () => {
    const p = pres.find(x => x.k === b.getAttribute('data-p'));
    from = p.from; to = p.to; label = p.label; active = p.k; paint();
  });
  ['#exFrom', '#exTo'].forEach(sel => $(sel).onchange = () => {
    from = $('#exFrom').value || from;
    to   = $('#exTo').value   || to;
    if (from > to) { const t = from; from = to; to = t; }
    label = ''; active = ''; paint();
  });

  const go = fmt => () => {
    const rep = buildReport(from, to, label);
    const stem = fileStem(rep);
    if (fmt === 'md') {
      saveBlob(new Blob([reportMarkdown(rep)], { type: 'text/markdown;charset=utf-8' }), stem + '.md');
      toast('Markdown report downloaded.');
    } else if (fmt === 'xlsx') {
      saveBlob(reportXlsx(rep), stem + '.xlsx');
      toast('Excel workbook downloaded.');
    } else {
      if (reportPdf(rep)) toast('Choose "Save as PDF" in the print dialog.');
      return;
    }
    closeModal('#exportModal');
  };
  $('#exPdf').onclick  = go('pdf');
  $('#exXls').onclick  = go('xlsx');
  $('#exMd').onclick   = go('md');

  paint();
  openModal('#exportModal');
}

/* ---------------------------------------------------------------- firebase */

async function initFirebase() {
  const cfg = window.THODAR_FIREBASE;
  if (!cfg || !cfg.apiKey || String(cfg.apiKey).indexOf('REPLACE_ME') === 0) return false;
  try {
    const appMod  = await import('https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js');
    const authMod = await import('https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js');
    const fsMod   = await import('https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js');

    const app = appMod.initializeApp(cfg);
    fbAuth = authMod.getAuth(app);
    db = fsMod.getFirestore(app);
    window.THODAR_FS = fsMod;
    window.THODAR_AUTH = authMod;

    authMod.onAuthStateChanged(fbAuth, async u => {
      user = u || null;
      if (user) {
        try {
          const snap = await fsMod.getDoc(fsMod.doc(db, 'ledgers', user.uid));
          if (snap.exists() && snap.data().payload) {
            state = mergeState(JSON.parse(snap.data().payload));
            toast('Ledger loaded from your Firebase project.');
          } else {
            await save(true);
            toast('This device’s ledger is now synced to Firebase.');
          }
        } catch (e) {
          toast('Signed in, but Firestore refused the read: ' + (e.code || 'unknown') + '. Check firestore.rules is deployed.');
        }
      }
      render(); renderOther(); refreshPrices();
    });
    return true;
  } catch (e) {
    console.warn('Firebase did not start:', e);
    return false;
  }
}

async function toggleAuth() {
  if (!db || !fbAuth) return;
  const A = window.THODAR_AUTH;
  if (user) { await A.signOut(fbAuth); user = null; toast('Signed out. The ledger stays on this device.'); render(); return; }
  try {
    await A.signInWithPopup(fbAuth, new A.GoogleAuthProvider());
  } catch (e) {
    toast('Sign-in failed: ' + (e.code || 'unknown') +
      (String(e.code).indexOf('unauthorized-domain') > -1
        ? '. Add this domain under Authentication → Settings → Authorised domains.' : ''));
  }
}

/* -------------------------------------------------------------------- boot */

function startTimer() {
  clearInterval(refreshTimer);
  const ms = Math.max(15, Number(state.settings.refreshSeconds) || 60) * 1000;
  refreshTimer = setInterval(() => { if (!document.hidden) refreshPrices(); }, ms);
}

async function boot() {
  loadCaches();

  const hadLocal = localLoad();
  if (!hadLocal) {
    if (window.THODAR_SEED) {
      /* the single-file build carries its seed inline, because fetch() is
         blocked on file:// URLs */
      state = mergeState(window.THODAR_SEED);
      localSave();
    } else {
      try {
        const seed = await fetch('config.json', { cache: 'no-store' }).then(r => r.json());
        state = mergeState(seed);
        localSave();
      } catch (e) { state = mergeState({}); }
    }
  }

  sampleSpot = {
    gold:   Number((state.sampleSpot || {}).gold)   || 0,
    silver: Number((state.sampleSpot || {}).silver) || 0
  };

  document.body.classList.add('first-paint');
  setTimeout(() => document.body.classList.remove('first-paint'), 1700);

  render(); renderOther();

  /* Rates first — every converted figure depends on them. */
  await refreshFx();
  render();

  await initFirebase();
  render(); renderOther();

  refreshPrices();
  startTimer();

  document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshPrices(); });
}

/* ------------------------------------------------------------------- wiring */

document.addEventListener('DOMContentLoaded', () => {
  $('#ccyPick').addEventListener('change', e => {
    state.settings.displayCurrency = e.target.value;
    save(true); render(); renderOther();
  });
  $('#refreshBtn').addEventListener('click', () => refreshPrices(true));
  $('#authBtn').addEventListener('click', toggleAuth);
  $('#settingsBtn').addEventListener('click', openSettings);
  $('#addHoldingBtn').addEventListener('click', () => openHolding());
  $('#addMetalBtn').addEventListener('click', () => openMetal());
  /* The type picker (features.js) leads to the right form for each kind of
     asset or loan; without it, the plain forms still work. */
  $('#addAssetBtn').addEventListener('click', () => typeof openPicker === 'function' ? openPicker('asset') : openAsset(null, 'asset'));
  $('#addDebtBtn').addEventListener('click', () => typeof openPicker === 'function' ? openPicker('debt') : openAsset(null, 'debt'));
  $('#logBtn').addEventListener('click', () => openContribution());
  $('#exportBtn').addEventListener('click', exportLedger);
  $('#freshBtn').addEventListener('click', openFresh);
  $('#exportBtn2').addEventListener('click', openExport);
  $('#importInput').addEventListener('change', e => { if (e.target.files[0]) importLedger(e.target.files[0]); });

  $$('[data-close]').forEach(b => b.addEventListener('click', () => closeModal(b.dataset.close)));
  $$('.scrim').forEach(s => s.addEventListener('click', e => { if (e.target === s) s.classList.remove('show'); }));
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') $$('.scrim.show').forEach(s => s.classList.remove('show'));
  });

  boot();
});

/* a tiny surface for the empty-state buttons */
window.__thodar = { openHolding, openContribution, openAsset, openMetal, openMetalRate, openSettings, openFresh, startFresh, openExport, buildReport, reportMarkdown, reportXlsx, reportPrintHtml, compute, assetValue, fdValueOn };


/* ===========================================================================
   Motion
   The page is complete and readable before any of this runs. Entrance
   animations fire once and are tracked here, because render() rebuilds the
   DOM on every price refresh, and a chain that re-forged itself every sixty
   seconds would be unbearable.
   =========================================================================== */

const ANIM = {
  chainForged: false,
  chartsDrawn: {},
  allocGrown: false,
  goalFilled: false,
  figures: {},      /* element id -> the number it last showed */
  prices: {},       /* symbol     -> the price it last showed */
  justFunded: null, /* a month funded in this session, to stamp once */
  celebrate: 0      /* a milestone run, to ring once */
};

function reducedMotion() {
  return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
}

/** Roll a figure from what it was showing to what it now is. Formatting stays
    with the caller, so every intermediate value is a properly formatted one. */
function rollFigure(id, value, fmt, dur) {
  const el = document.getElementById(id);
  if (!el) return;
  /* Rolling is only meaningful when the unit stays put. Across a currency
     switch the old and new figures measure different things, and easing
     between them would put numbers on screen that were never true - so a
     currency change snaps, and only a real move in value rolls. */
  const ccy = state.settings.displayCurrency;
  const prev = ANIM.figures[id];
  ANIM.figures[id] = { value: value, ccy: ccy };
  if (reducedMotion() || !prev || prev.ccy !== ccy ||
      prev.value === value || !isFinite(prev.value) || !isFinite(value)) {
    el.textContent = fmt(value); return;
  }
  const from = prev.value;
  const t0 = performance.now(), span = dur || 780;
  const step = now => {
    const t = Math.min(1, (now - t0) / span);
    const e = 1 - Math.pow(1 - t, 3);                    /* ease out cubic */
    el.textContent = fmt(from + (value - from) * e);
    if (t < 1) requestAnimationFrame(step); else el.textContent = fmt(value);
  };
  requestAnimationFrame(step);
}

/** Trace a chart's lines, once, the first time that chart appears. */
function animateChart(rootSel, key) {
  const root = document.querySelector(rootSel);
  if (!root || ANIM.chartsDrawn[key] || reducedMotion()) return;
  const paths = root.querySelectorAll('path[data-draw]');
  if (!paths.length) return;
  ANIM.chartsDrawn[key] = true;
  paths.forEach((path, i) => {
    let len = 0;
    try { len = path.getTotalLength(); } catch (e) { return; }
    if (!len) return;
    path.style.strokeDasharray = len;
    path.style.strokeDashoffset = len;
    path.style.animationDelay = (i * 0.14) + 's';
    path.classList.add('draw');
  });
  root.querySelectorAll('.chart circle').forEach(c => c.classList.add('pop'));
  root.querySelectorAll('.chart polygon').forEach(g => g.classList.add('fade-in'));
}

/** One ring around the hero when a run reaches a milestone. Not confetti. */
function celebrate() {
  const hero = document.querySelector('.hero');
  if (!hero || reducedMotion()) return;
  const r = document.createElement('div');
  r.className = 'milestone-ring';
  hero.appendChild(r);
  setTimeout(() => r.remove(), 1000);
}

/** Flash a price cell in the direction it moved, once, when it changes. */
function tickClass(symbol, price) {
  const was = ANIM.prices[symbol];
  ANIM.prices[symbol] = price;
  if (was === undefined || was === price || reducedMotion()) return '';
  return price > was ? 'ticked-up' : 'ticked-down';
}


/* ===========================================================================
   Dashboard
   A second view of the same ledger, opened from the rail. Each card is a
   Peak Chart - after "Peak Chart" by Louis Studios (studios.lou15.com),
   ported from React to plain canvas so Thodar keeps its promise of no
   dependencies and no build step. The cards read only what the ledger already
   holds - logged contributions, the daily readings it saves, and the
   projection you set - so nothing here is estimated or back-filled. Every
   card is fenced off from the rest of the app: if one of them fails, the
   ledger still renders.
   =========================================================================== */

const PeakDash = (() => {
  /* Card geometry, in card units (540 wide, 696 tall). */
  const CW = 540, CH = 696, CR = 56;
  const HN = CH / CW, RN = CR / CW;
  const BX = 0.32 * CW, BY = 0.16 * CW;

  /* The glow field, painted as layers: a blue fill, soft shades that carve the
     dark middle, hazes, then three inner rims pushed up from the bottom edge.
     Shapes are in card widths (cx, cy, sx, sy, angle; rims: offset, spread,
     softness). */
  const FIELD_FILL = '#1678ff';
  const FIELD_SHADES = [
    { shape: [0.4748, 0.8152, 0.7509, 0.8801, 0.7026], color: '#000000', opacity: 1 },
    { shape: [0.3741, 0.2723, 0.7371, 0.3009, 0.1168], color: '#020000', opacity: 1 },
    { shape: [0.7846, 0.0251, 0.3833, 0.1301, -0.5566], color: '#2e85ff', opacity: 0.4756 },
    { shape: [0.6206, -0.2018, 0.1282, 0.5909, 0.2754], color: '#3584ff', opacity: 0.3146 },
    { shape: [0.6000, 1.2391, 0.8270, 0.2111, -1.6357], color: '#000d1e', opacity: 1 },
    { shape: [0.0964, 0.5388, 1000.0000, 0.1285, 0.5421], color: '#000005', opacity: 0.2298 }
  ];
  const FIELD_RIMS = [
    { shape: [0.1207, -0.0365, 0.0492], color: '#2667ff', opacity: 1 },
    { shape: [0.0667, -0.0166, 0.0176], color: '#467dff', opacity: 1 },
    { shape: [0.0370, -0.0134, 0.0154], color: '#c2ffff', opacity: 0.8091 }
  ];
  const HALO = { cx: 0.4996, cy: 0.6438, sx: 0.2498, sy: 0.2433, opacity: 0.845, color: '#0e50ff' };
  const BREATH_GAIN = 0.42;
  const GRAIN = 1.7;

  /* Plot frame and marks. */
  const PLOT_X0 = 20.29, PLOT_X1 = 503.69, PLOT_TOP = 158.49, PLOT_BOTTOM = 385.28;
  const LINE_W = 7.1, LINE_COLOR = '#6496e2', LINE_FALLOFF = 108, LINE_POWER = 1.44;
  /* The original lets the line fade to nothing away from the peak. A ledger
     has to show every month, so the rest of the line keeps a floor. */
  const LINE_FLOOR = 0.32;
  const DOT_R = 13;
  const GRID_DX = 40.64, GRID_DY = 40.07, GRID_Y0 = 468.7, GRID_COLOR = '#5a87e1', GRID_ALPHA = 0.23;

  /* Timeline (seconds). */
  const T_GRID = 0.9, T_DRAW0 = 0.25, T_DRAW = 2.1, T_NUM0 = 1.0, T_NUM = 1.7;
  const T_ARROW = 2.65, T_REST = 3.3, T_MORPH = 0.75;

  /* The accent the artwork is drawn in; any other accent hue-shifts the canvas. */
  const BASE_ACCENT = '#4f8ef7';
  const DOT_TOP = '#2680ff', DOT_MID = '#75aafa', DOT_BOTTOM = '#d0e4fd';
  const DOT_GLOW = '#287dff', PULSE_COLOR = '#78afff';

  /* ---------- maths ---------- */

  const clamp01 = x => (x < 0 ? 0 : x > 1 ? 1 : x);
  const smooth = x => { const t = clamp01(x); return t * t * (3 - 2 * t); };
  const easeInOut = x => { const t = clamp01(x); return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; };
  const easeOut = x => 1 - Math.pow(1 - clamp01(x), 3);
  const backOut = x => { const t = clamp01(x), c = 1.9; return 1 + (c + 1) * Math.pow(t - 1, 3) + c * Math.pow(t - 1, 2); };
  function erf(x) {
    const s = x < 0 ? -1 : 1, a = Math.abs(x);
    const t = 1 / (1 + 0.3275911 * a);
    const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-a * a);
    return s * y;
  }
  const phi = x => 0.5 * (1 + erf(x / Math.SQRT2));
  /** Signed distance to the card outline in card widths, negative inside. */
  function sdf(u, v) {
    const qx = Math.abs(u - 0.5) - (0.5 - RN);
    const qy = Math.abs(v - HN / 2) - (HN / 2 - RN);
    const ox = Math.max(qx, 0), oy = Math.max(qy, 0);
    return Math.sqrt(ox * ox + oy * oy) + Math.min(Math.max(qx, qy), 0) - RN;
  }
  function rng(seed) {
    let s = seed >>> 0;
    return () => {
      s = (s + 0x6d2b79f5) >>> 0;
      let t = s;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function rgbOf(color) {
    const c = String(color).trim();
    const hex = /^#([0-9a-f]{6}|[0-9a-f]{3})(?![0-9a-f])/i.exec(c);
    if (hex) {
      const h = hex[1].length === 3 ? hex[1].split('').map(d => d + d).join('') : hex[1];
      return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
    }
    const m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(c);
    return m ? [+m[1], +m[2], +m[3]] : [0, 0, 0];
  }
  const rgba = (color, a) => `rgba(${rgbOf(color).join(',')},${a.toFixed(4)})`;
  /** Hue (degrees) and HSL saturation (0..1) of a hex or rgb() colour. */
  function hslOf(color) {
    if (!/^\s*(#|rgb)/i.test(color)) return null;
    const [r, g, b] = rgbOf(color).map(v => v / 255);
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    const l = (mx + mn) / 2, d = mx - mn;
    if (d === 0) return [0, 0];
    const sat = d / (1 - Math.abs(2 * l - 1));
    const h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return [(h * 60 + 360) % 360, sat];
  }
  /** Any accent other than the one the artwork is painted in hue-shifts the canvas. */
  function tintFor(accent) {
    const a = hslOf(accent || BASE_ACCENT), b = hslOf(BASE_ACCENT);
    if (!a || !b) return '';
    let d = a[0] - b[0];
    if (d > 180) d -= 360;
    if (d < -180) d += 360;
    const k = b[1] > 0 ? a[1] / b[1] : 1;
    if (Math.abs(d) < 0.5 && Math.abs(k - 1) < 0.02) return '';
    return `hue-rotate(${d.toFixed(1)}deg) saturate(${k.toFixed(3)})`;
  }

  /* ---------- static layers, painted once per size and shared by every card ---------- */

  function makeCanvas(w, h) {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w));
    c.height = Math.max(1, Math.round(h));
    return c;
  }

  const layerCache = {};
  function cached(key, make) {
    if (!layerCache[key]) {
      if (Object.keys(layerCache).length > 18) Object.keys(layerCache).forEach(k => delete layerCache[k]);
      layerCache[key] = make();
    }
    return layerCache[key];
  }

  /** The card glow at `px` pixels per card width: the resting field and a brighter copy for the breath. */
  function buildField(px, seed) {
    const w = Math.round(px), h = Math.round(px * HN);
    const rest = makeCanvas(w, h), lift = makeCanvas(w, h);
    const c1 = rest.getContext('2d'), c2 = lift.getContext('2d');
    const i1 = c1.createImageData(w, h), i2 = c2.createImageData(w, h);
    const d1 = i1.data, d2 = i2.data;
    const rand = rng(seed);
    const fill = rgbOf(FIELD_FILL);
    const shades = FIELD_SHADES.map(({ shape: [cx, cy, sx, sy, th], color, opacity }) => ({
      cx, cy, isx: 1 / Math.abs(sx), isy: 1 / Math.abs(sy), c: Math.cos(th), s: Math.sin(th), rgb: rgbOf(color), a: opacity
    }));
    const rims = FIELD_RIMS.map(({ shape: [off, sp, sg], color, opacity }) => ({ off, sp, sg, rgb: rgbOf(color), a: opacity }));
    const k2 = 1 + BREATH_GAIN;
    for (let j = 0; j < h; j++) {
      const v = (j + 0.5) / w;
      for (let i = 0; i < w; i++) {
        const u = (i + 0.5) / w;
        let r = fill[0], g = fill[1], b = fill[2];
        for (const o of shades) {
          const du = u - o.cx, dv = v - o.cy;
          const x = (o.c * du + o.s * dv) * o.isx;
          const y = (-o.s * du + o.c * dv) * o.isy;
          const m = o.a * Math.exp(-0.5 * (x * x + y * y));
          r += m * (o.rgb[0] - r); g += m * (o.rgb[1] - g); b += m * (o.rgb[2] - b);
        }
        let r2 = r, g2 = g, b2 = b;
        for (const o of rims) {
          /* inner shadow of the card pushed up by `off`: a blurred box, with extra light in the round corners */
          const vs = v + o.off;
          const dx = Math.min(u, 1 - u), dy = Math.min(vs, HN - vs);
          const ratio = Math.min(1, phi((-sdf(u, vs) - o.sp) / o.sg) / Math.max(1e-9, phi((Math.min(dx, dy) - o.sp) / o.sg)));
          const k = 1 - phi((dx - o.sp) / o.sg) * phi((dy - o.sp) / o.sg) * ratio;
          const m = o.a * k;
          r += m * (o.rgb[0] - r); g += m * (o.rgb[1] - g); b += m * (o.rgb[2] - b);
          const m2 = Math.min(1, m * k2);
          r2 += m2 * (o.rgb[0] - r2); g2 += m2 * (o.rgb[1] - g2); b2 += m2 * (o.rgb[2] - b2);
        }
        const n = (rand() + rand() + rand() - 1.5) * 2 * GRAIN;
        const p = (j * w + i) * 4;
        d1[p] = r + n; d1[p + 1] = g + n; d1[p + 2] = b + n; d1[p + 3] = 255;
        d2[p] = r2 + n; d2[p + 1] = g2 + n; d2[p + 2] = b2 + n; d2[p + 3] = 255;
      }
    }
    c1.putImageData(i1, 0, 0);
    c2.putImageData(i2, 0, 0);
    return { rest, lift };
  }

  /** Soft light that spills from behind the card onto the stage. */
  function buildHalo(px) {
    const s = 0.25;
    const w = Math.max(8, Math.round((CW + 2 * BX) * px * s / CW));
    const h = Math.max(8, Math.round((CH + 2 * BY) * px * s / CW));
    const c = makeCanvas(w, h);
    const ctx = c.getContext('2d');
    const img = ctx.createImageData(w, h);
    const [hr, hg, hb] = rgbOf(HALO.color);
    for (let j = 0; j < h; j++) {
      const v = ((j + 0.5) / h * (CH + 2 * BY) - BY) / CW;
      for (let i = 0; i < w; i++) {
        const u = ((i + 0.5) / w * (CW + 2 * BX) - BX) / CW;
        const a = (u - HALO.cx) / HALO.sx, e = (v - HALO.cy) / HALO.sy;
        const k = Math.exp(-0.5 * (a * a + e * e)) * HALO.opacity;
        const p = (j * w + i) * 4;
        img.data[p] = hr; img.data[p + 1] = hg; img.data[p + 2] = hb; img.data[p + 3] = Math.min(255, k * 255);
      }
    }
    ctx.putImageData(img, 0, 0);
    return c;
  }

  /** Faint grid that fades out upward and toward the sides. */
  function buildGrid(px) {
    const w = Math.round(px), h = Math.round(px * HN);
    const c = makeCanvas(w, h);
    const ctx = c.getContext('2d');
    const s = px / CW;
    ctx.scale(s, s);
    ctx.strokeStyle = GRID_COLOR;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let k = -6; k <= 6; k++) {
      const x = CW / 2 + GRID_DX * k;
      ctx.moveTo(x, 250); ctx.lineTo(x, CH);
    }
    for (let k = -6; k <= 6; k++) {
      const y = GRID_Y0 + GRID_DY * k;
      if (y < 250 || y > CH) continue;
      ctx.moveTo(0, y); ctx.lineTo(CW, y);
    }
    ctx.stroke();
    /* alpha mask: plateau in the lower middle, smooth fade up and out */
    const mw = 64, mh = Math.round(64 * HN);
    const m = makeCanvas(mw, mh);
    const mc = m.getContext('2d');
    const img = mc.createImageData(mw, mh);
    for (let j = 0; j < mh; j++) {
      const y = (j + 0.5) / mh * CH;
      const my = smooth((y - 350) / 230);
      for (let i = 0; i < mw; i++) {
        const x = (i + 0.5) / mw * CW;
        const mx = Math.exp(-0.5 * Math.pow((x - CW / 2) / 92, 2));
        img.data[(j * mw + i) * 4 + 3] = Math.round(255 * GRID_ALPHA * mx * my);
      }
    }
    mc.putImageData(img, 0, 0);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'destination-in';
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(m, 0, 0, w, h);
    return c;
  }

  /* ---------- curve ---------- */

  /** Monotone cubic (Steffen) through evenly spaced points, sampled once per
      card unit. It never overshoots, so the highest data point is the top of
      the curve and the dot sits on it. */
  function buildCurve(data) {
    const clean = (data || []).map(v => (isFinite(v) ? Number(v) : 0));
    const vals = clean.length >= 2 ? clean : clean.length === 1 ? [clean[0], clean[0]] : [0, 0];
    const n = vals.length;
    let lo = Infinity, hi = -Infinity, pk = 0;
    for (let i = 0; i < n; i++) {
      if (vals[i] < lo) lo = vals[i];
      if (vals[i] > hi) { hi = vals[i]; pk = i; }
    }
    const span = hi - lo || 1;
    const yv = vals.map(v => (hi === lo ? (PLOT_TOP + PLOT_BOTTOM) / 2 : PLOT_TOP + (1 - (v - lo) / span) * (PLOT_BOTTOM - PLOT_TOP)));
    const h = (PLOT_X1 - PLOT_X0) / (n - 1);
    const sl = [];
    for (let i = 0; i < n - 1; i++) sl.push((yv[i + 1] - yv[i]) / h);
    const m = [sl[0]];
    for (let i = 1; i < n - 1; i++) {
      const a = sl[i - 1], b = sl[i];
      m.push((Math.sign(a) + Math.sign(b)) * Math.min(Math.abs(a), Math.abs(b), 0.25 * Math.abs(a + b)));
    }
    m.push(sl[n - 2]);
    const ys = new Float32Array(CW + 1);
    for (let x = 0; x <= CW; x++) {
      let y;
      /* Outside the plot the line holds flat rather than extrapolating, so a
         steep first or last month never runs off the card. */
      if (x <= PLOT_X0) y = yv[0];
      else if (x >= PLOT_X1) y = yv[n - 1];
      else {
        const t = (x - PLOT_X0) / h;
        const i = Math.min(n - 2, Math.floor(t));
        const f = t - i, f2 = f * f, f3 = f2 * f;
        y = (2 * f3 - 3 * f2 + 1) * yv[i] + (f3 - 2 * f2 + f) * h * m[i] + (-2 * f3 + 3 * f2) * yv[i + 1] + (f3 - f2) * h * m[i + 1];
      }
      ys[x] = y;
    }
    return { ys, vals, peakX: PLOT_X0 + pk * h, n };
  }
  function curveY(ys, x) {
    const xc = Math.max(0, Math.min(CW, x));
    const i = Math.min(CW - 1, Math.floor(xc));
    const f = xc - i;
    return ys[i] * (1 - f) + ys[i + 1] * f;
  }
  const lineAlpha = d => Math.max(LINE_FLOOR, Math.exp(-Math.pow(Math.abs(d) / LINE_FALLOFF, LINE_POWER)));

  /* ---------- timeline ---------- */

  function inverseEase(target) {
    let lo = 0, hi = 1;
    for (let i = 0; i < 24; i++) {
      const m = (lo + hi) / 2;
      if (easeInOut(m) < target) lo = m; else hi = m;
    }
    return (lo + hi) / 2;
  }
  /** When the drawing tip reaches card x. The line is drawn across the plot only. */
  const tLand = x => T_DRAW0 + T_DRAW * inverseEase(clamp01((x - PLOT_X0) / (PLOT_X1 - PLOT_X0)));

  function frameAt(t) {
    const f = {
      grid: smooth(t / T_GRID),
      draw: easeInOut((t - T_DRAW0) / T_DRAW),
      dotS: backOut((t - T_DRAW0) / 0.4),
      dotA: smooth((t - T_DRAW0) / 0.2),
      num: easeOut((t - T_NUM0) / T_NUM),
      numA: smooth((t - T_NUM0) / 0.45),
      numY: 1 - easeOut((t - T_NUM0) / 0.7),
      arrow: backOut((t - T_ARROW) / 0.45),
      arrowA: smooth((t - T_ARROW) / 0.18),
      breath: 0
    };
    if (t > T_REST) f.breath = 0.6 * Math.pow(Math.sin((Math.PI * (t - T_REST)) / 7), 2);
    return f;
  }

  /* ---------- one card ---------- */

  const CHECK = '<svg viewBox="0 0 12 9" aria-hidden="true"><path d="M1 4.6 L4.4 8 L11 1"/></svg>';

  class PeakCard {
    constructor(opts) {
      this.o = Object.assign({
        data: [0, 0], labels: [], value: 0, format: v => String(Math.round(v)), formatPoint: null,
        title: '', caption: '', updated: '', trend: 'none', periods: [], period: '',
        onPeriod: null, accent: BASE_ACCENT, aria: ''
      }, opts);
      this.width = 0; this.u = 1;
      this.key = this.o.data.join(',');
      this.L = { curve: buildCurve(this.o.data), from: null, morph: 1, value: this.o.value, valueFrom: 0,
                 valueT: 1, shown: 0, hover: null, hoverX: 0, hoverMix: 0 };
      this.reduce = reducedMotion();
      this.clock = this.reduce ? T_REST + 0.01 : 0;
      this.started = this.reduce;
      this.visible = false; this.raf = 0; this.last = performance.now(); this.open = false;

      const el = document.createElement('div');
      el.className = 'pk-card';
      el.innerHTML =
        '<canvas aria-hidden="true"></canvas>' +
        '<div class="pk-hit"></div>' +
        '<span class="sr pk-sr"></span>' +
        '<p class="pk-updated"></p>' +
        '<button type="button" class="pk-pill" aria-haspopup="listbox" aria-expanded="false">' +
          '<span class="pk-period"></span><svg viewBox="0 0 12 7" aria-hidden="true"><path d="M0.8 0.8 L6 6 L11.2 0.8"/></svg></button>' +
        '<div class="pk-menu" role="listbox" aria-label="Period"></div>' +
        '<div class="pk-read" aria-hidden="true"><span class="pk-read-v"></span><span class="pk-read-l"></span></div>' +
        '<p class="pk-title"></p>' +
        '<div class="pk-num" aria-hidden="true"><div class="pk-value"><span class="pk-digits-wrap"><span class="pk-ghost"></span>' +
          '<span class="pk-digits"></span></span><svg class="pk-arrow none" viewBox="0 0 8 8" aria-hidden="true">' +
          '<path d="M0.6 7.4 L7.2 0.8 M2 0.6 L7.4 0.6 L7.4 6"/></svg></div></div>' +
        '<p class="pk-caption"></p>';
      this.el = el;
      const q = s => el.querySelector(s);
      this.canvas = q('canvas'); this.ctx = this.canvas.getContext('2d');
      this.hit = q('.pk-hit'); this.srEl = q('.pk-sr'); this.updEl = q('.pk-updated');
      this.pill = q('.pk-pill'); this.periodEl = q('.pk-period'); this.menu = q('.pk-menu');
      this.read = q('.pk-read'); this.readV = q('.pk-read-v'); this.readL = q('.pk-read-l');
      this.titleEl = q('.pk-title'); this.numEl = q('.pk-num'); this.valueEl = q('.pk-value');
      this.ghost = q('.pk-ghost'); this.digits = q('.pk-digits'); this.arrow = q('.pk-arrow');
      this.capEl = q('.pk-caption');

      this.tick = this.tick.bind(this);
      const move = e => this.onMove(e), leave = () => this.onLeave();
      this.hit.addEventListener('pointermove', move);
      this.hit.addEventListener('pointerdown', move);
      this.hit.addEventListener('pointerleave', leave);
      this.hit.addEventListener('pointercancel', leave);
      this.pill.addEventListener('click', () => this.setOpen(!this.open));
      this.menu.addEventListener('click', e => {
        const b = e.target.closest('[data-period]');
        if (b) this.choose(b.getAttribute('data-period'));
      });
      this.onDoc = e => {
        if (!this.open || this.menu.contains(e.target) || this.pill.contains(e.target)) return;
        this.setOpen(false);
      };
      this.onKey = e => { if (this.open && e.key === 'Escape') { this.setOpen(false); this.pill.focus(); } };
      this.onVis = () => { if (!document.hidden) this.kick(); };
      window.addEventListener('pointerdown', this.onDoc);
      window.addEventListener('keydown', this.onKey);
      document.addEventListener('visibilitychange', this.onVis);

      if (typeof IntersectionObserver === 'function') {
        this.io = new IntersectionObserver(entries => {
          this.visible = entries[entries.length - 1].isIntersecting;
          if (this.visible) { this.started = true; this.kick(); }
          else if (this.raf) { cancelAnimationFrame(this.raf); this.raf = 0; }
        });
        this.io.observe(el);
      } else { this.visible = true; this.started = true; }

      this.applyText();
    }

    applyText() {
      const o = this.o;
      this.srEl.textContent = o.aria || '';
      this.updEl.textContent = o.updated || '';
      this.titleEl.textContent = o.title || '';
      this.capEl.textContent = o.caption || '';
      this.periodEl.textContent = o.period || '';
      this.pill.hidden = !(o.periods && o.periods.length > 1);
      this.pill.setAttribute('aria-label', 'Period: ' + (o.period || ''));
      const finalTxt = o.format(o.value);
      this.ghost.textContent = finalTxt;
      /* Longer figures (₹12.34 Cr, -$1.05M) shrink to stay inside the card. */
      const k = Math.min(1, 8.2 / Math.max(1, finalTxt.length));
      this.valueEl.style.fontSize = `calc(var(--pk-u) * ${(84 * k).toFixed(2)}px)`;
      this.arrow.setAttribute('class', 'pk-arrow ' + (o.trend === 'up' || o.trend === 'down' ? o.trend : 'none'));
      this.menu.innerHTML = (o.periods || []).map(p =>
        `<button type="button" class="pk-opt" role="option" data-period="${esc(p)}" aria-selected="${p === o.period}">` +
        `${esc(p)}${p === o.period ? CHECK : ''}</button>`).join('');
    }

    setWidth(w) {
      w = Math.max(160, Math.round(w / 2) * 2);
      if (w === this.width) return;
      this.width = w; this.u = w / CW;
      this.el.style.setProperty('--pk-u', this.u.toFixed(5));
      this.layers();
      this.draw(0);
    }

    layers() {
      const u = this.u, w = this.width, c = this.canvas;
      const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
      /* whole device pixels for the bleed and the size, so the canvas is never resampled */
      const bxc = Math.ceil(BX * u), byc = Math.ceil(BY * u);
      this.dpr = dpr; this.bx = bxc * dpr; this.by = byc * dpr;
      c.width = Math.ceil(CW * u * dpr + 2 * this.bx);
      c.height = Math.ceil(CH * u * dpr + 2 * this.by);
      c.style.left = -bxc + 'px';
      c.style.top = -byc + 'px';
      c.style.width = c.width / dpr + 'px';
      c.style.height = c.height / dpr + 'px';
      const fieldPx = Math.round(Math.min(w * dpr, Math.max(w, 700)));
      const f = cached('field' + fieldPx, () => buildField(fieldPx, 11));
      this.field = f.rest; this.bright = f.lift;
      const gridPx = Math.round(w * dpr);
      this.grid = cached('grid' + gridPx, () => buildGrid(gridPx));
      this.halo = cached('halo' + w, () => buildHalo(w));
      c.style.filter = tintFor(this.o.accent);
    }

    update(opts, snap) {
      const accentWas = this.o.accent;
      Object.assign(this.o, opts);
      const L = this.L;
      const key = (this.o.data || []).join(',');
      if (key !== this.key) {
        this.key = key;
        const next = buildCurve(this.o.data);
        if (snap || this.reduce) { L.from = null; L.morph = 1; }
        else {
          const t = easeInOut(L.morph);
          if (L.from && L.morph < 1) {
            const ys = new Float32Array(CW + 1);
            for (let x = 0; x <= CW; x++) ys[x] = L.from.ys[x] + (L.curve.ys[x] - L.from.ys[x]) * t;
            L.from = Object.assign({}, L.curve, { ys, peakX: L.from.peakX + (L.curve.peakX - L.from.peakX) * t });
          } else L.from = L.curve;
          L.morph = 0;
        }
        L.curve = next;
      }
      if (L.value !== this.o.value) {
        /* A currency switch snaps: easing between rupees and dollars would put
           figures on screen that were never true. */
        if (snap || this.reduce) { L.value = this.o.value; L.valueFrom = this.o.value; L.valueT = 1; }
        else { L.valueFrom = L.shown; L.value = this.o.value; L.valueT = 0; }
      }
      if (this.o.accent !== accentWas && this.width) this.canvas.style.filter = tintFor(this.o.accent);
      this.applyText();
      if (this.visible) this.kick();
    }

    setOpen(v) {
      this.open = v;
      this.menu.classList.toggle('open', v);
      this.pill.setAttribute('aria-expanded', String(v));
    }
    choose(p) {
      this.setOpen(false);
      if (p === this.o.period) return;
      if (this.o.onPeriod) this.o.onPeriod(p);
    }
    onMove(e) {
      const r = this.el.getBoundingClientRect();
      if (!r.width) return;
      const x = ((e.clientX - r.left) / r.width) * CW;
      const L = this.L;
      const nx = Math.max(PLOT_X0, Math.min(PLOT_X1, x));
      if (L.hover === null && L.hoverMix < 0.02) L.hoverX = nx;
      L.hover = nx;
      this.kick();
    }
    onLeave() { this.L.hover = null; this.kick(); }

    busy() {
      if (!this.started) return false;
      const L = this.L;
      if (this.reduce) return L.morph < 1 || Math.abs(L.hoverMix - (L.hover !== null ? 1 : 0)) > 0.001;
      return true;
    }
    tick() {
      this.raf = 0;
      const now = performance.now();
      const L = this.L;
      /* At rest only the slow glow breath moves, so it is drawn at ~25 fps
         instead of every frame. */
      const quiet = this.clock > T_REST + 0.6 && L.hover === null && L.hoverMix < 0.001 && L.morph >= 1 && L.valueT >= 1;
      if (!quiet || now - this.last >= 40) {
        const dt = Math.min(0.1, Math.max(0, (now - this.last) / 1000));
        this.last = now;
        this.draw(dt);
      }
      if (this.visible && !document.hidden && this.busy()) this.raf = requestAnimationFrame(this.tick);
    }
    kick() {
      if (!this.raf && this.visible && !document.hidden) {
        this.last = performance.now();
        this.raf = requestAnimationFrame(this.tick);
      }
    }

    draw(dt) {
      if (!this.width) return;
      const L = this.L, ctx = this.ctx, canvas = this.canvas, u = this.u, reduce = this.reduce;
      const hovering = L.hover !== null;
      /* the clock holds still while the line is being read */
      if (this.started && !reduce) {
        const frozen = hovering && this.clock >= T_REST;
        if (!frozen) this.clock += dt;
      }
      const t = this.clock;
      const F = this.started ? frameAt(t) : frameAt(0);
      if (reduce) F.breath = 0;

      /* morph */
      if (L.morph < 1) L.morph = reduce ? 1 : Math.min(1, L.morph + dt / T_MORPH);
      const mk = easeInOut(L.morph);
      const C = L.curve;
      const morphing = L.from && L.morph < 1;
      let ys = C.ys;
      if (morphing) {
        ys = new Float32Array(CW + 1);
        for (let x = 0; x <= CW; x++) ys[x] = L.from.ys[x] + (C.ys[x] - L.from.ys[x]) * mk;
      }
      const peakX = morphing ? L.from.peakX + (C.peakX - L.from.peakX) * mk : C.peakX;

      /* hover easing */
      const landed = t >= tLand(peakX) && F.dotA > 0.99;
      const wantHover = hovering && (landed || reduce);
      if (L.hover !== null) L.hoverX = reduce ? L.hover : L.hoverX + (L.hover - L.hoverX) * (1 - Math.exp(-dt * 14));
      L.hoverMix = reduce ? (wantHover ? 1 : 0) : L.hoverMix + ((wantHover ? 1 : 0) - L.hoverMix) * (1 - Math.exp(-dt * 10));

      /* headline number */
      if (L.valueT < 1) L.valueT = reduce ? 1 : Math.min(1, L.valueT + dt / 0.9);
      const target = L.valueFrom + (L.value - L.valueFrom) * easeOut(L.valueT);
      const shown = target * F.num;
      L.shown = shown;
      const txt = this.o.format(shown);
      if (this.digits.textContent !== txt) this.digits.textContent = txt;
      this.numEl.style.opacity = String(F.numA);
      this.numEl.style.transform = `translateY(${(F.numY * 5 * u).toFixed(2)}px)`;
      const blur = Math.abs(F.numY) * 6 * u;
      this.numEl.style.filter = blur > 0.05 ? `blur(${blur.toFixed(2)}px)` : '';
      this.arrow.style.opacity = String(F.arrowA);
      this.arrow.style.transform = `scale(${Math.max(0, F.arrow).toFixed(3)})`;

      /* canvas */
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const s = this.dpr * u;
      ctx.setTransform(s, 0, 0, s, this.bx, this.by);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(this.halo, -BX, -BY, CW + 2 * BX, CH + 2 * BY);
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(CR, 0);
      ctx.arcTo(CW, 0, CW, CH, CR);
      ctx.arcTo(CW, CH, 0, CH, CR);
      ctx.arcTo(0, CH, 0, 0, CR);
      ctx.arcTo(0, 0, CW, 0, CR);
      ctx.closePath();
      ctx.clip();
      ctx.drawImage(this.field, 0, 0, CW, CH);
      if (F.breath > 0.001) { ctx.globalAlpha = F.breath; ctx.drawImage(this.bright, 0, 0, CW, CH); }
      if (F.grid > 0.001) { ctx.globalAlpha = F.grid; ctx.drawImage(this.grid, 0, 0, CW, CH); }
      ctx.globalAlpha = 1;

      /* line: a bright comet head while drawing, brightest around the peak at rest */
      /* the line runs from the first data point to the last, never past them */
      const x1 = PLOT_X0 + F.draw * (PLOT_X1 - PLOT_X0);
      if (x1 - PLOT_X0 > 0.5) {
        const g = ctx.createLinearGradient(0, 0, CW, 0);
        const head = 0.95 * (1 - smooth((F.draw - 0.8) / 0.2));
        for (let i = 0; i <= 54; i++) {
          const x = (i / 54) * CW;
          let a = lineAlpha(x - peakX);
          if (head > 0.001 && x <= x1 + 10) a = Math.max(a, head * Math.exp(-Math.max(0, x1 - x) / 70));
          g.addColorStop(i / 54, rgba(LINE_COLOR, a));
        }
        ctx.strokeStyle = g;
        ctx.lineWidth = LINE_W;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(PLOT_X0, curveY(ys, PLOT_X0));
        for (let x = Math.floor(PLOT_X0) + 1; x < x1; x++) ctx.lineTo(x, ys[x]);
        ctx.lineTo(x1, curveY(ys, x1));
        ctx.stroke();
      }

      /* dot: rides the drawing tip, rests on the peak, follows the pointer on hover */
      if (F.dotA > 0.001) {
        const restX = peakX;
        const baseX = Math.min(x1, restX);
        const dx = baseX + (L.hoverX - baseX) * L.hoverMix;
        const dy = curveY(ys, dx);
        const sinceLand = t - tLand(restX);
        const pulse = sinceLand > 0 && sinceLand < 1.1 && !reduce ? sinceLand / 1.1 : -1;
        ctx.globalAlpha = F.dotA;
        ctx.translate(dx, dy);
        ctx.scale(F.dotS, F.dotS);
        const boost = pulse >= 0 ? Math.sin(Math.PI * Math.min(1, pulse * 1.6)) : 0;
        const hg = ctx.createRadialGradient(0, 0, 0, 0, 0, 30);
        const ha = a => rgba(DOT_GLOW, Math.min(1, a * (1 + 0.9 * boost)));
        hg.addColorStop(0, ha(0.47)); hg.addColorStop(15 / 30, ha(0.47)); hg.addColorStop(17 / 30, ha(0.41));
        hg.addColorStop(19 / 30, ha(0.31)); hg.addColorStop(21 / 30, ha(0.17)); hg.addColorStop(23 / 30, ha(0.1));
        hg.addColorStop(25 / 30, ha(0.06)); hg.addColorStop(27 / 30, ha(0.03)); hg.addColorStop(1, ha(0));
        ctx.fillStyle = hg;
        ctx.beginPath(); ctx.arc(0, 0, 30, 0, Math.PI * 2); ctx.fill();
        if (pulse >= 0) {
          const r = DOT_R + 26 * easeOut(pulse);
          ctx.strokeStyle = rgba(PULSE_COLOR, 0.55 * (1 - pulse) * (1 - pulse));
          ctx.lineWidth = 2.2 * (1 - pulse) + 0.6;
          ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI * 2); ctx.stroke();
        }
        const bg = ctx.createLinearGradient(0, -DOT_R, 0, DOT_R);
        bg.addColorStop(0, DOT_TOP); bg.addColorStop(0.45, DOT_MID); bg.addColorStop(1, DOT_BOTTOM);
        ctx.fillStyle = bg;
        ctx.beginPath(); ctx.arc(0, 0, DOT_R, 0, Math.PI * 2); ctx.fill();
        ctx.setTransform(s, 0, 0, s, this.bx, this.by);
        ctx.globalAlpha = 1;

        /* readout: the real figure for the nearest month or day, never an in-between value */
        const rd = this.read;
        rd.style.opacity = L.hoverMix.toFixed(3);
        if (L.hoverMix > 0.01) {
          const n = C.n;
          const idx = Math.max(0, Math.min(n - 1,
            Math.round(((Math.max(PLOT_X0, Math.min(PLOT_X1, dx)) - PLOT_X0) / (PLOT_X1 - PLOT_X0)) * (n - 1))));
          const v = C.vals[idx];
          const vt = (this.o.formatPoint || this.o.format)(v);
          if (this.readV.textContent !== vt) this.readV.textContent = vt;
          const lab = (this.o.labels && this.o.labels[idx]) || '';
          if (this.readL.textContent !== lab) this.readL.textContent = lab;
          this.readL.style.display = lab ? '' : 'none';
          const half = rd.offsetWidth / 2, wpx = this.width;
          const cx = Math.max(half + 6, Math.min(wpx - half - 6, dx * u));
          rd.style.transform = `translate(${cx.toFixed(1)}px, ${((dy - 26) * u).toFixed(1)}px) translate(-50%, -100%) scale(${(0.92 + 0.08 * L.hoverMix).toFixed(3)})`;
        }
      }
      ctx.restore();
    }
  }

  /* ---------- the dashboard view ---------- */

  const LS_DASH = 'thodar.dashboard.v1';
  const prefs = { invest: '12 months', worth: '90 days', proj: 'Full plan' };
  try { Object.assign(prefs, JSON.parse(localStorage.getItem(LS_DASH) || '{}')); } catch (e) { /* defaults */ }
  const savePrefs = () => { try { localStorage.setItem(LS_DASH, JSON.stringify(prefs)); } catch (e) { /* private mode */ } };
  const pick = (id, periods, fallback) => (periods.indexOf(prefs[id]) >= 0 ? prefs[id] : fallback);

  /** Formats every frame of a count-up in the unit of the final figure, so
      ₹4.22 Cr counts up as ₹0.00 Cr → ₹4.22 Cr instead of jumping k → L → Cr.
      For the final value it reads exactly as moneyShort() does elsewhere. */
  function unitFormatter(final) {
    const code = state.settings.displayCurrency;
    const sym = (CURRENCIES[code] || { symbol: code + ' ' }).symbol;
    const a = Math.abs(final);
    const indian = state.settings.numberFormat === 'indian' && code === 'INR';
    let div = 1, suf = '';
    if (indian) {
      if (a >= 1e7) { div = 1e7; suf = ' Cr'; } else if (a >= 1e5) { div = 1e5; suf = ' L'; } else if (a >= 1e3) { div = 1e3; suf = 'k'; }
    } else if (a >= 1e9) { div = 1e9; suf = 'B'; } else if (a >= 1e6) { div = 1e6; suf = 'M'; } else if (a >= 1e3) { div = 1e3; suf = 'k'; }
    const fv = a / div;
    const dp = suf === '' ? 0 : (fv < 10 ? 2 : (fv < 100 ? 1 : 0));
    return v => (v < -0.0001 ? '-' : '') + sym + (Math.abs(v) / div).toFixed(dp) + suf;
  }
  function dayLabel(iso) {
    const p = String(iso).split('-');
    return Number(p[2]) + ' ' + MONTH_SHORT[Number(p[1]) - 1] + ' ' + p[0];
  }

  /** What you put in, month by month. Months with nothing logged sit at zero. */
  function investSpec(c) {
    const s = c.streak, months = s.months, now = s.thisMonth;
    const logged = Object.keys(months).filter(k => months[k] > 0).sort();
    if (!logged.length) return { empty: '<b>No investments logged yet</b>This card draws what you put in each month. Log your first investment and it fills in.' };
    const periods = ['12 months', '24 months', 'All time'];
    const p = pick('invest', periods, '12 months');
    let n = p === '24 months' ? 24 : 12;
    if (p === 'All time') {
      n = 1;
      for (let k = now; k > logged[0] && n < 600; k = shiftMonth(k, -1)) n++;
      n = Math.max(2, n);
    }
    const keys = [];
    for (let i = n - 1; i >= 0; i--) keys.push(shiftMonth(now, -i));
    const data = keys.map(k => Math.round(months[k] || 0));
    const total = data.reduce((a, v) => a + v, 0);
    let prev = 0;
    for (let i = n; i < 2 * n; i++) prev += months[shiftMonth(now, -i)] || 0;
    let best = 0;
    data.forEach((v, i) => { if (v > data[best]) best = i; });
    const span = p === 'All time' ? 'since ' + monthLabel(keys[0]) : 'in the last ' + n + ' months';
    return {
      data, value: total,
      labels: keys.map(k => monthLabel(k) + (k === now ? ', so far' : '')),
      format: unitFormatter(total), formatPoint: v => money(v),
      title: 'Money you put in',
      caption: total > 0 ? 'Best month ' + monthLabel(keys[best]) + ' · ' + moneyShort(data[best]) : 'Nothing logged ' + span,
      updated: s.current ? 'Run of ' + s.current + ' month' + (s.current === 1 ? '' : 's') : 'Run not started',
      trend: p === 'All time' ? 'none' : (total > prev ? 'up' : total < prev ? 'down' : 'none'),
      periods, period: p, accent: '#E8A33D',
      aria: 'Money you put in ' + span + ': ' + money(total) + ' in total' +
        (total > 0 ? ', best month ' + monthLabel(keys[best]) + ' at ' + money(data[best]) : '') + '.'
    };
  }

  /** Net worth from the readings the app saves - one per day you opened it. */
  function worthSpec(c) {
    const ccy = state.settings.displayCurrency;
    const all = (state.snapshots || []).filter(s => s.currency === ccy && isFinite(s.netWorth));
    if (all.length < 2) {
      return { empty: '<b>Net worth fills in day by day</b>This card plots one reading for each day you open the ledger, in ' +
        esc(ccy) + '. Nothing is estimated or back-filled. ' +
        (all.length === 1 ? 'One reading so far &mdash; open the app on another day and the line appears.' : '') };
    }
    const periods = ['30 days', '90 days', '1 year', 'All readings'];
    const p = pick('worth', periods, '90 days');
    const days = { '30 days': 30, '90 days': 90, '1 year': 365 }[p];
    let take = all;
    if (days) {
      const cut = new Date(Date.now() - days * 864e5).toISOString().slice(0, 10);
      take = all.filter(s => s.date >= cut);
      if (take.length < 2) take = all.slice(-2);
    }
    const data = take.map(s => s.netWorth);
    const first = data[0], last = data[data.length - 1], diff = last - first;
    return {
      data, value: last,
      labels: take.map(s => dayLabel(s.date)),
      format: unitFormatter(last), formatPoint: v => moneyShort(v),
      title: 'Net worth',
      caption: (diff >= 0 ? '+' : '−') + moneyShort(Math.abs(diff)) + ' since ' + dayLabel(take[0].date),
      updated: 'Reading of ' + dayLabel(take[take.length - 1].date),
      trend: diff > 0 ? 'up' : diff < 0 ? 'down' : 'none',
      periods, period: p, accent: '#338ced',
      aria: 'Net worth ' + money(last) + ' on ' + dayLabel(take[take.length - 1].date) + ', ' +
        (diff >= 0 ? 'up ' : 'down ') + money(Math.abs(diff)) + ' since ' + dayLabel(take[0].date) + '.'
    };
  }

  /** The projection, with the assumptions you set. Labelled as one. */
  function projSpec(c) {
    const pr = project(c.netWorth);
    const periods = [5, 10].filter(y => y < pr.years).map(y => y + ' years').concat('Full plan');
    const p = pick('proj', periods, 'Full plan');
    const cut = p === 'Full plan' ? pr.years : parseInt(p, 10);
    const pts = pr.series.filter(s => s.year <= cut);
    const data = pts.map(s => Math.round(s.total));
    const last = data[data.length - 1];
    return {
      data, value: last,
      labels: pts.map(s => s.year === 0 ? 'Today' : 'In ' + s.year + ' year' + (s.year === 1 ? '' : 's')),
      format: unitFormatter(last), formatPoint: v => moneyShort(v),
      title: 'If the habit holds',
      caption: money(pr.monthly) + ' a month at an assumed ' + pr.annual + '% a year. Not a forecast.',
      updated: 'In ' + cut + ' year' + (cut === 1 ? '' : 's'),
      trend: 'none',
      periods, period: p, accent: '#2ec99a',
      aria: 'Projection, an assumption and not a forecast: keeping up ' + money(pr.monthly) + ' a month at ' +
        pr.annual + '% a year reaches ' + money(last) + ' in ' + cut + ' years.'
    };
  }

  const SPECS = [['invest', investSpec], ['worth', worthSpec], ['proj', projSpec]];
  const slots = {};
  let built = false, lastCcy = null, resizeTimer = 0;

  function isOpen() {
    const v = document.getElementById('dashView');
    return !!v && !v.hidden;
  }

  function sizeCards() {
    Object.keys(slots).forEach(id => {
      const x = slots[id];
      if (x.card && !x.card.el.hidden && x.slot.clientWidth) x.card.setWidth(x.slot.clientWidth);
    });
  }

  function build() {
    const stage = document.getElementById('dashStage');
    if (!stage || built) return !!stage;
    built = true;
    SPECS.forEach(([id]) => {
      const slot = document.createElement('div');
      slot.className = 'dash-slot';
      const empty = document.createElement('div');
      empty.className = 'dash-empty';
      empty.hidden = true;
      slot.appendChild(empty);
      stage.appendChild(slot);
      slots[id] = { slot, empty, card: null };
    });
    const later = () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(sizeCards, 160); };
    if (typeof ResizeObserver === 'function') new ResizeObserver(later).observe(stage);
    else window.addEventListener('resize', later);
    return true;
  }

  function renderStats(c) {
    const box = document.getElementById('dashStats');
    if (!box) return;
    const s = c.streak;
    const tiles = [
      ['Current run', s.current + (s.current === 1 ? ' month' : ' months'), s.thisMonthFunded ? 'This month is funded' : (s.daysLeft + ' days left to fund ' + monthLabel(s.thisMonth))],
      ['Longest run', s.longest + (s.longest === 1 ? ' month' : ' months'), 'Across everything logged'],
      ['Last 12 months', s.last12 + ' of 12', s.consistency + '% funded'],
      ['Saved on purpose', c.contributed > 0 ? Math.round(c.disciplineShare) + '%' : '—', 'of net worth is money you put in']
    ];
    box.innerHTML = tiles.map(t => `<div class="dash-stat"><span>${esc(t[0])}</span><b class="num">${esc(t[1])}</b><small>${esc(t[2])}</small></div>`).join('');
  }

  function render(c) {
    if (!isOpen() || !build()) return;
    const ccy = state.settings.displayCurrency;
    const snap = lastCcy !== null && lastCcy !== ccy;
    lastCcy = ccy;
    renderStats(c);
    SPECS.forEach(([id, specOf]) => {
      const x = slots[id];
      let spec;
      try { spec = specOf(c); } catch (e) { console.error('Dashboard card ' + id + ':', e); spec = { empty: '<b>This card could not be drawn</b>The rest of the ledger is unaffected.' }; }
      if (spec.empty) {
        x.empty.innerHTML = spec.empty;
        x.empty.hidden = false;
        if (x.card) x.card.el.hidden = true;
        return;
      }
      x.empty.hidden = true;
      spec.onPeriod = p => { prefs[id] = p; savePrefs(); render(compute()); };
      if (!x.card) {
        x.card = new PeakCard(spec);
        x.slot.appendChild(x.card.el);
        x.card.setWidth(x.slot.clientWidth || 340);
      } else {
        const wasHidden = x.card.el.hidden;
        x.card.el.hidden = false;
        x.card.update(spec, snap);
        if (wasHidden) x.card.setWidth(x.slot.clientWidth || 340);
      }
    });
  }

  function show(open, fromHistory) {
    const view = document.getElementById('dashView');
    const main = document.querySelector('main.shell');
    const btn = document.getElementById('dashBtn');
    if (!view || !main) return;
    view.hidden = !open;
    main.hidden = open;
    if (open && typeof hideExtraViews === 'function') hideExtraViews();
    if (btn) {
      btn.classList.toggle('on', open);
      btn.setAttribute('aria-pressed', String(open));
      const label = btn.querySelector('.dash-btn-label');
      if (label) label.textContent = open ? 'Ledger' : 'Dashboard';
      btn.title = open ? 'Back to the ledger' : 'Open the dashboard';
      btn.setAttribute('aria-label', btn.title);
    }
    if (!fromHistory && history.pushState) {
      const url = open ? '#dashboard' : location.pathname + location.search;
      if ((location.hash === '#dashboard') !== open) history.pushState(null, '', url);
    }
    window.scrollTo(0, 0);
    if (open) {
      try { render(compute()); } catch (e) { console.error('Dashboard:', e); }
      sizeCards();
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    const btn = document.getElementById('dashBtn');
    if (!btn || !document.getElementById('dashView')) return;
    btn.addEventListener('click', () => show(!isOpen()));
    const open = document.getElementById('dashOpen');
    if (open) open.addEventListener('click', () => show(true));
    const back = document.getElementById('dashBack');
    if (back) back.addEventListener('click', () => show(false));
    window.addEventListener('popstate', () => {
      if (typeof extraViewFor === 'function' && extraViewFor(location.hash)) return;
      show(location.hash === '#dashboard', true);
    });
    if (location.hash === '#dashboard') show(true, true);
  });

  return { render, show };
})();

/** Called from render(). Fenced, so a dashboard problem can never stop the ledger drawing. */
function renderDashboard(c) {
  try { PeakDash.render(c); } catch (e) { console.error('Dashboard:', e); }
}


/* ===========================================================================
   Themes
   Six looks for the same ledger, picked at the top of Settings. The choice
   applies at once, is remembered on this device, and is set again from the
   <head> of index.html before the first paint so the page never flashes in
   the wrong theme. All colour lives in app.css; this only names the theme.
   =========================================================================== */
const THEMES = [
  { id: 'day',           name: 'Day',              note: 'Light and plain',          bar: '#F3F6FA' },
  { id: 'night',         name: 'Night',            note: 'Solid dark ink',           bar: '#0A0F1F' },
  { id: 'transparent',   name: 'Transparent',      note: 'Clear glass on soft blue', bar: '#2E4F8A' },
  { id: 'futuristic',    name: 'Futuristic glass', note: 'Neon on deep space',       bar: '#05060F' },
  { id: 'liquid',        name: 'Liquid glass',     note: 'Bright frosted pastel',    bar: '#EEE4F6' },
  { id: 'glassmorphism', name: 'Glassmorphism',    note: 'Frosted panes on violet',  bar: '#3A268F' }
];
const LS_THEME = 'thodar-theme';
const DEFAULT_THEME = 'transparent';

function themeKnown(id) { return THEMES.some(t => t.id === id); }

function applyTheme(id, remember) {
  if (!themeKnown(id)) id = DEFAULT_THEME;
  const root = document.documentElement;
  root.classList.add('theme-swap');
  root.setAttribute('data-theme', id);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', THEMES.find(t => t.id === id).bar);
  if (remember) { try { localStorage.setItem(LS_THEME, id); } catch (e) { /* private mode */ } }
  document.querySelectorAll('.theme-opt').forEach(b =>
    b.setAttribute('aria-pressed', String(b.getAttribute('data-pick') === id)));
  requestAnimationFrame(() => requestAnimationFrame(() => root.classList.remove('theme-swap')));
}

(function initThemes() {
  let saved = null;
  try { saved = localStorage.getItem(LS_THEME); } catch (e) { /* private mode */ }
  applyTheme(themeKnown(saved) ? saved : DEFAULT_THEME, false);

  const form = document.getElementById('settingsForm');
  if (!form || document.getElementById('themeField')) return;
  const box = document.createElement('div');
  box.className = 'theme-field';
  box.id = 'themeField';
  box.innerHTML =
    '<div class="theme-label" id="themeLabel">Theme</div>' +
    '<div class="theme-grid" role="group" aria-labelledby="themeLabel">' +
    THEMES.map(t =>
      '<button type="button" class="theme-opt" data-pick="' + t.id + '" aria-pressed="false">' +
        '<span class="theme-sw sw-' + t.id + '" aria-hidden="true"><i>Aa</i></span>' +
        '<b>' + t.name + '</b><small>' + t.note + '</small></button>').join('') +
    '</div>' +
    '<div class="hint">Changes at once and is remembered on this device. Text colours follow the theme.</div>';
  form.parentNode.insertBefore(box, form);
  box.addEventListener('click', e => {
    const b = e.target.closest('.theme-opt');
    if (b) applyTheme(b.getAttribute('data-pick'), true);
  });
  applyTheme(document.documentElement.getAttribute('data-theme'), false);
})();
