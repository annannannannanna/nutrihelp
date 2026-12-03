/* Тесты static/io.js. Выполняются в JavaScriptCore (osascript -l JavaScript) через tests/test_io_js.py.
   Тело функции: перед ним подставляются KEYS, LABELS и содержимое io.js; в конце возвращается JSON {passed, failed}. */
const results = { passed: 0, failed: [] };
function t(name, fn) { try { fn(); results.passed++; } catch (e) { results.failed.push(name + ': ' + (e && e.message || e)); } }
function eq(a, b, msg) { const x = JSON.stringify(a), y = JSON.stringify(b); if (x !== y) throw new Error((msg || 'не равно') + ': ' + x + ' != ' + y); }
function ok(c, msg) { if (!c) throw new Error(msg || 'ожидалось истинное значение'); }
const HEAD = rowsTemplate()[0].join(';');
const good = (name, extra) => name + ';900;110;25;100;;110,5;70;20;160;0;0' + (extra || '');

/* ---------- CSV: разбор ---------- */
t('BOM и разделитель ;', () => { const r = parseCsv('﻿a;b\r\n1;2\r\n'); eq(r.rows, [['a', 'b'], ['1', '2']]); eq(r.delimiter, ';'); });
t('разделитель , и кавычки', () => { const r = parseCsv('a,b\n"x, y","он сказал ""да"""\n'); eq(r.rows[1], ['x, y', 'он сказал "да"']); eq(r.delimiter, ','); });
t('перенос строки внутри кавычек и номера строк', () => { const r = parseCsv('a;b\n"1\n2";3\n4;5'); eq(r.rows[1], ['1\n2', '3']); eq(r.lines, [1, 2, 4]); });
t('незакрытые кавычки — ошибка со строкой', () => { try { parseCsv('a;b\n"x;1\n'); ok(false, 'нет ошибки'); } catch (e) { ok(/Строка 2/.test(e.message), e.message); } });
t('пустые строки пропускаются, одиночный CR', () => { eq(parseCsv('a;b\r\r1;2\r').rows, [['a', 'b'], ['1', '2']]); });

/* ---------- CSV: запись и защита от формул ---------- */
t('BOM, ;, CRLF, десятичная запятая', () => { const s = toCsv([['Название', 'x'], ['Рис', 1.5]]); ok(s.charCodeAt(0) === 0xFEFF); eq(s.slice(1), 'Название;x\r\nРис;1,5\r\n'); });
t('защита от CSV injection', () => {
  for (const bad of ['=1+1', '+SUM(A1)', '-2+3', '@cmd', '\t=x', '\r=x', "=HYPERLINK(\"http://x\")"]) {
    const c = csvCell(bad); ok(c.replace(/^"/, '').startsWith("'"), bad + ' -> ' + c);
  }
  eq(csvCell('Гречка'), 'Гречка'); eq(csvCell(-5), '-5');   // число не строка: не экранируется
});
t('квотирование ; " и переводов строк', () => { eq(csvCell('a;b'), '"a;b"'); eq(csvCell('a"b'), '"a""b"'); eq(csvCell('a\nb'), '"a\nb"'); });
t('NaN/null/boolean', () => { eq(csvCell(NaN), ''); eq(csvCell(null), ''); eq(csvCell(true), 'Да'); });

/* ---------- импорт каталога ---------- */
t('валидный файл (;, десятичная запятая)', () => {
  const r = parseCatalogCsv('﻿' + HEAD + '\r\n' + good('Гречка') + '\r\n');
  eq(r.errors, []); eq(r.products.length, 1);
  const p = r.products[0]; eq([p.name, p.pack_g, p.price_rub, p.stock, p.max_buy, p.max_g_per_person], ['Гречка', 900, 110, 25, 100, null]); eq(p.nutrients.protein_g, 110.5);
});
t('разделитель , и точка', () => {
  const head = rowsTemplate()[0].map(x => '"' + x + '"').join(',');
  const r = parseCatalogCsv(head + '\n' + good('Рис').replace(/;/g, ',').replace('110,5', '"110.5"') + '\n');
  eq(r.errors, [], JSON.stringify(r.errors)); eq(r.delimiter, ','); eq(r.products[0].nutrients.protein_g, 110.5);
});
t('число с пробелом-разделителем тысяч', () => { const r = parseCatalogCsv(HEAD + '\n' + good('Мука').replace(';900;', ';1 000;') + '\n'); eq(r.errors, []); eq(r.products[0].pack_g, 1000); });
t('нет обязательного столбца', () => { const r = parseCatalogCsv('Название;Цена, ₽\nA;1\n'); ok(r.errors.length === 1 && /нет обязательных столбцов/.test(r.errors[0].msg), JSON.stringify(r.errors)); eq(r.products, []); });
t('пустое обязательное значение — ошибка с указанием строки и поля, не ноль', () => {
  const r = parseCatalogCsv(HEAD + '\n' + good('Гречка') + '\n' + good('Рис').replace(';110;', ';;') + '\n');
  eq(r.products, []); eq(r.errors.length, 1); eq([r.errors[0].line, r.errors[0].field], [3, 'Цена, ₽']); ok(/обязательно/.test(r.errors[0].msg));
});
t('нечисловое, отрицательное, дробное, слишком большое', () => {
  const r = parseCatalogCsv(HEAD + '\n' + good('A').replace(';900;', ';abc;') + '\n' + good('B').replace(';110;', ';-5;') + '\n' + good('C').replace(';25;', ';2,5;') + '\n' + good('D').replace(';100;;', ';100000000;;') + '\n');
  eq(r.errors.map(e => e.line), [2, 3, 4, 5]); ok(/не число/.test(r.errors[0].msg)); ok(/Допустимо/.test(r.errors[1].msg)); ok(/целое/.test(r.errors[2].msg));
});
t('дубликат названия и пустое название', () => {
  const r = parseCatalogCsv(HEAD + '\n' + good('A') + '\n' + good('A') + '\n' + good('') + '\n');
  eq(r.errors.map(e => e.field), ['Название', 'Название']); ok(/уже есть в строке 2/.test(r.errors[0].msg));
});
t('необязательный лимит: пусто — null, значение — число, ноль — ошибка', () => {
  eq(parseCatalogCsv(HEAD + '\n' + good('A') + '\n').products[0].max_g_per_person, null);
  eq(parseCatalogCsv(HEAD + '\n' + good('A').replace('100;;', '100;300;') + '\n').products[0].max_g_per_person, 300);
  ok(parseCatalogCsv(HEAD + '\n' + good('A').replace('100;;', '100;0;') + '\n').errors.length === 1);
});
t('нераспознанный столбец — предупреждение; столбец «Источник» игнорируется', () => {
  const r = parseCatalogCsv(HEAD + ';Источник;Заметка\n' + good('A', ';USDA FDC 1;x') + '\n');
  eq(r.errors, []); eq(r.warnings.length, 1); ok(/Заметка/.test(r.warnings[0]));
});
t('пустой файл, только заголовок, слишком много продуктов', () => {
  ok(parseCatalogCsv('').errors.length === 1); ok(parseCatalogCsv(HEAD + '\n').errors.length === 1);
  const many = HEAD + '\n' + Array.from({ length: 101 }, (_, i) => good('P' + i)).join('\n');
  ok(/больше 100/.test(parseCatalogCsv(many).errors[0].msg));
});
t('незакрытые кавычки в файле', () => { const r = parseCatalogCsv(HEAD + '\n"A;1\n'); ok(r.errors.length === 1 && /кавычки/.test(r.errors[0].msg)); eq(r.products, []); });
t('HTML и формулы в названии остаются текстом; защита снимается при импорте', () => {
  const r = parseCatalogCsv(HEAD + '\n' + good("'=EVIL()") + '\n' + good('<img src=x onerror=alert(1)>') + '\n');
  eq(r.errors, []); eq(r.products[0].name, '=EVIL()'); eq(r.products[1].name, '<img src=x onerror=alert(1)>');
});
t('круговой обмен: экспорт каталога → импорт', () => {
  const prods = [
    { name: 'Гречка', pack_g: 900, price_rub: 110, stock: 25, max_buy: 100, max_g_per_person: null, nutrients: { protein_g: 105.57, fiber_g: 92.7, iron_mg: 22.23, calcium_mg: 153, vitamin_c_mg: 0, b12_ug: 0 }, src: { fdc_id: 170685 }, modified: false },
    { name: '=Опасное; "имя"', pack_g: 500, price_rub: 99, stock: 0, max_buy: 5, max_g_per_person: 250, nutrients: { protein_g: 1.5, fiber_g: 0, iron_mg: 0.25, calcium_mg: 3, vitamin_c_mg: 4, b12_ug: 0.9 }, src: null, modified: false }];
  const csv = toCsv(rowsCatalog(prods)); ok(csv.includes("'=Опасное"));
  const r = parseCatalogCsv(csv); eq(r.errors, [], JSON.stringify(r.errors)); eq(r.products.length, 2);
  eq(r.products.map(p => p.name), ['Гречка', '=Опасное; "имя"']); eq(r.products[1].max_g_per_person, 250); eq(r.products[0].nutrients, prods[0].nutrients);
});
t('шаблон проходит разбор (пример валиден)', () => { const r = parseCatalogCsv(toCsv(rowsTemplate())); eq(r.errors, []); eq(r.products.length, 1); });

/* ---------- экспорт результатов ---------- */
t('план: итог и формат', () => { const r = rowsPlan([{ name: 'A', pack_g: 100, packs: 2, cost_rub: 20 }, { name: 'B', pack_g: 50, packs: 1, cost_rub: 5 }]); eq(r[3], ['Итого', null, null, 25]); });
t('аналитика: неподтверждённые строки без чисел', () => {
  const an = { budget_analysis: [{ budget_percent: 100, budget_rub: 100, status: 'solver_failed', message: 'x' }, { budget_percent: 50, budget_rub: 50, status: OKS, spent_rub: 40, remaining_rub: 10, min_coverage_pct: 30, avg_coverage_pct: 40, purchases: [{ name: '=A', packs: 2 }] }],
    minimum_funding: [{ target_level_pct: 90, status: 'unreachable', current_budget_rub: 100, min_cost_rub: null }] };
  const rows = rowsAnalytics(an); eq(rows[1].slice(3, 8), [null, null, null, null, null]); eq(rows[1][8], 'ошибка решателя'); eq(rows[3][8], 'цель недостижима'); eq(rows[3][3], null);
  ok(toCsv(rows).includes("'=A × 2"), 'формула в плане защищена');
});
t('стресс и сравнение: строки строятся', () => {
  const st = { baseline: { budget_rub: 100, spent_rub: 90, min_coverage_pct: 80, avg_coverage_pct: 85, status: OKS, purchases: [] },
    resilience: { restoration_funding: [{ id: 'a', status: OKS, additional_funding_rub: 10 }] },
    scenarios: [{ id: 'a', name: 'Рост цен', status: OKS, changes: { price_change_pct: 10, budget_change_pct: 0, unavailable_products: ['Рис'] }, budget_rub: 100, spent_rub: 95, min_coverage_pct: 70, avg_coverage_pct: 80, delta_min_pp: -10, purchases: [{ name: 'Рис', packs: 1 }] },
      { id: 'b', name: 'Нет молока', status: 'not_applicable', message: 'нет продукта', changes: { applicable: false } }] };
  const rows = rowsStress(st, 90); eq(rows.length, 4); eq(rows[2][10], 'Нет'); eq(rows[2][11], 10); eq(rows[3][12], 'неприменимо'); eq(rows[3][6], null);
  const cmp = { differences: [{ baseline: 'equal_split', min_diff_pp: 5 }], strategies: [{ id: 'milp', name: 'MILP', status: OKS, spent_rub: 1, remaining_rub: 0, min_coverage_pct: 1, avg_coverage_pct: 1, nutrients: KEYS.map(() => ({ capped_coverage_pct: 50 })), purchases: [] },
    { id: 'equal_split', name: 'Поровну', status: 'deterministic_heuristic', spent_rub: 1, remaining_rub: 0, min_coverage_pct: 1, avg_coverage_pct: 1, nutrients: KEYS.map(() => ({ capped_coverage_pct: 40 })), purchases: [] }] };
  const c = rowsCompare(cmp); eq(c.length, 3); eq(c[2][c[2].length - 3], 5);
});
t('план с пожертвованием: разница и итог', () => { const r = rowsDonationPlan([{ name: 'A', pack_g: 1, packs: 1, cost_rub: 1 }], [{ name: 'A', pack_g: 1, packs: 3, cost_rub: 3 }, { name: 'B', pack_g: 1, packs: 1, cost_rub: 2 }], 5000); eq(r[1].slice(2, 5), [1, 3, 2]); eq(r[3][5], 5); });

/* ---------- сценарий JSON ---------- */
const src = { fdc_id: 1, url: 'https://fdc.nal.usda.gov/x', usda_description: 'X', publication_date: '2019-04-01', edible_fraction: 1, assumption: 'a', per_100g: Object.fromEntries(KEYS.map(k => [k, { amount: 1, unit: 'G', nutrient_id: 1 }])) };
const state = () => ({ people: 100, days: 7, budget_rub: 22000, default_max_g_per_person: null, targets: Object.fromEntries(KEYS.map(k => [k, 1])),
  products: [{ uid: 1, name: ' Гречка ', pack_g: 900, price_rub: 110, stock: 25, max_buy: 100, max_g_per_person: null, nutrients: Object.fromEntries(KEYS.map(k => [k, 2])), src, modified: false },
    { uid: 2, name: 'Свой', pack_g: 100, price_rub: 10, stock: 0, max_buy: 5, max_g_per_person: 50, nutrients: Object.fromEntries(KEYS.map(k => [k, 0])), src: null, modified: true }] });
t('круговой обмен сценария с происхождением данных', () => {
  const txt = JSON.stringify(serializeScenario(state(), { target: 90, donation: 5000 }));
  const r = parseScenarioJson(txt); ok(r.ok, JSON.stringify(r.errors));
  eq(r.data.target, 90); eq(r.data.donation, 5000); eq(r.data.scenario.products[0].name, 'Гречка'); eq(r.data.scenario.products[0].src.fdc_id, 1); eq(r.data.scenario.products[1].src, null); eq(r.data.scenario.products[1].modified, true); eq(r.data.scenario.products[1].max_g_per_person, 50);
});
t('поврежденный JSON, чужой формат, новая версия', () => {
  ok(/повреждён/.test(parseScenarioJson('{oops').errors[0])); ok(/не файл сценария/.test(parseScenarioJson('{"a":1}').errors[0])); ok(/не файл сценария/.test(parseScenarioJson('null').errors[0]));
  const o = serializeScenario(state(), {}); o.version = 99; ok(/более новой/.test(parseScenarioJson(JSON.stringify(o)).errors[0])); o.version = 'x'; ok(!parseScenarioJson(JSON.stringify(o)).ok);
});
t('некорректные значения сценария отклоняются', () => {
  const o = serializeScenario(state(), {}); o.scenario.people = -1; o.scenario.products[0].nutrients.protein_g = 'x'; o.scenario.products[1].name = 'Гречка';
  const r = parseScenarioJson(JSON.stringify(o)); ok(!r.ok); ok(r.errors.length >= 3, JSON.stringify(r.errors));
});
t('небезопасная ссылка источника отбрасывается', () => {
  const o = serializeScenario(state(), {}); o.scenario.products[0].source.url = 'javascript:alert(1)';
  const r = parseScenarioJson(JSON.stringify(o)); ok(r.ok); eq(r.data.scenario.products[0].src, null); ok(r.warnings.length === 1);
});
t('лишние поля отбрасываются', () => { const o = serializeScenario(state(), {}); o.scenario.products[0].evil = '<script>'; o.scenario.__proto__x = 1; const r = parseScenarioJson(JSON.stringify(o)); ok(r.ok); ok(!('evil' in r.data.scenario.products[0])); });

/* ---------- localStorage ---------- */
const mem = () => { const m = {}; return { setItem: (k, v) => { m[k] = String(v); }, getItem: k => (k in m ? m[k] : null), removeItem: k => { delete m[k]; }, _m: m }; };
t('сохранить → загрузить → очистить', () => {
  const s = mem(); ok(storageLoad(s).empty); ok(storageSave(s, serializeScenario(state(), { target: 80 })).ok);
  const r = storageLoad(s); ok(r.ok && r.data.target === 80 && r.data.scenario.products.length === 2); ok(storageClear(s)); ok(storageLoad(s).empty);
});
t('повреждённое содержимое', () => { const s = mem(); s.setItem(STORE_KEY, '{"format":"nutrihelp-impact-scenario","version":1,"scenario":{}}'); const r = storageLoad(s); ok(!r.ok && r.error === 'corrupt'); s.setItem(STORE_KEY, 'garbage'); ok(storageLoad(s).error === 'corrupt'); });
t('несовместимая версия в хранилище', () => { const s = mem(); const o = serializeScenario(state(), {}); o.version = 5; s.setItem(STORE_KEY, JSON.stringify(o)); eq(storageLoad(s).error, 'corrupt'); });
t('хранилище недоступно / переполнено / бросает исключения', () => {
  eq(storageSave(null, {}).error, 'unavailable'); eq(storageLoad(null).error, 'unavailable');
  const q = { setItem() { const e = new Error('full'); e.name = 'QuotaExceededError'; throw e; }, getItem() { throw new Error('denied'); }, removeItem() { throw new Error('denied'); } };
  eq(storageSave(q, {}).error, 'quota'); eq(storageLoad(q).error, 'unavailable'); eq(storageClear(q), false);
});

/* ---------- происхождение данных ---------- */
const refDoc = { products: [{ fdc_id: 1, url: 'https://fdc.nal.usda.gov/x', usda_description: 'X', edible_fraction: 1, per_100g: Object.fromEntries(KEYS.map(k => [k, { amount: 10 }])) }] };
const prod = (over) => Object.assign({ pack_g: 500, nutrients: Object.fromEntries(KEYS.map(k => [k, 50])), src: { ...refDoc.products[0] }, modified: false }, over);
t('источник подтверждается эталоном и берётся из эталона', () => { const r = reconcileSource(prod(), refDoc); eq(r.modified, false); ok(r.src === refDoc.products[0]); });
t('подделанный источник отбрасывается', () => {
  ok(reconcileSource(prod({ src: { ...refDoc.products[0], fdc_id: 2 } }), refDoc).src === null);
  ok(reconcileSource(prod({ src: { ...refDoc.products[0], url: 'https://fdc.nal.usda.gov/y' } }), refDoc).src === null);
  ok(reconcileSource(prod(), null).src === null); ok(reconcileSource(prod(), { products: [] }).src === null);
});
t('несогласованные значения помечаются изменёнными', () => {
  const n = Object.fromEntries(KEYS.map(k => [k, 50])); n.protein_g = 80;
  eq(reconcileSource(prod({ nutrients: n }), refDoc).modified, true); eq(reconcileSource(prod({ modified: true }), refDoc).modified, true);
  eq(reconcileSource(prod({ pack_g: 1000 }), refDoc).modified, true);   // масса изменена, состав — нет
});
t('продукт без источника остаётся пользовательским', () => { const r = reconcileSource(prod({ src: null }), refDoc); ok(r.src === null && r.modified === false); });

return JSON.stringify(results);
