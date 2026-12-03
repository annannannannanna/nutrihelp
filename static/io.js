'use strict';
/* Чистые функции без DOM: ограничения полей, CSV (импорт/экспорт), JSON-сценарий, localStorage.
   Требует глобальные KEYS и LABELS (core.js). Тестируется в tests/js/io_test.js. */

/* ---------- допустимые диапазоны (совпадают с валидацией API) ---------- */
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
const MAX_FILE_BYTES = 1024 * 1024;
const ruNum = x => new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 6 }).format(x);
function rangeText(sp) {
  const lo = sp.excl ? 'больше ' + ruNum(sp.min) : 'от ' + ruNum(sp.min);
  return (sp.int ? 'целое ' : 'число ') + lo + ' и не больше ' + ruNum(sp.max);
}
function checkNum(val, sp) {
  if (val == null) return sp.optional ? '' : 'Введите число';
  if (typeof val !== 'number' || !Number.isFinite(val)) return 'Значение не задано или вне допустимого диапазона';
  if (sp.int && !Number.isInteger(val)) return 'Нужно целое число';
  if (val > sp.max || (sp.excl ? val <= sp.min : val < sp.min)) return 'Допустимо: ' + rangeText(sp);
  return '';
}

/* ================= CSV ================= */
const CSV_FIELDS = [
  ['name', 'Название'], ['pack_g', 'Масса упаковки, г'], ['price_rub', 'Цена, ₽'], ['stock', 'Запас, шт.'],
  ['max_buy', 'Максимум к закупке, шт.'], ['max_g_per_person', 'Личный лимит, г/чел'],
  ...KEYS.map(k => [k, LABELS[k] + ' (на упаковку)'])
];
const REQUIRED = CSV_FIELDS.filter(([k]) => k !== 'max_g_per_person').map(([k]) => k);
const labelOf = k => (CSV_FIELDS.find(f => f[0] === k) || [k, k])[1];
const normHead = s => String(s).toLowerCase().replace(/ё/g, 'е').replace(/\(на упаковку\)/g, '').replace(/[\s ]+/g, ' ').replace(/[,.:]/g, '').trim();
const HEAD_ALIASES = (() => {
  const m = {
    name: ['название', 'наименование', 'продукт', 'товар', 'name', 'product'],
    pack_g: ['масса упаковки г', 'масса упаковки', 'вес упаковки г', 'упаковка г', 'pack_g'],
    price_rub: ['цена ₽', 'цена руб', 'цена', 'price_rub', 'price'],
    stock: ['запас шт', 'запас', 'остаток шт', 'остаток', 'stock'],
    max_buy: ['максимум к закупке шт', 'максимум к закупке', 'макс к закупке шт', 'макс к закупке', 'max_buy'],
    max_g_per_person: ['личный лимит г/чел', 'личный лимит', 'лимит г/чел', 'max_g_per_person']
  };
  for (const k of KEYS) m[k] = [normHead(LABELS[k]), k];
  const map = new Map();
  for (const [k, list] of Object.entries(m)) { map.set(normHead(labelOf(k)), k); for (const a of list) map.set(normHead(a), k); }
  return map;
})();
const IGNORED_HEADS = new Set(['источник', 'source']);

function detectDelimiter(text) {
  const cnt = { ';': 0, ',': 0, '\t': 0 };
  let inQ = false;
  for (const c of text) {
    if (c === '"') inQ = !inQ;
    else if (!inQ && (c === '\n' || c === '\r')) { if (cnt[';'] + cnt[','] + cnt['\t'] > 0) break; }
    else if (!inQ && c in cnt) cnt[c]++;
  }
  let best = ';';
  for (const d of [';', '\t', ',']) if (cnt[d] > cnt[best]) best = d;
  return best;
}
/* Разбор CSV: BOM, разделители ; , табуляция, кавычки ("" внутри), переводы строк внутри кавычек. */
function parseCsv(text) {
  if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
  const delim = detectDelimiter(text);
  const rows = [], lines = [];
  let row = [], cell = '', inQ = false, line = 1, rowLine = 1, quoteLine = 1;
  const endRow = () => {
    row.push(cell); cell = '';
    if (row.length > 1 || row[0].trim() !== '') { rows.push(row); lines.push(rowLine); }
    row = []; line++; rowLine = line;
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else inQ = false; }
      else { if (c === '\n') line++; cell += c; }
      continue;
    }
    if (c === '"' && cell === '') { inQ = true; quoteLine = line; }
    else if (c === delim) { row.push(cell); cell = ''; }
    else if (c === '\r') { if (text[i + 1] === '\n') i++; endRow(); }
    else if (c === '\n') endRow();
    else cell += c;
  }
  if (inQ) { const e = new Error('Строка ' + quoteLine + ': не закрыты кавычки'); e.line = quoteLine; throw e; }
  if (cell !== '' || row.length) endRow();
  return { rows, lines, delimiter: delim };
}

/* Запись CSV для русскоязычного Excel: BOM, «;», защита от формул (CSV injection). */
const FORMULA_START = /^[=+\-@\t\r]/;
function csvCell(v) {
  if (v == null) return '';
  if (typeof v === 'number') return Number.isFinite(v) ? String(Math.round(v * 1e6) / 1e6).replace('.', ',') : '';
  if (typeof v === 'boolean') return v ? 'Да' : 'Нет';
  let s = String(v);
  if (FORMULA_START.test(s)) s = "'" + s;
  return /[;"\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
const toCsv = rows => '﻿' + rows.map(r => r.map(csvCell).join(';')).join('\r\n') + '\r\n';
const unguard = s => /^'[=+\-@\t\r]/.test(s) ? s.slice(1) : s;   // обратная операция защиты при импорте

/* ---------- каталог: импорт ---------- */
function parseNum(raw) {
  const s = String(raw).replace(/[\s  ]/g, '').replace(/−/g, '-');
  if (s === '') return { empty: true };
  if (/^-?\d+([.,]\d+)?$/.test(s)) return { v: Number(s.replace(',', '.')) };
  return { bad: true };
}
function parseCatalogCsv(text) {
  const errors = [], warnings = [];
  let parsed;
  try { parsed = parseCsv(text); } catch (e) { return { products: [], errors: [{ line: e.line || 1, field: 'файл', msg: e.message.replace(/^Строка \d+: /, '') }], warnings, delimiter: ';', total: 0 }; }
  const { rows, lines, delimiter } = parsed;
  if (rows.length === 0) return { products: [], errors: [{ line: 1, field: 'файл', msg: 'файл пуст' }], warnings, delimiter, total: 0 };
  const colOf = {}, head = rows[0];
  head.forEach((hname, i) => {
    const n = normHead(hname), k = HEAD_ALIASES.get(n);
    if (k) { if (k in colOf) errors.push({ line: lines[0], field: labelOf(k), msg: 'столбец указан дважды' }); else colOf[k] = i; }
    else if (!IGNORED_HEADS.has(n) && n !== '') warnings.push('Столбец «' + String(hname).trim() + '» не распознан и пропущен');
  });
  const miss = REQUIRED.filter(k => !(k in colOf));
  if (miss.length) errors.push({ line: lines[0], field: 'заголовок', msg: 'нет обязательных столбцов: ' + miss.map(labelOf).join(', ') });
  if (errors.length) return { products: [], errors, warnings, delimiter, total: 0 };
  const body = rows.slice(1);
  if (body.length === 0) return { products: [], errors: [{ line: lines[0], field: 'файл', msg: 'нет строк с продуктами' }], warnings, delimiter, total: 0 };
  if (body.length > MAX_PRODUCTS) return { products: [], errors: [{ line: lines[MAX_PRODUCTS + 1], field: 'файл', msg: 'продуктов больше ' + MAX_PRODUCTS }], warnings, delimiter, total: body.length };
  const products = [], seen = new Map();
  body.forEach((r, bi) => {
    const line = lines[bi + 1], err = (k, msg) => { if (errors.length < 100) errors.push({ line, field: labelOf(k), msg }); };
    const cellOf = k => (r[colOf[k]] == null ? '' : r[colOf[k]]);
    const name = unguard(cellOf('name').trim());
    if (!name) err('name', 'пусто — название обязательно');
    else if (name.length > 100) err('name', 'длиннее 100 символов');
    else if (seen.has(name)) err('name', 'название «' + name + '» уже есть в строке ' + seen.get(name));
    else seen.set(name, line);
    const p = { name, nutrients: {} };
    const num = (k, sp, target) => {
      if (!(k in colOf)) { target[k] = null; return; }   // необязательный столбец отсутствует
      const raw = cellOf(k), n = parseNum(raw);
      if (n.empty) { if (sp.optional) { target[k] = null; return; } err(k, 'пусто — значение обязательно (нули автоматически не подставляются)'); target[k] = NaN; return; }
      if (n.bad) { err(k, 'не число: «' + String(raw).trim().slice(0, 30) + '»'); target[k] = NaN; return; }
      const e = checkNum(n.v, sp); if (e) err(k, e + ' (указано ' + String(raw).trim() + ')');
      target[k] = n.v;
    };
    for (const k of ['pack_g', 'price_rub', 'stock', 'max_buy', 'max_g_per_person']) num(k, SPEC[k], p);
    for (const k of KEYS) num(k, SPEC.nutrient, p.nutrients);
    products.push(p);
  });
  return { products: errors.length ? [] : products, errors, warnings, delimiter, total: body.length };
}
const srcText = p => p && p.src && !p.modified ? 'USDA FDC ' + p.src.fdc_id : p && p.src ? 'Пользовательские данные (изменено; исходно USDA FDC ' + p.src.fdc_id + ')' : 'Пользовательские данные';
function rowsCatalog(products) {
  return [[...CSV_FIELDS.map(f => f[1]), 'Источник'],
    ...products.map(p => [p.name, p.pack_g, p.price_rub, p.stock, p.max_buy, p.max_g_per_person, ...KEYS.map(k => p.nutrients[k]), srcText(p)])];
}
function rowsTemplate() {
  return [CSV_FIELDS.map(f => f[1]), ['Пример продукта (замените или удалите строку)', 500, 100, 0, 100, null, 12, 3, 2, 120, 0, 0]];
}

/* ---------- экспорт результатов (только по подтверждённым данным; проверка актуальности — в интерфейсе) ---------- */
const r2 = x => (x == null || !Number.isFinite(x)) ? null : Math.round(x * 100) / 100;
const planText = pu => (pu && pu.length ? pu.map(p => p.name + ' × ' + p.packs).join('; ') : '');
const OKS = 'optimal_with_numerical_tolerance';
const STATUS_RU = {
  [OKS]: 'оптимум подтверждён', unreachable: 'цель недостижима', time_limit: 'лимит времени: оптимум не подтверждён',
  solver_failed: 'ошибка решателя', skipped_time_limit: 'не рассчитано: исчерпан лимит времени', error: 'ошибка расчёта',
  not_applicable: 'неприменимо', deterministic_heuristic: 'детерминированный алгоритм'
};
const stRu = s => STATUS_RU[s] || String(s);
function rowsPlan(purchases) {
  const total = purchases.reduce((s, p) => s + p.cost_rub, 0);
  return [['Товар', 'Масса упаковки, г', 'Количество, шт.', 'Сумма, ₽'],
    ...purchases.map(p => [p.name, p.pack_g, p.packs, p.cost_rub]), ['Итого', null, null, total]];
}
function rowsDonationPlan(base, don, donation) {
  const m = new Map();
  for (const p of base) m.set(p.name, { pack: p.pack_g, a: p.packs, b: 0, c: 0 });
  for (const p of don) { const e = m.get(p.name) || { pack: p.pack_g, a: 0, b: 0, c: 0 }; e.b = p.packs; e.c = p.cost_rub; m.set(p.name, e); }
  const rows = [...m].map(([n, e]) => [n, e.pack, e.a, e.b, e.b - e.a, e.c, donation]);
  return [['Товар', 'Масса упаковки, г', 'Количество без пожертвования, шт.', 'Количество с пожертвованием, шт.', 'Изменение, шт.', 'Сумма с пожертвованием, ₽', 'Пожертвование, ₽'],
    ...rows, ['Итого', null, null, null, null, rows.reduce((s, r) => s + r[5], 0), donation]];
}
function rowsAnalytics(an) {
  const head = ['Раздел', 'Параметр', 'Бюджет, ₽', 'Стоимость закупок, ₽', 'Мин. покрытие, %', 'Среднее покрытие, %', 'Не хватает до цели, ₽', 'Запас бюджета, ₽', 'Статус', 'План закупок'];
  const rows = [];
  for (const b of an.budget_analysis) {
    const ok = b.status === OKS && b.min_coverage_pct != null;
    rows.push(['Бюджетный сценарий', b.budget_percent + '% текущего бюджета', b.budget_rub, ok ? b.spent_rub : null, ok ? b.min_coverage_pct : null, ok ? b.avg_coverage_pct : null, null, ok ? b.remaining_rub : null, stRu(b.status), ok ? planText(b.purchases) : '']);
  }
  for (const f of an.minimum_funding) {
    const ok = f.status === OKS && f.min_cost_rub != null;
    rows.push(['Минимальная стоимость цели', 'Цель ' + f.target_level_pct + '%', f.current_budget_rub, ok ? f.min_cost_rub : null, ok ? f.achieved_min_coverage_pct : null, ok ? f.avg_coverage_pct : null, ok ? f.funding_gap_rub : null, ok ? f.budget_surplus_rub : null, stRu(f.status), ok ? planText(f.purchases) : '']);
  }
  return [head, ...rows];
}
function rowsStress(st, target) {
  const base = st.baseline, fund = Object.fromEntries(st.resilience.restoration_funding.map(f => [f.id, f]));
  const head = ['Сценарий', 'Изменение цен, %', 'Изменение бюджета, %', 'Недоступные продукты', 'Бюджет сценария, ₽', 'Потрачено, ₽', 'Мин. покрытие, %', 'Среднее покрытие, %', 'Изменение мин. покрытия к исходному, п. п.', 'Цель, %', 'Цель достигнута', 'Нужно дополнительно до цели, ₽', 'Статус', 'План закупок'];
  const rows = [['Исходный сценарий', 0, 0, '', base.budget_rub, base.spent_rub, base.min_coverage_pct, base.avg_coverage_pct, 0, target, base.min_coverage_pct >= target ? 'Да' : 'Нет', null, stRu(base.status), planText(base.purchases)]];
  for (const x of st.scenarios) {
    const ch = x.changes || {}, ok = x.status === OKS && x.min_coverage_pct != null;
    const f = fund[x.id];
    const goal = !ok ? '' : x.min_coverage_pct >= target ? 'Да' : f && f.status === 'unreachable' ? 'Недостижима' : 'Нет';
    rows.push([x.name, ch.price_change_pct, ch.budget_change_pct, (ch.unavailable_products || []).join('; '), ok ? x.budget_rub : (ch.budget_rub_after == null ? null : ch.budget_rub_after),
      ok ? x.spent_rub : null, ok ? x.min_coverage_pct : null, ok ? x.avg_coverage_pct : null, ok ? x.delta_min_pp : null, target, goal,
      ok && f && f.additional_funding_rub != null ? f.additional_funding_rub : null, stRu(x.status), ok ? planText(x.purchases) : (x.message || '')]);
  }
  return [head, ...rows];
}
function rowsCompare(cmp) {
  const d = Object.fromEntries(cmp.differences.map(x => [x.baseline, x]));
  const head = ['Метод', 'Потрачено, ₽', 'Остаток бюджета, ₽', 'Мин. покрытие, %', 'Среднее покрытие, %', ...KEYS.map(k => LABELS[k] + ', % покрытия'), 'Оптимизация выше по мин. покрытию, п. п.', 'Статус', 'План закупок'];
  return [head, ...cmp.strategies.map(s => {
    const ok = s.status === OKS || s.status === 'deterministic_heuristic';
    return [s.name, ok ? s.spent_rub : null, ok ? s.remaining_rub : null, ok ? s.min_coverage_pct : null, ok ? s.avg_coverage_pct : null,
      ...KEYS.map((k, i) => ok ? s.nutrients[i].capped_coverage_pct : null), d[s.id] ? d[s.id].min_diff_pp : null, stRu(s.status), ok ? planText(s.purchases) : ''];
  })];
}

/* ================= сценарий JSON ================= */
const SCENARIO_FORMAT = 'nutrihelp-impact-scenario', SCENARIO_VERSION = 1, STORE_KEY = 'nutrihelp.scenario.v1';
function cleanSource(s) {
  if (!s || typeof s !== 'object') return null;
  const ok = Number.isInteger(s.fdc_id) && typeof s.url === 'string' && s.url.startsWith('https://fdc.nal.usda.gov/') && s.url.length < 300 &&
    typeof s.usda_description === 'string' && s.per_100g && typeof s.per_100g === 'object';
  if (!ok) return null;
  const per = {};
  for (const k of KEYS) { const a = s.per_100g[k] && s.per_100g[k].amount; if (!Number.isFinite(a)) return null; per[k] = { amount: a }; }
  return { fdc_id: s.fdc_id, url: s.url, usda_description: s.usda_description.slice(0, 300), publication_date: String(s.publication_date || '').slice(0, 20),
    edible_fraction: Number.isFinite(s.edible_fraction) ? s.edible_fraction : 1, assumption: String(s.assumption || '').slice(0, 600), per_100g: per };
}
function serializeScenario(sc, extra) {
  const e = extra || {};
  const out = {
    format: SCENARIO_FORMAT, version: SCENARIO_VERSION, saved_at: e.savedAt || new Date().toISOString(),
    scenario: {
      people: sc.people, days: sc.days, budget_rub: sc.budget_rub, targets_per_person_day: { ...sc.targets },
      products: sc.products.map(p => ({ name: p.name.trim(), pack_g: p.pack_g, price_rub: p.price_rub, stock: p.stock, max_buy: p.max_buy,
        max_g_per_person: p.max_g_per_person == null ? null : p.max_g_per_person, nutrients: { ...p.nutrients },
        source: p.src ? cleanSource(p.src) : null, user_modified: !!p.modified }))
    },
    target_level_pct: e.target, donation_rub: e.donation
  };
  if (sc.default_max_g_per_person != null) out.scenario.default_max_g_per_person = sc.default_max_g_per_person;
  return out;
}
function parseScenarioJson(text) {
  const bad = msg => ({ ok: false, errors: [msg] });
  if (typeof text !== 'string' || text.length > 2 * MAX_FILE_BYTES) return bad('файл пуст или слишком большой');
  let d;
  try { d = JSON.parse(text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text); } catch { return bad('файл повреждён: это не корректный JSON'); }
  if (!d || typeof d !== 'object' || d.format !== SCENARIO_FORMAT) return bad('это не файл сценария NutriHelp Impact');
  if (!Number.isInteger(d.version) || d.version < 1) return bad('не указана версия формата');
  if (d.version > SCENARIO_VERSION) return bad('файл создан более новой версией формата (' + d.version + '); эта версия поддерживает до ' + SCENARIO_VERSION);
  const s = d.scenario, errors = [], warnings = [];
  if (!s || typeof s !== 'object') return bad('нет данных сценария');
  const chk = (v, sp, where) => { const e = checkNum(v, sp); if (e) errors.push(where + ': ' + e); };
  chk(s.people, SPEC.people, 'Количество людей'); chk(s.days, SPEC.days, 'Дней помощи'); chk(s.budget_rub, SPEC.budget_rub, 'Бюджет');
  if (s.default_max_g_per_person != null) chk(s.default_max_g_per_person, SPEC.default_max_g_per_person, 'Общий лимит');
  const tg = s.targets_per_person_day;
  if (!tg || typeof tg !== 'object') errors.push('нет целевых показателей'); else for (const k of KEYS) chk(tg[k], SPEC.target, 'Цель «' + LABELS[k] + '»');
  if (!Array.isArray(s.products) || !s.products.length) errors.push('нет продуктов');
  else if (s.products.length > MAX_PRODUCTS) errors.push('продуктов больше ' + MAX_PRODUCTS);
  const products = [], names = new Set();
  if (Array.isArray(s.products) && s.products.length <= MAX_PRODUCTS) s.products.forEach((p, i) => {
    const w = 'Продукт №' + (i + 1);
    if (!p || typeof p !== 'object') { errors.push(w + ': неверный формат'); return; }
    const name = typeof p.name === 'string' ? p.name.trim() : '';
    if (!name || name.length > 100) errors.push(w + ': название обязательно, до 100 символов'); else if (names.has(name)) errors.push(w + ': название «' + name + '» повторяется'); else names.add(name);
    for (const k of ['pack_g', 'price_rub', 'stock', 'max_buy']) chk(p[k], SPEC[k], w + ', ' + SPEC[k].label.toLowerCase());
    if (p.max_g_per_person != null) chk(p.max_g_per_person, SPEC.max_g_per_person, w + ', личный лимит');
    const nut = p.nutrients && typeof p.nutrients === 'object' ? p.nutrients : {};
    for (const k of KEYS) chk(nut[k], SPEC.nutrient, w + ', ' + LABELS[k]);
    const src = p.source == null ? null : cleanSource(p.source);
    if (p.source != null && !src) warnings.push(w + ': сведения об источнике некорректны и отброшены (продукт считается пользовательским)');
    products.push({ name, pack_g: p.pack_g, price_rub: p.price_rub, stock: p.stock, max_buy: p.max_buy, max_g_per_person: p.max_g_per_person == null ? null : p.max_g_per_person,
      nutrients: Object.fromEntries(KEYS.map(k => [k, nut[k]])), src, modified: !!p.user_modified });
  });
  if (errors.length) return { ok: false, errors: errors.slice(0, 30) };
  const tp = d.target_level_pct, dn = d.donation_rub;
  return { ok: true, warnings, data: {
    savedAt: typeof d.saved_at === 'string' ? d.saved_at.slice(0, 40) : '',
    target: [70, 80, 90, 100].includes(tp) ? tp : null, donation: Number.isFinite(dn) && dn >= 0 && dn <= 1e6 ? Math.round(dn) : null,
    scenario: { people: s.people, days: s.days, budget_rub: s.budget_rub, default_max_g_per_person: s.default_max_g_per_person == null ? null : s.default_max_g_per_person,
      targets: Object.fromEntries(KEYS.map(k => [k, tg[k]])), products } } };
}

/* Маркировку USDA получает только продукт, чья запись совпала с эталонным справочником (data/nutrition_sources.json);
   значения, не согласованные с USDA × масса упаковки, помечаются как изменённые пользователем. Без эталона источник не присваивается. */
function reconcileSource(p, doc) {
  if (!p.src || !doc || !Array.isArray(doc.products)) return { src: null, modified: false };
  const ref = doc.products.find(x => x.fdc_id === p.src.fdc_id && x.url === p.src.url && x.usda_description === p.src.usda_description);
  if (!ref || !ref.per_100g) return { src: null, modified: false };
  const f = Number.isFinite(ref.edible_fraction) ? ref.edible_fraction : 1;
  let modified = !!p.modified;
  for (const k of KEYS) {
    const exp = ref.per_100g[k].amount * p.pack_g * f / 100;
    if (!(Math.abs(p.nutrients[k] - exp) <= 0.0025 + 0.001 * Math.abs(exp))) modified = true;
  }
  return { src: ref, modified };
}

/* ---------- localStorage (с обработкой недоступности, переполнения и повреждения) ---------- */
function storageSave(store, obj) {
  if (!store) return { ok: false, error: 'unavailable' };
  try { store.setItem(STORE_KEY, JSON.stringify(obj)); return { ok: true }; }
  catch (e) { return { ok: false, error: e && /quota/i.test(e.name + e.message) ? 'quota' : 'unavailable' }; }
}
function storageLoad(store) {
  if (!store) return { ok: false, error: 'unavailable' };
  let raw;
  try { raw = store.getItem(STORE_KEY); } catch { return { ok: false, error: 'unavailable' }; }
  if (raw == null) return { ok: true, empty: true };
  const r = parseScenarioJson(raw);
  return r.ok ? { ok: true, data: r.data, warnings: r.warnings } : { ok: false, error: 'corrupt', errors: r.errors };
}
function storageClear(store) { try { if (store) store.removeItem(STORE_KEY); return true; } catch { return false; } }
