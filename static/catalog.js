'use strict';
/* Сценарий, каталог продуктов, валидация и управление остатками.
   Единый источник правды — S.scenario; в API уходит только toPayload(). */

const SPEC = {
  people: { min: 1, max: 10000, int: true, label: 'Количество людей' },
  days: { min: 1, max: 365, int: true, label: 'Дней помощи' },
  budget_rub: { min: 0, max: 1e8, int: true, label: 'Бюджет' },
  target: { min: 0, max: 1e8, excl: true, label: 'Цель' },
  default_max_g_per_person: { min: 0, max: 1e8, excl: true, optional: true, label: 'Общий лимит' },
  pack_g: { min: 1, max: 100000, int: true, label: 'Масса упаковки' },
  price_rub: { min: 1, max: 1000000, int: true, label: 'Цена' },
  stock: { min: 0, max: 100000, int: true, label: 'Запас' },
  max_buy: { min: 0, max: 100000, int: true, label: 'Максимум к закупке' },
  max_g_per_person: { min: 0, max: 1e8, excl: true, optional: true, label: 'Личный лимит' },
  nutrient: { min: 0, max: 1e8, label: 'Пищевая ценность' }
};
const MAX_PRODUCTS = 100;
let UID = 0;

function rangeText(sp) {
  const lo = sp.excl ? 'больше ' + fmt(sp.min, 0) : 'от ' + fmt(sp.min, 0);
  return (sp.int ? 'целое ' : 'число ') + lo + ' и не больше ' + fmt(sp.max, 0);
}
function checkNum(val, sp) {
  if (val == null) return sp.optional ? '' : 'Введите число';
  if (typeof val !== 'number' || !Number.isFinite(val)) return 'Значение не задано или вне допустимого диапазона';
  if (sp.int && !Number.isInteger(val)) return 'Нужно целое число';
  if (val > sp.max || (sp.excl ? val <= sp.min : val < sp.min)) return 'Допустимо: ' + rangeText(sp);
  return '';
}
function nameError(p) {
  const n = (p.name || '').trim();
  if (!n) return 'Введите название';
  if (n.length > 100) return 'Не длиннее 100 символов';
  if (S.scenario.products.some(q => q !== p && (q.name || '').trim() === n)) return 'Название уже используется';
  return '';
}

/* ---------- загрузка / сериализация ---------- */
function loadScenario(tpl, sources) {
  const byName = new Map(((sources && sources.products) || []).map(x => [x.product, x]));
  S.sources = sources || null;
  S.scenario = {
    people: tpl.people, days: tpl.days, budget_rub: tpl.budget_rub,
    default_max_g_per_person: tpl.default_max_g_per_person == null ? null : tpl.default_max_g_per_person,
    targets: { ...tpl.targets_per_person_day },
    products: tpl.products.map(p => ({
      uid: ++UID, name: p.name, pack_g: p.pack_g, price_rub: p.price_rub, stock: p.stock, max_buy: p.max_buy,
      max_g_per_person: p.max_g_per_person == null ? null : p.max_g_per_person,
      nutrients: { ...p.nutrients }, src: byName.get(p.name) || null, modified: false
    }))
  };
  S.expanded = new Set(); S.query = ''; S.sortKey = ''; S.sortDir = 1;
}
function toPayload() {
  const s = S.scenario;
  const out = {
    people: s.people, days: s.days, budget_rub: s.budget_rub, targets_per_person_day: { ...s.targets },
    products: s.products.map(p => {
      const o = { name: p.name.trim(), pack_g: p.pack_g, price_rub: p.price_rub, stock: p.stock, max_buy: p.max_buy, nutrients: { ...p.nutrients } };
      if (p.max_g_per_person != null) o.max_g_per_person = p.max_g_per_person;
      return o;
    })
  };
  if (s.default_max_g_per_person != null) out.default_max_g_per_person = s.default_max_g_per_person;
  return out;
}
function validateScenario() {
  const s = S.scenario, errs = [];
  const chk = (v, sp, where) => { const e = checkNum(v, sp); if (e) errs.push(where + ': ' + e); };
  chk(s.people, SPEC.people, 'Количество людей'); chk(s.days, SPEC.days, 'Дней помощи'); chk(s.budget_rub, SPEC.budget_rub, 'Бюджет');
  chk(s.default_max_g_per_person, SPEC.default_max_g_per_person, 'Общий лимит');
  for (const k of KEYS) chk(s.targets[k], SPEC.target, 'Цель «' + LABELS[k] + '»');
  if (!s.products.length) errs.push('Добавьте хотя бы один продукт');
  for (const p of s.products) {
    const w = '«' + (p.name.trim() || 'без названия') + '»';
    const ne = nameError(p); if (ne) errs.push('Продукт ' + w + ': ' + ne);
    for (const k of ['pack_g', 'price_rub', 'stock', 'max_buy', 'max_g_per_person']) chk(p[k], SPEC[k], w + ', ' + SPEC[k].label.toLowerCase());
    for (const k of KEYS) chk(p.nutrients[k], SPEC.nutrient, w + ', ' + LABELS[k]);
  }
  return errs;
}
function showErrors(errs) {
  const box = $('scenarioErrors');
  if (!errs.length) { box.hidden = true; box.replaceChildren(); return; }
  box.hidden = false;
  box.replaceChildren('Исправьте значения, чтобы выполнить расчёт:', h('ul', null, errs.slice(0, 8).map(e => h('li', null, e)), errs.length > 8 ? h('li', null, 'и ещё ' + (errs.length - 8) + '…') : null));
}
function markDirty() {
  if (!S.scenario) return;
  S.dirty = JSON.stringify(toPayload()) !== S.appliedJson;
  $('dirtyNote').hidden = !S.dirty; $('navApply').hidden = !S.dirty;
}

/* ---------- числовые поля ---------- */
function numInput(obj, key, spec, attrs) {
  const i = h('input', Object.assign({ type: 'number', step: spec.int ? 1 : 'any', min: spec.min, max: spec.max, inputmode: spec.int ? 'numeric' : 'decimal' }, attrs || {}));
  i.value = obj[key] == null ? '' : obj[key];
  i.addEventListener('input', () => {
    const raw = i.value.trim();
    const val = raw === '' ? (spec.optional ? null : NaN) : Number(raw);
    const err = checkNum(val, spec);
    i.setAttribute('aria-invalid', err ? 'true' : 'false'); i.title = err;
    obj[key] = err ? NaN : val;
    markDirty();
  });
  return i;
}

/* ---------- параметры сценария ---------- */
function renderParams() {
  const s = S.scenario;
  $('pPeople').replaceChildren(numInput(s, 'people', SPEC.people, { 'aria-label': 'Количество людей', id: 'inPeople' }));
  $('pDays').replaceChildren(numInput(s, 'days', SPEC.days, { 'aria-label': 'Дней помощи' }));
  $('pBudget').replaceChildren(numInput(s, 'budget_rub', SPEC.budget_rub, { 'aria-label': 'Бюджет, рублей' }));
  $('pDefLimit').replaceChildren(numInput(s, 'default_max_g_per_person', SPEC.default_max_g_per_person, { 'aria-label': 'Общий лимит, граммов на человека', placeholder: 'нет' }));
  $('targets').replaceChildren(...KEYS.map(k => h('label', { class: 'pfield' }, LABELS[k], numInput(s.targets, k, SPEC.target, { 'aria-label': 'Цель: ' + LABELS[k] }))));
}

/* ---------- каталог ---------- */
const HEAD = [['name', 'Продукт'], ['pack_g', 'Упаковка, г'], ['price_rub', 'Цена, ₽'], ['stock', 'Запас, шт.'], ['max_buy', 'Макс. к закупке, шт.'], ['max_g_per_person', 'Личный лимит, г/чел'], [null, '']];
function renderHead() {
  $('catHead').replaceChildren(...HEAD.map(([k, t]) => {
    const th = h('th', k && k !== 'max_g_per_person' ? { 'aria-sort': S.sortKey === k ? (S.sortDir > 0 ? 'ascending' : 'descending') : null } : null);
    if (k && k !== 'max_g_per_person') th.append(h('button', { type: 'button', title: 'Сортировать', onclick: () => { if (S.sortKey === k) S.sortDir = -S.sortDir; else { S.sortKey = k; S.sortDir = 1; } renderHead(); renderCatalog(); } }, t));
    else th.textContent = t;
    return th;
  }));
}
function visibleProducts() {
  const q = S.query.trim().toLowerCase();
  let a = S.scenario.products.filter(p => !q || p.name.toLowerCase().includes(q));
  const k = S.sortKey;
  if (k) a = [...a].sort((x, y) => {
    if (k === 'name') return x.name.localeCompare(y.name, 'ru') * S.sortDir;
    const A = Number.isFinite(x[k]) ? x[k] : -1, B = Number.isFinite(y[k]) ? y[k] : -1;
    return (A - B) * S.sortDir;
  });
  return a;
}
function badge(p) {
  if (p.src && !p.modified) return h('a', { class: 'badge usda', href: p.src.url, target: '_blank', rel: 'noopener', title: p.src.usda_description + ' · опубликовано ' + p.src.publication_date }, 'USDA FDC ' + p.src.fdc_id);
  if (p.src) return h('span', { class: 'badge user', title: 'Исходно USDA FDC ' + p.src.fdc_id + ', значения изменены вами' }, 'Пользовательские данные (изменено)');
  return h('span', { class: 'badge user', title: 'Источник USDA не указан' }, 'Пользовательские данные');
}
function refreshBadge(p) { const host = document.querySelector('[data-badge="' + p.uid + '"]'); if (host) host.replaceChildren(badge(p)); }
function catMsg(t) { $('catalogMsg').textContent = t || ''; }

function rescaleNutrients(p, oldPack, newPack) {
  const f = newPack / oldPack;
  for (const k of KEYS) p.nutrients[k] = Math.round(p.nutrients[k] * f * 1000) / 1000;
}
function per100(p, k) { const v = p.nutrients[k], g = p.pack_g; return Number.isFinite(v) && Number.isFinite(g) && g > 0 ? v / g * 100 : null; }

function productRow(p) {
  const nm = h('input', { type: 'text', class: 'nm-in', maxlength: 100, 'aria-label': 'Название продукта', 'data-uid': p.uid });
  nm.value = p.name;
  nm.addEventListener('input', () => { p.name = nm.value; refreshNames(); markDirty(); });
  const pack = numInput(p, 'pack_g', SPEC.pack_g, { 'aria-label': p.name + ': масса упаковки, г' });
  pack.dataset.prev = String(p.pack_g);
  pack.addEventListener('change', () => {
    const prev = Number(pack.dataset.prev), now = p.pack_g;
    if (!Number.isFinite(now) || !Number.isFinite(prev) || now === prev) return;
    if (S.rescale) { rescaleNutrients(p, prev, now); catMsg('«' + p.name + '»: состав пересчитан пропорционально массе (× ' + fmt(now / prev, 2) + '). На 100 г значения прежние.'); }
    else catMsg('«' + p.name + '»: масса изменена, состав на упаковку не пересчитывался.');
    pack.dataset.prev = String(now);
    markDirty(); if (S.expanded.has(p.uid)) renderCatalog();
  });
  const open = S.expanded.has(p.uid);
  const tr = h('tr', { 'data-uid': p.uid },
    h('td', null, nm, h('div', { 'data-badge': p.uid }, badge(p))),
    h('td', null, pack),
    h('td', null, numInput(p, 'price_rub', SPEC.price_rub, { 'aria-label': p.name + ': цена, ₽' })),
    h('td', null, numInput(p, 'stock', SPEC.stock, { 'aria-label': p.name + ': запас, шт.' })),
    h('td', null, numInput(p, 'max_buy', SPEC.max_buy, { 'aria-label': p.name + ': максимум к закупке, шт.' })),
    h('td', null, numInput(p, 'max_g_per_person', SPEC.max_g_per_person, { 'aria-label': p.name + ': личный лимит, г на человека', placeholder: 'нет' })),
    h('td', null, h('div', { class: 'acts' },
      h('button', { type: 'button', class: 'link', 'aria-expanded': String(open), onclick: () => { open ? S.expanded.delete(p.uid) : S.expanded.add(p.uid); renderCatalog(); } }, 'Состав'),
      h('button', { type: 'button', class: 'link', style: 'color:var(--risk)', disabled: S.scenario.products.length <= 1, onclick: () => deleteProduct(p) }, 'Удалить'))));
  const out = [tr];
  if (open) out.push(detailRow(p));
  return out;
}
function refreshNames() {
  for (const i of document.querySelectorAll('input.nm-in')) {
    const p = S.scenario.products.find(x => String(x.uid) === i.dataset.uid); if (!p) continue;
    const e = nameError(p); i.setAttribute('aria-invalid', e ? 'true' : 'false'); i.title = e;
  }
}
function detailRow(p) {
  const src = p.src;
  const nut = h('div', { class: 'ngrid' }, KEYS.map(k => {
    const d = h('small', null, '');
    const upd = () => { const v = per100(p, k); d.textContent = 'на 100 г: ' + (v == null ? '—' : fmt(v, 2)); };
    const i = numInput(p.nutrients, k, SPEC.nutrient, { 'aria-label': p.name + ': ' + LABELS[k] + ' на упаковку' });
    i.addEventListener('input', () => { if (!p.modified) { p.modified = true; refreshBadge(p); } upd(); });
    upd();
    return h('label', null, LABELS[k] + ' (на упаковку)', i, d);
  }));
  let right;
  if (src) {
    right = h('div', { class: 'srcbox' }, h('h4', null, 'Источник'),
      h('div', null, h('a', { href: src.url, target: '_blank', rel: 'noopener' }, 'USDA FDC ' + src.fdc_id), ' · ', src.usda_description, ' · опубликовано ' + src.publication_date),
      h('div', { style: 'margin-top:6px' }, src.assumption),
      h('div', { style: 'margin-top:6px' }, p.modified ? 'Значения изменены вами и считаются пользовательскими данными; значения USDA ниже — для справки.' : 'Значения на упаковку = USDA на 100 г × масса упаковки × доля съедобной части (' + fmt(src.edible_fraction, 2) + ').'),
      h('table', null, h('thead', null, h('tr', null, h('th', null, 'Нутриент'), h('th', { class: 'r' }, 'USDA на 100 г'))),
        h('tbody', null, KEYS.map(k => h('tr', null, h('td', null, LABELS[k]), h('td', { class: 'r' }, fmt(src.per_100g[k].amount, 2)))))));
  } else {
    right = h('div', { class: 'srcbox' }, h('h4', null, 'Источник'), 'Пользовательские данные: значения введены вами и не проверяются по справочникам. Источник USDA не указан.');
  }
  return h('tr', { class: 'detail-row' }, h('td', { colspan: 7 }, h('div', { class: 'detail' }, h('div', null, h('h4', null, 'Пищевая ценность на упаковку ' + (Number.isFinite(p.pack_g) ? fmt(p.pack_g, 0) + ' г' : '')), nut), right)));
}
function renderCatalog() {
  const rows = visibleProducts();
  const body = $('catBody');
  body.replaceChildren(...(rows.length ? rows.flatMap(productRow) : [h('tr', null, h('td', { colspan: 7 }, S.query ? 'Ничего не найдено по запросу.' : 'Каталог пуст.'))]));
  refreshNames();
  $('catAdd').disabled = S.scenario.products.length >= MAX_PRODUCTS;
}
async function deleteProduct(p) {
  if (S.scenario.products.length <= 1) return;
  const ok = await confirmDialog('Удалить продукт?', '«' + p.name + '» будет удалён из сценария (после применения изменений он исчезнет из расчётов).', 'Удалить');
  if (!ok) return;
  S.scenario.products = S.scenario.products.filter(x => x !== p); S.expanded.delete(p.uid);
  catMsg('Продукт удалён.'); renderCatalog(); markDirty();
}
function addProduct() {
  if (S.scenario.products.length >= MAX_PRODUCTS) return;
  let n = 1, name = 'Новый продукт';
  while (S.scenario.products.some(x => x.name.trim() === name)) name = 'Новый продукт ' + (++n);
  const p = { uid: ++UID, name, pack_g: 500, price_rub: 100, stock: 0, max_buy: 100, max_g_per_person: null, nutrients: Object.fromEntries(KEYS.map(k => [k, 0])), src: null, modified: false };
  S.scenario.products.push(p); S.expanded.add(p.uid); S.query = ''; $('catQuery').value = '';
  renderCatalog(); markDirty();
  catMsg('Продукт добавлен. Заполните пищевую ценность на упаковку: по умолчанию там нули, и такой продукт не будет покупаться.');
  const i = document.querySelector('input.nm-in[data-uid="' + p.uid + '"]'); if (i) { i.focus(); i.select(); }
}
async function restoreDemo() {
  const ok = await confirmDialog('Восстановить демо-сценарий?', 'Все ваши изменения параметров и каталога будут потеряны, расчёты выполнятся заново для демонстрационных данных.', 'Восстановить');
  if (!ok) return false;
  const [tpl, src] = await Promise.all([apiGet('/api/demo'), apiGet('/api/sources').catch(() => null)]);
  loadScenario(tpl, src);
  S.custom = null;
  renderParams(); renderHead(); renderCatalog(); showErrors([]); $('catQuery').value = '';
  catMsg('Демонстрационный сценарий восстановлен.');
  return true;
}
function initCatalogControls() {
  $('catQuery').addEventListener('input', e => { S.query = e.target.value; renderCatalog(); });
  $('catAdd').addEventListener('click', addProduct);
  $('rescaleToggle').addEventListener('change', e => { S.rescale = e.target.checked; catMsg(S.rescale ? 'Состав будет пересчитываться при смене массы упаковки.' : 'Состав не будет пересчитываться при смене массы — следите за согласованностью сами.'); });
}
