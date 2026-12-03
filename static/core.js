'use strict';
/* ---------- форматирование (единое русское) ---------- */
const $ = id => document.getElementById(id);
const NBSP = ' ';
const NF = [0, 1, 2].map(d => new Intl.NumberFormat('ru-RU', { maximumFractionDigits: d }));
function rnd(x, d) { const m = 10 ** d, r = Math.round(x * m) / m; return r === 0 ? 0 : r; }
const fmt = (x, d = 1) => NF[d].format(rnd(x, d));
const rub = x => fmt(x, 0) + NBSP + '₽';
const sgn = x => x > 0 ? '+' : x < 0 ? '−' : '';
const PP = NBSP + 'п.' + NBSP + 'п.';
const pp = x => { const r = rnd(x, 1); return sgn(r) + fmt(Math.abs(r), 1) + PP; };
const clamp = x => Math.max(0, Math.min(100, x));
const KEYS = ['protein_g', 'fiber_g', 'iron_mg', 'calcium_mg', 'vitamin_c_mg', 'b12_ug'];
const LABELS = { protein_g: 'Белок, г', fiber_g: 'Клетчатка, г', iron_mg: 'Железо, мг', calcium_mg: 'Кальций, мг', vitamin_c_mg: 'Витамин C, мг', b12_ug: 'Витамин B12, мкг' };
const OK = 'optimal_with_numerical_tolerance';
const isOk = s => s === OK;

/* Приводит числа и сокращения в текстах API к единому русскому формату */
function ruText(t) {
  return String(t)
    .replace(/-?\d+(?:\.\d+)?/g, m => {
      const n = Number(m), a = Math.abs(n), neg = n < 0 ? '−' : '';
      if (m.includes('.')) return neg + fmt(a, 1);
      return neg + (a >= 1000 ? fmt(a, 0) : String(a));
    })
    .replace(/ пп/g, PP);
}
function statusText(s) {
  return ({
    [OK]: 'оптимум подтверждён', unreachable: 'цель недостижима', time_limit: 'лимит времени: оптимум не подтверждён',
    solver_failed: 'ошибка решателя', skipped_time_limit: 'не рассчитано: исчерпан лимит времени', error: 'ошибка расчёта',
    not_applicable: 'неприменимо', deterministic_heuristic: 'детерминированный алгоритм'
  })[s] || s;
}

/* ---------- единое состояние приложения ---------- */
const S = {
  scenario: null,          // редактируемый сценарий (см. catalog.js)
  sources: null,           // документ data/nutrition_sources.json
  applied: null, appliedJson: '',   // последние отправленные на расчёт данные
  dirty: false,
  base: null, an: null, cmp: null, st: null,
  target: 90, donation: 5000, donRes: null,
  query: '', sortKey: '', sortDir: 1, expanded: new Set(), rescale: true,
  custom: null
};

/* ---------- DOM-помощники (пользовательский текст — только через textContent) ---------- */
function h(tag, a, ...kids) {
  const e = document.createElement(tag);
  if (a) for (const [n, v] of Object.entries(a)) {
    if (v == null || v === false) continue;
    if (n === 'class') e.className = v;
    else if (n.startsWith('on')) e.addEventListener(n.slice(2), v);
    else e.setAttribute(n, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) e.append(c.nodeType ? c : document.createTextNode(c));
  return e;
}
const NS = 'http://www.w3.org/2000/svg';
function sv(tag, a, ...kids) {
  const e = document.createElementNS(NS, tag);
  if (a) for (const [n, v] of Object.entries(a)) e.setAttribute(n, v);
  for (const c of kids.flat()) if (c != null) e.append(c.nodeType ? c : document.createTextNode(c));
  return e;
}
const info = t => h('span', { class: 'info', tabindex: 0, 'data-tip': t, 'aria-label': t }, '?');
let pending = 0;
function busy(on) { pending = Math.max(0, pending + (on ? 1 : -1)); $('progress').hidden = pending === 0; }
function banner(msg) { const b = $('banner'); if (msg) { b.textContent = msg; b.hidden = false; } else b.hidden = true; }
function skel(e, on) { e.classList.toggle('skeleton', on); }

/* ---------- подсказки (мышь и клавиатура) ---------- */
const tipEl = h('div', { class: 'tip', role: 'tooltip' });
document.body.append(tipEl);
function showTip(t) {
  tipEl.textContent = t.dataset.tip || t.getAttribute('data-tip');
  tipEl.classList.add('on');
  const r = t.getBoundingClientRect(), w = tipEl.offsetWidth, hh = tipEl.offsetHeight;
  const x = Math.min(Math.max(8, r.left + scrollX + r.width / 2 - w / 2), scrollX + innerWidth - w - 8);
  const above = r.top - hh - 10;
  tipEl.style.left = x + 'px';
  tipEl.style.top = (above > 8 ? r.top + scrollY - hh - 10 : r.bottom + scrollY + 10) + 'px';
}
const hideTip = () => tipEl.classList.remove('on');
const tipTarget = e => e.target && e.target.closest ? e.target.closest('[data-tip]') : null;
document.addEventListener('mouseover', e => { const t = tipTarget(e); t ? showTip(t) : hideTip(); });
document.addEventListener('focusin', e => { const t = tipTarget(e); t ? showTip(t) : hideTip(); });
document.addEventListener('focusout', hideTip);
document.addEventListener('scroll', hideTip, { passive: true });
document.addEventListener('keydown', e => { if (e.key === 'Escape') hideTip(); });

/* ---------- бары: общий визуальный язык ---------- */
function bar(o) {
  return h('div', { class: 'bar' + (o.thin ? ' thin' : '') + (o.risk ? ' risk' : '') },
    o.base != null && h('i', { class: 'ghost', 'data-w': clamp(o.base) }),
    h('i', { class: 'fill', 'data-w': clamp(o.after) }),
    o.target != null && h('b', { class: 'tick', style: 'left:' + o.target + '%' }));
}
function grow(root) {
  void root.offsetWidth;   // фиксируем начальную ширину 0, затем запускаем плавный переход
  root.querySelectorAll('[data-w]').forEach(e => { e.style.width = e.dataset.w + '%'; });
}

/* ---------- диалог подтверждения ---------- */
function confirmDialog(title, text, okLabel) {
  const d = $('dlg');
  $('dlgT').textContent = title; $('dlgP').textContent = text; $('dlgOk').textContent = okLabel || 'Подтвердить';
  return new Promise(res => {
    d.returnValue = 'cancel';
    d.addEventListener('close', () => res(d.returnValue === 'ok'), { once: true });
    d.showModal();
  });
}

/* ---------- API ---------- */
async function readError(r) {
  let d = null; try { d = await r.json(); } catch { /* тело не JSON */ }
  if (d && typeof d.detail === 'string') return d.detail;
  if (d && Array.isArray(d.detail) && d.detail[0]) {
    const x = d.detail[0], loc = (x.loc || []).filter(k => k !== 'body').join(' → ');
    return 'Некорректные данные' + (loc ? ' (' + loc + ')' : '') + ': ' + (x.msg || '');
  }
  return r.status === 503 ? 'Решатель не подтвердил оптимум; попробуйте уменьшить каталог.' : 'Ошибка сервера (' + r.status + ').';
}
async function api(path, body, signal) {
  const r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal });
  if (!r.ok) throw new Error(await readError(r));
  return r.json();
}
async function apiGet(path) {
  const r = await fetch(path);
  if (!r.ok) throw new Error(await readError(r));
  return r.json();
}

/* ---------- таблица плана закупок и раскрытие ---------- */
function planTable(purchases, emptyText) {
  if (!purchases || !purchases.length) return h('p', { class: 'note', style: 'margin:4px 0 0' }, emptyText || 'Дополнительные закупки не требуются или невозможны в рамках ограничений.');
  const total = purchases.reduce((s, p) => s + p.cost_rub, 0);
  return h('div', { class: 'scroll' }, h('table', { class: 'plan' },
    h('thead', null, h('tr', null, h('th', null, 'Товар'), h('th', { class: 'r' }, 'Упаковка, г'), h('th', { class: 'r' }, 'Кол-во, шт.'), h('th', { class: 'r' }, 'Сумма, ₽'))),
    h('tbody', null, purchases.map(p => h('tr', null, h('td', null, p.name), h('td', { class: 'r' }, fmt(p.pack_g, 0)), h('td', { class: 'r' }, fmt(p.packs, 0)), h('td', { class: 'r' }, fmt(p.cost_rub, 0))))),
    h('tfoot', null, h('tr', null, h('td', { colspan: 3 }, 'Итого'), h('td', { class: 'r' }, fmt(total, 0))))));
}
let toggleId = 0;
/* Кнопка показывает/скрывает target; содержимое строится лениво при первом раскрытии в host */
function planButton(target, build, host, label) {
  const id = 'pl' + (++toggleId);
  target.id = id; target.hidden = true;
  const b = h('button', { type: 'button', class: 'link', 'aria-expanded': 'false', 'aria-controls': id }, label || 'План');
  b.addEventListener('click', () => {
    const open = target.hidden;
    if (open && !target.dataset.built) { (host || target).append(build()); target.dataset.built = '1'; }
    target.hidden = !open; b.setAttribute('aria-expanded', String(open));
  });
  return b;
}
