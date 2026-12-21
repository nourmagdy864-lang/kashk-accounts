'use strict';

/* ============================================================
   حسابات الكشك — offline accounting for the restaurant
   data: localStorage only. export / import for backup.
   ============================================================ */

const KEY = 'kashk.accounts.v1';
const MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
const WEEK = ['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

const nf = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
const money = v => nf.format(Math.round((Number(v) || 0) * 100) / 100);
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const pad = n => String(n).padStart(2, '0');
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const CHEV = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg>';
const BACK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18l6-6-6-6"/></svg>';

/* ---------------- data ---------------- */
function blank() { return { version: 1, sales: [], customers: [], payments: [], expenses: [], meta: {} }; }

function toNum(v) { const n = Number(String(v).replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x0660)).replace(/[۰-۹]/g, d => String(d.charCodeAt(0) - 0x06F0)).replace(/[،,٬\s]/g, '').replace(/٫/g, '.')); return isFinite(n) ? n : 0; }
function toTs(v) { const d = new Date(v); return isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString(); }

function normalize(d) {
  const s = blank();
  if (!d || typeof d !== 'object') return s;
  s.customers = (Array.isArray(d.customers) ? d.customers : [])
    .filter(c => c && typeof c === 'object' && String(c.name || '').trim())
    .map(c => ({ id: c.id || uid(), name: String(c.name).trim(), phone: String(c.phone || '').trim(), createdAt: toTs(c.createdAt || new Date()) }));
  const ids = new Set(s.customers.map(c => c.id));
  s.sales = (Array.isArray(d.sales) ? d.sales : [])
    .filter(x => x && typeof x === 'object')
    .map(x => ({
      id: x.id || uid(),
      amount: Math.abs(toNum(x.amount)),
      type: x.type === 'credit' ? 'credit' : 'cash',
      customerId: x.customerId && ids.has(x.customerId) ? x.customerId : null,
      note: String(x.note || ''),
      ts: toTs(x.ts || new Date())
    }))
    .filter(x => x.amount > 0);
  s.payments = (Array.isArray(d.payments) ? d.payments : [])
    .filter(x => x && typeof x === 'object')
    .map(x => ({ id: x.id || uid(), customerId: x.customerId, amount: Math.abs(toNum(x.amount)), note: String(x.note || ''), ts: toTs(x.ts || new Date()) }))
    .filter(x => x.amount > 0 && ids.has(x.customerId));
  s.expenses = (Array.isArray(d.expenses) ? d.expenses : [])
    .filter(x => x && typeof x === 'object')
    .map(x => ({ id: x.id || uid(), amount: Math.abs(toNum(x.amount)), note: String(x.note || ''), ts: toTs(x.ts || new Date()) }))
    .filter(x => x.amount > 0);
  s.meta = (d.meta && typeof d.meta === 'object') ? d.meta : {};
  return s;
}

/* ---- storage: localStorage is the truth, IndexedDB mirrors it, snapshots keep history ----
   Three layers so his numbers survive: a wiped localStorage, a wrong import, a deleted entry. */
const SNAP_KEY = 'kashk.snapshots.v1';
const SNAP_MAX = 8;
let snapDoneThisSession = false;
let bootDone = false;

function load() {
  try { const raw = localStorage.getItem(KEY); return raw ? normalize(JSON.parse(raw)) : blank(); }
  catch (e) { return blank(); }
}
function clone(o) { try { return JSON.parse(JSON.stringify(o)); } catch (e) { return o; } }
function isEmptyState(s) {
  return !s || (!s.sales.length && !s.customers.length && !s.payments.length && !s.expenses.length);
}
function stateCount(s) {
  if (!s) return 0;
  return (s.sales || []).length + (s.customers || []).length + (s.expenses || []).length + (s.payments || []).length;
}

/* --- IndexedDB mirror --- */
const IDB_NAME = 'kashk-db', IDB_STORE = 'state';
function idbOpen() {
  return new Promise((res, rej) => {
    try {
      const r = indexedDB.open(IDB_NAME, 1);
      r.onupgradeneeded = () => { const db = r.result; if (!db.objectStoreNames.contains(IDB_STORE)) db.createObjectStore(IDB_STORE); };
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error || new Error('idb'));
      r.onblocked = () => rej(new Error('blocked'));
    } catch (e) { rej(e); }
  });
}
function idbPut(v) {
  if (!window.indexedDB) return Promise.resolve(false);
  return idbOpen().then(db => new Promise((res, rej) => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).put(v, 'current');
    tx.oncomplete = () => { db.close(); res(true); };
    tx.onerror = () => { db.close(); rej(tx.error); };
  })).catch(() => false);
}
function idbGet() {
  if (!window.indexedDB) return Promise.resolve(null);
  return idbOpen().then(db => new Promise((res, rej) => {
    const tx = db.transaction(IDB_STORE, 'readonly');
    const rq = tx.objectStore(IDB_STORE).get('current');
    rq.onsuccess = () => { const v = rq.result || null; db.close(); res(v); };
    rq.onerror = () => { db.close(); rej(rq.error); };
  })).catch(() => null);
}

/* --- rolling snapshots on the device --- */
function readSnaps() {
  try { const a = JSON.parse(localStorage.getItem(SNAP_KEY) || '[]'); return Array.isArray(a) ? a : []; }
  catch (e) { return []; }
}
function writeSnaps(list) {
  for (const t of [list, list.slice(0, 4), list.slice(0, 2)]) {
    try { localStorage.setItem(SNAP_KEY, JSON.stringify(t)); return true; } catch (e) { }
  }
  return false;
}
function snapshot(reason) {
  if (!state || isEmptyState(state)) return false;
  const list = readSnaps();
  const sig = JSON.stringify(state);
  if (list[0] && list[0].sig === sig) return false;
  const day = dayKeyOf(new Date().toISOString());
  if (reason === 'auto' && list.some(x => x.reason === 'auto' && x.day === day)) return false;
  list.unshift({ id: uid(), at: new Date().toISOString(), day, reason: reason || 'auto', counts: stateCount(state), sig, data: clone(state) });
  return writeSnaps(list.slice(0, SNAP_MAX));
}

/* --- any other kashk key on this origin: a renamed key must never hide his numbers --- */
function scanOldKeys() {
  let best = null;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || k === KEY || k === SNAP_KEY || k === ACCENT_KEY || k.indexOf('kashk') === -1) continue;
      try {
        const v = JSON.parse(localStorage.getItem(k));
        const d = v && v.data ? v.data : v;
        if (d && Array.isArray(d.sales) && stateCount(d) > 0 && (!best || stateCount(d) > stateCount(best.data))) best = { data: d, key: k };
      } catch (e) { }
    }
  } catch (e) { }
  return best;
}

function save() {
  try { localStorage.setItem(KEY, JSON.stringify(state)); }
  catch (e) { toast('مش قادر يحفظ على الجهاز'); }
  idbPut(clone(state));
  if (!bootDone || snapDoneThisSession) return;
  if (!isEmptyState(state) && snapshot('auto')) snapDoneThisSession = true;
}

let state = load();
const ui = { tab: 'today', day: todayKey(), customer: null, openDay: null, monthOffset: 0, sheet: null };
function shiftDay(k, n) { const [y, m, d] = k.split('-').map(Number); const t = new Date(y, m - 1, d); t.setDate(t.getDate() + n); return dayKeyOf(t); }
function isToday(k) { return k === todayKey(); }

/* ---------------- accent ---------------- */
const ACCENTS = [
  { id: 'violet', name: 'بنفسجي', color: '#7c5cff' },
  { id: 'blue', name: 'أزرق', color: '#3b6df6' },
  { id: 'teal', name: 'تركواز', color: '#14b8a6' },
  { id: 'white', name: 'أبيض', color: '#e6eae8' }
];
const ACCENT_KEY = 'kashk.accent';
function currentAccent() { try { return localStorage.getItem(ACCENT_KEY) || 'violet'; } catch (e) { return 'violet'; } }
function setAccent(id) {
  document.documentElement.dataset.accent = id;
  try { localStorage.setItem(ACCENT_KEY, id); } catch (e) { }
}

/* count-up on totals: 240ms, skipped when the device asks for less motion */
const shown = new Map();
function parseMoney(txt) { return Number(String(txt).replace(/[^\d.-]/g, '')) || 0; }
function applyCount() {
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const key0 = ui.tab + (ui.customer ? ':cust' : '');
  const els = Array.prototype.slice.call(document.querySelectorAll('.hero .value .num, .stat .v'));
  els.forEach((el, i) => {
    const key = key0 + ':' + i;
    const to = parseMoney(el.textContent);
    const from = shown.has(key) ? shown.get(key) : 0;
    shown.set(key, to);
    if (reduce || from === to) { el.textContent = money(to); return; }
    const t0 = performance.now(), dur = 240;
    const ease = t => 1 - Math.pow(1 - t, 3);
    const step = now => {
      const p = Math.min(1, (now - t0) / dur);
      el.textContent = money(from + (to - from) * ease(p));
      if (p < 1) requestAnimationFrame(step); else el.textContent = money(to);
    };
    requestAnimationFrame(step);
  });
}

const ART = '<svg class="empty-art" viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
  + '<path d="M17 9h30v33l-5-4-5 4-5-4-5 4-5-4-5 4z" stroke-dasharray="4 4" opacity=".85"/>'
  + '<path d="M25 21h14M25 29h9" opacity=".9"/>'
  + '<path d="M44 44v12M38 50h12" stroke-width="2.6"/></svg>';

/* ---------------- date helpers ---------------- */
function dayKeyOf(ts) { const d = new Date(ts); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
function todayKey() { return dayKeyOf(new Date()); }
function monthKeyOf(ts) { const d = new Date(ts); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; }
function currentMonthKey() { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() + ui.monthOffset); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; }
function monthLabel(mk) { const [y, m] = mk.split('-').map(Number); return `${MONTHS[m - 1]} ${y}`; }
function fmtTime(ts) { const d = new Date(ts); let h = d.getHours(); const ap = h < 12 ? 'ص' : 'م'; h = h % 12 || 12; return `${h}:${pad(d.getMinutes())} ${ap}`; }
function fmtDayShort(ts) { const d = new Date(ts); return `${WEEK[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}`; }
function fmtDayKey(k) { const [y, m, dd] = k.split('-').map(Number); return fmtDayShort(new Date(y, m - 1, dd)); }
function defaultEntryDate() {
  const now = new Date();
  if (ui.day === todayKey()) return now;
  const [y, m, d] = ui.day.split('-').map(Number);
  return new Date(y, m - 1, d, now.getHours(), now.getMinutes());
}
function localInput(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/* ---------------- totals ---------------- */
function salesOf(list) {
  const r = { total: 0, cash: 0, credit: 0, count: list.length };
  for (const s of list) { r.total += s.amount; if (s.type === 'credit') r.credit += s.amount; else r.cash += s.amount; }
  return r;
}
function salesInDay(k) { return state.sales.filter(s => dayKeyOf(s.ts) === k); }
function salesInMonth(mk) { return state.sales.filter(s => monthKeyOf(s.ts) === mk); }
function expensesInDay(k) { return state.expenses.filter(e => dayKeyOf(e.ts) === k); }
function expensesInMonth(mk) { return state.expenses.filter(e => monthKeyOf(e.ts) === mk); }
function sum(list) { return list.reduce((a, x) => a + x.amount, 0); }

function customerName(id) { const c = state.customers.find(x => x.id === id); return c ? c.name : 'عميل'; }
function customer(id) { return state.customers.find(x => x.id === id) || null; }
function balanceOf(id) {
  let bal = 0;
  for (const s of state.sales) if (s.type === 'credit' && s.customerId === id) bal += s.amount;
  for (const p of state.payments) if (p.customerId === id) bal -= p.amount;
  return Math.round(bal * 100) / 100;
}
function totalOutstanding() { return state.customers.reduce((a, c) => a + Math.max(0, balanceOf(c.id)), 0); }

/* ---------------- ui helpers ---------------- */
let toastTimer = null;
function toast(msg) {
  const box = document.getElementById('toast');
  box.firstElementChild.textContent = msg;
  box.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => box.classList.remove('on'), 2200);
}
function openSheet(kind, payload) {
  ui.sheet = { kind, payload: payload || {} };
  paintSheet();
  document.getElementById('backdrop').classList.add('on');
  document.getElementById('sheet').classList.add('on');
}
function closeSheet() {
  ui.sheet = null;
  document.getElementById('backdrop').classList.remove('on');
  document.getElementById('sheet').classList.remove('on');
  document.getElementById('sheet').innerHTML = '';
}
function paintSheet() {
  if (!ui.sheet) return;
  const el = document.getElementById('sheet');
  const { kind, payload } = ui.sheet;
  let html = '<div class="grab"></div>';
  if (kind === 'sale') html += saleSheetHTML(payload.id);
  else if (kind === 'payment') html += paymentSheetHTML(payload.customerId, payload.amount);
  else if (kind === 'customer') html += customerSheetHTML(payload.id);
  else if (kind === 'expense') html += expenseSheetHTML(payload.id);
  else if (kind === 'settings' || kind === 'backup') html += settingsSheetHTML();
  else if (kind === 'text') html += textSheetHTML(payload.text || '');
  else if (kind === 'paste') html += pasteSheetHTML();
  el.innerHTML = html;
  el.scrollTop = 0;
  const first = el.querySelector('input.amount, input.input');
  if (first && window.matchMedia('(min-width: 0px)').matches) setTimeout(() => { try { first.focus({ preventScroll: true }); } catch (e) { } }, 180);
}

/* ---------------- sheets ---------------- */
function saleSheetHTML(id) {
  const s = id ? state.sales.find(x => x.id === id) : null;
  const type = s ? s.type : 'cash';
  const custId = s ? (s.customerId || '') : '';
  const custs = state.customers.slice().sort((a, b) => a.name.localeCompare(b.name, 'ar'));
  return `
  <h3>${s ? 'تعديل البيعة' : 'بيعة جديدة'}</h3>
  <div class="sheet-sub">${s ? esc(fmtDayShort(s.ts) + ' · ' + fmtTime(s.ts)) : 'اكتب المبلغ، وبعدين كاش ولا آجل'}</div>
  <form data-form="sale" data-id="${s ? s.id : ''}">
    <div class="field">
      <label for="f-amount">المبلغ (ج.م)</label>
      <input class="input amount num" id="f-amount" name="amount" inputmode="decimal" autocomplete="off"
             placeholder="0" value="${s ? esc(money(s.amount)) : ''}">
    </div>
    <div class="field">
      <label>نوع البيعة</label>
      <div class="seg" id="type-seg">
        <button type="button" data-action="sale-type" data-type="cash" class="${type === 'cash' ? 'on' : ''}">كاش</button>
        <button type="button" data-action="sale-type" data-type="credit" class="${type === 'credit' ? 'on' : ''}">آجل</button>
      </div>
      <input type="hidden" id="f-type" name="type" value="${type}">
    </div>
    <div class="field" id="cust-block" style="${type === 'credit' ? '' : 'display:none'}">
      <label>العميل</label>
      <div class="pick-list" id="cust-picks">
        ${custs.map(c => `<button type="button" class="pick ${custId === c.id ? 'on' : ''}" data-action="pick-customer" data-id="${c.id}">${esc(c.name)}</button>`).join('')}
        <button type="button" class="pick ${custId === '' ? 'on' : ''}" data-action="pick-customer" data-id="__new">+ عميل جديد</button>
      </div>
      <input type="hidden" id="f-customer" name="customerId" value="${esc(custId)}">
      <div id="new-cust" style="${custId === '' ? '' : 'display:none'}">
        <div class="field"><label for="f-new-name">اسم العميل</label>
          <input class="input" id="f-new-name" name="newName" autocomplete="off" placeholder="مثال: محمد الطيب"></div>
        <div class="field"><label for="f-new-phone">رقم التليفون (اختياري)</label>
          <input class="input num" id="f-new-phone" name="newPhone" inputmode="tel" autocomplete="off" placeholder="01xxxxxxxxx"></div>
      </div>
    </div>
    <div class="field">
      <label for="f-note">ملاحظة (اختياري)</label>
      <input class="input" id="f-note" name="note" autocomplete="off" placeholder="مثال: أوردر سفري" value="${s ? esc(s.note) : ''}">
    </div>
    <div class="field">
      <label for="f-date">التاريخ والوقت</label>
      <input class="input num" id="f-date" name="date" type="datetime-local" value="${localInput(s ? s.ts : defaultEntryDate())}">
    </div>
    <div class="sheet-actions">
      <button class="btn primary" type="submit">${s ? 'حفظ التعديل' : 'تسجيل البيعة'}</button>
      ${s ? `<button class="btn danger" type="button" data-action="del-sale" data-id="${s.id}">حذف البيعة</button>` : ''}
      <button class="btn ghost" type="button" data-action="close-sheet">إلغاء</button>
    </div>
  </form>`;
}

function paymentSheetHTML(customerId, amount) {
  const c = customer(customerId);
  const bal = balanceOf(customerId);
  return `
  <h3>تسجيل دفعة</h3>
  <div class="sheet-sub">${esc(c ? c.name : '')} · عليه ${money(bal)} ج.م</div>
  <form data-form="payment" data-customer="${esc(customerId)}">
    <div class="field">
      <label for="f-amount">المبلغ المدفوع (ج.م)</label>
      <input class="input amount num" id="f-amount" name="amount" inputmode="decimal" autocomplete="off"
             placeholder="0" value="${amount ? esc(money(amount)) : ''}">
    </div>
    <div class="field">
      <label for="f-note">ملاحظة (اختياري)</label>
      <input class="input" id="f-note" name="note" autocomplete="off" placeholder="مثال: دفع نص المبلغ">
    </div>
    <div class="field">
      <label for="f-date">التاريخ والوقت</label>
      <input class="input num" id="f-date" name="date" type="datetime-local" value="${localInput(defaultEntryDate())}">
    </div>
    <div class="sheet-actions">
      <button class="btn primary" type="submit">تسجيل الدفعة</button>
      <button class="btn ghost" type="button" data-action="close-sheet">إلغاء</button>
    </div>
  </form>`;
}

function customerSheetHTML(id) {
  const c = id ? customer(id) : null;
  return `
  <h3>${c ? 'تعديل العميل' : 'عميل جديد'}</h3>
  <div class="sheet-sub">${c ? 'عليه ' + money(balanceOf(c.id)) + ' ج.م' : 'الاسم والتليفون بس'}</div>
  <form data-form="customer" data-id="${c ? c.id : ''}">
    <div class="field">
      <label for="f-name">الاسم</label>
      <input class="input" id="f-name" name="name" autocomplete="off" placeholder="مثال: محمد الطيب" value="${c ? esc(c.name) : ''}">
    </div>
    <div class="field">
      <label for="f-phone">التليفون (اختياري)</label>
      <input class="input num" id="f-phone" name="phone" inputmode="tel" autocomplete="off" placeholder="01xxxxxxxxx" value="${c ? esc(c.phone) : ''}">
    </div>
    <div class="sheet-actions">
      <button class="btn primary" type="submit">حفظ</button>
      <button class="btn ghost" type="button" data-action="close-sheet">إلغاء</button>
    </div>
  </form>`;
}

function expenseSheetHTML(id) {
  const e = id ? state.expenses.find(x => x.id === id) : null;
  return `
  <h3>${e ? 'تعديل مصروف' : 'مصروف جديد'}</h3>
  <div class="sheet-sub">مصاريف الشغل: بوتاجاز، خضار، توصيل…</div>
  <form data-form="expense" data-id="${e ? e.id : ''}">
    <div class="field">
      <label for="f-amount">المبلغ (ج.م)</label>
      <input class="input amount num" id="f-amount" name="amount" inputmode="decimal" autocomplete="off"
             placeholder="0" value="${e ? esc(money(e.amount)) : ''}">
    </div>
    <div class="field">
      <label for="f-note">المصروف في إيه</label>
      <input class="input" id="f-note" name="note" autocomplete="off" placeholder="مثال: بوتاجاز" value="${e ? esc(e.note) : ''}">
    </div>
    <div class="field">
      <label for="f-date">التاريخ والوقت</label>
      <input class="input num" id="f-date" name="date" type="datetime-local" value="${localInput(e ? e.ts : defaultEntryDate())}">
    </div>
    <div class="sheet-actions">
      <button class="btn primary" type="submit">حفظ</button>
      ${e ? `<button class="btn danger" type="button" data-action="del-expense" data-id="${e.id}">حذف المصروف</button>` : ''}
      <button class="btn ghost" type="button" data-action="close-sheet">إلغاء</button>
    </div>
  </form>`;
}

/* ---------------- install / environment ---------------- */
const APP_VERSION = (document.querySelector('meta[name="app-version"]') || {}).content || '';
let deferredPrompt = null;

function isIOS() {
  const ua = navigator.userAgent || '';
  return /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}
function isStandalone() {
  try { if (window.KashkAndroid) return true; } catch (e) { }
  try { if (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) return true; } catch (e) { }
  return window.navigator.standalone === true;
}
function isInApp() {
  const ua = navigator.userAgent || '';
  if (/(FBAN|FBAV|Instagram|WhatsApp|Line\/|Telegram|Snapchat|TikTok|MicroMessenger)/i.test(ua)) return true;
  if (/; wv\)/.test(ua)) return true;
  if (isIOS() && !/Safari|CriOS|FxiOS|EdgiOS/.test(ua)) return true;
  return false;
}
function appNameOf() {
  const ua = navigator.userAgent || '';
  if (/WhatsApp/i.test(ua)) return 'واتساب';
  if (/Instagram/i.test(ua)) return 'إنستجرام';
  if (/FBAN|FBAV/i.test(ua)) return 'فيسبوك';
  if (/Telegram/i.test(ua)) return 'تليجرام';
  if (/TikTok/i.test(ua)) return 'تيك توك';
  if (/Snapchat/i.test(ua)) return 'سناب';
  return 'تطبيق تاني';
}

const HINT_KEY = 'kashk.install.hint';
function hintDismissed() { try { return localStorage.getItem(HINT_KEY) === 'off'; } catch (e) { return true; } }
function installHintHTML() {
  if (isStandalone() || hintDismissed()) return '';
  let body;
  if (isInApp()) {
    body = `<b>افتح الرابط من سفاري أو كروم</b> — من جوه ${esc(appNameOf())} التثبيت مش هينفع والبيانات ممكن تضيع.<button class="btn sm" type="button" data-action="copy-link">انسخ الرابط</button>`;
  } else if (isChromeIOS()) {
    body = `<b>كروم على الآيفون مش بيثبت تطبيقات.</b> افتح الرابط في <b>سفاري</b>، اضغط المشاركة <b>⬆︎</b>، وبعدين <b>إضافة إلى الشاشة الرئيسية</b>.<button class="btn sm" type="button" data-action="copy-link">انسخ الرابط</button>`;
  } else if (isIOS()) {
    body = `<b>ثبّت التطبيق:</b> اضغط زرار المشاركة <b>⬆︎</b> تحت، وبعدين <b>إضافة إلى الشاشة الرئيسية</b> — كده بياناتك تفضل ثابتة في مكان واحد.`;
  } else if (deferredPrompt) {
    body = `<b>ثبّت التطبيق على الشاشة الرئيسية</b> عشان يفتح بسرعة وبياناتك تفضل في مكان واحد.<button class="btn sm" type="button" data-action="install">تثبيت</button>`;
  } else {
    body = `<b>ثبّت التطبيق:</b> من قائمة المتصفح (⋮) اختار <b>إضافة إلى الشاشة الرئيسية</b>.`;
  }
  return `<div class="install-card"><button class="install-x" type="button" data-action="dismiss-hint" aria-label="قفل">×</button><span>${body}</span></div>`;
}

function isChromeIOS() { return isIOS() && /CriOS/.test(navigator.userAgent || ''); }

function installBlockHTML() {
  if (isStandalone()) return `<div class="mini"><span>التطبيق</span><b>متثبت على الشاشة الرئيسية ✓</b></div>`;
  if (isChromeIOS()) return `<div class="warn-box">كروم على الآيفون مش بيثبت تطبيقات — ده مش عيب في التطبيق. افتح الرابط في <b>سفاري</b>، اضغط المشاركة <b>⬆︎</b>، وبعدين <b>إضافة إلى الشاشة الرئيسية</b>.<button class="btn sm" type="button" data-action="copy-link">انسخ الرابط</button></div>`;
  if (isInApp()) return `<div class="warn-box">انت فاتح الرابط جوه ${esc(appNameOf())}، والمتصفح ده مش بيثبّت تطبيقات وممكن يمسح البيانات لوحده. افتح الرابط من سفاري أو كروم الأول.<button class="btn sm" type="button" data-action="copy-link">انسخ الرابط</button></div>`;
  if (deferredPrompt) return `<button class="btn primary" type="button" data-action="install">ثبّت التطبيق على الشاشة الرئيسية</button><div class="note">بعد التثبيت افتحه من الأيقونة دايمًا، ومتشغّلوش من لينك جوه تطبيق تاني. لو المتصفح حطّ علامته على الأيقونة، ثبّته من كروم (أندرويد) أو سفاري (آيفون) — دول بيعملوا أيقونة نضيفة.</div>`;
  if (isIOS()) return `<div class="note">على الآيفون: افتح الرابط في <b>سفاري</b>، اضغط زرار المشاركة <b>⬆︎</b> تحت، وبعدين <b>إضافة إلى الشاشة الرئيسية</b>. من جوه واتساب أو إنستجرام مش هينفع.</div>`;
  return `<div class="note">من كروم: دوس على <b>⋮</b> فوق على اليمين واختار <b>تثبيت التطبيق</b> (أو <b>إضافة إلى الشاشة الرئيسية</b>). متعملش «اختصار» — الاختصار بيطلع بعلامة المتصفح على الأيقونة.</div>`;
}

function diagText() {
  return [
    'حساباتي ' + APP_VERSION,
    'الوضع: ' + (isStandalone() ? 'تطبيق مثبت' : 'متصفح'),
    'داخل تطبيق تاني: ' + (isInApp() ? appNameOf() : 'لأ'),
    'المتصفح: ' + (navigator.userAgent || '')
  ].join(' | ');
}
function copyText(text) {
  const done = () => toast('اتنسخ');
  const fallback = () => {
    const t = document.createElement('textarea');
    t.value = text; t.setAttribute('readonly', '');
    t.style.position = 'fixed'; t.style.opacity = '0';
    document.body.appendChild(t); t.select();
    try { document.execCommand('copy'); done(); } catch (e) { alert(text); }
    t.remove();
  };
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done).catch(fallback);
  else fallback();
}

function copyLink() {
  const url = location.href;
  const done = () => toast('اتنسخ الرابط');
  const fallback = () => {
    const t = document.createElement('textarea');
    t.value = url; t.setAttribute('readonly', '');
    t.style.position = 'fixed'; t.style.opacity = '0';
    document.body.appendChild(t); t.select();
    try { document.execCommand('copy'); done(); } catch (e) { alert(url); }
    t.remove();
  };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(url).then(done).catch(fallback);
  } else fallback();
}

function renderIawBar() {
  if (!isInApp() || isStandalone()) return;
  try { if (sessionStorage.getItem('kashk.iaw.dismissed') === '1') return; } catch (e) { }
  if (document.getElementById('iaw-bar')) return;
  const d = document.createElement('div');
  d.id = 'iaw-bar';
  d.className = 'iaw-bar';
  d.innerHTML = `<span>انت جوه ${esc(appNameOf())} — التثبيت والبيانات مش مضمونين هنا. افتح الرابط من سفاري أو كروم.</span>` +
    `<button class="btn sm" type="button" data-action="copy-link">انسخ الرابط</button>` +
    `<button class="iaw-x" type="button" data-action="dismiss-iaw" aria-label="قفل">×</button>`;
  const main = document.querySelector('main');
  if (main && main.parentNode) main.parentNode.insertBefore(d, main);
  else document.body.appendChild(d);
}

function settingsSheetHTML() {
  const last = state.meta && state.meta.lastExport ? fmtDayShort(state.meta.lastExport) + ' · ' + fmtTime(state.meta.lastExport) : 'لسه ما عملتش نسخة';
  const cur = currentAccent();
  const snaps = readSnaps();
  let bytes = 0;
  try { bytes = (localStorage.getItem(KEY) || '').length; } catch (e) { }
  return `
  <h3>الإعدادات</h3>
  <div class="sheet-sub">اللون، والتثبيت، والنسخة الاحتياطية</div>
  <div class="field">
    <label>لون التطبيق</label>
    <div class="swatch-row">
      ${ACCENTS.map(x => `<button class="swatch ${cur === x.id ? 'on' : ''}" data-action="set-accent" data-accent="${x.id}" aria-label="${x.name}"><span style="background:${x.color}"></span></button>`).join('')}
    </div>
  </div>
  <div class="divider"></div>
  <h3 class="sh-h">التطبيق على الشاشة الرئيسية</h3>
  ${installBlockHTML()}
  <div class="divider"></div>
  <h3 class="sh-h">نسخة احتياطية</h3>
  <div class="sheet-sub">البيانات محفوظة على الجهاز ده لوحده. صدّر نسخة كل فترة، ولو غيّرت موبايل استوردها.</div>
  <div class="mini"><span>آخر نسخة</span><b>${esc(last)}</b></div>
  <div class="mini"><span>بيوع مسجلة</span><b>${state.sales.length}</b></div>
  <div class="mini"><span>عملاء آجل</span><b>${state.customers.length}</b></div>
  <div class="mini"><span>مصاريف</span><b>${state.expenses.length}</b></div>
  <div class="sheet-actions">
    <button class="btn primary" type="button" data-action="export">تصدير نسخة (ملف)</button>
    <button class="btn" type="button" data-action="export-csv">تصدير جدول (CSV)</button>
    <label class="btn" for="f-import" style="cursor:pointer">استيراد نسخة من ملف</label>
    <input id="f-import" type="file" accept="application/json,.json" style="display:none" data-role="import">
    <button class="btn ghost" type="button" data-action="show-json">عرض البيانات كنص</button>
    <button class="btn ghost" type="button" data-action="show-paste">استيراد من نص (نسخ ولصق)</button>
  </div>
  <div class="divider"></div>
  <h3 class="sh-h">نسخ محفوظة على الجهاز</h3>
  <div class="sheet-sub">التطبيق بيحفظ نسخة لوحده أول ما تسجل حركة في اليوم، وكمان قبل أي حذف أو استيراد.</div>
  ${snaps.length ? snaps.slice(0, 5).map(s => `
    <div class="snap">
      <div class="snap-info"><b>${esc(fmtDayShort(s.at) + ' · ' + fmtTime(s.at))}</b><span>${s.counts} حركة · ${s.reason === 'before' ? 'قبل تعديل' : s.reason === 'manual' ? 'يدوي' : 'تلقائي'}</span></div>
      <button class="btn sm" type="button" data-action="restore-snap" data-id="${s.id}">استرجاع</button>
    </div>`).join('') : `<div class="note">لسه مفيش نسخ محفوظة.</div>`}
  <div class="sheet-actions">
    <button class="btn" type="button" data-action="snap-now">اعمل نسخة دلوقتي</button>
    <button class="btn ghost" type="button" data-action="close-sheet">قفل</button>
  </div>
  <p class="note">الاستيراد بيستبدل اللي على الجهاز بالنسخة اللي في الملف — وبيحفظ نسخة من اللي موجود قبل الاستبدال.</p>
  <div class="diag">${isStandalone() ? 'مفتوح كتطبيق مثبت' : 'مفتوح في المتصفح'} · ${stateCount(state)} حركة · ${Math.max(1, Math.round(bytes / 1024))} كيلو · إصدار ${APP_VERSION}</div>
  <button class="diag-btn" type="button" data-action="copy-diag">انسخ معلومات الجهاز</button>`;
}

/* ---------------- screens ---------------- */
function dayNavHTML() {
  const d = ui.day, today = todayKey();
  return `<div class="daynav">
    <button class="daynav-btn" type="button" data-action="day-prev" aria-label="اليوم اللي قبله">›</button>
    <div class="daynav-mid">
      <span class="daynav-lbl">${esc(fmtDayKey(d))}${isToday(d) ? ' · النهارده' : ''}</span>
      <input class="day-pick" type="date" value="${d}" max="${today}" data-role="day" aria-label="اختار اليوم">
    </div>
    <button class="daynav-btn" type="button" data-action="day-next" aria-label="اليوم اللي بعده" ${d >= today ? 'disabled' : ''}>‹</button>
  </div>
  ${isToday(d) ? '' : `<button class="daynav-today" type="button" data-action="day-today">رجوع للنهارده</button>`}`;
}

function todayScreen() {
  const k = ui.day;
  const t = salesOf(salesInDay(k));
  const exp = sum(expensesInDay(k));
  const net = t.total - exp;
  const rows = salesInDay(k).slice().sort((a, b) => new Date(b.ts) - new Date(a.ts));
  const dayWord = isToday(k) ? 'النهارده' : 'اليوم';
  return `
  ${installHintHTML()}
  ${dayNavHTML()}
  <div class="hero"><span class="ring"></span><span class="ring small"></span>
    <div class="label">مبيعات ${dayWord}</div>
    <div class="value"><span class="num">${money(t.total)}</span><span class="cur">ج.م</span></div>
    <div class="sub">${esc(fmtDayKey(k))} · ${t.count} طلب</div>
  </div>
  <div class="grid2">
    <div class="stat"><div class="k">كاش</div><div class="v num">${money(t.cash)}<span class="cur">ج.م</span></div></div>
    <div class="stat accent"><div class="k">آجل</div><div class="v num">${money(t.credit)}<span class="cur">ج.م</span></div></div>
  </div>
  <div class="grid2">
    <div class="stat"><div class="k">مصاريف ${dayWord}</div><div class="v num">${money(exp)}<span class="cur">ج.م</span></div></div>
    <div class="stat"><div class="k">الصافي</div><div class="v num">${money(net)}<span class="cur">ج.م</span></div></div>
  </div>
  <div class="cta"><button class="btn primary" data-action="new-sale">＋ تسجيل بيعة</button></div>
  <section>
    <div class="sec-head"><h2>عمليات ${dayWord}</h2><span class="hint">${rows.length ? 'اضغط للتعديل' : ''}</span></div>
    ${rows.length ? `<div class="list">${rows.map(saleRow).join('')}</div>`
      : `<div class="empty">${ART}مفيش عمليات في اليوم ده.<br><b>سجّل أول بيعة</b> من الزرار اللي فوق.</div>`}
    ${expensesInDay(k).length ? `<div class="sec-head" style="margin-top:14px"><h2>مصاريف ${dayWord}</h2></div><div class="list">${expensesInDay(k).map(expenseRow).join('')}</div>` : ''}
  </section>`;
}

function saleRow(s) {
  const isCredit = s.type === 'credit';
  const title = isCredit ? customerName(s.customerId) : 'كاش';
  const bits = [fmtTime(s.ts)];
  if (s.note) bits.push(s.note);
  return `<button class="row" data-action="edit-sale" data-id="${s.id}">
    <span class="chip ${isCredit ? 'credit' : 'plain'}">${isCredit ? 'آجل' : 'كاش'}</span>
    <span class="body">
      <span class="t1">${esc(title)}</span>
      <span class="t2">${esc(bits.join(' · '))}</span>
    </span>
    <span class="amt pos">${money(s.amount)}</span>
  </button>`;
}

function monthScreen() {
  const mk = currentMonthKey();
  const t = salesOf(salesInMonth(mk));
  const exp = sum(expensesInMonth(mk));
  const net = t.total - exp;
  const days = {};
  for (const s of salesInMonth(mk)) { const k = dayKeyOf(s.ts); (days[k] = days[k] || { sales: [], exp: [] }).sales.push(s); }
  for (const e of expensesInMonth(mk)) { const k = dayKeyOf(e.ts); (days[k] = days[k] || { sales: [], exp: [] }).exp.push(e); }
  const keys = Object.keys(days).sort((a, b) => b.localeCompare(a));
  return `
  <div class="hero"><span class="ring"></span><span class="ring small"></span>
    <div class="label">مبيعات ${esc(monthLabel(mk))}</div>
    <div class="value"><span class="num">${money(t.total)}</span><span class="cur">ج.م</span></div>
    <div class="sub">${t.count} ${t.count === 1 ? 'طلب' : 'طلب'} · ${keys.length} يوم فيه حركة</div>
  </div>
  <div class="grid2">
    <div class="stat"><div class="k">كاش</div><div class="v num">${money(t.cash)}<span class="cur">ج.م</span></div></div>
    <div class="stat accent"><div class="k">آجل</div><div class="v num">${money(t.credit)}<span class="cur">ج.م</span></div></div>
  </div>
  <div class="grid2">
    <div class="stat"><div class="k">مصاريف الشهر</div><div class="v num">${money(exp)}<span class="cur">ج.م</span></div></div>
    <div class="stat"><div class="k">الصافي</div><div class="v num">${money(net)}<span class="cur">ج.م</span></div></div>
  </div>
  <div class="btn-row" style="margin-top:10px">
    <button class="btn sm" data-action="month-prev">الشهر اللي فات</button>
    <button class="btn sm" data-action="month-next" ${ui.monthOffset >= 0 ? 'disabled style="opacity:.4"' : ''}>الشهر اللي بعده</button>
  </div>
  <section>
    <div class="sec-head"><h2>يوم بيوم</h2><span class="hint">اضغط أي يوم تفتحه</span></div>
    ${keys.length ? `<div class="list">${keys.map(k => dayRow(k, days[k])).join('')}</div>`
      : `<div class="empty">${ART}مفيش حركة في ${esc(monthLabel(mk))}.</div>`}
  </section>`;
}

function dayRow(k, d) {
  const t = salesOf(d.sales);
  const exp = sum(d.exp);
  return `<div class="day-row">
    <button class="day-head" data-action="open-day" data-key="${k}">
      <span>
        <span class="d1">${esc(fmtDayKey(k))}</span>
        <span class="d2">${t.count} ${t.count === 1 ? 'طلب' : 'طلب'}${exp ? ' · مصاريف ' + money(exp) : ''}</span>
      </span>
      <span class="amt num">${money(t.total)}</span>
      <span class="chev" aria-hidden="true">${CHEV}</span>
    </button>
  </div>`;
}

function creditScreen() {
  if (ui.customer) return customerScreen(ui.customer);
  const custs = state.customers.slice().sort((a, b) => balanceOf(b.id) - balanceOf(a.id));
  const total = totalOutstanding();
  const owing = custs.filter(c => balanceOf(c.id) > 0);
  return `
  <div class="hero"><span class="ring"></span><span class="ring small"></span>
    <div class="label">إجمالي الآجل عند الناس</div>
    <div class="value"><span class="num">${money(total)}</span><span class="cur">ج.م</span></div>
    <div class="sub">${owing.length} عميل عليهم فلوس من ${custs.length}</div>
  </div>
  <div class="cta"><button class="btn" data-action="new-customer">＋ عميل جديد</button></div>
  <section>
    <div class="sec-head"><h2>العملاء</h2><span class="hint">اضغط العميل تشوف حسابه</span></div>
    ${custs.length ? `<div class="list">${custs.map(c => {
      const bal = balanceOf(c.id);
      return `<button class="row" data-action="open-customer" data-id="${c.id}">
        <span class="avatar">${esc(c.name.trim().charAt(0))}</span>
        <span class="body">
          <span class="t1">${esc(c.name)}</span>
          <span class="t2">${bal > 0 ? 'عليه' : 'مسدد'}${c.phone ? ' · ' + esc(c.phone) : ''}</span>
        </span>
        <span class="amt ${bal > 0 ? 'pos' : 'neg'}">${money(bal)}</span>
        <span class="chev">${CHEV}</span>
      </button>`;
    }).join('')}</div>` : `<div class="empty">${ART}مفيش عملاء آجل لسه.<br><b>ضيف عميل</b> أول ما تبيع لحد بالآجل.</div>`}
  </section>`;
}

function customerScreen(id) {
  const c = customer(id);
  if (!c) { ui.customer = null; return creditScreen(); }
  const bal = balanceOf(id);
  const hist = [];
  for (const s of state.sales) if (s.type === 'credit' && s.customerId === id) hist.push({ ts: s.ts, kind: 'sale', amount: s.amount, note: s.note, id: s.id });
  for (const p of state.payments) if (p.customerId === id) hist.push({ ts: p.ts, kind: 'pay', amount: p.amount, note: p.note, id: p.id });
  hist.sort((a, b) => new Date(b.ts) - new Date(a.ts));
  return `
  <button class="back-link" data-action="back-credit">${BACK} كل العملاء</button>
  <div class="person">
    <span class="avatar">${esc(c.name.trim().charAt(0))}</span>
    <span style="flex:1">
      <span class="nm" style="display:block">${esc(c.name)}</span>
      ${c.phone ? `<a class="ph" href="tel:${esc(c.phone)}" style="color:inherit;text-decoration:none;display:block">${esc(c.phone)}</a>` : ''}
    </span>
    <button class="icon-btn" data-action="edit-customer" data-id="${c.id}" aria-label="تعديل"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg></button>
  </div>
  <div class="hero" style="margin-top:14px"><span class="ring"></span><span class="ring small"></span>
    <div class="label">${bal > 0 ? 'عليه آجل' : 'حسابه مسدد'}</div>
    <div class="value"><span class="num">${money(bal)}</span><span class="cur">ج.م</span></div>
    <div class="sub">${hist.length} حركة على الحساب</div>
  </div>
  <div class="grid2" style="margin-top:10px">
    <button class="btn primary sm" data-action="pay" data-id="${c.id}" ${bal > 0 ? '' : 'disabled style="opacity:.4"'}>تسجيل دفعة</button>
    <button class="btn sm" data-action="settle" data-id="${c.id}" ${bal > 0 ? '' : 'disabled style="opacity:.4"'}>تسوية كاملة</button>
  </div>
  <div class="cta"><button class="btn sm" data-action="credit-sale" data-id="${c.id}">＋ بيعة آجل للعميل</button></div>
  <section>
    <div class="sec-head"><h2>الحساب</h2><span class="hint">آجل ودفعات</span></div>
    ${hist.length ? `<div class="list">${hist.map(h => `<div class="row" style="min-height:56px">
      <span class="chip ${h.kind === 'sale' ? 'credit' : 'plain'}">${h.kind === 'sale' ? 'آجل' : 'دفعة'}</span>
      <span class="body">
        <span class="t1" style="font-size:15px">${h.kind === 'sale' ? 'بيعة آجل' : 'دفعة'}</span>
        <span class="t2">${esc(fmtDayShort(h.ts) + ' · ' + fmtTime(h.ts))}${h.note ? ' · ' + esc(h.note) : ''}</span>
      </span>
      <span class="amt ${h.kind === 'sale' ? 'pos' : 'neg'}">${h.kind === 'sale' ? '+' : '−'}${money(h.amount)}</span>
    </div>`).join('')}</div>` : `<div class="empty">${ART}مفيش حركة على الحساب.</div>`}
  </section>`;
}

function expenseRow(e) {
  return `<button class="row" data-action="edit-expense" data-id="${e.id}">
    <span class="body">
      <span class="t1">${esc(e.note || 'مصروف')}</span>
      <span class="t2">${esc(fmtTime(e.ts))}</span>
    </span>
    <span class="amt neg">${money(e.amount)}</span>
  </button>`;
}

function expensesScreen() {
  const k = todayKey(), mk = currentMonthKey();
  const today = sum(expensesInDay(k));
  const month = sum(expensesInMonth(mk));
  const list = expensesInMonth(mk).slice().sort((a, b) => new Date(b.ts) - new Date(a.ts));
  return `
  <div class="hero"><span class="ring"></span><span class="ring small"></span>
    <div class="label">مصاريف ${esc(monthLabel(mk))}</div>
    <div class="value"><span class="num">${money(month)}</span><span class="cur">ج.م</span></div>
    <div class="sub">النهارده: ${money(today)} ج.م</div>
  </div>
  <div class="cta"><button class="btn" data-action="new-expense">＋ مصروف جديد</button></div>
  <section>
    <div class="sec-head"><h2>مصاريف الشهر</h2><span class="hint">${list.length} مصروف</span></div>
    ${list.length ? `<div class="list">${list.map(e => `<button class="row" data-action="edit-expense" data-id="${e.id}">
      <span class="body">
        <span class="t1">${esc(e.note || 'مصروف')}</span>
        <span class="t2">${esc(fmtDayShort(e.ts) + ' · ' + fmtTime(e.ts))}</span>
      </span>
      <span class="amt neg">${money(e.amount)}</span>
    </button>`).join('')}</div>` : `<div class="empty">${ART}مفيش مصاريف الشهر ده.</div>`}
  </section>`;
}

/* ---------------- render ---------------- */
function render() {
  const view = document.getElementById('view');
  let html = '';
  if (ui.tab === 'today') html = todayScreen();
  else if (ui.tab === 'month') html = monthScreen();
  else if (ui.tab === 'credit') html = creditScreen();
  else html = expensesScreen();
  view.innerHTML = `<div class="screen on">${html}</div>`;
  applyCount();
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === ui.tab));
  const sub = document.getElementById('hdr-sub');
  sub.textContent = ui.tab === 'today' ? (isToday(ui.day) ? 'النهارده' : fmtDayShort(ui.day)) : ui.tab === 'month' ? monthLabel(currentMonthKey()) : ui.tab === 'credit' ? 'الآجل' : 'مصاريف';
}

/* ---------------- actions ---------------- */
document.addEventListener('click', e => {
  const el = e.target.closest('[data-action]');
  if (!el) return;
  const a = el.dataset.action;
  const id = el.dataset.id;

  if (a === 'tab') { ui.tab = el.dataset.tab; ui.customer = null; render(); window.scrollTo({ top: 0 }); return; }
  if (a === 'new-sale') { openSheet('sale', {}); return; }
  if (a === 'edit-sale') { openSheet('sale', { id }); return; }
  if (a === 'close-sheet') { closeSheet(); return; }
  if (a === 'sale-type') {
    const t = el.dataset.type;
    document.getElementById('f-type').value = t;
    document.querySelectorAll('#type-seg button').forEach(b => b.classList.toggle('on', b.dataset.type === t));
    document.getElementById('cust-block').style.display = t === 'credit' ? '' : 'none';
    return;
  }
  if (a === 'pick-customer') {
    const cid = el.dataset.id;
    document.getElementById('f-customer').value = cid === '__new' ? '' : cid;
    document.querySelectorAll('#cust-picks .pick').forEach(b => b.classList.toggle('on', b.dataset.id === cid));
    document.getElementById('new-cust').style.display = cid === '__new' ? '' : 'none';
    if (cid === '__new') setTimeout(() => { const n = document.getElementById('f-new-name'); if (n) n.focus({ preventScroll: true }); }, 100);
    return;
  }
  if (a === 'del-sale') {
    if (!confirm('تحذف البيعة دي؟')) return;
    snapshot('before');
    state.sales = state.sales.filter(s => s.id !== id);
    save(); closeSheet(); render(); toast('اتحذفت');
    return;
  }
  if (a === 'open-customer') { ui.customer = id; render(); window.scrollTo({ top: 0 }); return; }
  if (a === 'back-credit') { ui.customer = null; render(); return; }
  if (a === 'new-customer') { openSheet('customer', {}); return; }
  if (a === 'edit-customer') { openSheet('customer', { id }); return; }
  if (a === 'pay') { openSheet('payment', { customerId: id }); return; }
  if (a === 'settle') {
    const bal = balanceOf(id);
    if (bal <= 0) return;
    if (!confirm(`تسوية كاملة: ${money(bal)} ج.م دفعة من ${customerName(id)}؟`)) return;
    snapshot('before');
    state.payments.push({ id: uid(), customerId: id, amount: bal, note: 'تسوية كاملة', ts: new Date().toISOString() });
    save(); render(); toast('تمت التسوية');
    return;
  }
  if (a === 'credit-sale') { openSheet('sale', { customerId: id, credit: true }); return; }
  if (a === 'new-expense') { openSheet('expense', {}); return; }
  if (a === 'edit-expense') { openSheet('expense', { id }); return; }
  if (a === 'del-expense') {
    if (!confirm('تحذف المصروف ده؟')) return;
    snapshot('before');
    state.expenses = state.expenses.filter(x => x.id !== id);
    save(); closeSheet(); render(); toast('اتحذف');
    return;
  }
  if (a === 'open-day') { ui.day = el.dataset.key; ui.tab = 'today'; render(); window.scrollTo({ top: 0 }); return; }
  if (a === 'day-prev') { ui.day = shiftDay(ui.day, -1); render(); return; }
  if (a === 'day-next') { if (ui.day < todayKey()) { ui.day = shiftDay(ui.day, 1); render(); } return; }
  if (a === 'day-today') { ui.day = todayKey(); render(); return; }
  if (a === 'month-prev') { ui.monthOffset -= 1; ui.openDay = null; render(); return; }
  if (a === 'month-next') { if (ui.monthOffset < 0) { ui.monthOffset += 1; ui.openDay = null; render(); } return; }
  if (a === 'open-backup' || a === 'open-settings') { openSheet('settings', {}); return; }
  if (a === 'set-accent') { setAccent(el.dataset.accent); paintSheet(); return; }
  if (a === 'export') { exportBackup(); return; }
  if (a === 'export-csv') { exportCSV(); return; }
  if (a === 'show-json') { showJsonSheet(JSON.stringify({ app: 'kashk-accounts', version: 1, exportedAt: new Date().toISOString(), data: state }, null, 2)); return; }
  if (a === 'copy-json') {
    const ta = document.querySelector('[data-role="json-text"]');
    if (ta) {
      ta.focus(); ta.select();
      const ok = (() => { try { return document.execCommand('copy'); } catch (e) { return false; } })();
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(ta.value).catch(() => { });
      toast(ok ? 'اتنسخ' : 'حدّد النص وانسخه');
    }
    return;
  }
  if (a === 'copy-link') { copyLink(); return; }
  if (a === 'copy-diag') { copyText(diagText()); return; }
  if (a === 'show-paste') { openSheet('paste', {}); return; }
  if (a === 'import-text') {
    const ta = document.querySelector('[data-role=paste]');
    if (!ta) return;
    let parsed = null;
    try { parsed = JSON.parse(ta.value.trim()); } catch (e) { toast('النص مش نسخة صحيحة'); return; }
    const data = parsed && parsed.data ? parsed.data : parsed;
    if (!data || !Array.isArray(data.sales)) { toast('النص مش نسخة صحيحة'); return; }
    if (!confirm('هيتم استبدال البيانات اللي على الجهاز بالنص ده (' + stateCount(normalize(data)) + ' حركة). تكمل؟')) return;
    snapshot('before');
    state = normalize(data);
    save();
    ui.customer = null; ui.openDay = null;
    closeSheet(); render();
    toast('تم استرجاع النسخة');
    return;
  }
  if (a === 'dismiss-hint') {
    try { localStorage.setItem(HINT_KEY, 'off'); } catch (e) { }
    render();
    return;
  }
  if (a === 'dismiss-iaw') {
    try { sessionStorage.setItem('kashk.iaw.dismissed', '1'); } catch (e) { }
    const bar = document.getElementById('iaw-bar'); if (bar) bar.remove();
    return;
  }
  if (a === 'install') {
    if (deferredPrompt) {
      deferredPrompt.prompt();
      deferredPrompt.userChoice.then(() => { deferredPrompt = null; paintSheet(); }).catch(() => { });
    }
    return;
  }
  if (a === 'snap-now') {
    const ok = snapshot('manual');
    paintSheet();
    toast(ok ? 'اتحفظت نسخة' : 'مفيش جديد يتحفظ');
    return;
  }
  if (a === 'restore-snap') {
    const s = readSnaps().find(x => x.id === id);
    if (!s || !s.data) { toast('النسخة مش موجودة'); return; }
    if (!confirm('هترجع البيانات لنسخة ' + fmtDayShort(s.at) + ' · ' + fmtTime(s.at) + ' (' + s.counts + ' حركة). اللي اتسجل بعد كده هيختفي. تكمل؟')) return;
    snapshot('before');
    state = normalize(s.data);
    save();
    ui.customer = null; ui.openDay = null;
    closeSheet(); render();
    toast('رجعت النسخة');
    return;
  }
});

/* credit-sale prefill needs type=credit + customer selected */
const _openSheet = openSheet;
openSheet = function (kind, payload) {
  _openSheet(kind, payload);
  if (kind === 'sale' && payload && payload.credit) {
    const t = document.getElementById('f-type'); if (t) t.value = 'credit';
    document.querySelectorAll('#type-seg button').forEach(b => b.classList.toggle('on', b.dataset.type === 'credit'));
    const cb = document.getElementById('cust-block'); if (cb) cb.style.display = '';
    const fc = document.getElementById('f-customer'); if (fc) fc.value = payload.customerId || '';
    document.querySelectorAll('#cust-picks .pick').forEach(b => b.classList.toggle('on', b.dataset.id === payload.customerId));
    const nc = document.getElementById('new-cust'); if (nc) nc.style.display = 'none';
  }
};

document.addEventListener('submit', e => {
  const form = e.target.closest('form[data-form]');
  if (!form) return;
  e.preventDefault();
  const kind = form.dataset.form;
  const id = form.dataset.id;
  const fd = new FormData(form);

  if (kind === 'sale') {
    const amount = Math.abs(toNum(fd.get('amount')));
    if (!amount) { toast('اكتب المبلغ'); return; }
    const type = fd.get('type') === 'credit' ? 'credit' : 'cash';
    let customerId = null;
    if (type === 'credit') {
      customerId = String(fd.get('customerId') || '');
      const newName = String(fd.get('newName') || '').trim();
      if (!customerId && newName) {
        const c = { id: uid(), name: newName, phone: String(fd.get('newPhone') || '').trim(), createdAt: new Date().toISOString() };
        state.customers.push(c); customerId = c.id;
      }
      if (!customerId) { toast('اختار العميل أو اكتب اسمه'); return; }
    }
    const ts = toTs(fd.get('date') || new Date());
    const note = String(fd.get('note') || '').trim();
    if (id) {
      const s = state.sales.find(x => x.id === id);
      if (s) Object.assign(s, { amount, type, customerId: type === 'credit' ? customerId : null, note, ts });
      toast('اتحفظ التعديل');
    } else {
      state.sales.push({ id: uid(), amount, type, customerId: type === 'credit' ? customerId : null, note, ts });
      toast('تم تسجيل البيعة');
    }
    save(); closeSheet(); render(); return;
  }

  if (kind === 'payment') {
    const amount = Math.abs(toNum(fd.get('amount')));
    const customerId = form.dataset.customer;
    if (!amount) { toast('اكتب المبلغ'); return; }
    if (!customer(customerId)) { toast('العميل مش موجود'); return; }
    state.payments.push({ id: uid(), customerId, amount, note: String(fd.get('note') || '').trim(), ts: toTs(fd.get('date') || new Date()) });
    save(); closeSheet(); render(); toast('تم تسجيل الدفعة'); return;
  }

  if (kind === 'customer') {
    const name = String(fd.get('name') || '').trim();
    if (!name) { toast('اكتب اسم العميل'); return; }
    const phone = String(fd.get('phone') || '').trim();
    if (id) { const c = customer(id); if (c) { c.name = name; c.phone = phone; } toast('اتحفظ'); }
    else { state.customers.push({ id: uid(), name, phone, createdAt: new Date().toISOString() }); toast('تمت إضافة العميل'); }
    save(); closeSheet(); render(); return;
  }

  if (kind === 'expense') {
    const amount = Math.abs(toNum(fd.get('amount')));
    if (!amount) { toast('اكتب المبلغ'); return; }
    const note = String(fd.get('note') || '').trim();
    const ts = toTs(fd.get('date') || new Date());
    if (id) { const x = state.expenses.find(y => y.id === id); if (x) Object.assign(x, { amount, note, ts }); toast('اتحفظ'); }
    else { state.expenses.push({ id: uid(), amount, note, ts }); toast('تم تسجيل المصروف'); }
    save(); closeSheet(); render(); return;
  }
});

document.addEventListener('change', e => {
  if (e.target.dataset && e.target.dataset.role === 'day') {
    const v = e.target.value;
    if (/^\d{4}-\d{2}-\d{2}$/.test(v)) { ui.day = v > todayKey() ? todayKey() : v; ui.tab = 'today'; render(); }
    return;
  }
  if (e.target.dataset && e.target.dataset.role === 'import') {
    const f = e.target.files && e.target.files[0];
    if (f) importFile(f);
  }
});

/* ---------------- backup ---------------- */
let lastSavedPath = '';
function download(filename, text, mime) {
  try {
    if (window.KashkAndroid && window.KashkAndroid.saveFile) {
      const p = window.KashkAndroid.saveFile(filename, mime || 'application/octet-stream', text);
      if (p) { lastSavedPath = p; return true; }
    }
  } catch (e) { }
  try {
    const blob = new Blob([text], { type: mime || 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename; a.rel = 'noopener';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    return true;
  } catch (e) { return false; }
}

function textSheetHTML(text) {
  return `<h3>البيانات كنص</h3>
  <div class="sheet-sub">حدّد الكل وانسخه، أو احفظه في ملاحظة. ترجّعه بعدين بالاستيراد.</div>
  <textarea class="input json-box" readonly rows="10" data-role="json-text">${esc(text)}</textarea>
  <div class="sheet-actions">
    <button class="btn primary" type="button" data-action="copy-json">انسخ</button>
    <button class="btn ghost" type="button" data-action="close-sheet">قفل</button>
  </div>`;
}
function showJsonSheet(text) { openSheet('text', { text }); }

function pasteSheetHTML() {
  return `<h3>استيراد من نص</h3>
  <div class="sheet-sub">الصق هنا النص اللي نسخته من النسخة التانية (الإعدادات → عرض البيانات كنص → انسخ).</div>
  <textarea class="input json-box" rows="8" data-role="paste" placeholder='{"app":"kashk-accounts", ...}'></textarea>
  <div class="sheet-actions">
    <button class="btn primary" type="button" data-action="import-text">استورد</button>
    <button class="btn ghost" type="button" data-action="close-sheet">قفل</button>
  </div>`;
}

function exportBackup() {
  const payload = { app: 'kashk-accounts', version: 1, exportedAt: new Date().toISOString(), data: state };
  const json = JSON.stringify(payload, null, 2);
  const name = 'kashk-backup-' + dayKeyOf(new Date().toISOString()) + '.json';
  if (!download(name, json, 'application/json')) { showJsonSheet(json); return; }
  state.meta.lastExport = new Date().toISOString();
  save();
  paintSheet();
  toast(lastSavedPath ? 'اتحفظ في ' + lastSavedPath : 'تم تصدير النسخة');
}

function exportCSV() {
  const rows = [['النوع', 'التاريخ', 'المبلغ', 'التفاصيل']];
  const when = ts => fmtDayShort(ts) + ' ' + fmtTime(ts);
  state.sales.slice().sort((a, b) => new Date(a.ts) - new Date(b.ts)).forEach(s => {
    rows.push([s.type === 'credit' ? 'بيعة آجل' : 'بيعة كاش', when(s.ts), s.amount, (s.type === 'credit' ? customerName(s.customerId) + ' — ' : '') + (s.note || '')]);
  });
  state.payments.slice().sort((a, b) => new Date(a.ts) - new Date(b.ts)).forEach(p => {
    rows.push(['دفعة', when(p.ts), p.amount, customerName(p.customerId) + (p.note ? ' — ' + p.note : '')]);
  });
  state.expenses.slice().sort((a, b) => new Date(a.ts) - new Date(b.ts)).forEach(x => {
    rows.push(['مصروف', when(x.ts), x.amount, x.note || '']);
  });
  const csv = '\ufeff' + rows.map(r => r.map(c => '"' + String(c).replace(/"/g, '""') + '"').join(',')).join('\r\n');
  const name = 'kashk-' + dayKeyOf(new Date().toISOString()) + '.csv';
  if (!download(name, csv, 'text/csv;charset=utf-8')) { showJsonSheet(csv); return; }
  toast('تم تصدير الجدول');
}

function importFile(file) {
  const r = new FileReader();
  r.onload = () => {
    let parsed = null;
    try { parsed = JSON.parse(String(r.result)); } catch (err) { alert('الملف مش نسخة صحيحة'); return; }
    const data = parsed && parsed.data ? parsed.data : parsed;
    if (!data || !Array.isArray(data.sales)) { alert('الملف مش نسخة صحيحة'); return; }
    const n = stateCount(normalize(data));
    if (!confirm('هيتم استبدال البيانات اللي على الجهاز بالنسخة دي (' + n + ' حركة). تكمل؟')) return;
    snapshot('before');
    state = normalize(data);
    save();
    ui.customer = null; ui.openDay = null;
    closeSheet();
    render();
    toast('تم استرجاع النسخة');
  };
  r.readAsText(file);
}

/* ---------------- boot ---------------- */
render();

/* nothing on screen? look for his numbers before showing an empty app */
async function recoverIfEmpty() {
  if (!isEmptyState(state)) return;
  const old = scanOldKeys();
  if (old) {
    state = normalize(old.data);
    save(); render();
    toast('رجّعت بياناتك القديمة');
    return;
  }
  const mirror = await idbGet();
  if (mirror && !isEmptyState(normalize(mirror))) {
    state = normalize(mirror);
    save(); render();
    toast('رجّعت بياناتك من نسخة الجهاز');
    return;
  }
  const s = readSnaps().find(x => x.data && !isEmptyState(normalize(x.data)));
  if (s) {
    state = normalize(s.data);
    save(); render();
    toast('رجّعت آخر نسخة محفوظة');
  }
}
recoverIfEmpty().then(() => { bootDone = true; });
renderIawBar();

window.addEventListener('beforeinstallprompt', e => {
  e.preventDefault();
  deferredPrompt = e;
  if (ui.sheet && (ui.sheet.kind === 'settings' || ui.sheet.kind === 'backup')) paintSheet();
});
window.addEventListener('appinstalled', () => {
  deferredPrompt = null;
  if (ui.sheet && (ui.sheet.kind === 'settings' || ui.sheet.kind === 'backup')) paintSheet();
  toast('اتثبت على الشاشة الرئيسية');
});

let lastReload = 0;
function showUpdateBar() {
  if (document.getElementById('update-bar')) return;
  const b = document.createElement('button');
  b.id = 'update-bar';
  b.className = 'update-bar';
  b.textContent = 'فيه تحديث جديد — اضغط هنا';
  b.addEventListener('click', () => location.reload());
  document.body.appendChild(b);
}

if ('serviceWorker' in navigator) {
  const hadController = !!navigator.serviceWorker.controller;
  let done = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || done) return;
    if (Date.now() - lastReload < 8000) return;
    done = true;
    lastReload = Date.now();
    const sheet = document.getElementById('sheet');
    const busy = (sheet && sheet.classList.contains('on')) ||
      (document.activeElement && /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName));
    if (busy) showUpdateBar(); else location.reload();
  });
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').then(reg => {
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden) reg.update().catch(() => { });
      });
      setInterval(() => reg.update().catch(() => { }), 30 * 60 * 1000);
    }).catch(() => { });
  });
}
