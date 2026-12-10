/* ===========================================================================
   Thodar — money in and out, a health check, goals, calculators, CSV import

   Loaded after app.js and built on it: the same state, the same save(), the
   same currency maths, the same look. Nothing here touches the price feed,
   and every view is fenced so a problem in one can never stop the ledger.

   Everything new is saved inside the one ledger document:
     state.transactions   income and expense entries
     state.goals          what you are saving towards
     settings.budgets     a monthly ceiling per spending category
     settings.profile     income, spending and cover, for the health check
   =========================================================================== */
'use strict';

/* ------------------------------------------------------------------ views */

const EXTRA_VIEWS = {
  money:  { hash: '#money',       el: 'moneyView'  },
  health: { hash: '#health',      el: 'healthView' },
  calc:   { hash: '#calculators', el: 'calcView'   }
};

/** Which extra view a URL hash asks for, if any. */
function extraViewFor(hash) {
  const h = String(hash || '');
  return Object.keys(EXTRA_VIEWS).find(k => EXTRA_VIEWS[k].hash === h) || null;
}
function currentExtraView() {
  return Object.keys(EXTRA_VIEWS).find(k => {
    const el = document.getElementById(EXTRA_VIEWS[k].el);
    return el && !el.hidden;
  }) || null;
}
function hideExtraViews() {
  Object.values(EXTRA_VIEWS).forEach(v => {
    const el = document.getElementById(v.el);
    if (el) el.hidden = true;
  });
  syncNav();
}
function syncNav() {
  const extra = currentExtraView();
  const dash = document.getElementById('dashView');
  const dashOpen = dash && !dash.hidden;
  $$('#viewNav [data-view]').forEach(a => {
    const k = a.getAttribute('data-view');
    const on = extra ? k === extra : (!dashOpen && k === 'ledger');
    a.classList.toggle('on', on);
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
}

/** Open one of the views: the ledger, or money / health / calculators. */
function showView(key, fromHistory) {
  const main = document.querySelector('main.shell');
  /* Closing the dashboard first puts its button back the way it was. */
  try { PeakDash.show(false, true); } catch (e) { /* dashboard not present */ }
  hideExtraViews();
  if (key && EXTRA_VIEWS[key]) {
    main.hidden = true;
    document.getElementById(EXTRA_VIEWS[key].el).hidden = false;
    if (!fromHistory && history.pushState && location.hash !== EXTRA_VIEWS[key].hash) {
      history.pushState(null, '', EXTRA_VIEWS[key].hash);
    }
    if (key === 'calc') renderCalcList();
    try { renderExtras(compute()); } catch (e) { console.error('Extras:', e); }
    wireChartHover(document);
  } else {
    main.hidden = false;
    if (!fromHistory && history.pushState && location.hash) {
      history.pushState(null, '', location.pathname + location.search);
    }
  }
  syncNav();
  window.scrollTo(0, 0);
}

/** Called from render() in app.js on every redraw. Only the open view draws;
    the calculators are left alone so a price refresh never wipes what you
    are typing. */
function renderExtras(c) {
  const v = currentExtraView();
  if (v === 'money') renderMoney(c);
  if (v === 'health') { renderHealth(c); renderGoals(c); }
  syncNav();
}

/* ------------------------------------------------------- small helpers */

const dcy = () => state.settings.displayCurrency;
const fmt = (n, frac) => money(Math.round(n * (frac ? 100 : 1)) / (frac ? 100 : 1), dcy(), frac || 0);
const pctTxt = (v, dp) => (isFinite(v) ? (v * 100).toFixed(dp === undefined ? 1 : dp) : '–') + '%';
const num = v => { const n = Number(v); return isFinite(n) ? n : 0; };

function monthsBetween(fromISO, toISO) {
  const a = new Date(fromISO), b = new Date(toISO);
  if (isNaN(a) || isNaN(b)) return 0;
  let m = (b.getFullYear() - a.getFullYear()) * 12 + (b.getMonth() - a.getMonth());
  if (b.getDate() < a.getDate()) m -= 1;
  return Math.max(0, m);
}
function spanWords(months) {
  if (months <= 0) return 'now';
  const y = Math.floor(months / 12), m = months % 12;
  return [y ? y + ' yr' : '', m ? m + ' mo' : ''].filter(Boolean).join(' ');
}
function stat(label, value, sub, tone) {
  return `<div class="dash-stat"><span>${esc(label)}</span><b class="${tone || ''}">${value}</b>${sub ? `<small>${sub}</small>` : ''}</div>`;
}
function wireTips(root) {
  $$('[data-tipx]', root).forEach(el => {
    el.addEventListener('mousemove', ev => tip.show(el.getAttribute('data-tipx'), ev.clientX, ev.clientY));
    el.addEventListener('mouseleave', () => tip.hide());
  });
}

/* ======================================================= money in and out */

const EXPENSE_CATS = [
  ['Housing & rent', '🏠'], ['Groceries', '🛒'], ['Food & dining', '🍽️'],
  ['Transport & fuel', '🚌'], ['Bills & utilities', '💡'], ['Mobile & internet', '📶'],
  ['Health & medical', '💊'], ['Insurance', '🛡️'], ['Education', '🎓'],
  ['Shopping', '🛍️'], ['Entertainment', '🎬'], ['Travel', '✈️'],
  ['EMI & loan payments', '🏦'], ['Family & kids', '👪'], ['Gifts & donations', '🎁'],
  ['Personal care', '💇'], ['Taxes', '🧾'], ['Other', '•']
];
const INCOME_CATS = [
  ['Salary', '💼'], ['Business', '🏪'], ['Freelance', '🧑‍💻'], ['Interest', '🏦'],
  ['Dividends', '📈'], ['Rent received', '🏘️'], ['Bonus', '🎉'], ['Refund', '↩️'],
  ['Gift received', '🎁'], ['Other', '•']
];
const catIcon = (type, cat) => ((type === 'income' ? INCOME_CATS : EXPENSE_CATS).find(c => c[0] === cat) || [0, '•'])[1];

let moneyMonth = monthKey(todayISO());

function monthFlows(key) {
  const out = { income: 0, expense: 0, byCat: {}, incByCat: {}, count: 0, invested: 0 };
  (state.transactions || []).forEach(t => {
    if (monthKey(t.date) !== key) return;
    const v = toDisplay(t.amount, t.currency);
    out.count++;
    if (t.type === 'income') { out.income += v; out.incByCat[t.category] = (out.incByCat[t.category] || 0) + v; }
    else { out.expense += v; out.byCat[t.category] = (out.byCat[t.category] || 0) + v; }
  });
  (state.contributions || []).forEach(x => { if (monthKey(x.date) === key) out.invested += toDisplay(x.amount, x.currency); });
  return out;
}
function budgetFor(cat) {
  const b = (state.settings.budgets || {})[cat];
  if (!b || !(Number(b.amount) > 0)) return 0;
  return toDisplay(Number(b.amount), b.currency || dcy());
}

function renderMoney(c) {
  const key = moneyMonth;
  $('#mLabel').textContent = monthLabel(key);
  $('#mNext').disabled = key >= monthKey(todayISO());
  const f = monthFlows(key);
  const left = f.income - f.expense;
  const budgetTotal = EXPENSE_CATS.reduce((a, [k]) => a + budgetFor(k), 0);

  $('#moneyStats').innerHTML =
    stat('Income', esc(moneyShort(f.income)), f.income ? Object.keys(f.incByCat).length + ' source' + (Object.keys(f.incByCat).length === 1 ? '' : 's') : 'nothing logged') +
    stat('Spent', esc(moneyShort(f.expense)), budgetTotal
      ? esc(pctTxt(f.expense / budgetTotal, 0) + ' of ' + moneyShort(budgetTotal) + ' budget')
      : 'no budgets set', budgetTotal && f.expense > budgetTotal ? 'down' : '') +
    stat('Left over', esc((left < 0 ? '−' : '') + moneyShort(Math.abs(left))),
      f.income ? esc('savings rate ' + pctTxt(left / f.income, 0)) : 'log income to see your savings rate',
      left < 0 ? 'down' : (f.income ? 'up' : '')) +
    stat('Invested', esc(moneyShort(f.invested)),
      f.invested ? 'from your investment log' + (f.income ? esc(' · ' + pctTxt(f.invested / f.income, 0) + ' of income') : '')
                 : 'nothing logged in the investment list');

  /* where it went, against budget where one is set */
  const cats = EXPENSE_CATS.map(([k, ic]) => ({ k, ic, spent: f.byCat[k] || 0, budget: budgetFor(k) }))
    .concat(Object.keys(f.byCat).filter(k => !EXPENSE_CATS.some(e => e[0] === k))
      .map(k => ({ k, ic: '•', spent: f.byCat[k], budget: 0 })))
    .filter(x => x.spent > 0 || x.budget > 0)
    .sort((a, b) => b.spent - a.spent || b.budget - a.budget);
  const maxSpent = Math.max(1, ...cats.map(x => Math.max(x.spent, x.budget)));
  $('#moneyCats').innerHTML = cats.length ? cats.map(x => {
    const over = x.budget && x.spent > x.budget;
    const w = x.budget ? Math.min(100, (x.spent / x.budget) * 100) : (x.spent / maxSpent) * 100;
    const col = over ? 'var(--loss)' : (x.budget && x.spent > 0.85 * x.budget ? 'var(--brass)' : '#e76624');
    return `<div class="alloc-row">
      <div class="alloc-name"><span aria-hidden="true">${x.ic}</span>${esc(x.k)}</div>
      <div class="alloc-val num">${esc(moneyShort(x.spent))}${x.budget
        ? `<em class="${over ? 'down' : ''}">of ${esc(moneyShort(x.budget))}${over ? ' · over by ' + esc(moneyShort(x.spent - x.budget)) : ''}</em>`
        : `<em>${f.expense ? (x.spent / f.expense * 100).toFixed(0) + '%' : ''}</em>`}</div>
      <div class="alloc-track"><span style="width:${w.toFixed(1)}%;background:${col}"></span></div>
    </div>`;
  }).join('') : `<div class="empty"><b>Nothing spent in ${esc(monthLabel(key))}</b>
      Add an expense, or import a month from your bank statement.<br><br>
      <button class="ctl primary" onclick="window.__thodarX.openTxn(null,'expense')">Add an expense</button></div>`;

  renderMoneyChart(key);
  renderTxnList(key);
}

function renderMoneyChart(endKey) {
  const keys = [];
  for (let i = 5; i >= 0; i--) keys.push(shiftMonth(endKey, -i));
  const rows = keys.map(k => Object.assign({ k }, monthFlows(k)));
  const hi = Math.max(1, ...rows.map(r => Math.max(r.income, r.expense)));
  if (!rows.some(r => r.income || r.expense)) {
    $('#moneyChart').innerHTML = '<div class="empty">Log a few entries and six months of income against spending draws here.</div>';
    $('#moneyLegend').innerHTML = '';
    return;
  }
  const w = 520, h = 210, pad = { t: 12, r: 8, b: 26, l: 8 };
  const slot = (w - pad.l - pad.r) / rows.length, bw = Math.min(22, slot / 3.2);
  const y = v => pad.t + (1 - v / hi) * (h - pad.t - pad.b);
  let g = '';
  for (let k = 1; k <= 3; k++) {
    const yy = y(hi * k / 3);
    g += `<line class="gridline" x1="${pad.l}" y1="${yy.toFixed(1)}" x2="${w - pad.r}" y2="${yy.toFixed(1)}"/>`;
  }
  rows.forEach((r, i) => {
    const cx = pad.l + slot * i + slot / 2;
    const tipHtml = esc(`<b>${monthLabel(r.k)}</b><dl><dt>Income</dt><dd>${esc(moneyShort(r.income))}</dd>` +
      `<dt>Spent</dt><dd>${esc(moneyShort(r.expense))}</dd><dt>Left over</dt><dd>${esc(moneyShort(r.income - r.expense))}</dd></dl>`);
    g += `<rect x="${(cx - bw - 1).toFixed(1)}" y="${y(r.income).toFixed(1)}" width="${bw}" height="${(h - pad.b - y(r.income)).toFixed(1)}" rx="3" fill="#00a888"/>`;
    g += `<rect x="${(cx + 1).toFixed(1)}" y="${y(r.expense).toFixed(1)}" width="${bw}" height="${(h - pad.b - y(r.expense)).toFixed(1)}" rx="3" fill="#e76624"/>`;
    g += `<rect x="${(cx - slot / 2).toFixed(1)}" y="${pad.t}" width="${slot.toFixed(1)}" height="${h - pad.t - pad.b}" fill="transparent" data-tipx="${tipHtml}" style="cursor:default"/>`;
    g += `<text class="ax" x="${cx.toFixed(1)}" y="${h - 8}" text-anchor="middle">${esc(monthLabel(r.k).slice(0, 3))}</text>`;
  });
  g += `<line class="baseline" x1="${pad.l}" y1="${h - pad.b}" x2="${w - pad.r}" y2="${h - pad.b}"/>`;
  $('#moneyChart').innerHTML = `<svg class="chart" viewBox="0 0 ${w} ${h}" role="img" aria-label="Income and spending for the last six months" style="width:100%;height:auto">${g}</svg>`;
  wireTips($('#moneyChart'));
  $('#moneyLegend').innerHTML = '<span><i style="background:#00a888"></i>Income</span><span><i style="background:#e76624"></i>Spent</span><span>Point at a month to read it</span>';
}

function renderTxnList(key) {
  const list = (state.transactions || []).filter(t => monthKey(t.date) === key)
    .sort((a, b) => a.date < b.date ? 1 : a.date > b.date ? -1 : 0);
  if (!list.length) {
    $('#txnWrap').innerHTML = `<div class="empty"><b>No entries for ${esc(monthLabel(key))}</b>
      Add income and expenses as they happen, or import a CSV from your bank.</div>`;
    return;
  }
  $('#txnWrap').innerHTML = `<div class="scroll-x"><table class="ledger">
    <thead><tr><th scope="col">What</th><th scope="col">Amount</th><th scope="col">Currency</th><th scope="col"><span class="sr">Actions</span></th></tr></thead>
    <tbody>${list.map(t => `<tr>
      <td><div class="sym"><span aria-hidden="true">${catIcon(t.type, t.category)}</span> ${esc(t.category)}</div>
          <div class="sym-name">${esc(t.date)}${t.note ? ' · ' + esc(t.note) : ''}</div></td>
      <td class="num ${t.type === 'income' ? 'up' : ''}">${t.type === 'income' ? '+' : '−'}${esc(money(t.amount, t.currency))}</td>
      <td class="num" style="color:var(--ink-dim)">${esc(t.currency)}</td>
      <td><button class="ctl quiet" data-edit-txn="${t.id}">Edit</button></td></tr>`).join('')}</tbody></table></div>`;
  $$('[data-edit-txn]').forEach(b => b.addEventListener('click', () => openTxn(b.getAttribute('data-edit-txn'))));
}

function catOptions(type, sel) {
  const list = type === 'income' ? INCOME_CATS : EXPENSE_CATS;
  const known = list.some(c => c[0] === sel);
  return list.map(([k, ic]) => `<option value="${esc(k)}"${k === sel ? ' selected' : ''}>${ic} ${esc(k)}</option>`).join('') +
    (sel && !known ? `<option value="${esc(sel)}" selected>${esc(sel)}</option>` : '');
}

function openTxn(id, type) {
  const t = id ? (state.transactions || []).find(x => x.id === id) : null;
  let kind = t ? t.type : (type === 'income' ? 'income' : 'expense');
  const defDate = t ? t.date : (moneyMonth === monthKey(todayISO()) ? todayISO() : moneyMonth + '-01');

  const draw = (keep) => {
    $('#txnTitle').textContent = (t ? 'Edit ' : 'Add ') + (kind === 'income' ? 'income' : 'an expense');
    $('#txnForm').innerHTML = `
      <div class="seg" role="group" aria-label="Type">
        <button type="button" class="ctl${kind === 'expense' ? ' on' : ''}" data-kind="expense" aria-pressed="${kind === 'expense'}">Expense</button>
        <button type="button" class="ctl${kind === 'income' ? ' on' : ''}" data-kind="income" aria-pressed="${kind === 'income'}">Income</button>
      </div>
      <div class="field-row">
        <div class="field"><label for="tAmt">Amount</label>
          <input id="tAmt" type="number" step="any" min="0" inputmode="decimal" value="${keep ? esc(keep.amount) : (t ? t.amount : '')}"></div>
        <div class="field"><label for="tDate">Date</label>
          <input id="tDate" type="date" value="${esc(keep ? keep.date : defDate)}"></div>
      </div>
      <div class="field-row">
        <div class="field"><label for="tCat">Category</label>
          <div class="ctl-wrap" style="width:100%"><select id="tCat" style="width:100%">${catOptions(kind, keep ? keep.category : (t ? t.category : (kind === 'income' ? 'Salary' : 'Groceries')))}</select></div></div>
        <div class="field"><label for="tCcy">Currency</label>
          <div class="ctl-wrap" style="width:100%"><select id="tCcy" style="width:100%">${ccyOptions(keep ? keep.currency : (t ? t.currency : dcy()))}</select></div></div>
      </div>
      <div class="field"><label for="tNote">Note (optional)</label>
        <input id="tNote" value="${esc(keep ? keep.note : (t ? t.note : ''))}" placeholder="${kind === 'income' ? 'December salary' : 'Weekly vegetables'}"></div>`;
    $$('#txnForm [data-kind]').forEach(b => b.addEventListener('click', () => {
      const cur = read();
      kind = b.getAttribute('data-kind');
      draw({ amount: cur.amount || '', date: cur.date, currency: cur.currency, note: cur.note,
             category: kind === 'income' ? 'Salary' : 'Groceries' });
    }));
  };
  const read = () => ({
    id: t ? t.id : null, type: kind, date: $('#tDate').value || todayISO(), amount: $('#tAmt').value,
    currency: $('#tCcy').value, category: $('#tCat').value, note: $('#tNote').value
  });
  const commit = (again) => {
    const rec = normTxn(read());
    if (!(rec.amount > 0)) { toast('An amount is needed.'); return; }
    if (!state.transactions) state.transactions = [];
    if (t) state.transactions[state.transactions.findIndex(x => x.id === t.id)] = rec;
    else state.transactions.push(rec);
    save(true);
    moneyMonth = monthKey(rec.date) <= monthKey(todayISO()) ? monthKey(rec.date) : moneyMonth;
    render();
    if (again && !t) {
      toast((rec.type === 'income' ? 'Income' : 'Expense') + ' of ' + money(rec.amount, rec.currency) + ' saved. Add the next one.');
      draw({ amount: '', date: rec.date, currency: rec.currency, note: '', category: rec.category });
      setTimeout(() => $('#tAmt').focus(), 30);
    } else {
      closeModal('#txnModal');
      toast('Saved.');
    }
  };

  draw();
  $('#txnDelete').hidden = !t;
  $('#txnSaveNext').hidden = !!t;
  $('#txnSave').onclick = () => commit(false);
  $('#txnSaveNext').onclick = () => commit(true);
  $('#txnDelete').onclick = () => {
    state.transactions = state.transactions.filter(x => x.id !== t.id);
    save(true); closeModal('#txnModal'); render(); toast('Entry removed.');
  };
  openModal('#txnModal');
  setTimeout(() => { const a = $('#tAmt'); if (a) a.focus(); }, 80);
}

function openBudgets() {
  const b = state.settings.budgets || {};
  const f = monthFlows(moneyMonth);
  $('#budgetForm').innerHTML = `<p class="hint" style="margin:-8px 0 14px">In ${esc(dcy())}. Spending shown is ${esc(monthLabel(moneyMonth))}.</p>` +
    EXPENSE_CATS.map(([k, ic], i) => {
      const cur = b[k] && Number(b[k].amount) > 0 ? Math.round(toDisplay(Number(b[k].amount), b[k].currency || dcy())) : '';
      return `<div class="rate-row budget-row">
        <label for="bud_${i}"><span aria-hidden="true">${ic}</span> ${esc(k)}</label>
        <input id="bud_${i}" type="number" step="any" min="0" inputmode="decimal" value="${cur}" placeholder="No budget">
        <span class="rate-now">spent ${esc(moneyShort(f.byCat[k] || 0))}</span></div>`;
    }).join('');
  $('#budgetSave').onclick = () => {
    const out = {};
    EXPENSE_CATS.forEach(([k], i) => {
      const v = Number($('#bud_' + i).value);
      if (v > 0) out[k] = { amount: v, currency: dcy() };
    });
    state.settings.budgets = out;
    save(true); closeModal('#budgetModal'); render();
    toast(Object.keys(out).length ? 'Budgets saved for ' + Object.keys(out).length + ' categories.' : 'Budgets cleared.');
  };
  openModal('#budgetModal');
}

/* ==================================================== the health check */

/** Monthly income and spending: the average of the last three complete
    months you logged, or your profile until there is one. */
function monthlyPicture() {
  const p = state.settings.profile || {};
  const now = monthKey(todayISO());
  const months = [1, 2, 3].map(i => shiftMonth(now, -i))
    .map(k => monthFlows(k)).filter(f => f.income > 0 && f.expense > 0);
  if (months.length) {
    const n = months.length;
    return {
      income: months.reduce((a, f) => a + f.income, 0) / n,
      expense: months.reduce((a, f) => a + f.expense, 0) / n,
      source: 'logged', months: n
    };
  }
  const pc = p.currency || 'INR';
  if (num(p.monthlyIncome) > 0 || num(p.monthlyExpense) > 0) {
    return { income: toDisplay(num(p.monthlyIncome), pc), expense: toDisplay(num(p.monthlyExpense), pc), source: 'profile', months: 0 };
  }
  return { income: 0, expense: 0, source: 'none', months: 0 };
}

const LIQUID_CLASSES = ['Cash', 'Fixed income'];

function computeHealth(c) {
  const p = state.settings.profile || {};
  const pc = p.currency || 'INR';
  const mp = monthlyPicture();
  const dependents = Math.max(0, Math.round(num(p.dependents)));
  const infl = num(p.inflation) || 6;

  const liquid = state.manualAssets.filter(a => LIQUID_CLASSES.indexOf(a.assetClass) > -1)
      .reduce((a, x) => a + toDisplay(assetValue(x), x.currency), 0) +
    c.rows.filter(r => LIQUID_CLASSES.indexOf(r.holding.assetClass) > -1).reduce((a, r) => a + r.value, 0);

  const checks = [];
  const sourceLine = mp.source === 'logged'
    ? 'From the ' + mp.months + ' month' + (mp.months === 1 ? '' : 's') + ' you logged'
    : mp.source === 'profile' ? 'From your financial profile' : 'Fill in your profile or log a month';

  /* 1. emergency fund */
  if (mp.expense > 0) {
    const runway = liquid / mp.expense;
    checks.push({
      key: 'emergency', icon: '🛟', title: 'Emergency fund',
      status: runway >= 6 ? 'good' : runway >= 3 ? 'ok' : 'risk',
      score: Math.min(10, runway / 6 * 10),
      big: (runway >= 24 ? '24+' : runway.toFixed(1)) + ' months',
      gauge: { v: Math.min(1, runway / 12), marks: [['3m', 0.25], ['6m', 0.5], ['12m+', 1]] },
      metrics: [['Liquid savings', moneyShort(liquid)], ['Monthly spending', moneyShort(mp.expense)]],
      note: 'Cash, savings and fixed-income assets, over a month of spending. ' +
        (runway >= 6 ? 'Comfortable.' : runway >= 3 ? 'Aim for six months.' : 'Build at least three months before anything else.')
    });
  } else {
    checks.push({ key: 'emergency', icon: '🛟', title: 'Emergency fund', status: 'na', score: null,
      big: moneyShort(liquid), metrics: [['Liquid savings', moneyShort(liquid)]],
      note: 'Needs your monthly spending to work out how many months this covers.' });
  }

  /* 2. savings rate */
  if (mp.income > 0) {
    const rate = (mp.income - mp.expense) / mp.income;
    checks.push({
      key: 'savings', icon: '💰', title: 'Savings rate',
      status: rate >= 0.2 ? 'good' : rate >= 0.1 ? 'ok' : 'risk',
      score: Math.max(0, Math.min(10, rate / 0.3 * 10)),
      big: pctTxt(rate, 0) + ' of income',
      gauge: { v: Math.max(0, Math.min(1, rate / 0.8)), marks: [['20%', 0.25], ['50%', 0.625], ['80%+', 1]] },
      metrics: [['Income a month', moneyShort(mp.income)], ['Spending a month', moneyShort(mp.expense)]],
      note: sourceLine + '. ' + (rate >= 0.2 ? 'Healthy — keep it there.' : 'Try to keep at least 20% of what comes in. Cut discretionary spending first.')
    });
  } else {
    checks.push({ key: 'savings', icon: '💰', title: 'Savings rate', status: 'na', score: null, big: '–',
      metrics: [], note: 'Log a month of income and spending, or fill in your profile.' });
  }

  /* 3. term life cover: 25 years of spending, less what you already own */
  const termCover = toDisplay(num(p.termCover), pc);
  if (mp.expense > 0) {
    const ideal = Math.max(0, 25 * 12 * mp.expense - c.netWorth);
    const ratio = ideal ? termCover / ideal : 1;
    const matters = dependents > 0;
    checks.push({
      key: 'term', icon: '🏥', title: 'Term life cover',
      status: !matters && !termCover ? 'na' : ratio >= 1 ? 'good' : ratio >= 0.5 ? 'ok' : 'risk',
      score: matters ? Math.min(10, ratio * 10) : null,
      big: moneyShort(termCover),
      metrics: [['Your cover', moneyShort(termCover)], ['Ideal cover', moneyShort(ideal)]],
      note: '25 × a year of spending, less your net worth. ' + (matters
        ? (ratio >= 1 ? 'Covered.' : 'Consider raising your term cover.')
        : 'Nobody depends on your income in your profile, so this is not scored.')
    });
  } else {
    checks.push({ key: 'term', icon: '🏥', title: 'Term life cover', status: 'na', score: null,
      big: moneyShort(termCover), metrics: [['Your cover', moneyShort(termCover)]],
      note: 'Needs your monthly spending to size the cover.' });
  }

  /* 4. health cover: a floor for you and each dependent, 25 lakh as "good".
     Not scored until the profile has been filled in at all - a blank profile
     is not the same as having no cover. */
  const healthCover = toDisplay(num(p.healthCover), pc);
  const profileFilled = ['monthlyIncome', 'monthlyExpense', 'termCover', 'healthCover', 'dependents'].some(k => num(p[k]) > 0);
  const minH = toDisplay(Math.min(1500000, 500000 + 250000 * dependents), 'INR');
  const goodH = toDisplay(2500000, 'INR');
  checks.push({
    key: 'health', icon: '💊', title: 'Health insurance',
    status: !profileFilled ? 'na' : healthCover >= goodH ? 'good' : healthCover >= minH ? 'ok' : 'risk',
    score: profileFilled ? Math.min(10, healthCover / goodH * 10) : null,
    big: moneyShort(healthCover),
    metrics: [['People covered', String(1 + dependents)], ['Recommended', 'min ' + moneyShort(minH) + ' · good ' + moneyShort(goodH)]],
    note: !profileFilled ? 'Add your cover in your financial profile to score this.'
      : healthCover >= goodH ? 'Well covered.' : 'Consider a family floater or a super top-up towards ' + moneyShort(goodH) + '.'
  });

  /* 5. debt load */
  if (c.assets > 0 || c.debts > 0) {
    const d = c.assets ? c.debts / c.assets : 1;
    checks.push({
      key: 'debt', icon: '🏦', title: 'Debt load',
      status: d <= 0.3 ? 'good' : d <= 0.5 ? 'ok' : 'risk',
      score: d <= 0.3 ? 10 : Math.max(0, 10 - (d - 0.3) * 20),
      big: pctTxt(d, 0) + ' of assets',
      gauge: { v: Math.min(1, d), marks: [['30%', 0.3], ['50%', 0.5], ['100%', 1]], invert: true },
      metrics: [['You owe', moneyShort(c.debts)], ['You own', moneyShort(c.assets)]],
      note: d <= 0.3 ? 'Manageable.' : 'Paying down the costliest loan first usually beats any investment return.'
    });
  }

  const scored = checks.filter(x => x.score !== null);
  /* One or two checks are not a picture of anything; wait for three. */
  const overall = scored.length >= 3 ? scored.reduce((a, x) => a + x.score, 0) / scored.length : null;

  /* years to financial independence, in today's money */
  let fi = null;
  if (mp.expense > 0) {
    const target = 25 * 12 * mp.expense;
    const real = (1 + num(state.settings.assumedAnnualReturn) / 100) / (1 + infl / 100) - 1;
    const yearly = 12 * (mp.income - mp.expense);
    let nw = c.netWorth, yrs = 0;
    while (nw < target && yrs < 80) { nw = nw * (1 + real) + yearly; yrs++; }
    fi = { target, years: c.netWorth >= target ? 0 : (nw >= target ? yrs : null), real };
  }
  return { checks, overall, fi, mp, liquid, dependents };
}

function renderHealth(c) {
  const h = computeHealth(c);
  const lab = { good: 'Good', ok: 'Needs attention', risk: 'Risky', na: 'Not scored' };
  const ovLab = h.overall === null ? 'Not enough to score yet' : h.overall >= 7.5 ? 'In good shape' : h.overall >= 5 ? 'Needs attention' : 'Risky';
  const ovTone = h.overall === null ? '' : h.overall >= 7.5 ? 'good' : h.overall >= 5 ? 'ok' : 'risk';
  const fiText = !h.fi ? 'Add your spending to see when work could become optional.'
    : h.fi.years === 0 ? 'Your net worth already covers 25 years of spending.'
    : h.fi.years === null ? 'At today’s savings rate the ledger does not reach 25 years of spending within 80 years.'
    : 'Around <b>' + h.fi.years + ' years</b> to ' + esc(moneyShort(h.fi.target)) + ' — 25 years of spending, in today’s money, at your assumed return less ' + esc(String(num((state.settings.profile || {}).inflation) || 6)) + '% inflation.';

  const gauge = g => !g ? '' : `<div class="hc-gauge${g.invert ? ' inv' : ''}"><span style="width:${(g.v * 100).toFixed(1)}%"></span>
      ${g.marks.map(([t, at]) => `<i style="left:${(at * 100).toFixed(1)}%"><em>${esc(t)}</em></i>`).join('')}</div>`;

  $('#healthBox').innerHTML = `
    <div class="panel panel-pad hc-top">
      <div class="hc-score ${ovTone}">
        <b>${h.overall === null ? '–' : h.overall.toFixed(1)}</b><span>/ 10</span>
      </div>
      <div class="hc-sum">
        <div class="hc-eyebrow">Overall health score</div>
        <h3>${esc(ovLab)}</h3>
        <p>${fiText}</p>
        <p class="hint">${h.mp.source === 'logged' ? 'Income and spending averaged over the last ' + h.mp.months + ' complete month' + (h.mp.months === 1 ? '' : 's') + ' you logged.'
          : h.mp.source === 'profile' ? 'Using your financial profile — log a full month in Money in &amp; out and it switches to real figures.'
          : 'Fill in <a href="#" id="hcProfileLink">your financial profile</a> to score every check.'}</p>
      </div>
    </div>
    <div class="hc-grid">${h.checks.map(x => `
      <div class="panel panel-pad hc-card">
        <div class="hc-head"><span class="hc-ico" aria-hidden="true">${x.icon}</span><h4>${esc(x.title)}</h4>
          <span class="hc-chip ${x.status}">${lab[x.status]}</span></div>
        <div class="hc-big">${esc(x.big)}</div>
        ${gauge(x.gauge)}
        <dl class="hc-metrics">${x.metrics.map(m => `<div><dt>${esc(m[0])}</dt><dd class="num">${esc(m[1])}</dd></div>`).join('')}</dl>
        <p class="hc-note">${esc(x.note)}</p>
      </div>`).join('')}</div>`;
  const link = $('#hcProfileLink');
  if (link) link.addEventListener('click', e => { e.preventDefault(); openProfile(); });
}

function openProfile() {
  const p = Object.assign({}, DEFAULT_PROFILE, state.settings.profile || {});
  $('#profileForm').innerHTML = `
    <div class="field-row">
      <div class="field"><label for="pfInc">Take-home income a month</label>
        <input id="pfInc" type="number" step="any" min="0" value="${p.monthlyIncome || ''}"></div>
      <div class="field"><label for="pfExp">Spending a month</label>
        <input id="pfExp" type="number" step="any" min="0" value="${p.monthlyExpense || ''}">
        <div class="hint">Everything, rent and EMIs included.</div></div>
    </div>
    <div class="field-row">
      <div class="field"><label for="pfCcy">Currency of these figures</label>
        <div class="ctl-wrap" style="width:100%"><select id="pfCcy" style="width:100%">${ccyOptions(p.currency || 'INR')}</select></div></div>
      <div class="field"><label for="pfDep">People who depend on your income</label>
        <input id="pfDep" type="number" step="1" min="0" value="${p.dependents || 0}"></div>
    </div>
    <div class="field-row">
      <div class="field"><label for="pfTerm">Term life cover</label>
        <input id="pfTerm" type="number" step="any" min="0" value="${p.termCover || ''}" placeholder="10000000"></div>
      <div class="field"><label for="pfHealth">Health insurance cover</label>
        <input id="pfHealth" type="number" step="any" min="0" value="${p.healthCover || ''}" placeholder="1000000"></div>
    </div>
    <div class="field"><label for="pfInfl">Inflation you assume, % a year</label>
      <input id="pfInfl" type="number" step="any" value="${p.inflation || 6}">
      <div class="hint">Used for the independence timeline and for goals that grow with prices.</div></div>`;
  $('#profileSave').onclick = () => {
    state.settings.profile = {
      currency: $('#pfCcy').value,
      monthlyIncome: num($('#pfInc').value), monthlyExpense: num($('#pfExp').value),
      dependents: Math.max(0, Math.round(num($('#pfDep').value))),
      termCover: num($('#pfTerm').value), healthCover: num($('#pfHealth').value),
      inflation: num($('#pfInfl').value) || 6
    };
    save(true); closeModal('#profileModal'); render(); toast('Profile saved.');
  };
  openModal('#profileModal');
}

/* ================================================================= goals */

const GOAL_TEMPLATES = [
  ['Retirement corpus', '🏖️'], ['Emergency fund', '🛟'], ['Home purchase', '🏠'],
  ['Education fund', '🎓'], ['Vacation fund', '✈️'], ['Bike purchase', '🏍️'],
  ['Car purchase', '🚗'], ['Wedding expense', '💍']
];

function goalNumbers(g, c) {
  const infl = num((state.settings.profile || {}).inflation) || 6;
  let current = 0, tracks = 'Net worth';
  if (g.trackBy === 'networth') current = c.netWorth;
  else if (g.trackBy === 'manual') { current = toDisplay(g.saved, g.currency); tracks = 'Amount you entered'; }
  else { const a = c.allocation.find(x => x.name === g.trackBy); current = a ? a.value : 0; tracks = g.trackBy; }
  const months = g.date ? monthsBetween(todayISO(), g.date) : 0;
  let target = toDisplay(g.target, g.currency);
  if (g.inflate && months > 0) target = target * Math.pow(1 + infl / 100, months / 12);
  const r = num(state.settings.assumedAnnualReturn) / 100 / 12;
  const fvCur = current * Math.pow(1 + r, months);
  const gap = Math.max(0, target - fvCur);
  const sip = months > 0 ? (r > 0 ? gap * r / ((Math.pow(1 + r, months) - 1) * (1 + r)) : gap / months) : gap;
  return {
    current, target, months, sip, tracks,
    pct: target > 0 ? Math.max(0, Math.min(1, current / target)) : 0,
    done: target > 0 && current >= target,
    late: !!g.date && g.date < todayISO() && current < target
  };
}

function renderGoals(c) {
  const list = state.goals || [];
  if (!list.length) {
    $('#goalBox').innerHTML = `<div class="panel"><div class="empty"><b>No goals yet</b>
      Retirement, a home, an emergency fund, a car — put a figure and a date on it and see what it takes each month.<br><br>
      <button class="ctl primary" onclick="window.__thodarX.openGoal()">Create a goal</button></div></div>`;
    return;
  }
  $('#goalBox').innerHTML = '<div class="goal-grid">' + list.map(g => {
    const n = goalNumbers(g, c);
    const status = n.done ? '<span class="hc-chip good">Reached</span>'
      : n.late ? '<span class="hc-chip risk">Date passed</span>'
      : '<span class="hc-chip ok">' + esc(spanWords(n.months)) + ' left</span>';
    return `<div class="panel panel-pad goal-card">
      <div class="hc-head"><span class="hc-ico" aria-hidden="true">${esc(g.icon)}</span><h4>${esc(g.name)}</h4>${status}</div>
      <div class="goal-fig num"><b>${esc(moneyShort(n.current))}</b> of ${esc(moneyShort(n.target))}<em>${(n.pct * 100).toFixed(0)}%</em></div>
      <div class="goal-track"><span style="width:${(n.pct * 100).toFixed(1)}%"></span></div>
      <p class="hc-note">${n.done ? 'Done — this goal is fully funded.'
        : n.months > 0 ? 'Needs about <b>' + esc(money(Math.ceil(n.sip))) + '</b> a month until ' + esc(monthLabel(monthKey(g.date))) + ', at your assumed ' + esc(String(state.settings.assumedAnnualReturn)) + '% return.'
        : 'Short by ' + esc(moneyShort(n.target - n.current)) + '.'}</p>
      <div class="goal-foot"><span>Tracks: ${esc(n.tracks)}${g.inflate ? ' · grows with inflation' : ''}</span>
        <button class="ctl quiet" data-edit-goal="${g.id}">Edit</button></div>
    </div>`;
  }).join('') + '</div>';
  $$('[data-edit-goal]').forEach(b => b.addEventListener('click', () => openGoal(b.getAttribute('data-edit-goal'))));
}

function openGoal(id) {
  const g = id ? (state.goals || []).find(x => x.id === id) : null;
  const infl = num((state.settings.profile || {}).inflation) || 6;
  const in5 = new Date(); in5.setFullYear(in5.getFullYear() + 5);
  $('#goalTitle').textContent = g ? 'Edit goal' : 'New goal';
  $('#goalForm').innerHTML = `
    ${g ? '' : `<div class="field"><label>Start from a template</label>
      <div class="tpl-grid">${GOAL_TEMPLATES.map(([n, ic]) => `<button type="button" class="ctl" data-tpl="${esc(n)}" data-ic="${esc(ic)}">${ic} ${esc(n)}</button>`).join('')}</div></div>`}
    <div class="field-row">
      <div class="field"><label for="gName">Goal name</label>
        <input id="gName" value="${esc(g ? g.name : '')}" placeholder="Home down payment"></div>
      <div class="field"><label for="gIcon">Icon</label>
        <input id="gIcon" value="${esc(g ? g.icon : '🎯')}" maxlength="4"></div>
    </div>
    <div class="field-row">
      <div class="field"><label for="gTarget">Target amount, in today’s money</label>
        <input id="gTarget" type="number" step="any" min="0" value="${g ? g.target : ''}"></div>
      <div class="field"><label for="gCcy">Currency</label>
        <div class="ctl-wrap" style="width:100%"><select id="gCcy" style="width:100%">${ccyOptions(g ? g.currency : dcy())}</select></div></div>
    </div>
    <div class="field-row">
      <div class="field"><label for="gDate">Target date</label>
        <input id="gDate" type="date" value="${esc(g ? g.date : in5.toISOString().slice(0, 10))}"></div>
      <div class="field"><label for="gTrack">Track progress by</label>
        <div class="ctl-wrap" style="width:100%"><select id="gTrack" style="width:100%">
          <option value="networth"${!g || g.trackBy === 'networth' ? ' selected' : ''}>Net worth (everything)</option>
          ${ASSET_CLASS_ORDER.map(k => `<option value="${esc(k)}"${g && g.trackBy === k ? ' selected' : ''}>Only ${esc(k)}</option>`).join('')}
          <option value="manual"${g && g.trackBy === 'manual' ? ' selected' : ''}>An amount I enter</option>
        </select></div></div>
    </div>
    <div class="field" id="gSavedWrap"${g && g.trackBy === 'manual' ? '' : ' hidden'}><label for="gSaved">Saved towards it so far</label>
      <input id="gSaved" type="number" step="any" min="0" value="${g ? g.saved || '' : ''}"></div>
    <div class="field"><label class="check"><input id="gInfl" type="checkbox"${g && g.inflate ? ' checked' : ''}>
      Grow the target with inflation (${infl}% a year, from your profile)</label></div>`;

  $('#gTrack').addEventListener('change', () => { $('#gSavedWrap').hidden = $('#gTrack').value !== 'manual'; });
  $$('#goalForm [data-tpl]').forEach(b => b.addEventListener('click', () => {
    $$('#goalForm [data-tpl]').forEach(x => x.classList.toggle('on', x === b));
    $('#gName').value = b.getAttribute('data-tpl');
    $('#gIcon').value = b.getAttribute('data-ic');
    const name = b.getAttribute('data-tpl');
    if (name === 'Emergency fund') {
      const mp = monthlyPicture();
      if (mp.expense > 0) { $('#gTarget').value = Math.round(mp.expense * 6); $('#gCcy').value = dcy(); }
      $('#gTrack').value = 'Cash'; $('#gSavedWrap').hidden = true;
      const d = new Date(); d.setFullYear(d.getFullYear() + 1); $('#gDate').value = d.toISOString().slice(0, 10);
    } else if (name === 'Retirement corpus') {
      $('#gTrack').value = 'networth'; $('#gInfl').checked = true;
      const d = new Date(); d.setFullYear(d.getFullYear() + 25); $('#gDate').value = d.toISOString().slice(0, 10);
    } else {
      $('#gTrack').value = 'manual'; $('#gSavedWrap').hidden = false; $('#gInfl').checked = true;
    }
  }));

  $('#goalDelete').hidden = !g;
  $('#goalSave').onclick = () => {
    const rec = normGoal({
      id: g ? g.id : null, name: $('#gName').value.trim(), icon: $('#gIcon').value.trim() || '🎯',
      target: $('#gTarget').value, currency: $('#gCcy').value, date: $('#gDate').value,
      trackBy: $('#gTrack').value, saved: $('#gSaved').value, inflate: $('#gInfl').checked,
      created: g ? g.created : todayISO()
    });
    if (!rec.name) { toast('A name is needed.'); return; }
    if (!(rec.target > 0)) { toast('A target amount is needed.'); return; }
    if (!state.goals) state.goals = [];
    if (g) state.goals[state.goals.findIndex(x => x.id === g.id)] = rec; else state.goals.push(rec);
    save(true); closeModal('#goalModal'); render(); toast('Goal saved.');
  };
  $('#goalDelete').onclick = () => {
    state.goals = state.goals.filter(x => x.id !== g.id);
    save(true); closeModal('#goalModal'); render(); toast('Goal removed.');
  };
  openModal('#goalModal');
}

/* =========================================================== calculators

   Each calculator is its inputs plus one pure function from those inputs to
   figures, an optional chart and an optional table. Nothing is stored.
   Monthly figures use the yearly rate divided by twelve, and SIPs are
   invested at the start of each month — the convention Indian AMCs use. */

/** Future value of a monthly SIP, invested at the start of each month. */
function sipFV(monthly, annualPct, months) {
  const i = annualPct / 1200;
  if (!i) return monthly * months;
  return monthly * ((Math.pow(1 + i, months) - 1) / i) * (1 + i);
}
/** The monthly SIP that reaches a sum, start-of-month. */
function sipFor(target, annualPct, months) {
  if (months <= 0) return target;
  const i = annualPct / 1200;
  if (!i) return target / months;
  return target * i / ((Math.pow(1 + i, months) - 1) * (1 + i));
}
function emiOf(P, annualPct, months) {
  const r = annualPct / 1200;
  if (!months) return 0;
  if (!r) return P / months;
  const k = Math.pow(1 + r, months);
  return P * r * k / (k - 1);
}
/** Annualised return for dated cash flows. Money out is negative. */
function xirr(flows) {
  const f = flows.filter(x => x.amount && !isNaN(Date.parse(x.date)))
    .map(x => ({ t: Date.parse(x.date), a: x.amount })).sort((a, b) => a.t - b.t);
  if (f.length < 2 || !f.some(x => x.a < 0) || !f.some(x => x.a > 0)) return null;
  const t0 = f[0].t;
  const yrs = f.map(x => (x.t - t0) / (365 * 86400000));
  const npv = r => f.reduce((s, x, i) => s + x.a / Math.pow(1 + r, yrs[i]), 0);
  const d = r => f.reduce((s, x, i) => s - yrs[i] * x.a / Math.pow(1 + r, yrs[i] + 1), 0);
  let r = 0.1;
  for (let k = 0; k < 60; k++) {
    const v = npv(r), dv = d(r);
    if (!isFinite(v) || !isFinite(dv) || dv === 0) break;
    const nr = r - v / dv;
    if (!isFinite(nr) || nr <= -0.9999) break;
    if (Math.abs(nr - r) < 1e-9) return nr;
    r = nr;
  }
  /* Newton wandered off: bisect. NPV falls as the rate rises. */
  let lo = -0.9999, hi = 10, flo = npv(lo), fhi = npv(hi);
  if (flo * fhi > 0) return null;
  for (let k = 0; k < 200; k++) {
    const mid = (lo + hi) / 2, fm = npv(mid);
    if (Math.abs(fm) < 1e-7) return mid;
    if (flo * fm < 0) { hi = mid; fhi = fm; } else { lo = mid; flo = fm; }
  }
  return (lo + hi) / 2;
}

const CALCS = [
  { id: 'xirr', group: 'Returns', name: 'XIRR', blurb: 'Annualised return on SIPs and irregular investments.',
    custom: true },
  { id: 'sip', group: 'Returns', name: 'SIP', blurb: 'What a monthly SIP grows to, with an optional yearly step-up.',
    fields: [['amt', 'Monthly SIP', 25000, 'money'], ['rate', 'Expected return, % a year', 12], ['yrs', 'Years', 15],
             ['step', 'Step-up, % each year', 0]],
    run(v) {
      const n = Math.round(v.yrs * 12), i = v.rate / 1200;
      let corpus = 0, paid = 0; const series = [{ y: 0, v: 0, p: 0 }];
      for (let m = 0; m < n; m++) {
        const amt = v.amt * Math.pow(1 + v.step / 100, Math.floor(m / 12));
        paid += amt; corpus = (corpus + amt) * (1 + i);
        if ((m + 1) % 12 === 0 || m === n - 1) series.push({ y: (m + 1) / 12, v: corpus, p: paid });
      }
      return {
        figs: [['You invest', fmt(paid)], ['Gains', fmt(corpus - paid), 'up'], ['It grows to', fmt(corpus), 'big']],
        chart: series, note: v.step ? 'The SIP rises by ' + v.step + '% at the start of every year.' : ''
      };
    } },
  { id: 'lump', group: 'Returns', name: 'Lumpsum', blurb: 'How a one-time investment grows.',
    fields: [['amt', 'Amount invested', 100000, 'money'], ['rate', 'Expected return, % a year', 12], ['yrs', 'Years', 10]],
    run(v) {
      const series = [];
      for (let y = 0; y <= Math.ceil(v.yrs); y++) series.push({ y, v: v.amt * Math.pow(1 + v.rate / 100, Math.min(y, v.yrs)), p: v.amt });
      const fv = v.amt * Math.pow(1 + v.rate / 100, v.yrs);
      return { figs: [['You invest', fmt(v.amt)], ['Gains', fmt(fv - v.amt), 'up'], ['It grows to', fmt(fv), 'big']], chart: series };
    } },
  { id: 'cagr', group: 'Returns', name: 'CAGR', blurb: 'The steady yearly rate that takes one value to another.',
    fields: [['a', 'Starting value', 100000, 'money'], ['b', 'Ending value', 250000, 'money'], ['yrs', 'Years between them', 6]],
    run(v) {
      if (!(v.a > 0) || !(v.b > 0) || !(v.yrs > 0)) return { error: 'Both values and the years need to be above zero.' };
      const g = Math.pow(v.b / v.a, 1 / v.yrs) - 1;
      return { figs: [['CAGR', pctTxt(g, 2), 'big'], ['Total change', pctTxt(v.b / v.a - 1, 1), v.b >= v.a ? 'up' : 'down'],
                      ['Multiple', (v.b / v.a).toFixed(2) + '×']] };
    } },
  { id: 'emi', group: 'Loans', name: 'EMI', blurb: 'Monthly instalment, total interest and how the balance falls.',
    fields: [['p', 'Loan amount', 3000000, 'money'], ['rate', 'Interest rate, % a year', 8.5], ['yrs', 'Tenure, years', 20]],
    run(v) {
      const n = Math.round(v.yrs * 12), emi = emiOf(v.p, v.rate, n), r = v.rate / 1200;
      let bal = v.p, intTot = 0; const rows = [], series = [{ y: 0, v: v.p, p: 0 }];
      let yi = 0, yp = 0;
      for (let m = 1; m <= n; m++) {
        const it = bal * r, pr = Math.min(bal, emi - it);
        bal = Math.max(0, bal - pr); intTot += it; yi += it; yp += pr;
        if (m % 12 === 0 || m === n) {
          rows.push([String(Math.ceil(m / 12)), fmt(yp), fmt(yi), fmt(bal)]);
          series.push({ y: Math.ceil(m / 12), v: bal, p: intTot });
          yi = 0; yp = 0;
        }
      }
      return {
        figs: [['Monthly EMI', fmt(emi), 'big'], ['Total interest', fmt(intTot), 'down'], ['Total you pay', fmt(v.p + intTot)]],
        chart: series, chartNames: ['Balance left', 'Interest paid so far'],
        table: { cols: ['Year', 'Principal paid', 'Interest paid', 'Balance'], rows }
      };
    } },
  { id: 'infl', group: 'Planning', name: 'Inflation', blurb: 'How fast the prices you pay really rose each year.',
    fields: [['then', 'Price back then', 100, 'money'], ['now', 'Price today', 180, 'money'], ['yrs', 'Years ago', 10]],
    run(v) {
      if (!(v.then > 0) || !(v.now > 0) || !(v.yrs > 0)) return { error: 'Both prices and the years need to be above zero.' };
      const r = Math.pow(v.now / v.then, 1 / v.yrs) - 1;
      return { figs: [['Rise each year', pctTxt(r, 2), 'big'], ['Total rise', pctTxt(v.now / v.then - 1, 0)],
                      ['Same rate, ' + v.yrs + ' years on', fmt(v.now * Math.pow(1 + r, v.yrs))]],
               note: money(100) + ' today buys what ' + money(Math.round(100 * v.then / v.now)) + ' did ' + v.yrs + ' years ago.' };
    } },
  { id: 'future', group: 'Planning', name: 'Future cost', blurb: 'What a goal costs after inflation, and the SIP that pays for it.',
    fields: [['cost', 'Cost today', 1000000, 'money'], ['yrs', 'Years away', 10], ['infl', 'Inflation, % a year', 6],
             ['rate', 'Expected return, % a year', 12]],
    run(v) {
      const fv = v.cost * Math.pow(1 + v.infl / 100, v.yrs), n = Math.round(v.yrs * 12);
      return { figs: [['It will cost', fmt(fv), 'big'], ['Monthly SIP needed', fmt(sipFor(fv, v.rate, n))],
                      ['Or one lump sum today', fmt(fv / Math.pow(1 + v.rate / 100, v.yrs))]] };
    } },
  { id: 'retire', group: 'Planning', name: 'Retirement', blurb: 'The corpus you need, and the SIP that gets you there.',
    fields: [['age', 'Your age', 35], ['ret', 'Retire at', 60], ['life', 'Plan until age', 85],
             ['exp', 'Monthly spending today', 50000, 'money'], ['infl', 'Inflation, % a year', 6],
             ['rb', 'Return before retiring, %', 11], ['ra', 'Return after retiring, %', 7],
             ['have', 'Saved so far', 0, 'money', 'networth']],
    run(v) {
      const yrsTo = Math.max(0, v.ret - v.age), N = Math.max(1, v.life - v.ret);
      const W = 12 * v.exp * Math.pow(1 + v.infl / 100, yrsTo);
      const ra = v.ra / 100, f = v.infl / 100;
      const corpus = Math.abs(ra - f) < 1e-9 ? W * N : W * (1 - Math.pow((1 + f) / (1 + ra), N)) / (ra - f) * (1 + ra);
      const haveFV = v.have * Math.pow(1 + v.rb / 1200, 12 * yrsTo);
      const gap = Math.max(0, corpus - haveFV), sip = sipFor(gap, v.rb, yrsTo * 12);
      /* the whole arc: build up, then draw down */
      const series = []; let bal = v.have;
      for (let y = 0; y <= yrsTo + N; y++) {
        series.push({ y: v.age + y, v: Math.max(0, bal) });
        if (y < yrsTo) bal = bal * Math.pow(1 + v.rb / 1200, 12) + sipFV(sip, v.rb, 12);
        else bal = (bal - W * Math.pow(1 + f, y - yrsTo)) * (1 + ra);
      }
      return {
        figs: [['Corpus needed at ' + v.ret, fmt(corpus), 'big'], ['Monthly SIP needed', fmt(sip)],
               ['Spending in your first year retired', fmt(W / 12) + ' a month'],
               ['What you have grows to', fmt(haveFV)]],
        chart: series, chartNames: ['Your corpus'], xPrefix: 'age ',
        note: 'Spending rises with inflation every year of retirement, and the corpus is planned to last until ' + v.life + '.'
      };
    } },
  { id: 'swp', group: 'Planning', name: 'SWP with inflation', blurb: 'How long a corpus lasts when withdrawals rise with prices.',
    fields: [['c', 'Corpus', 10000000, 'money', 'networth'], ['w', 'Monthly withdrawal to start', 50000, 'money'],
             ['inc', 'Raise withdrawals each year by, %', 6], ['rate', 'Return on what is left, % a year', 8]],
    run(v) {
      const i = v.rate / 1200; let bal = v.c, m = 0, took = 0; const series = [{ y: 0, v: bal }];
      while (bal > 0 && m < 1200) {
        const w = v.w * Math.pow(1 + v.inc / 100, Math.floor(m / 12));
        const take = Math.min(bal, w); bal -= take; took += take; bal *= (1 + i); m++;
        if (m % 12 === 0) series.push({ y: m / 12, v: Math.max(0, bal) });
      }
      const forever = m >= 1200 && bal > 0;
      return {
        figs: [['It lasts', forever ? '100+ years' : spanWords(m), 'big'], ['You withdraw in all', fmt(took)],
               ['Last monthly withdrawal', fmt(v.w * Math.pow(1 + v.inc / 100, Math.floor(Math.max(0, m - 1) / 12)))]],
        chart: series.slice(0, 61), chartNames: ['What is left'],
        note: forever ? 'At these numbers the returns outpace the withdrawals.' : ''
      };
    } },
  { id: 'fd', group: 'Planning', name: 'FD', blurb: 'Maturity value of a fixed deposit.',
    fields: [['p', 'Deposit', 100000, 'money'], ['rate', 'Interest rate, % a year', 7], ['yrs', 'Years', 5],
             ['mos', 'and months', 0], ['comp', 'Compounding', 4, 'comp']],
    run(v) {
      const t = v.yrs + v.mos / 12, n = v.comp, r = v.rate / 100;
      const fv = n ? v.p * Math.pow(1 + r / n, n * t) : v.p * (1 + r * t);
      const eff = n ? Math.pow(1 + r / n, n) - 1 : r;
      return { figs: [['Maturity value', fmt(fv), 'big'], ['Interest earned', fmt(fv - v.p), 'up'], ['Effective yearly yield', pctTxt(eff, 2)]],
               note: 'Before tax. FD interest is taxed at your slab rate, and TDS applies above the yearly threshold.' };
    } }
];

let calcId = 'xirr';
const calcInputs = {};   /* remembered while the page is open, never saved */

function renderCalcList() {
  const groups = [];
  CALCS.forEach(c => { if (groups.indexOf(c.group) < 0) groups.push(c.group); });
  $('#calcList').innerHTML = groups.map(g => `<div class="calc-group">${esc(g)}</div>` +
    CALCS.filter(c => c.group === g).map(c =>
      `<button type="button" role="tab" class="calc-tab${c.id === calcId ? ' on' : ''}" aria-selected="${c.id === calcId}" data-calc="${c.id}">
         <b>${esc(c.name)}</b><span>${esc(c.blurb)}</span></button>`).join('')).join('');
  $$('#calcList [data-calc]').forEach(b => b.addEventListener('click', () => {
    calcId = b.getAttribute('data-calc'); renderCalcList();
    if (innerWidth < 900) $('#calcPane').scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'start' });
  }));
  renderCalcPane();
}

function renderCalcPane() {
  const def = CALCS.find(c => c.id === calcId);
  if (def.custom) return renderXirr();
  const saved = calcInputs[def.id] || {};
  const sym = (CURRENCIES[dcy()] || {}).symbol || '';
  $('#calcPane').innerHTML = `<h3 class="calc-h">${esc(def.name)} calculator</h3><p class="hint">${esc(def.blurb)}</p>
    <div class="calc-form">${def.fields.map(([k, label, d, kind, fill]) => `<div class="field">
      <label for="cx_${k}">${esc(label)}${kind === 'money' ? ' (' + esc(sym.trim() || dcy()) + ')' : ''}</label>
      ${kind === 'comp'
        ? `<div class="ctl-wrap" style="width:100%"><select id="cx_${k}" style="width:100%">${COMPOUNDING.map(([n, l]) => `<option value="${n}"${n === Number(saved[k] === undefined ? d : saved[k]) ? ' selected' : ''}>${l}</option>`).join('')}</select></div>`
        : `<input id="cx_${k}" type="number" step="any" inputmode="decimal" value="${esc(saved[k] === undefined ? d : saved[k])}">`}
      ${fill === 'networth' ? `<button type="button" class="linkish" data-fill="${k}">Use my net worth</button>` : ''}
    </div>`).join('')}</div>
    <div id="calcOut" class="calc-out" aria-live="polite"></div>`;
  const run = () => {
    const v = {};
    def.fields.forEach(([k]) => { v[k] = num($('#cx_' + k).value); });
    calcInputs[def.id] = v;
    let res;
    try { res = def.run(v); } catch (e) { res = { error: 'Those numbers could not be worked out.' }; }
    drawCalcResult(res);
  };
  $$('#calcPane input, #calcPane select').forEach(el => { el.addEventListener('input', run); el.addEventListener('change', run); });
  $$('#calcPane [data-fill]').forEach(b => b.addEventListener('click', () => {
    $('#cx_' + b.getAttribute('data-fill')).value = Math.round(compute().netWorth); run();
  }));
  run();
}

function drawCalcResult(res) {
  const out = $('#calcOut');
  if (!res || res.error) { out.innerHTML = `<p class="calc-err">${esc(res ? res.error : '')}</p>`; return; }
  let html = '<div class="calc-figs">' + res.figs.map(([l, v, tone]) =>
    `<div class="calc-fig${tone === 'big' ? ' big' : ''}"><span>${esc(l)}</span><b class="${tone === 'up' ? 'up' : tone === 'down' ? 'down' : ''}">${esc(v)}</b></div>`).join('') + '</div>';
  if (res.note) html += `<p class="hint" style="margin-top:12px">${esc(res.note)}</p>`;
  if (res.chart && res.chart.length > 1) {
    const names = res.chartNames || ['Value', 'Money put in'];
    const series = [{ name: names[0], colour: '#338ced', points: res.chart.map(s => ({ label: (res.xPrefix || 'Year ') + s.y, y: s.v })) }];
    if (res.chart[0].p !== undefined && res.chart.every(s => s.p !== null && s.p !== undefined) && names.length > 1) {
      series.push({ name: names[1], colour: 'var(--brass)', dash: '5 4', points: res.chart.map(s => ({ label: (res.xPrefix || 'Year ') + s.y, y: s.p })) });
    }
    html += '<div class="calc-chart">' + lineChart({ height: 200, aria: names[0] + ' over time', series }) + '</div>' +
      '<div class="legend">' + series.map(s => `<span><i class="line" style="background:${s.colour}"></i>${esc(s.name)}</span>`).join('') + '</div>';
  }
  if (res.table && res.table.rows.length) {
    html += `<details class="calc-table"><summary>Year by year</summary><div class="scroll-x"><table class="ledger" style="min-width:420px">
      <thead><tr>${res.table.cols.map(c => `<th scope="col">${esc(c)}</th>`).join('')}</tr></thead>
      <tbody>${res.table.rows.map(r => '<tr>' + r.map((v, i) => `<td class="${i ? 'num' : ''}">${esc(v)}</td>`).join('') + '</tr>').join('')}</tbody></table></div></details>`;
  }
  out.innerHTML = html;
  wireChartHover(out);
}

let xirrRows = null;
function renderXirr() {
  if (!xirrRows) {
    const y = new Date().getFullYear();
    xirrRows = [
      { date: (y - 2) + '-01-15', amount: 100000, kind: 'out' },
      { date: (y - 1) + '-01-15', amount: 100000, kind: 'out' },
      { date: (y - 1) + '-07-15', amount: 50000, kind: 'out' }
    ];
  }
  const v = calcInputs.xirr || { now: 290000, asOf: todayISO() };
  const sym = ((CURRENCIES[dcy()] || {}).symbol || dcy()).trim();
  $('#calcPane').innerHTML = `<h3 class="calc-h">XIRR calculator</h3>
    <p class="hint">Put in every amount you invested or took out, with its date, then what it is worth now. XIRR is the
      yearly return that explains all of them at once — the honest figure for a SIP.</p>
    <div class="xirr-rows" id="xirrRows">${xirrRows.map((r, i) => `<div class="xirr-row">
      <input type="date" aria-label="Date" data-xr="${i}" data-f="date" value="${esc(r.date)}">
      <div class="ctl-wrap"><select aria-label="Direction" data-xr="${i}" data-f="kind">
        <option value="out"${r.kind === 'out' ? ' selected' : ''}>Invested</option>
        <option value="in"${r.kind === 'in' ? ' selected' : ''}>Took out</option></select></div>
      <input type="number" step="any" min="0" aria-label="Amount in ${esc(sym)}" data-xr="${i}" data-f="amount" value="${esc(r.amount)}">
      <button type="button" class="ctl quiet" data-xdel="${i}" aria-label="Remove this row">✕</button></div>`).join('')}</div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin:6px 0 16px">
      <button type="button" class="ctl" id="xAdd">Add a row</button>
      <button type="button" class="ctl quiet" id="xFill">Fill from my investment log</button>
    </div>
    <div class="field-row">
      <div class="field"><label for="xNow">Worth now (${esc(sym)})</label><input id="xNow" type="number" step="any" min="0" value="${esc(v.now)}"></div>
      <div class="field"><label for="xAsOf">As of</label><input id="xAsOf" type="date" value="${esc(v.asOf)}"></div>
    </div>
    <div id="calcOut" class="calc-out" aria-live="polite"></div>`;

  const run = () => {
    const now = num($('#xNow').value), asOf = $('#xAsOf').value || todayISO();
    calcInputs.xirr = { now, asOf };
    const flows = xirrRows.map(r => ({ date: r.date, amount: (r.kind === 'out' ? -1 : 1) * num(r.amount) }));
    flows.push({ date: asOf, amount: now });
    const r = xirr(flows);
    const put = xirrRows.filter(x => x.kind === 'out').reduce((a, x) => a + num(x.amount), 0);
    const took = xirrRows.filter(x => x.kind === 'in').reduce((a, x) => a + num(x.amount), 0);
    if (r === null) { drawCalcResult({ error: 'Needs at least one amount invested and a value now, with dates.' }); return; }
    drawCalcResult({
      figs: [['XIRR', pctTxt(r, 2), 'big'], ['You put in', fmt(put)], ['Gain', fmt(now + took - put), now + took >= put ? 'up' : 'down'],
             ['Absolute return', put ? pctTxt((now + took - put) / put, 1) : '–']]
    });
  };
  $$('#xirrRows [data-xr]').forEach(el => {
    const h = () => {
      const i = Number(el.getAttribute('data-xr')), f = el.getAttribute('data-f');
      xirrRows[i][f] = f === 'amount' ? num(el.value) : el.value; run();
    };
    el.addEventListener('input', h); el.addEventListener('change', h);
  });
  $$('#xirrRows [data-xdel]').forEach(b => b.addEventListener('click', () => {
    xirrRows.splice(Number(b.getAttribute('data-xdel')), 1); renderXirr();
  }));
  $('#xAdd').addEventListener('click', () => { xirrRows.push({ date: todayISO(), amount: 0, kind: 'out' }); renderXirr(); });
  $('#xFill').addEventListener('click', () => {
    const list = (state.contributions || []).slice().sort((a, b) => a.date < b.date ? -1 : 1).slice(-400);
    if (!list.length) { toast('Your investment log is empty.'); return; }
    xirrRows = list.map(x => ({ date: x.date, amount: Math.round(toDisplay(x.amount, x.currency)), kind: 'out' }));
    renderXirr();
    toast('Filled ' + list.length + ' investments. Put in what they are worth now.');
  });
  $('#xNow').addEventListener('input', run); $('#xAsOf').addEventListener('change', run);
  run();
}

/* ============================================================ CSV import */

/** RFC 4180-ish: quoted fields, doubled quotes, CRLF, a BOM, and comma,
    semicolon or tab as the separator — whichever the header uses most. */
function parseCsv(text) {
  text = String(text || '').replace(/^﻿/, '');
  const first = text.split(/\r?\n/, 1)[0] || '';
  const sep = [',', ';', '\t'].map(s => [s, first.split(s).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === sep) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some(x => x.trim() !== '')) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some(x => x.trim() !== '')) rows.push(row);
  return rows;
}
const hkey = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
function pickCol(header, names) {
  const keys = header.map(hkey);
  for (const n of names) { const i = keys.indexOf(n); if (i > -1) return i; }
  return -1;
}
/** "₹1,23,456.50", "(2,000)" and "-45" all read as numbers. */
function parseAmount(s) {
  let t = String(s === undefined ? '' : s).trim();
  if (!t) return NaN;
  const neg = /^\(.*\)$/.test(t) || /^-/.test(t) || /-$/.test(t) || /\bdr\b/i.test(t);
  t = t.replace(/[^0-9.]/g, '');
  if (!t) return NaN;
  const v = Number(t);
  return neg ? -v : v;
}
const MONTHS3 = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
/** Dates the way Indian banks and spreadsheets write them. Day before month
    whenever it is ambiguous. */
function parseDate(s) {
  const t = String(s || '').trim();
  let m;
  const pad = n => String(n).padStart(2, '0');
  /* an Excel date serial: days since 30 Dec 1899 */
  if (/^\d{5}(\.\d+)?$/.test(t)) {
    const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(Number(t)) * 86400000);
    return d.toISOString().slice(0, 10);
  }
  const yy = y => (y < 100 ? 2000 + y : y);
  const ok = (y, mo, d) => mo >= 1 && mo <= 12 && d >= 1 && d <= 31 ? yy(y) + '-' + pad(mo) + '-' + pad(d) : null;
  if ((m = t.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/))) return ok(+m[1], +m[2], +m[3]);
  if ((m = t.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/))) return ok(+m[3], +m[2], +m[1]);
  if ((m = t.match(/^(\d{1,2})[-\s/]([A-Za-z]{3})[A-Za-z]*[-\s/,]+(\d{2,4})/))) return ok(+m[3], MONTHS3[m[2].toLowerCase()], +m[1]);
  if ((m = t.match(/^([A-Za-z]{3})[A-Za-z]*\s+(\d{1,2}),?\s+(\d{4})/))) return ok(+m[3], MONTHS3[m[1].toLowerCase()], +m[2]);
  return null;
}

const CLASS_WORDS = [
  [/fixed|fd\b|deposit|bond|debt|rd\b|gilt|liquid/i, 'Fixed income'],
  [/epf|ppf|nps|vpf|retire|pension|gratuity/i, 'Retirement'],
  [/cash|saving|bank|wallet/i, 'Cash'],
  [/property|real ?estate|land|flat|house|plot|reit/i, 'Property'],
  [/crypto|bitcoin|btc|eth/i, 'Crypto'],
  [/mutual|\bmf\b|fund|sip/i, 'Mutual funds'],
  [/gold|sgb/i, 'Gold'], [/silver/i, 'Silver'],
  [/us |global|international|nasdaq|s&p/i, 'Global equity'],
  [/equity|stock|share/i, 'Indian equity']
];
function classFrom(text, fallback) {
  const t = String(text || '').trim();
  if (!t) return fallback;
  const exact = ASSET_CLASS_ORDER.find(k => k.toLowerCase() === t.toLowerCase());
  if (exact) return exact;
  const hit = CLASS_WORDS.find(([re]) => re.test(t));
  return hit ? hit[1] : fallback;
}

function readAssetCsv(rows) {
  const H = rows[0], body = rows.slice(1);
  const col = {
    kind: pickCol(H, ['kind', 'type', 'assettype', 'what']),
    name: pickCol(H, ['name', 'asset', 'item', 'description', 'schemename', 'fundname', 'scheme']),
    symbol: pickCol(H, ['symbol', 'ticker', 'instrument', 'tradingsymbol', 'scrip', 'stock']),
    qty: pickCol(H, ['quantity', 'qty', 'units', 'shares', 'quantityavailable', 'qtyavailable', 'balanceunits']),
    cost: pickCol(H, ['avgcost', 'averagecost', 'avgprice', 'averageprice', 'buyprice', 'costperunit', 'avgnav', 'averagebuyprice']),
    value: pickCol(H, ['value', 'currentvalue', 'curval', 'marketvalue', 'amount', 'balance', 'outstanding', 'presentvalue']),
    ccy: pickCol(H, ['currency', 'ccy']),
    cls: pickCol(H, ['class', 'assetclass', 'category']),
    grams: pickCol(H, ['grams', 'weight', 'weightgrams', 'weightg']),
    purity: pickCol(H, ['purity', 'karat', 'fineness']),
    metal: pickCol(H, ['metal']),
    note: pickCol(H, ['note', 'notes', 'remarks', 'comment']),
    isin: pickCol(H, ['isin', 'isincode'])
  };
  /* A Zerodha / Kite holdings export names its symbol column "Instrument" and
     lists NSE symbols with no suffix. */
  const kite = hkey(H[col.symbol] || '') === 'instrument';
  const get = (r, k) => col[k] > -1 ? String(r[col[k]] === undefined ? '' : r[col[k]]).trim() : '';
  const out = { holdings: [], assets: [], debts: [], metals: [], skipped: [] };

  body.forEach((r, idx) => {
    const line = idx + 2;
    const kindTxt = get(r, 'kind').toLowerCase();
    let kind = /debt|loan|liabil|owe|credit ?card/.test(kindTxt) ? 'debt'
      : /gold|silver|metal|jewel/.test(kindTxt) && get(r, 'grams') ? 'metal'
      : /hold|stock|share|equity|etf|fund|mf/.test(kindTxt) ? 'holding'
      : /asset/.test(kindTxt) ? 'asset' : '';
    if (!kind) kind = get(r, 'grams') ? 'metal' : (get(r, 'symbol') && get(r, 'qty') ? 'holding' : 'asset');

    if (kind === 'holding') {
      let sym = get(r, 'symbol').toUpperCase().replace(/\s+/g, '');
      const qty = parseAmount(get(r, 'qty'));
      if (!sym || !(qty > 0)) { out.skipped.push('Row ' + line + ': a holding needs a symbol and a quantity'); return; }
      let ccy = get(r, 'ccy').toUpperCase();
      if (kite && sym.indexOf('.') < 0) sym += '.NS';
      if (!ccy) ccy = /\.(NS|BO)$/.test(sym) ? 'INR' : (sym.indexOf('.') < 0 ? 'USD' : 'INR');
      if (!CURRENCIES[ccy]) ccy = 'INR';
      out.holdings.push(normHolding({
        symbol: sym, name: get(r, 'name') || sym, quantity: qty, avgCost: parseAmount(get(r, 'cost')) || 0, isin: get(r, 'isin'),
        currency: ccy, assetClass: classFrom(get(r, 'cls'), ccy === 'INR' ? 'Indian equity' : 'Global equity'),
        note: get(r, 'note')
      }));
    } else if (kind === 'metal') {
      const g = parseAmount(get(r, 'grams'));
      if (!(g > 0)) { out.skipped.push('Row ' + line + ': gold or silver needs a weight in grams'); return; }
      const metal = /silver/i.test(get(r, 'metal') + ' ' + kindTxt + ' ' + get(r, 'name')) ? 'silver' : 'gold';
      const pur = get(r, 'purity').replace(/[^0-9k]/gi, '').toLowerCase();
      const map = { '24k': '999', '22k': '916', '21k': '875', '18k': '750', '14k': '585' };
      out.metals.push(normMetal({ name: get(r, 'name') || (metal === 'gold' ? 'Gold' : 'Silver'), metal, grams: g,
        purity: map[pur] || (pur && PURITIES[metal].some(p => p.k === pur) ? pur : undefined), note: get(r, 'note') }));
    } else {
      const name = get(r, 'name') || get(r, 'symbol');
      const v = Math.abs(parseAmount(get(r, 'value')));
      if (!name || !(v >= 0) || isNaN(v)) { out.skipped.push('Row ' + line + ': needs a name and a value'); return; }
      let ccy = get(r, 'ccy').toUpperCase(); if (!CURRENCIES[ccy]) ccy = dcy();
      const rec = normSimple({ name, value: v, currency: ccy, note: get(r, 'note'),
        assetClass: kind === 'debt' ? 'Debt' : classFrom(get(r, 'cls') || name, 'Other') });
      (kind === 'debt' ? out.debts : out.assets).push(rec);
    }
  });
  return out;
}

function readMoneyCsv(rows) {
  const H = rows[0], body = rows.slice(1);
  const col = {
    date: pickCol(H, ['date', 'txndate', 'transactiondate', 'valuedate', 'valuedt', 'postingdate', 'trandate']),
    type: pickCol(H, ['type', 'kind', 'direction', 'drcr', 'crdr', 'creditdebit', 'debitcredit']),
    amount: pickCol(H, ['amount', 'amt', 'value', 'transactionamount', 'amountinr']),
    debit: pickCol(H, ['debit', 'withdrawal', 'withdrawalamt', 'withdrawalamount', 'dr', 'debitamount', 'paidout']),
    credit: pickCol(H, ['credit', 'deposit', 'depositamt', 'depositamount', 'cr', 'creditamount', 'paidin']),
    cat: pickCol(H, ['category', 'cat', 'head']),
    note: pickCol(H, ['note', 'notes', 'description', 'narration', 'details', 'remarks', 'particulars', 'memo']),
    ccy: pickCol(H, ['currency', 'ccy'])
  };
  const get = (r, k) => col[k] > -1 ? String(r[col[k]] === undefined ? '' : r[col[k]]).trim() : '';
  const out = { txns: [], skipped: [], dupes: 0 };
  if (col.date < 0) { out.skipped.push('No date column found — the first row should name the columns.'); return out; }
  const signed = col.type < 0 && col.debit < 0 && col.amount > -1 && body.some(r => parseAmount(get(r, 'amount')) < 0);
  const known = new Set((state.transactions || []).map(t => [t.date, t.type, t.amount, t.category, t.note].join('|')));

  body.forEach((r, idx) => {
    const line = idx + 2;
    const date = parseDate(get(r, 'date'));
    if (!date) { out.skipped.push('Row ' + line + ': could not read the date "' + get(r, 'date') + '"'); return; }
    let type = 'expense', amt = NaN;
    if (col.debit > -1 || col.credit > -1) {
      const d = Math.abs(parseAmount(get(r, 'debit'))), c = Math.abs(parseAmount(get(r, 'credit')));
      if (c > 0) { type = 'income'; amt = c; } else if (d > 0) { amt = d; }
    }
    if (!(amt > 0)) {
      const a = parseAmount(get(r, 'amount'));
      amt = Math.abs(a);
      const tt = get(r, 'type').toLowerCase();
      if (col.type > -1) type = /^(in|income|credit|cr|received|deposit)/.test(tt) ? 'income' : 'expense';
      else if (signed) type = a > 0 ? 'income' : 'expense';
      else type = 'expense';
    }
    if (!(amt > 0)) { out.skipped.push('Row ' + line + ': no amount'); return; }
    const list = type === 'income' ? INCOME_CATS : EXPENSE_CATS;
    const rawCat = get(r, 'cat');
    const cat = (list.find(c => c[0].toLowerCase() === rawCat.toLowerCase()) || [rawCat || guessCategory(type, get(r, 'note'))])[0];
    let ccy = get(r, 'ccy').toUpperCase(); if (!CURRENCIES[ccy]) ccy = dcy();
    const rec = normTxn({ type, date, amount: amt, currency: ccy, category: cat, note: get(r, 'note').slice(0, 140) });
    const k = [rec.date, rec.type, rec.amount, rec.category, rec.note].join('|');
    if (known.has(k)) { out.dupes++; return; }
    known.add(k);
    out.txns.push(rec);
  });
  return out;
}

/* A first guess from a bank narration, for rows that come with no category.
   Only common, unambiguous words; everything else stays "Other" for you to
   change. */
const GUESS_RULES = {
  income: [
    [/salary|sal cr|payroll/i, 'Salary'], [/\bint(erest)?\b|int\.pd|sb int/i, 'Interest'],
    [/dividend|\bdiv\b/i, 'Dividends'], [/refund|reversal|cashback/i, 'Refund'], [/rent/i, 'Rent received'],
    [/bonus/i, 'Bonus']
  ],
  expense: [
    [/rent|maintenance|society/i, 'Housing & rent'],
    [/bigbasket|blinkit|zepto|grofers|dmart|reliance ?fresh|more retail|grocer|provision|kirana/i, 'Groceries'],
    [/swiggy|zomato|restaurant|cafe|hotel|dominos|mcdonald|kfc|starbucks/i, 'Food & dining'],
    [/uber|ola|rapido|irctc|metro|petrol|diesel|fuel|hpcl|bpcl|iocl|indian oil|fastag/i, 'Transport & fuel'],
    [/electric|eb bill|tneb|tangedco|bescom|water|gas|lpg|indane|bharat gas|hp gas/i, 'Bills & utilities'],
    [/airtel|jio|vodafone|\bvi\b|bsnl|broadband|act fibernet|recharge/i, 'Mobile & internet'],
    [/hospital|clinic|pharma|medical|apollo|medplus|netmeds|1mg|diagnostic|lab/i, 'Health & medical'],
    [/insurance|lic|premium|policy/i, 'Insurance'],
    [/school|college|tuition|fees|course|udemy|coursera/i, 'Education'],
    [/amazon|flipkart|myntra|ajio|meesho|nykaa|shopping/i, 'Shopping'],
    [/netflix|hotstar|prime video|spotify|bookmyshow|pvr|inox|youtube/i, 'Entertainment'],
    [/makemytrip|goibibo|indigo|air india|vistara|spicejet|cleartrip|yatra|booking\.com|oyo/i, 'Travel'],
    [/\bemi\b|loan|ecs|nach|mandate/i, 'EMI & loan payments'],
    [/donation|charity|temple|gift/i, 'Gifts & donations'],
    [/salon|parlour|spa|grooming/i, 'Personal care'],
    [/income tax|gst|tds|advance tax|challan/i, 'Taxes']
  ]
};
function guessCategory(type, text) {
  const hit = (GUESS_RULES[type] || []).find(([re]) => re.test(String(text || '')));
  return hit ? hit[1] : 'Other';
}

const CSV_TEMPLATES = {
  assets: 'kind,name,symbol,quantity,avg_cost,value,currency,class,grams,purity,note\n' +
    'holding,Reliance Industries,RELIANCE.NS,10,2400,,INR,Indian equity,,,\n' +
    'holding,Vanguard S&P 500,VOO,2,450,,USD,Global equity,,,\n' +
    'asset,EPF balance,,,,350000,INR,Retirement,,,from the passbook\n' +
    'asset,SBI fixed deposit,,,,200000,INR,Fixed income,,,\n' +
    'debt,Home loan,,,,2500000,INR,,,,\n' +
    'gold,Wedding jewellery,,,,,,,40,22K,\n',
  money: 'date,type,amount,category,note,currency\n' +
    '01-12-2026,income,85000,Salary,December salary,INR\n' +
    '02-12-2026,expense,18000,Housing & rent,,INR\n' +
    '05-12-2026,expense,4200,Groceries,Weekly vegetables and provisions,INR\n'
};

function openCsv(tab) {
  let mode = tab === 'money' ? 'money' : 'assets';
  let parsed = null;
  const draw = () => {
    $('#csvForm').innerHTML = `
      <div class="seg" role="group" aria-label="What to import">
        <button type="button" class="ctl${mode === 'assets' ? ' on' : ''}" data-csvmode="assets" aria-pressed="${mode === 'assets'}">What you own and owe</button>
        <button type="button" class="ctl${mode === 'money' ? ' on' : ''}" data-csvmode="money" aria-pressed="${mode === 'money'}">Income and expenses</button>
      </div>
      ${mode === 'assets' ? `<p class="hint" style="margin:-4px 0 14px">Anything already in the ledger is <b>updated, never added twice</b>:
        holdings are matched by ISIN or symbol, everything else by name. Nothing is deleted.
        For a broker's holdings download, <a href="#" id="csvToSync">Sync from broker</a> is better — it also removes what you sold.</p>` : ''}
      <div class="field"><label for="csvFile">CSV file</label>
        <input id="csvFile" type="file" accept=".csv,.xlsx,text/csv,.txt,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet">
        <div class="hint">${mode === 'assets'
          ? 'Columns: <b>kind</b> (holding, asset, debt, gold, silver), <b>name</b>, <b>symbol</b>, <b>quantity</b>, <b>avg_cost</b>, <b>value</b>, <b>currency</b>, <b>class</b>, <b>grams</b>, <b>purity</b>. A Zerodha holdings export works as it is.'
          : 'Columns: <b>date</b>, <b>type</b> (income or expense), <b>amount</b>, <b>category</b>, <b>note</b>. A bank statement with separate Debit and Credit columns works too. Rows already in the ledger are skipped.'}</div></div>
      <div id="csvPreview"></div>`;
    $$('#csvForm [data-csvmode]').forEach(b => b.addEventListener('click', () => { mode = b.getAttribute('data-csvmode'); parsed = null; draw(); }));
    const link = $('#csvToSync');
    if (link) link.addEventListener('click', e => { e.preventDefault(); closeModal('#csvModal'); openBrokerSync(); });
    $('#csvFile').addEventListener('change', async e => {
      const file = e.target.files[0];
      if (!file) return;
      let rows;
      try {
        const tables = await readTables(file);
        /* the first sheet with a recognisable header row; anything above it
           (a bank's address block, a report title) is skipped */
        const want = mode === 'assets' ? ['name', 'symbol', 'kind', 'value', 'instrument', 'asset', 'item']
                                       : ['date', 'txndate', 'transactiondate', 'valuedate', 'postingdate', 'trandate'];
        for (const t of tables) {
          const at = t.rows.findIndex((r, i) => i < 60 && pickCol(r, want) > -1);
          if (at > -1) { rows = t.rows.slice(at); break; }
        }
      } catch (err) { $('#csvPreview').innerHTML = '<p class="calc-err">' + esc(err.message) + '</p>'; $('#csvGo').disabled = true; return; }
      if (!rows || rows.length < 2) { parsed = null; $('#csvPreview').innerHTML = '<p class="calc-err">That file has no rows under its header.</p>'; $('#csvGo').disabled = true; return; }
      parsed = mode === 'assets' ? readAssetCsv(rows) : readMoneyCsv(rows);
      preview();
    });
    $('#csvGo').disabled = true;
  };
  const preview = () => {
    const p = parsed;
    const counts = mode === 'assets'
      ? [['Holdings', p.holdings.length], ['Other assets', p.assets.length], ['Debts', p.debts.length], ['Gold and silver', p.metals.length]]
      : [['Income entries', p.txns.filter(t => t.type === 'income').length], ['Expense entries', p.txns.filter(t => t.type === 'expense').length],
         ['Already in the ledger, skipped', p.dupes]];
    const total = mode === 'assets' ? p.holdings.length + p.assets.length + p.debts.length + p.metals.length : p.txns.length;
    $('#csvPreview').innerHTML = '<ul class="fresh-list">' + counts.filter(c => c[1] > 0 || c[0].indexOf('skipped') < 0)
      .map(c => '<li><span>' + esc(c[0]) + '</span><b>' + c[1] + '</b></li>').join('') + '</ul>' +
      (p.skipped.length ? '<details class="calc-table"><summary>' + p.skipped.length + ' row' + (p.skipped.length === 1 ? '' : 's') + ' could not be read</summary><ul class="csv-skips">' +
        p.skipped.slice(0, 40).map(s => '<li>' + esc(s) + '</li>').join('') + '</ul></details>' : '');
    $('#csvGo').disabled = !total;
  };
  $('#csvGo').onclick = () => {
    if (!parsed) return;
    let msg;
    if (mode === 'money') {
      state.transactions = (state.transactions || []).concat(parsed.txns);
      const last = parsed.txns.map(t => t.date).sort().pop();
      if (last) moneyMonth = monthKey(last) > monthKey(todayISO()) ? monthKey(todayISO()) : monthKey(last);
      msg = 'Imported ' + parsed.txns.length + ' entries.';
    } else {
      let added = 0, updated = 0;
      /* one row per thing: a second import updates what the first one added */
      const put = (pool, rec, match, fields) => {
        const hit = pool.find(match);
        if (hit) { fields.forEach(f => { hit[f] = rec[f]; }); updated++; } else { pool.push(rec); added++; }
      };
      parsed.holdings.forEach(h => put(state.holdings, h, x => (x.account || '') === '' && sameSecurity(x, h), ['quantity', 'avgCost']));
      parsed.assets.forEach(a => put(state.manualAssets, a, x => x.name.toLowerCase() === a.name.toLowerCase(), ['value']));
      parsed.debts.forEach(a => put(state.liabilities, a, x => x.name.toLowerCase() === a.name.toLowerCase(), ['value']));
      parsed.metals.forEach(m => put(state.metals, m, x => x.name.toLowerCase() === m.name.toLowerCase(), ['grams', 'purity']));
      msg = 'Imported: ' + added + ' added' + (updated ? ', ' + updated + ' updated' : '') + '.';
    }
    save(true); closeModal('#csvModal'); render(); renderOther();
    if (mode === 'assets' && parsed.holdings.length) refreshPrices();
    toast(msg);
  };
  $('#csvTemplate').onclick = () => {
    saveBlob(new Blob([CSV_TEMPLATES[mode]], { type: 'text/csv' }), 'thodar-' + (mode === 'money' ? 'income-expenses' : 'assets') + '-template.csv');
  };
  draw();
  openModal('#csvModal');
}

/* ================================================== what are you adding?

   One picker for everything, grouped the way an Indian investor thinks of it.
   Each type leads to the form that fits it: a ticker and units for anything
   with a market price, units and NAV for a fund, weight and purity for metal,
   rate and dates for a deposit, EMI and rate for a loan, a figure for the rest. */

const ASSET_CATS = [
  { cat: 'Equity', icon: '📈', items: [
    ['Direct stock', 'stock', 'Indian equity'],
    ['Equity mutual fund', 'mf', 'Mutual funds'],
    ['Hybrid mutual fund', 'mf', 'Mutual funds'],
    ['Arbitrage fund', 'mf', 'Mutual funds'],
    ['ETF', 'stock', 'Indian equity', { symPh: 'NIFTYBEES.NS' }],
    ['US / global stock', 'stock', 'Global equity', { ccy: 'USD', symPh: 'AAPL' }],
    ['ESOP / RSU', 'plain', 'Global equity'],
    ['Unlisted equity', 'plain', 'Indian equity', { investedLabel: 'Amount paid' }],
    ['ULIP', 'plain', 'Mutual funds', { investedLabel: 'Premiums paid' }],
    ['PMS / AIF', 'plain', 'Other', { investedLabel: 'Amount invested' }]] },
  { cat: 'Debt', icon: '🏦', items: [
    ['Bank FD', 'fd', 'Fixed income'], ['Corporate FD', 'fd', 'Fixed income'],
    ['Recurring deposit', 'rd', 'Fixed income'],
    ['Bond / debenture', 'plain', 'Fixed income', { investedLabel: 'Amount invested' }],
    ['PPF', 'plain', 'Retirement', { investedLabel: 'Total deposited' }],
    ['EPF / VPF', 'plain', 'Retirement', { investedLabel: 'Total contributions' }],
    ['NPS', 'plain', 'Retirement', { investedLabel: 'Total contributions' }],
    ['Sukanya Samriddhi (SSY)', 'plain', 'Fixed income', { investedLabel: 'Total deposited' }],
    ['Govt savings scheme (NSC, KVP, SCSS, POMIS)', 'plain', 'Fixed income', { investedLabel: 'Amount invested' }],
    ['Debt mutual fund', 'mf', 'Fixed income'], ['Liquid fund', 'mf', 'Fixed income'],
    ['Endowment / money-back policy', 'plain', 'Fixed income', { investedLabel: 'Premiums paid' }],
    ['Annuity', 'plain', 'Fixed income'],
    ['Retirement account (401k, IRA, super)', 'plain', 'Retirement'],
    ['Loan given', 'plain', 'Other']] },
  { cat: 'Real estate', icon: '🏠', items: [
    ['Property', 'plain', 'Property', { investedLabel: 'Purchase cost' }],
    ['REIT / InvIT', 'stock', 'Property', { symPh: 'EMBASSY.NS' }]] },
  { cat: 'Commodities', icon: '🥇', items: [
    ['Physical gold / silver', 'metal'],
    ['Gold ETF / SGB / gold fund', 'stock', 'Gold', { symPh: 'GOLDBEES.NS' }],
    ['Silver ETF', 'stock', 'Silver', { symPh: 'SILVERBEES.NS' }],
    ['Digital gold (app)', 'plain', 'Gold', { investedLabel: 'Amount paid' }]] },
  { cat: 'Cash & savings', icon: '💵', items: [
    ['Savings account', 'plain', 'Cash'], ['Current account', 'plain', 'Cash'],
    ['Cash in hand', 'plain', 'Cash'], ['Wallet / prepaid', 'plain', 'Cash']] },
  { cat: 'Crypto', icon: '₿', items: [
    ['Crypto token', 'stock', 'Crypto', { ccy: 'USD', symPh: 'BTC-USD' }],
    ['Crypto ETF', 'stock', 'Crypto', { ccy: 'USD', symPh: 'IBIT' }]] },
  { cat: 'Alternatives', icon: '🧩', items: [
    ['P2P lending', 'plain', 'Other', { investedLabel: 'Amount lent' }],
    ['Art / collectibles', 'plain', 'Other', { investedLabel: 'Purchase cost' }]] },
  { cat: 'Other', icon: '📦', items: [['Other asset', 'plain', 'Other']] }
];
const COMMON_TYPES = ['Direct stock', 'Equity mutual fund', 'Physical gold / silver', 'Savings account',
  'Bank FD', 'Property', 'EPF / VPF', 'PPF'];
const DEBT_TYPES = [['Home loan', '🏠'], ['Vehicle loan', '🚗'], ['Personal loan', '👤'], ['Education loan', '🎓'],
  ['Credit card', '💳'], ['Gold loan', '🥇'], ['Business loan', '🏪'], ['Friends / family', '🤝'], ['Other loan', '📄']];

function typeDef(label) {
  for (const c of ASSET_CATS) for (const it of c.items) if (it[0] === label) return { item: it, cat: c };
  return null;
}

function openPicker(side) {
  let mode = side === 'debt' ? 'debt' : 'asset', query = '';
  const btn = (label, icon) => `<button type="button" class="pick" data-pick="${esc(label)}"><span aria-hidden="true">${icon}</span>${esc(label)}</button>`;
  const draw = () => {
    let body;
    if (mode === 'debt') {
      body = `<div class="pick-grid">${DEBT_TYPES.map(([l, ic]) => btn(l, ic)).join('')}</div>`;
    } else if (query) {
      const q = query.toLowerCase();
      const hits = [];
      ASSET_CATS.forEach(c => c.items.forEach(it => { if ((it[0] + ' ' + c.cat).toLowerCase().indexOf(q) > -1) hits.push([it[0], c.icon]); }));
      body = hits.length ? `<div class="pick-grid">${hits.map(([l, ic]) => btn(l, ic)).join('')}</div>`
                         : '<p class="hint">Nothing by that name. Try "Other asset".</p>';
    } else {
      body = `<div class="pick-h">Common</div>
        <div class="pick-grid">${COMMON_TYPES.map(l => btn(l, typeDef(l).cat.icon)).join('')}</div>
        <div class="pick-h">All categories</div>
        ${ASSET_CATS.map(c => `<details class="pick-cat"><summary><span aria-hidden="true">${c.icon}</span> ${esc(c.cat)}
            <em>${c.items.length} type${c.items.length === 1 ? '' : 's'}</em></summary>
            <div class="pick-grid">${c.items.map(it => btn(it[0], c.icon)).join('')}</div></details>`).join('')}`;
    }
    $('#pickTitle').textContent = mode === 'debt' ? 'Add something you owe' : 'Add to your ledger';
    $('#pickForm').innerHTML = `
      <div class="seg" role="group" aria-label="Asset or liability">
        <button type="button" class="ctl${mode === 'asset' ? ' on' : ''}" data-side="asset" aria-pressed="${mode === 'asset'}">Asset</button>
        <button type="button" class="ctl${mode === 'debt' ? ' on' : ''}" data-side="debt" aria-pressed="${mode === 'debt'}">Liability</button>
      </div>
      ${mode === 'asset' ? `<div class="field"><input id="pickQ" type="search" placeholder="Search: FD, PPF, gold, ETF, crypto…" value="${esc(query)}" aria-label="Search asset types"></div>` : ''}
      ${body}`;
    $$('#pickForm [data-side]').forEach(b => b.addEventListener('click', () => { mode = b.getAttribute('data-side'); query = ''; draw(); }));
    const q = $('#pickQ');
    if (q) q.addEventListener('input', () => { query = q.value.trim(); const pos = q.selectionStart; draw(); const n = $('#pickQ'); n.focus(); n.setSelectionRange(pos, pos); });
    $$('#pickForm [data-pick]').forEach(b => b.addEventListener('click', () => pickType(b.getAttribute('data-pick'), mode)));
  };
  $('#pickImport').onclick = () => { closeModal('#pickModal'); openBrokerSync(); };
  draw();
  openModal('#pickModal');
}

function pickType(label, mode) {
  closeModal('#pickModal');
  if (mode === 'debt') { openAsset(null, 'debt', { type: label, form: 'loan', namePh: label === 'Credit card' ? 'HDFC credit card' : label }); return; }
  const d = typeDef(label);
  if (!d) return;
  const [type, form, cls, extra] = d.item;
  const x = extra || {};
  setTimeout(() => {
    if (form === 'metal') openMetal();
    else if (form === 'stock') openHolding(null, { type, cls, ccy: x.ccy, symPh: x.symPh });
    else if (form === 'mf') openHolding(null, { type, cls, mf: true });
    else openAsset(null, 'asset', { type, cls, form, investedLabel: x.investedLabel, namePh: type });
  }, 60);
}

/* ======================================================= reading Excel

   A broker's holdings download is usually .xlsx. An .xlsx is a zip of XML
   files; the browser can inflate it with DecompressionStream, so no library
   is needed. Returns every sheet as rows of cell text. */
async function readXlsx(buf) {
  const u8 = new Uint8Array(buf), dv = new DataView(buf);
  if (dv.getUint32(0, true) !== 0x04034b50) {
    throw new Error(u8[0] === 0xD0 && u8[1] === 0xCF
      ? 'This is an old .xls file. Open it and save it as .xlsx or .csv, then try again.'
      : 'This does not look like an Excel or CSV file.');
  }
  let eocd = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('The Excel file is damaged.');
  const count = dv.getUint16(eocd + 10, true);
  let off = dv.getUint32(eocd + 16, true);
  const dec = new TextDecoder();
  const files = {};
  for (let k = 0; k < count && dv.getUint32(off, true) === 0x02014b50; k++) {
    const method = dv.getUint16(off + 10, true), csize = dv.getUint32(off + 20, true);
    const nlen = dv.getUint16(off + 28, true), elen = dv.getUint16(off + 30, true), clen = dv.getUint16(off + 32, true);
    const lho = dv.getUint32(off + 42, true);
    files[dec.decode(u8.subarray(off + 46, off + 46 + nlen))] = { method, csize, lho };
    off += 46 + nlen + elen + clen;
  }
  const read = async name => {
    const f = files[name.replace(/^\//, '')];
    if (!f) return null;
    const start = f.lho + 30 + dv.getUint16(f.lho + 26, true) + dv.getUint16(f.lho + 28, true);
    const data = u8.subarray(start, start + f.csize);
    if (f.method === 0) return dec.decode(data);
    if (typeof DecompressionStream === 'undefined') throw new Error('This browser cannot open Excel files. Save the file as CSV and try again.');
    const out = await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer();
    return dec.decode(out);
  };
  const xml = t => new DOMParser().parseFromString(t, 'application/xml');
  const tags = (doc, n) => Array.from(doc.getElementsByTagName(n));

  const shared = [];
  const ssText = await read('xl/sharedStrings.xml');
  if (ssText) tags(xml(ssText), 'si').forEach(si => shared.push(tags(si, 't').map(t => t.textContent).join('')));

  const wb = xml(await read('xl/workbook.xml') || '<w/>');
  const relDoc = xml(await read('xl/_rels/workbook.xml.rels') || '<r/>');
  const rels = {};
  tags(relDoc, 'Relationship').forEach(r => { rels[r.getAttribute('Id')] = r.getAttribute('Target'); });
  const sheets = tags(wb, 'sheet').map(s => {
    let t = rels[s.getAttribute('r:id')] || '';
    t = t.replace(/^\//, '');
    if (t.indexOf('xl/') !== 0) t = 'xl/' + t;
    return { name: s.getAttribute('name') || '', path: t };
  });
  const colIdx = ref => { let n = 0; for (const ch of String(ref).replace(/\d+/g, '')) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; };

  const out = [];
  for (const sh of sheets) {
    const text = await read(sh.path);
    if (!text) continue;
    const rows = [];
    tags(xml(text), 'row').forEach(rw => {
      const row = [];
      tags(rw, 'c').forEach((c, i) => {
        const t = c.getAttribute('t');
        const ref = c.getAttribute('r');
        const at = ref ? colIdx(ref) : i;
        const v = c.getElementsByTagName('v')[0];
        let val = '';
        if (t === 's') val = v ? (shared[Number(v.textContent)] || '') : '';
        else if (t === 'inlineStr') val = tags(c, 't').map(x => x.textContent).join('');
        else val = v ? v.textContent : '';
        row[at] = val;
      });
      for (let i = 0; i < row.length; i++) if (row[i] === undefined) row[i] = '';
      rows.push(row);
    });
    out.push({ name: sh.name, rows });
  }
  return out;
}

/** Any holdings file - CSV or Excel - as a list of named tables. */
async function readTables(file) {
  const buf = await file.arrayBuffer();
  const head = new Uint8Array(buf.slice(0, 4));
  const isZip = head[0] === 0x50 && head[1] === 0x4B;
  const isOle = head[0] === 0xD0 && head[1] === 0xCF;
  if (isZip || isOle || /\.xlsx?$/i.test(file.name)) return readXlsx(buf);
  return [{ name: file.name, rows: parseCsv(new TextDecoder().decode(buf)) }];
}

/* ================================================= syncing a broker account

   A broker file is the truth for that one account. Syncing makes the
   account match it: what is new is added, what changed is updated in place,
   what is gone is removed. Securities are matched on ISIN first, then on the
   ticker, then on the name, so a re-download never adds a second copy. The
   same stock held at two brokers stays two rows, one per account - that is
   two holdings, not a double entry. */

const BROKERS = [
  'Zerodha', 'Groww', 'Upstox', 'Angel One', 'ICICI Direct', 'HDFC Securities', 'Kotak Securities',
  'Dhan', '5paisa', 'Paytm Money', 'Motilal Oswal', 'Sharekhan', 'Fyers', 'IIFL Securities',
  'SBI Securities', 'Axis Direct', 'INDmoney', 'Kuvera', 'Coin by Zerodha', 'CAMS / KFintech',
  'Vested (US)', 'INDmoney (US)', 'Interactive Brokers', 'Other broker', 'Other broker (US)'
];
const BROKER_NAMES = BROKERS;
const US_BROKERS = ['Vested (US)', 'INDmoney (US)', 'Interactive Brokers', 'Other broker (US)'];
/* ICICI Direct lists its own short codes (RELIND for Reliance), not NSE
   symbols, so its rows are matched and priced by ISIN instead. */
const OWN_CODE_BROKERS = ['ICICI Direct'];

const COLS = {
  isin: ['isin', 'isincode', 'isinno', 'isinnumber', 'isinofthesecurity'],
  symbol: ['symbol', 'tradingsymbol', 'instrument', 'stocksymbol', 'nsesymbol', 'ticker', 'scrip', 'scripsymbol',
           'securitysymbol', 'nsecode', 'symbolname', 'stockcode', 'scripcode'],
  name: ['stockname', 'companyname', 'schemename', 'securityname', 'scripname', 'instrumentname', 'fundname',
         'name', 'security', 'company', 'scheme', 'description', 'assetname', 'stock', 'securitydescription'],
  qty: ['quantityavailable', 'quantity', 'qty', 'availableqty', 'freeqty', 'units', 'holdingqty', 'totalqty',
        'totalquantity', 'netqty', 'balanceunits', 'currentqty', 'freequantity', 'balanceqty', 'qtyheld', 'sharesheld',
        'shares', 'noofshares', 'unitsheld', 'closingunits', 'availablequantity', 'holdingquantity', 'currentunits',
        'netquantity', 'totalunits', 'position'],
  avg: ['averageprice', 'avgprice', 'avgcost', 'averagebuyprice', 'averagecost', 'avgbuyprice', 'buyavg', 'buyaverage',
        'averagecostprice', 'purchaseprice', 'avgnav', 'averagenav', 'avgrate', 'buyprice', 'avgtradeprice', 'costprice',
        'averagepurchaseprice', 'avgpurchaseprice', 'avgbuyrate', 'costperunit', 'averagecostperunit', 'avgcostprice'],
  invested: ['investedvalue', 'buyvalue', 'investedamount', 'totalcost', 'costvalue', 'investmentvalue', 'invested',
             'purchasevalue', 'amountinvested', 'costbasis', 'totalinvestment', 'investedamt', 'investment', 'cost'],
  price: ['ltp', 'closingprice', 'currentmarketprice', 'cmp', 'lastprice', 'marketprice', 'previousclosingprice',
          'currentprice', 'nav', 'currentnav', 'lasttradedprice', 'closeprice', 'latestnav', 'marketrate', 'price'],
  value: ['currentvalue', 'closingvalue', 'curval', 'marketvalue', 'presentvalue', 'currentmarketvalue',
          'marketvalueinr', 'valueatcmp', 'valuation', 'value'],
  exchange: ['exchange', 'exch', 'exchangename'],
  ccy: ['currency', 'ccy'],
  category: ['category', 'subcategory', 'assetclass', 'instrumenttype', 'segment', 'type', 'schemetype', 'fundcategory'],
  folio: ['folio', 'foliono', 'folionumber'],
  pledgedM: ['quantitypledgedmargin'], pledgedL: ['quantitypledgedloan']
};
const SKIP_SHEETS = /combined|summary|total|overview|consolidated|disclaimer|notes?$/i;

function colMap(header) {
  const m = {};
  Object.keys(COLS).forEach(k => { m[k] = pickCol(header, COLS[k]); });
  /* "Value" on its own is too vague when a better column exists */
  if (m.price === m.value) m.price = -1;
  return m;
}
function findHeader(rows) {
  for (let i = 0; i < Math.min(rows.length, 60); i++) {
    const m = colMap(rows[i]);
    if (m.qty > -1 && (m.symbol > -1 || m.isin > -1 || m.name > -1)) return { at: i, m };
  }
  return null;
}
const tickerLike = s => /^[A-Z0-9&][A-Z0-9&\-._]{0,24}$/i.test(String(s || '').trim());
const baseSym = s => String(s || '').toUpperCase().replace(/\.(NS|BO)$/, '');
const normName = s => String(s || '').toLowerCase().replace(/\b(ltd|limited|the|fund|plan|option|scheme)\b/g, '').replace(/[^a-z0-9]/g, '');

const isFundHolding = h => /fund/i.test(h.type || '') || (!h.symbol && /^INF/.test(h.isin || ''));

/** Do these two describe the same security? */
function sameSecurity(a, b) {
  if (a.isin && b.isin) return a.isin === b.isin;
  if (a.symbol && b.symbol) return baseSym(a.symbol) === baseSym(b.symbol);
  const na = normName(a.name), nb = normName(b.name);
  return !!na && na === nb;
}
/** The holding in `list` that is the same security as `rec`, if any. */
function findSameHolding(rec, list) {
  return (list || state.holdings).find(h => sameSecurity(h, rec)) || null;
}

/** Read one broker download into a clean list of positions. */
function parseHoldings(tables, broker) {
  const us = US_BROKERS.indexOf(broker) > -1;
  const ownCode = OWN_CODE_BROKERS.indexOf(broker) > -1;
  const notes = [], merged = [], seenIn = {};
  let found = false;

  tables.forEach(t => {
    if (SKIP_SHEETS.test(t.name) && tables.length > 1) { notes.push('Skipped the "' + t.name + '" sheet, which repeats the others.'); return; }
    const hd = findHeader(t.rows);
    if (!hd) return;
    found = true;
    const m = hd.m;
    const sheetMf = /mutual|\bmf\b|fund|coin/i.test(t.name) || m.folio > -1;
    const cell = (r, k) => m[k] > -1 ? String(r[m[k]] === undefined ? '' : r[m[k]]).trim() : '';
    const local = {};

    t.rows.slice(hd.at + 1).forEach((r, i) => {
      const line = hd.at + i + 2;
      let qty = parseAmount(cell(r, 'qty'));
      const name0 = cell(r, 'name'), sym0 = cell(r, 'symbol');
      if (/^(grand )?total\b/i.test(name0 || sym0)) return;
      if (!(qty > 0)) { if ((name0 || sym0) && cell(r, 'qty') !== '') notes.push((t.name ? t.name + ' ' : '') + 'row ' + line + ': quantity is zero, left out.'); return; }
      qty += Math.max(0, parseAmount(cell(r, 'pledgedM')) || 0) + Math.max(0, parseAmount(cell(r, 'pledgedL')) || 0);

      const isin = cell(r, 'isin').toUpperCase().replace(/[^A-Z0-9]/g, '');
      const validIsin = /^[A-Z]{2}[A-Z0-9]{9}\d$/.test(isin) ? isin : '';
      let symbol = tickerLike(sym0) && !/\s/.test(sym0) ? sym0.toUpperCase() : '';
      let name = name0 || (symbol ? '' : sym0);
      const isMf = (sheetMf && !symbol) || (/^INF/.test(validIsin) && !symbol) || (!symbol && !validIsin && /fund|scheme|growth|idcw/i.test(name));
      if (isMf) symbol = '';
      if (ownCode && validIsin) symbol = '';
      if (symbol) {
        symbol = symbol.replace(/-(EQ|BE|BZ|SM|ST|BL|IL|N\d|GS)$/, '');
        if (!us && symbol.indexOf('.') < 0 && !/-USD$/.test(symbol)) {
          symbol += (/^\d{6}$/.test(symbol) || /bse/i.test(cell(r, 'exchange'))) ? '.BO' : '.NS';
        }
      }
      let ccy = cell(r, 'ccy').toUpperCase();
      if (!CURRENCIES[ccy]) ccy = us ? 'USD' : 'INR';

      const avgRaw = parseAmount(cell(r, 'avg')), inv = parseAmount(cell(r, 'invested'));
      const avg = avgRaw > 0 ? avgRaw : (inv > 0 ? inv / qty : 0);
      const pr = parseAmount(cell(r, 'price')), val = parseAmount(cell(r, 'value'));
      const price = pr > 0 ? pr : (val > 0 ? val / qty : null);
      const catTxt = cell(r, 'category');
      const label = (name + ' ' + symbol).toLowerCase();
      const cls = isMf
        ? (/debt|liquid|gilt|money market|overnight|bond|corporate|banking|psu|duration|credit risk/i.test(catTxt + ' ' + name) ? 'Fixed income' : 'Mutual funds')
        : /gold/.test(label) ? 'Gold' : /silver/.test(label) ? 'Silver' : ccy === 'INR' ? 'Indian equity' : 'Global equity';
      const type = isMf ? 'Mutual fund' : /etf|bees|\biet\b/i.test(label) ? 'ETF' : us ? 'US / global stock' : 'Direct stock';
      const rec = { symbol, isin: validIsin, name: name || symbol, quantity: qty, avgCost: avg, price, currency: ccy, assetClass: cls, type, line, sheet: t.name };
      const key = rec.isin || baseSym(rec.symbol) || normName(rec.name);
      if (!key) { notes.push('Row ' + line + ': no ISIN, symbol or name, left out.'); return; }

      if (local[key]) {
        /* the same security twice in one sheet: separate lots, so add them */
        const L = local[key], q = L.quantity + rec.quantity;
        L.avgCost = q ? (L.avgCost * L.quantity + rec.avgCost * rec.quantity) / q : 0;
        L.quantity = q;
        if (!L.price && rec.price) L.price = rec.price;
      } else if (seenIn[key] && seenIn[key] !== t.name) {
        notes.push((rec.symbol || rec.name) + ' appears in both "' + seenIn[key] + '" and "' + t.name + '" — counted once.');
      } else {
        local[key] = rec; seenIn[key] = t.name; merged.push(rec);
      }
    });
  });
  if (!found) notes.unshift('Could not find a header row with a quantity column and a symbol, ISIN or name column.');
  return { rows: merged, notes };
}

function guessBroker(tables, fileName) {
  const f = String(fileName || '').toLowerCase();
  const byName = [['zerodha', 'Zerodha'], ['kite', 'Zerodha'], ['console', 'Zerodha'], ['coin', 'Coin by Zerodha'],
    ['groww', 'Groww'], ['upstox', 'Upstox'], ['angel', 'Angel One'], ['icici', 'ICICI Direct'], ['hdfc', 'HDFC Securities'],
    ['kotak', 'Kotak Securities'], ['dhan', 'Dhan'], ['5paisa', '5paisa'], ['paytm', 'Paytm Money'], ['motilal', 'Motilal Oswal'],
    ['sharekhan', 'Sharekhan'], ['fyers', 'Fyers'], ['iifl', 'IIFL Securities'], ['sbi', 'SBI Securities'], ['axis', 'Axis Direct'],
    ['indmoney', 'INDmoney'], ['kuvera', 'Kuvera'], ['cams', 'CAMS / KFintech'], ['kfin', 'CAMS / KFintech'],
    ['vested', 'Vested (US)'], ['ibkr', 'Interactive Brokers'], ['interactive', 'Interactive Brokers']];
  const hit = byName.find(([w]) => f.indexOf(w) > -1);
  if (hit) return hit[1];
  const heads = tables.map(t => { const h = findHeader(t.rows); return h ? t.rows[h.at].map(hkey).join('|') : ''; }).join('|');
  if (/quantityavailable/.test(heads) && /quantitypledged/.test(heads)) return 'Zerodha';
  if (/\binstrument\b/.test(heads) && /curval/.test(heads)) return 'Zerodha';
  if (/stockname/.test(heads) && /averagebuyprice/.test(heads)) return 'Groww';
  return '';
}

/** Work out, without changing anything, what a sync would do. */
function planSync(rows, account, opts) {
  const used = new Set(), plan = [];
  rows.forEach(r => {
    let h = state.holdings.find(x => x.account === account && !used.has(x.id) && sameSecurity(x, r));
    let claim = false;
    if (!h) { h = state.holdings.find(x => !x.account && !used.has(x.id) && sameSecurity(x, r)); claim = !!h; }
    if (h) {
      used.add(h.id);
      const qtyChanged = Math.abs(h.quantity - r.quantity) > 1e-6;
      const avgChanged = r.avgCost > 0 && Math.abs(h.avgCost - r.avgCost) > 0.005;
      const idChanged = (!h.isin && r.isin) || (!h.symbol && r.symbol);
      plan.push({ act: qtyChanged || avgChanged || idChanged || claim ? 'update' : 'same', h, r, claim, qtyChanged, avgChanged });
    } else plan.push({ act: 'add', r });
  });
  if (opts.removeSold) {
    /* A file only speaks for the kinds of holding it contains: a mutual fund
       statement says nothing about your shares at the same broker, so it
       never removes them, and the other way round. */
    const kinds = new Set(rows.map(r => r.type === 'Mutual fund'));
    state.holdings.filter(x => x.account === account && !used.has(x.id) && kinds.has(isFundHolding(x)))
      .forEach(h => plan.push({ act: 'remove', h }));
  }
  if (opts.removeDupes) {
    state.holdings.filter(x => !used.has(x.id) && !x.account && rows.some(r => sameSecurity(x, r)))
      .forEach(h => plan.push({ act: 'dupe', h }));
  }
  return plan;
}

function applySync(plan, account, fileName) {
  const today = todayISO();
  const drop = new Set(plan.filter(p => p.act === 'remove' || p.act === 'dupe').map(p => p.h.id));
  plan.forEach(p => {
    const r = p.r;
    if (p.act === 'update' || p.act === 'same') {
      const h = p.h;
      h.quantity = r.quantity;
      if (r.avgCost > 0) h.avgCost = r.avgCost;
      h.account = account;
      if (r.isin) h.isin = r.isin;
      if (!h.symbol && r.symbol) h.symbol = r.symbol;
      if (!h.name || h.name === h.symbol) h.name = r.name || h.name;
      if (!h.type) h.type = r.type;
      if (r.price > 0) { h.filePrice = r.price; h.filePriceDate = today; }
    } else if (p.act === 'add') {
      state.holdings.push(normHolding({
        symbol: r.symbol, name: r.name, quantity: r.quantity, avgCost: r.avgCost, currency: r.currency,
        assetClass: r.assetClass, type: r.type, isin: r.isin, account,
        filePrice: r.price > 0 ? r.price : null, filePriceDate: r.price > 0 ? today : ''
      }));
    }
  });
  state.holdings = state.holdings.filter(h => !drop.has(h.id));
  state.settings.brokerSyncs = Object.assign({}, state.settings.brokerSyncs || {});
  state.settings.brokerSyncs[account] = { date: today, file: fileName || '', positions: plan.filter(p => p.r).length };
}

function openBrokerSync(preAccount) {
  const syncs = state.settings.brokerSyncs || {};
  const accounts = Array.from(new Set(state.holdings.map(h => h.account).filter(Boolean).concat(Object.keys(syncs)))).sort();
  let tables = null, fileName = '', parsed = null, plan = null;
  let broker = '', nick = '';
  if (preAccount) { const i = preAccount.indexOf(' · '); broker = i > -1 ? preAccount.slice(0, i) : preAccount; nick = i > -1 ? preAccount.slice(i + 3) : ''; }
  const account = () => broker ? broker + (nick.trim() ? ' · ' + nick.trim() : '') : '';
  const opts = { removeSold: true, removeDupes: true };

  $('#brokerForm').innerHTML = `
    ${accounts.length ? `<div class="field"><label>Your accounts</label><div class="tpl-grid">${accounts.map(a =>
      `<button type="button" class="ctl" data-acct="${esc(a)}">${esc(a)}${syncs[a] ? ' <em class="acct-date">synced ' + esc(syncs[a].date) + '</em>' : ''}</button>`).join('')}</div></div>` : ''}
    <div class="field-row">
      <div class="field"><label for="bkBroker">Broker</label>
        <div class="ctl-wrap" style="width:100%"><select id="bkBroker" style="width:100%">
          <option value="">Choose your broker…</option>${BROKERS.map(b => `<option${b === broker ? ' selected' : ''}>${esc(b)}</option>`).join('')}</select></div></div>
      <div class="field"><label for="bkNick">Account name (optional)</label>
        <input id="bkNick" value="${esc(nick)}" placeholder="Only if you have two at one broker, e.g. Spouse">
      </div>
    </div>
    <div class="field"><label for="bkFile">Holdings file</label>
      <input id="bkFile" type="file" accept=".csv,.xlsx,.xls,.txt,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet">
      <div class="hint">CSV or Excel (.xlsx), stocks and mutual funds. Download the <b>holdings</b> report from your broker's app or website —
        not the tradebook or P&amp;L. Any layout works as long as it has a quantity column and an ISIN, symbol or name column.</div></div>
    <div class="field">
      <label class="check" style="margin-top:0"><input type="checkbox" id="bkSold" checked> Remove holdings in this account that are not in the file (you sold them)</label>
      <label class="check" style="margin-top:8px"><input type="checkbox" id="bkDupe" checked> Remove copies of these stocks that are not tagged to any account (earlier manual entries or imports)</label>
    </div>
    <div id="bkPreview"></div>`;

  const refresh = () => {
    $('#brokerGo').disabled = true;
    if (!tables) { $('#bkPreview').innerHTML = ''; return; }
    if (!broker) { $('#bkPreview').innerHTML = '<p class="calc-err">Choose the broker this file came from.</p>'; return; }
    parsed = parseHoldings(tables, broker);
    if (!parsed.rows.length) {
      $('#bkPreview').innerHTML = '<p class="calc-err">No holdings found in that file.</p>' + notesHtml(parsed.notes);
      return;
    }
    plan = planSync(parsed.rows, account(), opts);
    $('#bkPreview').innerHTML = previewHtml(plan, account()) + notesHtml(parsed.notes);
    $('#brokerGo').disabled = !plan.some(p => p.act !== 'same');
    if (!plan.some(p => p.act !== 'same')) {
      $('#bkPreview').insertAdjacentHTML('afterbegin', '<p class="sync-ok">Already in step — this account matches the file exactly. Nothing to change.</p>');
    }
  };

  $$('#brokerForm [data-acct]').forEach(b => b.addEventListener('click', () => {
    const a = b.getAttribute('data-acct'), i = a.indexOf(' · ');
    broker = i > -1 ? a.slice(0, i) : a; nick = i > -1 ? a.slice(i + 3) : '';
    if (BROKERS.indexOf(broker) < 0) { nick = a; broker = 'Other broker'; }
    $('#bkBroker').value = broker; $('#bkNick').value = nick;
    $$('#brokerForm [data-acct]').forEach(x => x.classList.toggle('on', x === b));
    refresh();
  }));
  $('#bkBroker').addEventListener('change', e => { broker = e.target.value; refresh(); });
  $('#bkNick').addEventListener('input', e => { nick = e.target.value; refresh(); });
  $('#bkSold').addEventListener('change', e => { opts.removeSold = e.target.checked; refresh(); });
  $('#bkDupe').addEventListener('change', e => { opts.removeDupes = e.target.checked; refresh(); });
  $('#bkFile').addEventListener('change', async e => {
    const file = e.target.files[0];
    if (!file) return;
    $('#bkPreview').innerHTML = '<p class="hint">Reading ' + esc(file.name) + '…</p>';
    try {
      tables = await readTables(file); fileName = file.name;
      if (!broker) {
        const g = guessBroker(tables, file.name);
        if (g) { broker = g; $('#bkBroker').value = g; }
      }
      refresh();
    } catch (err) {
      tables = null;
      $('#bkPreview').innerHTML = '<p class="calc-err">' + esc(err.message || 'That file could not be read.') + '</p>';
    }
  });

  $('#brokerGo').onclick = () => {
    if (!plan || !broker) return;
    const acct = account();
    const n = { add: 0, update: 0, remove: 0, dupe: 0 };
    plan.forEach(p => { if (n[p.act] !== undefined) n[p.act]++; });
    applySync(plan, acct, fileName);
    save(true); closeModal('#brokerModal'); render(); renderOther(); refreshPrices();
    toast(acct + ' synced: ' + n.add + ' added, ' + n.update + ' updated, ' + (n.remove + n.dupe) + ' removed.');
  };
  $('#brokerGo').disabled = true;
  openModal('#brokerModal');
}

function notesHtml(notes) {
  if (!notes || !notes.length) return '';
  return '<details class="calc-table"><summary>' + notes.length + ' note' + (notes.length === 1 ? '' : 's') + ' about the file</summary><ul class="csv-skips">' +
    notes.slice(0, 60).map(n => '<li>' + esc(n) + '</li>').join('') + '</ul></details>';
}

function previewHtml(plan, account) {
  const q = v => groupNumber(v, 'western', 4);
  const lab = { add: 'Add', update: 'Update', remove: 'Remove — not in file', dupe: 'Remove duplicate', same: 'No change' };
  const cnt = k => plan.filter(p => p.act === k).length;
  const order = { update: 0, add: 1, remove: 2, dupe: 3, same: 4 };
  const rows = plan.slice().sort((a, b) => order[a.act] - order[b.act]).map(p => {
    const nm = p.r ? (p.r.symbol || p.r.name) : (p.h.symbol || p.h.name);
    const sub = p.r ? (p.r.symbol ? p.r.name : (p.r.isin || p.r.type)) : (p.h.account || 'no account');
    const before = p.h ? q(p.h.quantity) : '—';
    const after = p.act === 'remove' || p.act === 'dupe' ? '—' : q(p.r.quantity);
    const avg = p.r && p.r.avgCost ? money(p.r.avgCost, p.r.currency, 2) : (p.h ? money(p.h.avgCost, p.h.currency, 2) : '');
    return `<tr class="sync-${p.act}"><td><div class="sym">${esc(nm)}</div><div class="sym-name">${esc(sub || '')}${p.claim ? ' · now tagged to this account' : ''}</div></td>
      <td class="num">${esc(before)}</td><td class="num">${esc(after)}</td><td class="num">${esc(avg)}</td>
      <td><span class="sync-tag ${p.act}">${lab[p.act]}</span></td></tr>`;
  }).join('');
  return `<div class="sync-sum">
      <span><b>${cnt('add')}</b> new</span><span><b>${cnt('update')}</b> to update</span>
      <span><b>${cnt('remove') + cnt('dupe')}</b> to remove</span><span><b>${cnt('same')}</b> unchanged</span>
      <span class="sync-acct">into <b>${esc(account)}</b></span></div>
    <div class="scroll-x sync-table"><table class="ledger" style="min-width:520px">
      <thead><tr><th scope="col">Holding</th><th scope="col">Now</th><th scope="col">After</th><th scope="col">Avg cost</th><th scope="col">What happens</th></tr></thead>
      <tbody>${rows}</tbody></table></div>`;
}

/* ===================================== mutual fund NAVs and ISIN tickers

   Funds have no exchange ticker, so they are priced from AMFI's daily NAV
   file, matched on ISIN. Stocks that came in with only an ISIN get their NSE
   ticker looked up once. Both go through the same relays as the quotes, and
   both are cached so a dead relay never blanks a price. */

const AMFI_URL = 'https://www.amfiindia.com/spages/NAVAll.txt';
const LS_NAV = 'thodar.navs.v1';
const LS_ISINMAP = 'thodar.isinmap.v1';
let navCache = { time: 0, byIsin: {} };
let isinMap = {};
try { const v = JSON.parse(localStorage.getItem(LS_NAV) || 'null'); if (v && v.byIsin) navCache = v; } catch (e) { /* none yet */ }
try { isinMap = JSON.parse(localStorage.getItem(LS_ISINMAP) || '{}') || {}; } catch (e) { /* none yet */ }

function navFor(h) {
  if (!h || !h.isin) return null;
  if (h.symbol && prices[h.symbol]) return null;      /* a live quote wins */
  const n = navCache.byIsin[h.isin];
  return n && n.nav > 0 ? n : null;
}

async function viaRelayText(url) {
  const relays = state.settings.relays || DEFAULT_RELAYS;
  for (const r of relays) {
    try {
      const res = await fetch(r + encodeURIComponent(url), { cache: 'no-store' });
      if (res.ok) return await res.text();
    } catch (e) { /* next relay */ }
  }
  throw new Error('no relay answered');
}

let navBusy = false;
async function refreshNavs() {
  if (navBusy) return 0;
  navBusy = true;
  let changed = 0;
  try {
    /* 1. ISIN-only stocks: find their ticker */
    const needSym = state.holdings.filter(h => !h.symbol && h.isin && !/^INF/.test(h.isin) && h.manualPrice === null);
    for (const h of needSym) {
      const known = isinMap[h.isin];
      if (known && known.symbol) { h.symbol = known.symbol; changed++; continue; }
      if (known && Date.now() - known.time < 86400000) continue;
      try {
        const d = await viaRelay('https://query1.finance.yahoo.com/v1/finance/search?q=' + h.isin + '&quotesCount=6&newsCount=0');
        const qs = (d && d.quotes) || [];
        const pick = qs.find(q => /\.NS$/.test(q.symbol)) || qs.find(q => /\.BO$/.test(q.symbol)) || qs[0];
        isinMap[h.isin] = { symbol: pick ? pick.symbol : '', time: Date.now() };
        if (pick) { h.symbol = pick.symbol; changed++; }
      } catch (e) { isinMap[h.isin] = { symbol: '', time: Date.now() }; }
    }
    try { localStorage.setItem(LS_ISINMAP, JSON.stringify(isinMap)); } catch (e) { /* quota */ }

    /* 2. funds: AMFI NAV by ISIN, or by scheme name when the file had none */
    const funds = state.holdings.filter(h => h.manualPrice === null &&
      ((/^INF/.test(h.isin) && !(h.symbol && prices[h.symbol])) || (!h.isin && !h.symbol && /fund/i.test(h.type + ' ' + h.assetClass))));
    if (!funds.length) return changed;
    const fresh = Date.now() - navCache.time < 6 * 3600000;
    const missing = funds.some(h => h.isin ? !navCache.byIsin[h.isin] : true);
    if (fresh && !missing) return changed;
    const text = await viaRelayText(AMFI_URL);
    if (text.indexOf('Scheme Code') < 0) return changed;
    const wantIsin = new Set(funds.map(h => h.isin).filter(Boolean));
    const byName = funds.filter(h => !h.isin);
    const nameIdx = [];
    text.split(/\r?\n/).forEach(line => {
      const p = line.split(';');
      if (p.length < 6 || !/^\d+$/.test(p[0].trim())) return;
      const nav = Number(p[4]);
      if (!(nav > 0)) return;
      const rec = { nav, date: p[5].trim(), code: p[0].trim(), name: p[3].trim(), time: Date.now() };
      [p[1], p[2]].map(x => x.trim()).filter(x => /^INF/.test(x)).forEach(isin => {
        if (wantIsin.has(isin) || navCache.byIsin[isin]) navCache.byIsin[isin] = rec;
      });
      if (byName.length) nameIdx.push({ rec, isin: (p[1].trim() || p[2].trim()), toks: tokens(rec.name) });
    });
    /* name match: every word of the file's scheme name must appear in AMFI's,
       and it must point at one scheme only - otherwise leave it alone. */
    byName.forEach(h => {
      const want = tokens(h.name);
      if (want.length < 2) return;
      const hits = nameIdx.filter(x => want.every(t => x.toks.indexOf(t) > -1));
      const isins = Array.from(new Set(hits.map(x => x.isin).filter(i => /^INF/.test(i))));
      if (isins.length === 1) { h.isin = isins[0]; navCache.byIsin[h.isin] = hits.find(x => x.isin === h.isin).rec; changed++; }
    });
    navCache.time = Date.now();
    try { localStorage.setItem(LS_NAV, JSON.stringify(navCache)); } catch (e) { /* quota */ }
    changed++;
  } catch (e) { /* keep the cache */ }
  finally {
    navBusy = false;
    if (changed) save();
  }
  return changed;
}
function tokens(name) {
  const stop = new Set(['fund', 'plan', 'option', 'scheme', 'the', 'of', 'and', 'ltd', 'limited', 'mf', 'mutual']);
  return String(name || '').toLowerCase().replace(/idcw|dividend/g, 'idcw').split(/[^a-z0-9]+/)
    .filter(t => t && !stop.has(t));
}

/* ---------------------------------------------------------------- wiring */

document.addEventListener('DOMContentLoaded', () => {
  if (!document.getElementById('viewNav')) return;
  /* the tabs sit directly under the rail, whatever height the rail ends up */
  const rail = document.querySelector('.rail');
  const fitNav = () => { if (rail) document.documentElement.style.setProperty('--rail-h', rail.offsetHeight + 'px'); };
  fitNav(); window.addEventListener('resize', fitNav);
  $$('#viewNav [data-view]').forEach(a => a.addEventListener('click', e => {
    e.preventDefault();
    showView(a.getAttribute('data-view') === 'ledger' ? null : a.getAttribute('data-view'));
  }));
  window.addEventListener('popstate', () => {
    const k = extraViewFor(location.hash);
    if (k) showView(k, true);
    else { hideExtraViews(); if (location.hash !== '#dashboard') document.querySelector('main.shell').hidden = false; syncNav(); }
  });
  ['dashBtn', 'dashOpen', 'dashBack'].forEach(id => {
    const b = document.getElementById(id);
    if (b) b.addEventListener('click', () => setTimeout(syncNav, 0));
  });

  $('#mPrev').addEventListener('click', () => { moneyMonth = shiftMonth(moneyMonth, -1); renderMoney(compute()); wireChartHover(document); });
  $('#mNext').addEventListener('click', () => {
    if (moneyMonth < monthKey(todayISO())) { moneyMonth = shiftMonth(moneyMonth, 1); renderMoney(compute()); }
  });
  $('#txnExpenseBtn').addEventListener('click', () => openTxn(null, 'expense'));
  $('#txnIncomeBtn').addEventListener('click', () => openTxn(null, 'income'));
  $('#budgetBtn').addEventListener('click', openBudgets);
  $('#txnCsvBtn').addEventListener('click', () => openCsv('money'));
  $('#csvBtn').addEventListener('click', () => openCsv('assets'));
  $('#syncBtn').addEventListener('click', () => openBrokerSync());
  $('#navSyncBtn').addEventListener('click', () => openBrokerSync());
  $('#navAddBtn').addEventListener('click', () => openPicker('asset'));
  $('#profileBtn').addEventListener('click', openProfile);
  $('#goalAddBtn').addEventListener('click', () => openGoal());

  const k = extraViewFor(location.hash);
  if (k) showView(k, true); else syncNav();
});

window.__thodarX = { openPicker, openBrokerSync, readXlsx, readTables, parseHoldings, planSync, applySync, guessBroker, refreshNavs, navFor, sameSecurity, openTxn, openGoal, openProfile, openBudgets, openCsv, showView,
  xirr, sipFV, sipFor, emiOf, parseCsv, parseDate, parseAmount, readAssetCsv, readMoneyCsv, computeHealth, goalNumbers, CALCS };
