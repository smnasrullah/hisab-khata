'use strict';
const $ = (s, el = document) => el.querySelector(s);
const app = $('#app'), dlg = $('#dlg');
const store = {
  get(k, d) { try { return localStorage.getItem(k) || d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch {} }
};
let user = null, csrf = '', today = '', cats = [], renderSeq = 0;
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const loc = () => 'en-IN'; // lakh grouping: 1,00,000
const num = n => { const v = Number(n || 0); return v.toLocaleString(loc(), { minimumFractionDigits: Number.isInteger(v) ? 0 : 2, maximumFractionDigits: 2 }); };
const money = n => `${Number(n) < 0 ? '−' : ''}${esc(user.currency)}${num(Math.abs(n))}`;
const dt = (d, o = { day: 'numeric', month: 'short', year: 'numeric' }) => new Date(d.slice(0, 10) + 'T00:00:00').toLocaleDateString(loc(), o);
const monthName = ym => dt(ym + '-01', { month: 'long', year: 'numeric' });
const methods = () => ({ cash: 'Cash', bkash: 'bKash', nagad: 'Nagad', card: 'Card', bank: 'Bank', other: 'Other' });

async function api(action, body, params = {}, retried = false) {
  const temporary = msg => Object.assign(new Error(msg), { retry: true });
  let res;
  try {
    res = await fetch('api?' + new URLSearchParams({ a: action, ...params }), body === undefined ? {} : {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF': csrf }, body: JSON.stringify(body)
    });
  } catch { throw temporary('No internet connection. It will be saved when you are back online.'); }
  const data = await res.json().catch(() => null);
  if (data?.code === 'csrf' && !retried) {
    const m = await api('me');
    csrf = m.csrf;
    if (m.user) return api(action, body, params, true);
    user = null; day = null; dlg.close(); loginView();
    throw new Error('Please log in again.');
  }
  if (res.status === 401 && action !== 'login') { user = null; day = null; dlg.close(); loginView(); }
  if (!res.ok || data === null) {
    const msg = data?.error || 'Server did not respond correctly.';
    throw res.status >= 500 || data === null ? temporary(msg) : new Error(msg);
  }
  return data;
}
let toastTimer;
function toast(msg) { $('#toast').textContent = msg; clearTimeout(toastTimer); toastTimer = setTimeout(() => $('#toast').textContent = '', 3500); }
window.addEventListener('unhandledrejection', e => toast(e.reason?.message || 'Error'));

/* ---------- daily page: every complete row saves itself ---------- */
const DIGITS = '০১২৩৪৫৬৭৮৯';
const clean = v => String(v).replace(/[০-৯]/g, d => DIGITS.indexOf(d)).replace(/[, ]/g, '');
const validRow = r => r.title.trim() !== '' && /^\d{1,9}(\.\d{1,2})?$/.test(clean(r.amount)) && +clean(r.amount) > 0;
const newKey = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
const shiftDay = (d, n) => new Date(Date.parse(d) + n * 864e5).toISOString().slice(0, 10);
const dayLink = d => d === today ? '#day' : '#day/' + d;
let day = null; // controller of the open daily page
async function flushDay() { if (day) await day.flush(); }

function dayController(date) {
  const storeKey = `unsaved-${user.id}`;
  const readAll = () => { try { return JSON.parse(store.get(storeKey, '{}')); } catch { return {}; } };
  const c = { date, rows: [], timers: new Map(), onChange: () => {} };
  c.persist = () => {
    const all = readAll();
    const open = c.rows.filter(r => r.dirty && (r.title || r.amount)).map(({ id, key, title, amount, category_id, method, note, picked }) => ({ id, key, title, amount, category_id, method, note, picked }));
    if (open.length) all[date] = open; else delete all[date];
    store.set(storeKey, JSON.stringify(all));
  };
  c.row = data => ({ id: 0, key: newKey(), title: '', amount: '', category_id: (cats.find(x => /^other/i.test(x.name)) || cats[0])?.id, method: store.get('method', 'cash'), note: '', picked: false, dirty: false, error: '', retry: false, ver: 0, busy: null, ...data });
  c.stored = () => (readAll()[date] || []).map(d => c.row({ ...d, dirty: true }));
  c.save = r => {
    clearTimeout(c.timers.get(r.key));
    if (r.busy) return r.busy; // the running save picks up newer typing
    if (!r.dirty || !validRow(r)) return Promise.resolve();
    r.busy = (async () => {
      while (r.dirty && validRow(r)) {
        const sent = r.ver;
        try {
          const res = await api('entry_save', { id: r.id, key: r.key, spent_on: date, title: r.title, amount: clean(r.amount), category_id: r.category_id, method: r.method, note: r.note });
          r.id = res.id; r.error = ''; r.retry = false;
          if (r.ver === sent) r.dirty = false;
        } catch (e) { r.error = e.message; r.retry = !!e.retry; break; }
      }
    })().finally(() => { r.busy = null; c.persist(); c.onChange(); });
    c.onChange();
    return r.busy;
  };
  c.edit = (r, patch) => {
    Object.assign(r, patch); r.dirty = true; r.ver++; r.error = '';
    c.persist(); c.onChange();
    clearTimeout(c.timers.get(r.key));
    c.timers.set(r.key, setTimeout(() => c.save(r), 1500));
  };
  c.flush = () => Promise.all(c.rows.map(r => c.save(r)));
  c.retry = () => c.rows.filter(r => r.retry).forEach(r => c.save(r));
  return c;
}
window.addEventListener('online', () => day?.retry());
setInterval(() => day?.retry(), 15000);
// closing the tab: send what is complete but not yet saved
window.addEventListener('pagehide', () => {
  day?.rows.filter(r => r.dirty && !r.busy && validRow(r)).forEach(r => fetch('api?a=entry_save', { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json', 'X-CSRF': csrf },
    body: JSON.stringify({ id: r.id, key: r.key, spent_on: day.date, title: r.title, amount: clean(r.amount), category_id: r.category_id, method: r.method, note: r.note }) }));
});

/* ---------- shell ---------- */
const PAGES = () => [
  ['home', 'Dashboard', 'Home'],
  ['day', 'Daily entry', 'Today'],
  ['income', 'Income'],
  ['calendar', 'Calendar'],
  ['entries', 'All expenses', 'List'],
  ['month', 'Monthly report', 'Report'],
  ['year', 'Yearly report'],
  ['audit', 'Monthly audit'],
  ['categories', 'Categories & budget'],
  ['recurring', 'Regular costs'],
  ['activity', 'Change history'],
  ['settings', 'Settings']
];
const route = () => location.hash.slice(1).split('/')[0] || 'home';
const routeArg = () => location.hash.slice(1).split('/')[1] || '';
const themeLabel = () => document.documentElement.dataset.theme === 'dark' ? 'Light mode' : 'Dark mode';

const ICONS = {
  calendar: 'M4 5h16v16H4zM4 10h16M8 3v4M16 3v4M8 14h.01M12 14h.01M16 14h.01M8 18h.01M12 18h.01',
  home: 'M3 11l9-8 9 8v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z',
  entries: 'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01',
  month: 'M4 5h16v16H4zM4 10h16M8 3v4M16 3v4',
  year: 'M4 21V10M10 21V4M16 21v-8M22 21H2',
  audit: 'M9 4h6v3H9zM9 5H5v16h14V5h-4M8.5 14l2.5 2.5 4.5-5',
  categories: 'M3 3h8v8H3zM13 3h8v8h-8zM3 13h8v8H3zM13 13h8v8h-8z',
  recurring: 'M17 3l4 4-4 4M3 11V9a2 2 0 0 1 2-2h16M7 21l-4-4 4-4M21 13v2a2 2 0 0 1-2 2H3',
  activity: 'M12 7v5l3 2M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5',
  settings: 'M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0M14 4v4M8 10v4M16 16v4',
  theme: 'M20 14.5A8.5 8.5 0 1 1 9.5 4 7 7 0 0 0 20 14.5z',
  logout: 'M10 4H4v16h6M16 8l4 4-4 4M20 12H9',
  day: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 8v8M8 12h8',
  plus: 'M12 5v14M5 12h14', more: 'M5 12h.01M12 12h.01M19 12h.01',
  edit: 'M4 20h4L19 9l-4-4L4 16zM13 7l4 4',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13'
};
Object.assign(ICONS, {
  income: 'M12 3v11M7 10l5 5 5-5M4 16v4h16v-4',
  wallet: 'M19 7V4H5a2 2 0 0 0 0 4h15v12H5a2 2 0 0 1-2-2V6M16 14h.01'
});
const MAIN = ['home', 'day', 'income', 'calendar'];
const NAV = [['', MAIN], ['Reports', ['entries', 'month', 'year', 'audit']], ['Manage', ['categories', 'recurring', 'activity', 'settings']]];
let funds = null; // money position of the current month, from the server
function paintChip(value) {
  const chip = $('#balchip');
  if (!chip || value === null || value === undefined) return;
  chip.innerHTML = money(value);
  chip.parentElement.classList.toggle('neg', value < 0);
}
const icon = n => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="${ICONS[n]}"/></svg>`;

function shell() {
  const r = route(), P = PAGES(), cur = id => id === r ? 'aria-current="page"' : '';
  const link = ([id, label]) => `<a href="#${id}" ${cur(id)} title="${label}">${icon(id)}<span>${label}</span></a>`;
  const tab = (id, label) => `<a href="#${id}" ${cur(id)}>${icon(id)}<span>${label}</span></a>`;
  app.innerHTML = `
  <div class="shell">
    <nav class="side"><div class="brand"><i>৳</i><span>Hisab Khata</span></div>
      ${NAV.map(([name, ids]) => (name ? `<p class="group">${name}</p>` : '') + ids.map(id => link(P.find(p => p[0] === id))).join('')).join('')}<div class="spacer"></div>
      <button class="link" data-do="logout" title="Log out">${icon('logout')}<span>Log out</span></button>
    </nav>
    <div class="body">
      <header class="bar">
        <div class="brand"><i>৳</i><span>Hisab Khata</span></div>
        <span class="date">${dt(today, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</span>
        <div class="tools"><a class="balchip" href="#income" title="Money left"><small>Balance</small><b id="balchip">…</b></a><button class="btn ghost" data-do="theme" title="${themeLabel()}" aria-label="${themeLabel()}">${icon('theme')}</button>
          <button class="btn primary desk" data-do="add">${icon('plus')}Add expense</button>
          <a class="avatar" href="#settings" title="${esc(user.name)}">${esc([...user.name][0] || '?').toUpperCase()}</a></div>
      </header>
      <main class="page" id="page"></main>
    </div>
  </div>
  <nav class="tabbar">
    ${tab('home', 'Home')}${tab('income', 'Income')}
    <button class="add" data-do="add" aria-label="Add expense">${icon('plus')}</button>
    ${tab('calendar', 'Calendar')}<button data-do="more">${icon('more')}<span>More</span></button>
  </nav>`;
}

async function render() {
  if (!user) return loginView();
  const seq = ++renderSeq;
  await flushDay();
  if (seq !== renderSeq) return;
  day = null;
  // refreshing the same page keeps the old content and scroll position until new data arrives
  const same = app.dataset.route === location.hash && $('#page');
  if (!same) {
    shell(); app.dataset.route = location.hash;
    $('#page').innerHTML = '<p class="muted">Loading…</p>';
  }
  const view = document.createElement('div');
  view.seq = seq;
  try {
    [cats, funds] = await Promise.all([api('categories'), api('balance')]);
    if (seq !== renderSeq) return;
    paintChip(funds.balance);
    await (VIEWS[route()] || VIEWS.home)(view);
  } catch (e) { view.innerHTML = `<p class="alert">${esc(e.message)}</p>`; }
  if (seq !== renderSeq || !user) return;
  const y = scrollY;
  $('#page').replaceChildren(view);
  if (day) day.onChange(); else paintChip(funds?.balance);
  if (same) scrollTo(0, y);
}
const head = (title, tools = '') => `<div class="head"><h1>${title}</h1><div class="tools">${tools}</div></div>`;
const printHead = (title) => `<div class="print-only"><h2>Hisab Khata: ${title}</h2><p>${esc(user.name)} · Printed: ${dt(today)}</p></div>`;
const printBtn = () => `<button class="btn primary" data-do="print">Print / PDF</button>`;
const emptyRow = n => `<tr><td colspan="${n}" class="empty">No expenses yet. Use “Add expense” to start.</td></tr>`;
const catName = c => `<span class="dot" style="background:${esc(c.color)}"></span>${esc(c.category ?? c.name)}`;
const diffText = (now, prev) => !prev ? 'No earlier data' :
  `<span class="${now > prev ? 'bad' : 'good'}">${now > prev ? '▲' : '▼'} ${money(Math.abs(now - prev))} ${now > prev ? 'more' : 'less'}</span>`;

function budgetLine(c, spent) {
  const b = Number(c.monthly_budget);
  if (!b) return '';
  return `<div class="meter ${spent > b ? 'over' : ''}"><i style="width:${Math.min(100, spent / b * 100)}%"></i></div>
    <small class="${spent > b ? 'bad' : 'muted'}">${spent > b ? 'Over budget by ' + money(spent - b) : 'Left ' + money(b - spent)} (budget ${money(b)})</small>`;
}
function catList(list, withBudget = true) {
  const used = list.filter(c => Number(c.total) || (withBudget && Number(c.monthly_budget)));
  const sum = used.reduce((s, c) => s + Number(c.total), 0);
  return used.map(c => `<div class="catline"><p><span>${catName(c)}</span><b>${money(c.total)}</b></p>
    ${withBudget && Number(c.monthly_budget) ? budgetLine(c, Number(c.total)) : `<div class="meter"><i style="width:${sum ? c.total / sum * 100 : 0}%;background:${esc(c.color)}"></i></div>`}</div>`).join('')
    || `<p class="empty">Nothing spent yet.</p>`;
}
const compact = v => v >= 100000 ? +(v / 100000).toFixed(1) + 'L' : v >= 1000 ? +(v / 1000).toFixed(1) + 'k' : String(Math.round(v));
function niceMax(v) { if (v <= 0) return 1000; const p = 10 ** Math.floor(Math.log10(v)); return [1, 2, 4, 5, 10].map(s => s * p).find(s => s >= v); }
function barChart(values, labels, names, label) {
  const max = niceMax(Math.max(...values));
  return `<div class="chartbox"><div class="yaxis">${[1, .75, .5, .25, 0].map(f => `<span>${compact(max * f)}</span>`).join('')}</div>
    <div class="chart" role="img" aria-label="${label}">${values.map((v, i) => `<div title="${names[i]}: ${money(v)}"><i style="height:${v / max * 100}%"></i></div>`).join('')}</div>
    <div></div><div class="xaxis">${labels.map(l => `<span>${l}</span>`).join('')}</div></div>`;
}
function dayChart(ym, days) {
  const n = new Date(+ym.slice(0, 4), +ym.slice(5), 0).getDate();
  const map = Object.fromEntries(days.map(d => [+d.d.slice(8), Number(d.total)]));
  const all = Array.from({ length: n }, (_, i) => i + 1);
  return barChart(all.map(i => map[i] || 0), all.map(i => i === 1 || i % 5 === 0 ? i : ''), all.map(i => dt(`${ym}-${String(i).padStart(2, '0')}`)), 'Daily spending');
}
function donut(list, empty = 'Nothing spent yet this month.') {
  const used = list.filter(c => Number(c.total)), sum = used.reduce((s, c) => s + Number(c.total), 0);
  if (!sum) return `<p class="empty">${empty}</p>`;
  let at = 0;
  const stops = used.map(c => { const from = at; at += c.total / sum * 100; return `${esc(c.color)} ${from}% ${at}%`; });
  return `<div class="donutwrap"><div class="donut" style="background:conic-gradient(${stops.join(',')})"><div><small>Total</small><b>${money(sum)}</b></div></div>
    <ul class="legend">${used.map(c => `<li><span>${catName(c)}</span><b>${money(c.total)}</b><small>${Math.round(c.total / sum * 100)}%</small></li>`).join('')}</ul></div>`;
}
function entryTable(list, { actions = true, total = null } = {}) {
  window.rowsById = Object.assign(window.rowsById || {}, Object.fromEntries(list.map(e => [e.id, e])));
  return `<div class="scroll"><table class="ledger stack"><thead><tr><th>Date</th><th>Work</th><th>Category</th><th>Paid by</th><th class="num">Amount</th>${actions ? '<th class="noprint"></th>' : ''}</tr></thead>
  <tbody>${list.map(e => `<tr><td class="d">${dt(e.spent_on)}</td><td class="w">${esc(e.title)}${e.note ? `<br><small class="muted">${esc(e.note)}</small>` : ''}</td><td class="c">${catName(e)}</td><td class="c">${methods()[e.method] || ''}</td><td class="num a">${money(e.amount)}</td>
  ${actions ? `<td class="x num noprint"><button class="btn icon" data-do="edit" data-id="${e.id}" title="Edit" aria-label="Edit">${icon('edit')}</button> <button class="btn icon danger" data-do="del" data-id="${e.id}" title="Delete" aria-label="Delete">${icon('trash')}</button></td>` : ''}</tr>`).join('') || emptyRow(actions ? 6 : 5)}</tbody>
  ${total === null ? '' : `<tfoot><tr><td class="w">Total</td><td></td><td></td><td></td><td class="num a">${money(total)}</td>${actions ? '<td class="noprint"></td>' : ''}</tr></tfoot>`}</table></div>`;
}

function pairChart(months, label) {
  const max = niceMax(Math.max(...months.flatMap(m => [m.income, m.spent])));
  return `<div class="keys"><span class="in">Income</span><span class="out">Spent</span></div>
    <div class="chartbox"><div class="yaxis">${[1, .75, .5, .25, 0].map(f => `<span>${compact(max * f)}</span>`).join('')}</div>
    <div class="chart pairs" role="img" aria-label="${label}">${months.map(m => `<div title="${monthName(m.ym)}: income ${money(m.income)}, spent ${money(m.spent)}"><i class="in" style="height:${m.income / max * 100}%"></i><i class="out" style="height:${m.spent / max * 100}%"></i></div>`).join('')}</div>
    <div></div><div class="xaxis">${months.map(m => `<span>${dt(m.ym + '-01', { month: 'short' })}</span>`).join('')}</div></div>`;
}
function statement(m) {
  const cell = (name, value, cls = '') => `<div class="${cls}"><span>${name}</span><b>${value}</b></div>`;
  return `<section class="card statement">
    ${cell('Carried over', m.counted ? money(m.carried) : '—')}
    ${cell('+ Income', money(m.income), 'in')}
    ${cell('− Spent', money(m.spent), 'out')}
    ${m.counted ? cell('= Balance', money(m.balance), m.balance < 0 ? 'total neg' : 'total') : cell('= Saved this month', money(m.saved), m.saved < 0 ? 'total neg' : 'total')}
  </section>${m.counted ? '' : '<p class="muted note">This month is before your balance start month, so it has no carried balance. Change it under Income, Balance setup.</p>'}`;
}
function incomeTable(list, actions = false) {
  const sum = list.reduce((s, e) => s + Number(e.amount), 0);
  return `<div class="scroll"><table class="ledger stack"><thead><tr><th>Date</th><th>Source</th><th>Details</th><th>Received by</th><th class="num">Amount</th>${actions ? '<th class="noprint"></th>' : ''}</tr></thead>
  <tbody>${list.map(e => `<tr><td class="d">${dt(e.received_on)}</td><td class="w">${catName({ color: e.color, name: e.source })}</td><td class="c">${esc(e.title)}</td><td class="c">${methods()[e.method] || ''}</td><td class="num a good">${money(e.amount)}</td>
  ${actions ? `<td class="x num noprint"><button class="btn icon" data-ie="${e.id}" title="Edit" aria-label="Edit">${icon('edit')}</button> <button class="btn icon danger" data-ix="${e.id}" title="Delete" aria-label="Delete">${icon('trash')}</button></td>` : ''}</tr>`).join('') || `<tr><td colspan="${actions ? 6 : 5}" class="empty">No income recorded for this month.</td></tr>`}</tbody>
  <tfoot><tr><td class="w">Total</td><td></td><td></td><td></td><td class="num a">${money(sum)}</td>${actions ? '<td class="noprint"></td>' : ''}</tr></tfoot></table></div>`;
}
const methodOptions = selected => Object.entries(methods()).map(([k, v]) => `<option value="${k}" ${k === selected ? 'selected' : ''}>${v}</option>`).join('');

/* ---------- views ---------- */
let filters = null, ymSel = '', yearSel = 0;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const monthPicker = () => {
  const [y, m] = ymSel.split('-'), now = +today.slice(0, 4);
  const years = [...new Set([+y, ...Array.from({ length: 8 }, (_, i) => now + 1 - i)])].sort((a, b) => b - a);
  return `<select id="pm" aria-label="Month">${MONTHS.map((n, i) => `<option value="${String(i + 1).padStart(2, '0')}" ${i + 1 === +m ? 'selected' : ''}>${n}</option>`).join('')}</select>
    <select id="py" aria-label="Year">${years.map(v => `<option ${v === +y ? 'selected' : ''}>${v}</option>`).join('')}</select>`;
};
function bindMonth(el) { $('#pm', el).onchange = $('#py', el).onchange = () => { ymSel = `${$('#py', el).value}-${$('#pm', el).value}`; render(); }; }

const VIEWS = {
  async home(el) {
    const d = await api('dashboard'), m = d.money, budget = Number(user.monthly_budget), left = budget - d.month;
    funds = m;
    const dayNo = +today.slice(8), daysLeft = new Date(+today.slice(0, 4), +today.slice(5, 7), 0).getDate() - dayNo + 1;
    const available = m.carried + m.income, used = available > 0 ? Math.min(100, m.spent / available * 100) : m.spent > 0 ? 100 : 0;
    const advice = !m.income && !m.carried ? 'Add your income to see how much money is left.'
      : m.balance < 0 ? `You have spent ${money(-m.balance)} more than the money recorded.`
      : `You can spend about ${money(Math.floor(m.balance / daysLeft))} a day for the next ${daysLeft} ${daysLeft === 1 ? 'day' : 'days'}.`;
    const kpi = (ic, tone, label, value, foot, cls = '') => `<div class="card kpi ${cls}"><em class="tone ${tone}">${icon(ic)}</em><span>${label}</span><b>${value}</b><small>${foot}</small></div>`;
    const sources = d.sources.filter(s => +s.total).length;
    el.innerHTML = head('Dashboard') + `
    <section class="hero ${m.balance < 0 ? 'neg' : ''}">
      <div class="heromain"><span>Money left, ${monthName(today.slice(0, 7))}</span><b>${money(m.balance)}</b><p>${advice}</p>
        <div class="actions noprint"><a class="btn light" href="#income">${icon('income')}Add income</a><button class="btn glass" data-do="add">${icon('plus')}Add expense</button></div></div>
      <div class="flow">
        <div><span>Carried over</span><b>${money(m.carried)}</b></div>
        <div><span>+ Income this month</span><b>${money(m.income)}</b></div>
        <div><span>− Spent this month</span><b>${money(m.spent)}</b></div>
        <span class="meter"><i style="width:${used}%"></i></span><small>${Math.round(used)}% of available money spent</small>
      </div>
    </section>
    <div class="kpis">
      ${kpi('day', 'teal', 'Spent today', money(d.today), `<a href="#day">Open today</a>`)}
      ${kpi('income', 'green', 'Income this month', money(m.income), sources ? `From ${sources} ${sources === 1 ? 'source' : 'sources'}` : '<a href="#income">Add income</a>')}
      ${kpi('wallet', 'coral', 'Spent this month', money(d.month), diffText(d.month, d.prev_to_date) + (d.prev_to_date ? ' than last month' : ''))}
      ${budget ? kpi('month', 'amber', left < 0 ? 'Over budget' : 'Budget left', money(Math.abs(left)), `<span class="meter ${left < 0 ? 'over' : ''}"><i style="width:${Math.min(100, d.month / budget * 100)}%"></i></span>${Math.round(d.month / budget * 100)}% of ${money(budget)} used`, left < 0 ? 'alarm' : '')
        : kpi('month', 'amber', 'Daily average', money(d.month / dayNo), '<a href="#settings">Set a monthly budget</a>')}
    </div>
    <div class="two"><section class="card"><div class="cardhead"><h2>Last 6 months</h2><span class="muted">Spent this year: ${money(d.year)}</span></div>${pairChart(d.months, 'Income and spending')}</section>
      <section class="card"><h2>Income by source</h2>${donut(d.sources, 'No income recorded this month.')}</section></div>
    <div class="two"><section class="card"><h2>Daily spending, ${monthName(today.slice(0, 7))}</h2>${dayChart(today.slice(0, 7), d.days)}</section>
      <section class="card"><h2>Spending by category</h2>${donut(d.categories)}</section></div>
    <section class="card"><div class="cardhead"><h2>Recent expenses</h2><a href="#entries">View all</a></div>${entryTable(d.recent)}</section>`;
  },

  async income(el) {
    const d = await api('income', undefined, { ym: ymSel });
    const date = ymSel === today.slice(0, 7) ? today : ymSel + '-01';
    const sources = [...d.sources].sort((x, y) => x.id - y.id);
    const last = sources.some(s => s.id == store.get('source', '')) ? store.get('source', '') : sources[0]?.id;
    const starts = [...new Set([funds.start_ym, ...Array.from({ length: 36 }, (_, i) => new Date(Date.UTC(+today.slice(0, 4), +today.slice(5, 7) - 1 - i, 1)).toISOString().slice(0, 7))].filter(Boolean))].sort().reverse();
    el.innerHTML = head('Income', monthPicker() + printBtn()) + printHead('Income, ' + monthName(ymSel)) + statement(d.money) + `
    <div class="two even noprint">
      <form class="card form" id="inf" autocomplete="off" novalidate><h2>Add income</h2>
      ${d.closed ? '<p class="muted">This month is closed by audit. Reopen it on the <a href="#audit">Monthly audit</a> page to add income.</p>'
        : !sources.length ? '<p class="muted">Add an income source first.</p>' : `
        <fieldset class="picks"><legend>Where did the money come from?</legend>${sources.map(s => `<label class="pick"><input type="radio" name="source_id" value="${s.id}" ${s.id == last ? 'checked' : ''}><span>${catName(s)}</span></label>`).join('')}</fieldset>
        <label class="bigamount">Amount (${esc(user.currency)})<input name="amount" inputmode="decimal" placeholder="0"></label>
        <div class="grid"><label>Date received<input type="date" name="received_on" value="${date}"></label>
          <label>Received by<select name="method">${methodOptions('cash')}</select></label></div>
        <label>Details (optional)<input name="title" maxlength="190" placeholder="e.g. December salary, client name"></label>
        <p class="alert" hidden></p>
        <button class="btn primary big">${icon('plus')}Add income</button>`}
      </form>
      <section class="card"><h2>By source, ${monthName(ymSel)}</h2>${donut(d.sources, 'No income recorded for this month.')}</section>
    </div>
    <section class="card"><h2>Income in ${monthName(ymSel)}</h2>${incomeTable(d.entries, !d.closed)}</section>
    <div class="two even noprint">
      <section class="card"><div class="cardhead"><h2>Income sources</h2><button class="btn sm" data-new>+ New source</button></div>
        <ul class="srclist">${sources.map(s => `<li><span>${catName(s)}</span><button class="btn icon" data-se="${s.id}" title="Rename" aria-label="Rename ${esc(s.name)}">${icon('edit')}</button><button class="btn icon danger" data-sx="${s.id}" title="Delete" aria-label="Delete ${esc(s.name)}">${icon('trash')}</button></li>`).join('')}</ul></section>
      <form class="card form" id="bf" novalidate><h2>Balance setup</h2>
        <label>Money you already had before counting (opening balance)<input name="opening" inputmode="decimal" value="${+funds.opening}"></label>
        <label>Count income and expenses from<select name="start_ym"><option value="">All records</option>${starts.map(s => `<option value="${s}" ${s === funds.start_ym ? 'selected' : ''}>${monthName(s)}</option>`).join('')}</select></label>
        <p class="muted small">Balance = opening balance + income − expenses, from the chosen month up to this month.</p>
        <p class="alert" hidden></p>
        <button class="btn">Save balance setup</button></form>
    </div>`;
    bindMonth(el);

    const showError = (form, text) => { const a = $('.alert', form); if (a) { a.textContent = text; a.hidden = !text; } };
    const inf = $('#inf', el);
    let key = newKey(); // the same key if the user retries, so nothing is saved twice
    inf.onsubmit = async e => {
      e.preventDefault();
      const data = Object.fromEntries(new FormData(inf)), amount = clean(data.amount);
      if (!/^\d{1,9}(\.\d{1,2})?$/.test(amount) || !+amount) return showError(inf, 'Write a valid amount.');
      if (!data.received_on) return showError(inf, 'Choose the date.');
      const btn = $('.primary', inf); btn.disabled = true; showError(inf, '');
      try {
        await api('income_save', { ...data, amount, key });
        store.set('source', data.source_id);
        ymSel = data.received_on.slice(0, 7);
        toast(`Income of ${user.currency}${num(amount)} added`);
        render();
      } catch (x) { showError(inf, x.message); btn.disabled = false; }
    };
    const bf = $('#bf', el);
    bf.onsubmit = async e => {
      e.preventDefault();
      try { await api('balance_save', Object.fromEntries(new FormData(bf))); toast('Balance setup saved'); render(); }
      catch (x) { showError(bf, x.message); }
    };
    const sourceForm = (s = { id: 0, name: '', color: '#0f766e' }) => openForm(s.id ? 'Edit income source' : 'New income source', `
      <label>Name<input name="name" required maxlength="80" value="${esc(s.name)}"></label>
      <label>Colour<input type="color" name="color" value="${esc(s.color)}"></label>`, data => api('source_save', { ...data, id: s.id }));
    $('[data-new]', el).onclick = () => sourceForm();
    el.querySelectorAll('[data-se]').forEach(b => b.onclick = () => sourceForm(sources.find(s => s.id == b.dataset.se)));
    el.querySelectorAll('[data-sx]').forEach(b => b.onclick = async () => {
      if (!confirm('Delete this income source?')) return;
      try { await api('source_delete', { id: +b.dataset.sx }); render(); } catch (x) { toast(x.message); }
    });
    el.querySelectorAll('[data-ie]').forEach(b => b.onclick = () => {
      const r = d.entries.find(x => x.id == b.dataset.ie);
      openForm('Edit income', `
        <label>Source<select name="source_id">${sources.map(s => `<option value="${s.id}" ${s.id == r.source_id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></label>
        <div class="grid"><label>Amount<input name="amount" inputmode="decimal" value="${+r.amount}"></label>
          <label>Date received<input type="date" name="received_on" value="${r.received_on}" required></label></div>
        <label>Received by<select name="method">${methodOptions(r.method)}</select></label>
        <label>Details<input name="title" maxlength="190" value="${esc(r.title)}"></label>`, data => api('income_save', { ...data, id: +r.id }));
    });
    el.querySelectorAll('[data-ix]').forEach(b => b.onclick = async () => {
      if (!confirm('Delete this income?')) return;
      try { await api('income_delete', { id: +b.dataset.ix }); toast('Deleted'); render(); } catch (x) { toast(x.message); }
    });
  },

  async day(el) {
    const date = /^\d{4}-\d\d-\d\d$/.test(routeArg()) && !isNaN(Date.parse(routeArg())) ? routeArg() : today;
    const c = dayController(date);
    // send anything left unsaved from last time before reading the list
    c.rows = c.stored();
    await c.flush();
    const [d, titles, report] = await Promise.all([api('day', undefined, { date }), api('titles'), api('month_report', undefined, { ym: date.slice(0, 7) })]);
    const leftover = c.rows.filter(r => r.dirty);
    const saved = d.rows.map(e => c.row({ ...e, id: +e.id, amount: String(+e.amount), picked: true }));
    for (const r of leftover) {
      const i = saved.findIndex(s => s.id && s.id === +r.id);
      if (i >= 0) saved[i] = r; else { r.id = 0; saved.push(r); }
    }
    const closed = d.closed, otherDays = report.days.filter(x => x.d !== date).reduce((s, x) => s + Number(x.total), 0);
    c.rows = saved;
    if (!closed) c.rows.push(c.row());
    if (el.seq !== renderSeq) return; // a newer page was opened meanwhile
    day = c;
    const cash = d.money, savedSum = d.rows.reduce((s, e) => s + Number(e.amount), 0);
    const inBalance = (!cash.start_ym || date.slice(0, 7) >= cash.start_ym) && date.slice(0, 7) <= today.slice(0, 7);
    const frequent = [...titles].sort((x, y) => y.uses - x.uses).slice(0, 8);
    const known = name => titles.find(t => t.title.toLowerCase() === name.trim().toLowerCase());
    const title = date === today ? 'Today' : date === shiftDay(today, -1) ? 'Yesterday' : dt(date, { weekday: 'long' });

    el.innerHTML = head('Daily entry', `<a class="btn" href="#calendar/${date.slice(0, 7)}">${icon('month')}Calendar</a>`) + `
    <datalist id="titles">${titles.map(t => `<option value="${esc(t.title)}">`).join('')}</datalist>
    <p class="alert" id="newday" hidden>A new day has started. <a href="#day" data-do="newday">Open today's page</a></p>
    <section class="card daybar">
      <div class="daynav">
        <a class="btn icon" href="${dayLink(shiftDay(date, -1))}" aria-label="Previous day">‹</a>
        <div><h2>${title}</h2><span class="muted">${dt(date, { day: 'numeric', month: 'long', year: 'numeric' })}</span></div>
        <a class="btn icon" href="${dayLink(shiftDay(date, 1))}" aria-label="Next day">›</a>
      </div>
      <div class="daytotal"><span>Spent this day</span><b id="daytotal"></b><small id="monthtotal"></small></div>
      <div class="daytotal leftbox"><span>Money left</span><b id="moneyleft"></b><small>${inBalance ? 'Updates as you type' : 'This date is not in the balance'}</small></div>
      <div class="daypick"><input type="date" id="qdate" value="${date}" aria-label="Go to date">${date === today ? '' : '<a class="btn" href="#day">Today</a>'}</div>
    </section>
    ${closed ? '<p class="card">This month is closed by audit, so this day is read only. Reopen it on the <a href="#audit">Monthly audit</a> page to make changes.</p>' : `
    ${frequent.length ? `<div class="chips">${frequent.map((t, i) => `<button type="button" class="chip" data-f="${i}">+ ${esc(t.title)} <b>${money(t.amount)}</b></button>`).join('')}</div>` : ''}`}
    <section class="card">
      <div class="cardhead"><h2>Expenses</h2><span id="status" role="status"></span></div>
      <div class="qhead"><span>Work name</span><span>Amount</span><span>Category</span><span></span></div>
      <div id="rows"></div>
      ${closed ? '' : `<div class="tools qtools"><button type="button" class="btn" id="addrow">${icon('plus')}Add row</button><button type="button" class="btn" id="pastebtn" aria-expanded="false">${icon('entries')}Paste a list</button>
        <label class="inline">New rows paid by<select id="qmethod">${Object.entries(methods()).map(([k, v]) => `<option value="${k}" ${k === store.get('method', 'cash') ? 'selected' : ''}>${v}</option>`).join('')}</select></label></div>
      <div id="paste" hidden>
        <label>One expense per line, with the amount at the end<textarea id="ptext" rows="6" placeholder="Rickshaw fare 80&#10;Vegetables 250&#10;Mobile recharge 100"></textarea></label>
        <button type="button" class="btn primary" id="pasteadd">Add and save</button>
      </div>`}
    </section>`;

    const box = $('#rows', el);
    const rowOf = node => c.rows.find(r => r.key === node.closest('.qrow').dataset.k);
    const lineOf = r => box.querySelector(`[data-k="${r.key}"]`);
    const rowHtml = r => `<div class="qrow" data-k="${r.key}">
      <input class="t" list="titles" maxlength="190" placeholder="${closed ? '' : 'e.g. Rickshaw fare'}" aria-label="Work name" value="${esc(r.title)}" enterkeyhint="next" ${closed ? 'disabled' : ''}>
      <input class="m" inputmode="decimal" placeholder="0" aria-label="Amount" value="${esc(r.amount)}" enterkeyhint="next" ${closed ? 'disabled' : ''}>
      <select class="c" aria-label="Category" ${closed ? 'disabled' : ''}>${cats.map(x => `<option value="${x.id}" ${x.id == r.category_id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select>
      <span class="acts"><i class="state"></i>${closed ? '' : `<button type="button" class="btn icon" data-more title="Note and payment method" aria-label="Note and payment method" tabindex="-1">${icon('edit')}</button><button type="button" class="btn icon danger" data-rm title="Delete" aria-label="Delete" tabindex="-1">${icon('trash')}</button>`}</span>
      <small class="rowmsg" hidden></small></div>`;
    const append = r => box.insertAdjacentHTML('beforeend', rowHtml(r));
    c.onChange = () => {
      let sum = 0, saving = 0, waiting = 0, failed = 0, count = 0;
      for (const r of c.rows) {
        const used = r.title || r.amount, ok = validRow(r), line = lineOf(r);
        if (ok) { sum += +clean(r.amount); count++; }
        const state = r.busy ? 'saving' : r.error ? 'failed' : r.dirty && used ? 'waiting' : r.id ? 'saved' : '';
        if (state === 'saving') saving++; if (state === 'failed') failed++; if (state === 'waiting') waiting++;
        if (!line) continue;
        line.dataset.state = state;
        $('.state', line).textContent = { saving: '…', failed: '!', waiting: '•', saved: '✓' }[state] || '';
        $('.state', line).title = { saving: 'Saving', failed: 'Not saved', waiting: 'Not saved yet', saved: 'Saved' }[state] || '';
        const msg = $('.rowmsg', line);
        msg.textContent = r.error || (state === 'waiting' && !ok && !line.contains(document.activeElement) ? 'Not saved: write both the work name and a valid amount.' : '');
        msg.hidden = !msg.textContent;
      }
      $('#daytotal', el).innerHTML = money(sum);
      const now = Math.round((cash.balance - (inBalance ? sum - savedSum : 0)) * 100) / 100;
      $('#moneyleft', el).innerHTML = money(now);
      $('#moneyleft', el).classList.toggle('bad', now < 0);
      paintChip(now);
      $('#monthtotal', el).textContent = `${count} ${count === 1 ? 'entry' : 'entries'} · ${dt(date, { month: 'long' })} total ${user.currency}${num(otherDays + sum)}`;
      const s = $('#status', el);
      s.className = failed ? 'bad' : saving || waiting ? 'muted' : 'good';
      s.textContent = failed ? `${failed} not saved` : saving ? 'Saving…' : waiting ? 'Not saved yet' : count ? '✓ All saved' : closed ? '' : 'Saves automatically';
    };
    const ensureBlank = () => {
      if (closed) return;
      const last = c.rows.at(-1);
      if (!last || last.title || last.amount) { const r = c.row(); c.rows.push(r); append(r); c.onChange(); }
    };
    const put = data => { // use the empty last row if there is one
      let r = c.rows.at(-1);
      if (!r || r.title || r.amount) { r = c.row(); c.rows.push(r); append(r); }
      c.edit(r, data);
      const line = lineOf(r);
      $('.t', line).value = r.title; $('.m', line).value = r.amount; $('.c', line).value = r.category_id;
      ensureBlank();
      return c.save(r);
    };

    box.innerHTML = c.rows.map(rowHtml).join('');
    box.oninput = e => {
      const r = rowOf(e.target), line = e.target.closest('.qrow');
      if (e.target.matches('.t')) {
        const t = known(e.target.value), patch = { title: e.target.value };
        if (t && !r.picked) { patch.category_id = t.category_id; $('.c', line).value = t.category_id; }
        c.edit(r, patch);
      } else if (e.target.matches('.m')) c.edit(r, { amount: e.target.value });
      else { c.edit(r, { category_id: +e.target.value, picked: true }); c.save(r); }
      ensureBlank();
    };
    // save as soon as the cursor leaves a row
    box.addEventListener('focusout', e => {
      const line = e.target.closest('.qrow');
      if (line && !line.contains(e.relatedTarget)) { const r = rowOf(line); c.save(r); setTimeout(c.onChange); }
    });
    box.onkeydown = e => {
      if (e.key !== 'Enter' || e.target.matches('button')) return;
      e.preventDefault();
      const line = e.target.closest('.qrow');
      if (e.target.matches('.t')) return $('.m', line).focus();
      c.save(rowOf(line)); ensureBlank();
      (line.nextElementSibling?.querySelector('.t') || $('.t', line)).focus();
    };
    box.onclick = async e => {
      const b = e.target.closest('[data-rm],[data-more]');
      if (!b) return;
      const r = rowOf(b);
      if (b.matches('[data-more]')) {
        await c.save(r);
        if (!r.id) return toast('Write the work name and amount first.');
        if (r.dirty) return toast(r.error || 'This row is not saved yet.');
        return entryForm({ ...r, spent_on: date });
      }
      if (r.busy) await r.busy;
      if (r.id) {
        if (!confirm(`Delete "${r.title}"?`)) return;
        try { await api('entry_delete', { id: r.id }); } catch (x) { return toast(x.message); }
        toast('Deleted');
      }
      clearTimeout(c.timers.get(r.key));
      lineOf(r).remove(); c.rows.splice(c.rows.indexOf(r), 1); c.persist(); c.onChange(); ensureBlank();
    };
    $('#qdate', el).onchange = e => { if (e.target.value) location.hash = dayLink(e.target.value); };
    if (!closed) {
      $('#addrow', el).onclick = () => { ensureBlank(); $('.t', box.lastElementChild).focus(); };
      $('#qmethod', el).onchange = e => { store.set('method', e.target.value); c.rows.filter(r => !r.id && !r.title && !r.amount).forEach(r => r.method = e.target.value); };
      el.querySelectorAll('[data-f]').forEach(b => b.onclick = () => {
        const t = frequent[b.dataset.f];
        put({ title: t.title, amount: String(+t.amount), category_id: t.category_id, picked: true });
      });
      $('#pastebtn', el).onclick = e => { const p = $('#paste', el); p.hidden = !p.hidden; e.currentTarget.setAttribute('aria-expanded', !p.hidden); if (!p.hidden) $('#ptext', el).focus(); };
      $('#pasteadd', el).onclick = async () => {
        const skipped = [], items = [];
        for (const line of $('#ptext', el).value.split('\n').map(s => s.trim()).filter(Boolean)) {
          const m = line.match(/^(.*?\S)[\s:=\-]+(?:৳|tk\.?)?\s*(\d[\d,]*(?:\.\d{1,2})?)\s*(?:৳|tk|taka|\/-)?$/i);
          if (!m) { skipped.push(line); continue; }
          const name = m[1].replace(/[\s:=\-]+$/, ''), t = known(name);
          items.push({ title: name, amount: m[2].replace(/,/g, ''), ...(t ? { category_id: t.category_id } : {}) });
        }
        $('#ptext', el).value = skipped.join('\n');
        for (const it of items) await put(it);
        toast(skipped.length ? `${skipped.length} line(s) have no amount at the end. Fix them and add again.` : `${items.length} line(s) added`);
      };
    }
    c.onChange();
    if (!closed && matchMedia('(min-width: 761px)').matches) setTimeout(() => box.lastElementChild?.querySelector('.t').focus({ preventScroll: true }));
  },

  async calendar(el) {
    const ym = /^\d{4}-(0[1-9]|1[0-2])$/.test(routeArg()) ? routeArg() : today.slice(0, 7);
    const d = await api('month_report', undefined, { ym });
    const [y, m] = ym.split('-').map(Number);
    const shift = n => new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
    const map = Object.fromEntries(d.days.map(x => [x.d, x]));
    const got = {};
    d.incomes.forEach(x => { got[x.received_on] = (got[x.received_on] || 0) + Number(x.amount); });
    const max = Math.max(1, ...d.days.map(x => +x.total));
    const n = new Date(y, m, 0).getDate();
    const lead = (new Date(y, m - 1, 1).getDay() + 1) % 7; // weeks start on Saturday
    let cells = '<span></span>'.repeat(lead);
    for (let i = 1; i <= n; i++) {
      const date = `${ym}-${String(i).padStart(2, '0')}`, x = map[date], total = x ? +x.total : 0;
      cells += `<a href="${dayLink(date)}" class="${date === today ? 'now' : ''} ${x ? 'has' : ''}" style="--heat:${x ? Math.round(8 + total / max * 22) : 0}%" aria-label="${dt(date)}: spent ${user.currency}${num(total)}${got[date] ? ', income ' + user.currency + num(got[date]) : ''}">
        <em>${i}</em>${got[date] ? `<span class="inc">+${compact(got[date])}</span>` : ''}${x ? `<b class="full">${money(total)}</b><b class="short">${total >= 100000 ? compact(total) : num(Math.round(total))}</b><small>${x.cnt} ${+x.cnt === 1 ? 'entry' : 'entries'}</small>` : ''}</a>`;
    }
    el.innerHTML = head('Calendar', `<a class="btn" href="#day">${icon('plus')}Add today's expense</a>`) + `
    <section class="card">
      <div class="calhead">
        <div class="daynav"><a class="btn icon" href="#calendar/${shift(-1)}" aria-label="Previous month">‹</a><h2>${monthName(ym)}</h2><a class="btn icon" href="#calendar/${shift(1)}" aria-label="Next month">›</a>
          ${ym === today.slice(0, 7) ? '' : '<a class="btn sm" href="#calendar">This month</a>'}</div>
        <div class="monthsum"><span>Income <b class="good">${money(d.money.income)}</b></span><span>Spent <b>${money(d.total)}</b></span><span>${d.money.counted ? 'Balance' : 'Saved'} <b class="${(d.money.balance ?? d.money.saved) < 0 ? 'bad' : ''}">${money(d.money.balance ?? d.money.saved)}</b></span></div>
      </div>
      <div class="cal">${['Sat', 'Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri'].map(w => `<strong>${w}</strong>`).join('')}${cells}</div>
      <p class="muted calnote">Tap a date to open that day's page. A darker date means more spending. Green + shows income.</p>
    </section>`;
  },

  async entries(el) {
    filters ||= { from: '', to: '', category: '', q: '', page: 1 };
    el.innerHTML = head('All expenses', `<a class="btn" href="api?a=export_csv">Download CSV</a>${printBtn()}`) + printHead('Expense list') + `
    <form class="card grid noprint" id="f">
      <label>Search<input name="q" value="${esc(filters.q)}" placeholder="Work name"></label>
      <label>Category<select name="category"><option value="">All</option>${cats.map(c => `<option value="${c.id}" ${c.id == filters.category ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
      <label>From<input type="date" name="from" value="${filters.from}"></label>
      <label>To<input type="date" name="to" value="${filters.to}"></label>
      <button class="btn primary">Show</button></form>
    <section class="card" id="list"></section>`;
    const load = async () => {
      const d = await api('entries', undefined, filters);
      if (filters.page > d.pages) { filters.page = d.pages; return load(); }
      $('#list', el).innerHTML = `<p class="muted">${num(d.count)} entries, total <b>${money(d.total)}</b></p>` + entryTable(d.rows)
        + (d.pages > 1 ? `<div class="pager noprint"><button class="btn sm" data-p="-1" ${d.page <= 1 ? 'disabled' : ''}>Previous</button><span>${num(d.page)} / ${num(d.pages)}</span><button class="btn sm" data-p="1" ${d.page >= d.pages ? 'disabled' : ''}>Next</button></div>` : '');
      $('#list', el).querySelectorAll('[data-p]').forEach(b => b.onclick = () => { filters.page += +b.dataset.p; load(); });
    };
    $('#f', el).onsubmit = e => { e.preventDefault(); Object.assign(filters, Object.fromEntries(new FormData(e.target)), { page: 1 }); load(); };
    await load();
  },

  async month(el) {
    const d = await api('month_report', undefined, { ym: ymSel });
    const days = d.days.length;
    el.innerHTML = head('Monthly report', monthPicker() + printBtn()) + printHead(monthName(ymSel)) + statement(d.money) + `
    <section class="card summary">
      <div><span>${monthName(ymSel)} spending</span><b>${money(d.total)}</b><small>vs previous month: ${diffText(d.total, d.prev)}</small></div>
      <div><span>Average per spending day</span><b>${money(days ? d.total / days : 0)}</b><small>${num(days)} ${days === 1 ? 'day' : 'days'}</small></div>
      <div><span>Entries</span><b>${num(d.entries.length)}</b></div></section>
    <div class="two"><section class="card"><h2>By date</h2><div class="scroll"><table class="ledger"><thead><tr><th>Date</th><th class="num">Entries</th><th class="num">Amount</th></tr></thead>
      <tbody>${d.days.map(x => `<tr><td><a href="${dayLink(x.d)}">${dt(x.d, { day: 'numeric', month: 'short', weekday: 'short' })}</a></td><td class="num">${num(x.cnt)}</td><td class="num">${money(x.total)}</td></tr>`).join('') || emptyRow(3)}</tbody>
      <tfoot><tr><td>Total</td><td class="num">${num(d.entries.length)}</td><td class="num">${money(d.total)}</td></tr></tfoot></table></div></section>
      <section class="card"><h2>By category</h2>${catList(d.categories)}</section></div>
    <section class="card"><h2>Income</h2>${incomeTable(d.incomes)}</section>
    <section class="card"><h2>All expenses</h2>${entryTable(d.entries, { actions: false, total: d.total })}</section>`;
    bindMonth(el);
  },

  async year(el) {
    const d = await api('year_report', undefined, { year: yearSel });
    const cell = {}, months = Array(12).fill(0);
    d.cells.forEach(c => { cell[c.category_id + '-' + c.m] = Number(c.total); months[c.m - 1] += Number(c.total); });
    const total = months.reduce((a, b) => a + b, 0), max = Math.max(1, ...months);
    const used = d.categories.filter(c => Number(c.total));
    const mn = i => dt(`${yearSel}-${String(i + 1).padStart(2, '0')}-01`, { month: 'short' });
    const yl = num(yearSel).replace(/,/g, '');
    const years = Array.from({ length: 8 }, (_, i) => +today.slice(0, 4) - i);
    const earned = d.months.reduce((s, x) => s + x.income, 0);
    // skip months with no records and no money carried in them
    const rows = d.months.filter(x => x.income || x.spent || (x.counted && x.balance && x.ym <= today.slice(0, 7)));
    el.innerHTML = head('Yearly report', `<select id="yr" aria-label="Year">${years.map(y => `<option value="${y}" ${y == yearSel ? 'selected' : ''}>${y}</option>`).join('')}</select>${printBtn()}`) + printHead(yl) + `
    <style>@media print{@page{size:A4 landscape;margin:10mm}}</style>
    <section class="card statement three"><div class="in"><span>Total income</span><b>${money(earned)}</b></div><div class="out"><span>Total spent</span><b>${money(total)}</b></div><div class="total ${earned < total ? 'neg' : ''}"><span>Saved this year</span><b>${money(earned - total)}</b></div></section>
    <section class="card summary"><div><span>${yl} spending</span><b>${money(total)}</b><small>vs previous year: ${diffText(total, d.prev)}</small></div>
      <div><span>Average per spending month</span><b>${money(total / (months.filter(Boolean).length || 1))}</b></div>
      <div><span>Costliest month</span><b>${total ? mn(months.indexOf(Math.max(...months))) : '—'}</b></div></section>
    <section class="card"><h2>Income and spending</h2>${pairChart(d.months, 'Income and spending by month')}</section>
    <section class="card"><h2>Balance by month</h2><div class="scroll"><table class="ledger"><thead><tr><th>Month</th><th class="num">Income</th><th class="num">Spent</th><th class="num">Saved</th><th class="num">Balance</th></tr></thead>
      <tbody>${rows.map(x => `<tr><td>${dt(x.ym + '-01', { month: 'short' })}</td><td class="num">${num(x.income)}</td><td class="num">${num(x.spent)}</td><td class="num ${x.saved < 0 ? 'bad' : ''}">${money(x.saved)}</td><td class="num">${x.counted ? money(x.balance) : '—'}</td></tr>`).join('') || `<tr><td colspan="5" class="empty">No records for this year.</td></tr>`}</tbody></table></div></section>
    <section class="card"><h2>Spending month by month</h2>${barChart(months, months.map((_, i) => mn(i)), months.map((_, i) => mn(i) + ' ' + yl), 'Monthly spending')}</section>
    <section class="card"><h2>Category by month (${esc(user.currency)})</h2><div class="scroll"><table class="ledger"><thead><tr><th>Category</th>${months.map((_, i) => `<th class="num">${mn(i)}</th>`).join('')}<th class="num">Total</th></tr></thead>
    <tbody>${used.map(c => `<tr><td>${esc(c.name)}</td>${months.map((_, i) => `<td class="num">${cell[c.id + '-' + (i + 1)] ? num(cell[c.id + '-' + (i + 1)]) : '–'}</td>`).join('')}<td class="num"><b>${num(c.total)}</b></td></tr>`).join('') || emptyRow(14)}</tbody>
    <tfoot><tr><td>Total</td>${months.map(v => `<td class="num">${num(v)}</td>`).join('')}<td class="num">${num(total)}</td></tr></tfoot></table></div></section>`;
    $('#yr', el).onchange = e => { yearSel = +e.target.value; render(); };
  },

  async audit(el) {
    const d = await api('audit', undefined, { ym: ymSel });
    const closed = !!d.closed_at, done = d.entries.filter(e => +e.verified).length, all = d.entries.length;
    const over = d.categories.filter(c => +c.monthly_budget && +c.total > +c.monthly_budget);
    const dup = new Set(d.duplicates), big = new Set(d.large);
    const check = (ok, text) => `<p>${ok ? '<b class="good">✓</b>' : '<b class="bad">!</b>'} ${text}</p>`;
    el.innerHTML = head('Monthly audit', monthPicker() + printBtn()) + printHead('Audit report, ' + monthName(ymSel)) + statement(d.money) + `
    ${closed ? `<p class="card good"><b>This month is audited and closed</b> (${dt(d.closed_at)}). Its income and expenses are locked.</p>` : ''}
    <div class="two"><section class="card"><h2>Checklist</h2>
      ${check(all > 0 && done === all, `Verified: ${num(done)} / ${num(all)}`)}
      <div class="meter"><i style="width:${all ? done / all * 100 : 0}%"></i></div>
      ${check(!dup.size, dup.size ? `${num(dup.size)} possible duplicate entries, highlighted` : 'No duplicate entries found')}
      ${check(!big.size, big.size ? `${num(big.size)} unusually large expense(s), highlighted` : 'No unusually large expense')}
      ${check(d.money.income > 0 && d.money.spent <= d.money.income, !d.money.income ? 'No income recorded for this month' : d.money.spent <= d.money.income ? 'Spending is within this month\'s income' : 'Spent ' + money(d.money.spent - d.money.income) + ' more than this month\'s income')}
      ${check(!over.length, over.length ? 'Over budget: ' + over.map(c => `${esc(c.name)} (+${money(c.total - c.monthly_budget)})`).join(', ') : 'No category is over budget')}
      ${+user.monthly_budget ? check(d.total <= +user.monthly_budget, `Monthly budget ${money(user.monthly_budget)}, spent ${money(d.total)}`) : ''}</section>
    <section class="card"><h2>Summary</h2><p>Total: <b>${money(d.total)}</b></p><p>Previous month: ${money(d.prev)}</p><p>${diffText(d.total, d.prev)}</p>
      <label>Audit note<textarea id="note" rows="4" maxlength="2000" ${closed ? 'readonly' : ''}>${esc(d.note)}</textarea></label>
      <div class="tools" style="margin-top:10px">${closed ? `<button class="btn" id="reopen">Reopen month</button>`
        : `<button class="btn" id="save">Save note</button><button class="btn" id="all" ${all ? '' : 'disabled'}>Tick all</button><button class="btn primary" id="close" ${all && done === all ? '' : 'disabled'}>Close month</button>`}</div></section></div>
    <section class="card"><h2>Check each entry</h2><div class="scroll"><table class="ledger"><thead><tr><th>✓</th><th>Date and work</th><th>Category</th><th class="num">Amount</th></tr></thead><tbody>
    ${d.entries.map(e => `<tr class="${dup.has(+e.id) || big.has(+e.id) ? 'flag' : ''}"><td><input type="checkbox" data-v="${e.id}" ${+e.verified ? 'checked' : ''} ${closed ? 'disabled' : ''} aria-label="Verify ${esc(e.title)}"></td><td><small class="muted">${dt(e.spent_on)}</small><br>${esc(e.title)}${dup.has(+e.id) ? `<span class="tag">Duplicate?</span>` : ''}${big.has(+e.id) ? `<span class="tag">Large</span>` : ''}</td><td>${catName(e)}</td><td class="num">${money(e.amount)}</td></tr>`).join('') || emptyRow(4)}
    </tbody><tfoot><tr><td></td><td>Total</td><td></td><td class="num">${money(d.total)}</td></tr></tfoot></table></div></section>
    <div class="print-only sign" style="display:none"><span>Prepared by</span><span>Checked by</span></div>`;
    bindMonth(el);
    const note = () => $('#note', el).value;
    const save = async state => { await api('audit_save', { ym: ymSel, note: note(), state }); toast('Saved'); render(); };
    const verify = async body => {
      // keep a typed but unsaved note across the refresh
      if (note() !== d.note) await api('audit_save', { ym: ymSel, note: note() });
      await api('audit_verify', { ym: ymSel, ...body }); const y = scrollY; await render(); scrollTo(0, y);
    };
    if (closed) $('#reopen', el).onclick = () => confirm('Reopen this month?') && save('reopen');
    else {
      $('#save', el).onclick = () => save('');
      $('#close', el).onclick = () => confirm('Closing locks the entries. Close the month?') && save('close');
      $('#all', el).onclick = () => verify({ all: true, verified: true });
      el.querySelectorAll('[data-v]').forEach(c => c.onchange = () => verify({ id: +c.dataset.v, verified: c.checked }));
    }
  },

  async categories(el) {
    el.innerHTML = head('Categories & budget', `<button class="btn primary" data-new>+ New category</button>`) + `
    <section class="card"><table class="ledger"><thead><tr><th>Name</th><th class="num">Monthly budget</th><th></th></tr></thead><tbody>
    ${cats.map(c => `<tr><td style="white-space:normal">${catName(c)}</td><td class="num">${+c.monthly_budget ? money(c.monthly_budget) : '—'}</td><td class="num"><button class="btn icon" data-e="${c.id}" title="Edit" aria-label="Edit">${icon('edit')}</button> <button class="btn icon danger" data-x="${c.id}" title="Delete" aria-label="Delete">${icon('trash')}</button></td></tr>`).join('')}</tbody></table></section>`;
    const form = (c = { id: 0, name: '', color: '#2b6cb0', monthly_budget: 0 }) => openForm(c.id ? 'Edit category' : 'New category', `
      <label>Name<input name="name" required maxlength="80" value="${esc(c.name)}"></label>
      <label>Monthly budget (0 = none)<input name="monthly_budget" inputmode="decimal" value="${+c.monthly_budget}"></label>
      <label>Colour<input type="color" name="color" value="${esc(c.color)}"></label>`, data => api('category_save', { ...data, id: c.id }));
    $('[data-new]', el).onclick = () => form();
    el.querySelectorAll('[data-e]').forEach(b => b.onclick = () => form(cats.find(c => c.id == b.dataset.e)));
    el.querySelectorAll('[data-x]').forEach(b => b.onclick = async () => { if (confirm('Delete this category?')) { await api('category_delete', { id: +b.dataset.x }); render(); } });
  },

  async recurring(el) {
    const list = await api('recurring');
    el.innerHTML = head('Regular costs', `<button class="btn" data-new>+ New</button><button class="btn primary" data-apply ${list.length ? '' : 'disabled'}>Add to this month</button>`) + `
    <p class="muted" style="margin-bottom:12px">Keep monthly costs such as rent and internet here. Items already added this month are skipped.</p>
    <section class="card"><table class="ledger"><thead><tr><th>Day</th><th>Work</th><th class="num">Amount</th><th></th></tr></thead><tbody>
    ${list.map(r => `<tr><td>${num(r.day_of_month)}</td><td>${esc(r.title)}<br><small class="muted">${esc(r.category)}</small></td><td class="num">${money(r.amount)}</td><td class="num"><button class="btn icon danger" data-x="${r.id}" title="Delete" aria-label="Delete">${icon('trash')}</button></td></tr>`).join('') || `<tr><td colspan="4" class="empty">Nothing added yet.</td></tr>`}</tbody></table></section>`;
    $('[data-new]', el).onclick = () => openForm('New regular cost', `
      <label>Work name<input name="title" required maxlength="190"></label>
      <label>Category<select name="category_id">${cats.map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select></label>
      <label>Amount<input name="amount" inputmode="decimal" required></label>
      <label>Day of month<input type="number" name="day_of_month" min="1" max="31" value="1"></label>`, data => api('recurring_save', data));
    $('[data-apply]', el).onclick = async () => { const r = await api('recurring_apply', { ym: today.slice(0, 7) }); toast(`${num(r.added)} expenses added`); };
    el.querySelectorAll('[data-x]').forEach(b => b.onclick = async () => { if (confirm('Delete?')) { await api('recurring_delete', { id: +b.dataset.x }); render(); } });
  },

  async activity(el) {
    const list = await api('activity');
    const names = { income_add: 'Income added', income_update: 'Income edited', income_delete: 'Income deleted', source: 'Income source', balance: 'Balance setup', create: 'Added', update: 'Edited', delete: 'Deleted', category: 'Category', recurring: 'Regular costs', audit_close: 'Month closed', audit_reopen: 'Month reopened', password: 'Password' };
    el.innerHTML = head('Change history', printBtn()) + `<section class="card"><table class="ledger"><thead><tr><th>When</th><th>Action</th><th>Details</th></tr></thead><tbody>
    ${list.map(a => `<tr><td>${dt(a.created_at, { day: 'numeric', month: 'short' })}<br><small class="muted">${a.created_at.slice(11, 16)}</small></td><td>${names[a.action] || esc(a.action)}</td><td style="overflow-wrap:anywhere">${esc(a.details)}</td></tr>`).join('') || `<tr><td colspan="3" class="empty">Nothing yet.</td></tr>`}</tbody></table></section>`;
  },

  async settings(el) {
    el.innerHTML = head('Settings') + `
    <div class="two"><form class="card form" id="s"><h2>Profile and budget</h2>
      <label>Name<input name="name" required value="${esc(user.name)}"></label>
      <label>Currency symbol<input name="currency" required maxlength="8" value="${esc(user.currency)}"></label>
      <label>Total monthly budget (0 = none)<input name="monthly_budget" inputmode="decimal" value="${+user.monthly_budget}"></label>
      <button class="btn primary">Save</button></form>
    <form class="card form" id="p"><h2>Change password</h2>
      <label>Current password<input type="password" name="current" required autocomplete="current-password"></label>
      <label>New password<input type="password" name="new" required minlength="8" autocomplete="new-password"></label>
      <button class="btn">Change password</button></form></div>
    <section class="card"><h2>Data backup</h2><p class="muted">Download the CSV once a month. For a full backup, export the tables from your Supabase dashboard.</p><p style="margin-top:10px"><a class="btn" href="api?a=export_csv">Download CSV</a></p></section>`;
    $('#s', el).onsubmit = async e => { e.preventDefault(); user = (await api('settings_save', Object.fromEntries(new FormData(e.target)))).user; toast('Saved'); render(); };
    $('#p', el).onsubmit = async e => { e.preventDefault(); await api('password', Object.fromEntries(new FormData(e.target))); e.target.reset(); toast('Password changed'); };
  }
};

/* ---------- dialogs ---------- */
function openForm(title, fields, submit) {
  dlg.innerHTML = `<form class="form"><h2>${title}</h2>${fields}<p class="alert" hidden></p>
    <div class="tools"><button class="btn primary">Save</button><button type="button" class="btn" data-do="close">Cancel</button></div></form>`;
  const form = $('form', dlg);
  form.onsubmit = async e => {
    e.preventDefault();
    const btn = $('.primary', form); btn.disabled = true;
    try { await submit(Object.fromEntries(new FormData(form))); dlg.close(); toast('Saved'); render(); }
    catch (err) { const a = $('.alert', form); a.textContent = err.message; a.hidden = false; btn.disabled = false; }
  };
  dlg.showModal();
  return form;
}
async function entryForm(entry) {
  await flushDay();
  const titles = await api('titles');
  cats = await api('categories');
  const e = entry || { id: 0, spent_on: today, title: '', amount: '', category_id: cats[0]?.id, method: 'cash', note: '' };
  const form = openForm(entry ? 'Edit expense' : 'Add an expense', `
    <label>Work name<input name="title" list="titles" required maxlength="190" value="${esc(e.title)}" placeholder="e.g. Groceries, rickshaw fare" autocomplete="off" autofocus></label>
    <datalist id="titles">${titles.map(t => `<option value="${esc(t.title)}">`).join('')}</datalist>
    <div class="grid"><label>Amount<input name="amount" inputmode="decimal" required value="${e.amount ? +e.amount : ''}"></label>
      <label>Date<input type="date" name="spent_on" required value="${e.spent_on}"></label></div>
    <div class="grid"><label>Category<select name="category_id">${cats.map(c => `<option value="${c.id}" ${c.id == e.category_id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
      <label>Paid by<select name="method">${Object.entries(methods()).map(([k, v]) => `<option value="${k}" ${k === e.method ? 'selected' : ''}>${v}</option>`).join('')}</select></label></div>
    <label>Note (optional)<input name="note" maxlength="500" value="${esc(e.note)}"></label>`,
    data => api('entry_save', { ...data, id: e.id }));
  // a work name used before fills in its category and method
  if (!entry) form.title.onchange = () => {
    const t = titles.find(x => x.title === form.title.value);
    if (t) { form.category_id.value = t.category_id; form.method.value = t.method; if (!form.amount.value) form.amount.value = +t.amount; }
  };
}

document.addEventListener('click', async ev => {
  const b = ev.target.closest('[data-do]');
  if (ev.target.closest('dialog a')) dlg.close();
  if (!b) return;
  const act = b.dataset.do;
  if (act === 'add') { if (location.hash === '#day') $('#rows .qrow:last-child .t')?.focus(); else location.hash = 'day'; }
  if (act === 'edit') entryForm(window.rowsById[b.dataset.id]);
  if (act === 'del' && confirm('Delete this expense?')) { await api('entry_delete', { id: +b.dataset.id }); toast('Deleted'); render(); }
  if (act === 'close') dlg.close();
  if (act === 'newday') { ev.preventDefault(); await flushDay(); location.hash = 'day'; }
  if (act === 'print') window.print();
  if (act === 'theme') { const t = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'; document.documentElement.dataset.theme = t; store.set('theme', t); dlg.close(); const b = $('.bar [data-do=theme]'); if (b) b.title = themeLabel(); }
  if (act === 'logout') { await flushDay(); day = null; await api('logout', {}); location.hash = ''; location.reload(); }
  if (act === 'more') dlg.innerHTML = `<div class="form"><h2>More</h2>${PAGES().filter(p => !MAIN.includes(p[0])).map(([id, l]) => `<a class="btn" href="#${id}">${l}</a>`).join('')}
    <button class="btn" data-do="theme">${themeLabel()}</button><button class="btn danger" data-do="logout">Log out</button><button class="btn" data-do="close">Close</button></div>`, dlg.showModal();
});

function loginView() {
  app.innerHTML = `<main class="auth"><form class="auth-card form"><h1>Hisab Khata</h1><p class="muted">Your daily, monthly and yearly expenses</p>
    <label>Email<input type="email" name="email" required autocomplete="username"></label>
    <label>Password<input type="password" name="password" required autocomplete="current-password"></label>
    <p class="alert" hidden></p><button class="btn primary">Log in</button></form></main>`;
  $('form', app).onsubmit = async e => {
    e.preventDefault();
    try { const r = await api('login', Object.fromEntries(new FormData(e.target))); user = r.user; csrf = r.csrf; render(); }
    catch (err) { const a = $('.alert', app); a.textContent = err.message; a.hidden = false; }
  };
}

window.addEventListener('hashchange', () => { dlg.close(); render(); scrollTo(0, 0); });
async function checkDate() {
  if (!user) return;
  let m;
  try { m = await api('me'); } catch { return; }
  csrf = m.csrf;
  if (!m.user) { user = null; day = null; dlg.close(); return loginView(); }
  if (m.today === today) return;
  const old = today;
  today = m.today;
  if (ymSel === old.slice(0, 7)) ymSel = today.slice(0, 7);
  if (yearSel === +old.slice(0, 4)) yearSel = +today.slice(0, 4);
  const followsToday = route() === 'day' && !routeArg();
  const busyTyping = document.activeElement?.matches('input, textarea, select') || dlg.open;
  if (followsToday && (busyTyping || day?.rows.some(r => r.dirty && (r.title || r.amount)))) {
    // do not pull the page away while someone is writing: keep it on the old date and offer the new one
    history.replaceState(null, '', '#day/' + old); app.dataset.route = location.hash;
    $('#newday').hidden = false;
  } else if (!busyTyping) { shell(); app.dataset.route = ''; render(); }
}
setInterval(checkDate, 60000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkDate(); });
(async () => {
  const r = await api('me');
  user = r.user; csrf = r.csrf; today = r.today; ymSel = today.slice(0, 7); yearSel = +today.slice(0, 4);
  render();
})();
