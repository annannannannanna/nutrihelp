'use strict';
/* Интерфейс обмена данными: импорт/экспорт CSV, сценарий JSON, автосохранение в localStorage. */

const store = (() => { try { return window.localStorage || null; } catch { return null; } })();
let toastTimer = null;
function notify(msg, bad) {
  const t = $('toast'); t.textContent = msg; t.className = 'toast on' + (bad ? ' bad' : '');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.className = 'toast'; }, 6000);
}
function downloadText(name, text, mime) {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const a = h('a', { href: url, download: name }); document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}
const downloadCsv = (name, rows) => downloadText(name, toCsv(rows), 'text/csv;charset=utf-8');

function reviewDialog(o) {
  const d = $('dlgR');
  $('dlgRT').textContent = o.title; $('dlgRP').textContent = o.intro;
  $('dlgRL').replaceChildren(...(o.items || []).map(t => h('li', null, t))); $('dlgRL').hidden = !(o.items && o.items.length);
  const ok = $('dlgROk'); ok.hidden = !o.okLabel; ok.textContent = o.okLabel || '';
  $('dlgRCancel').textContent = o.okLabel ? 'Отмена' : 'Закрыть';
  return new Promise(res => { d.returnValue = 'cancel'; d.addEventListener('close', () => res(d.returnValue === 'ok'), { once: true }); d.showModal(); });
}
async function readFileText(file) {
  if (file.size > MAX_FILE_BYTES * 2) throw new Error('файл слишком большой (больше 2 МБ)');
  const text = await file.text();
  if (text.includes('�')) throw new Error('файл не в кодировке UTF-8: сохраните его как «CSV UTF-8»');
  return text;
}

/* ---------- сохранение ---------- */
function setSaveNote(kind) {
  $('saveNote').textContent = ({
    ok: 'Применённый сценарий автоматически сохраняется в этом браузере (localStorage) и восстановится после перезагрузки. Данные никуда не передаются.',
    demo: 'Открыт демонстрационный сценарий: сохранять нечего. После изменений и применения он сохранится в этом браузере.',
    quota: 'Не удалось сохранить сценарий: хранилище браузера переполнено. Скачайте сценарий в JSON.',
    unavailable: 'Автосохранение недоступно (хранилище браузера отключено). Скачайте сценарий в JSON, чтобы не потерять изменения.'
  })[kind] || '';
}
function persistApplied() {
  if (!S.scenario || S.dirty || !S.appliedJson) return;
  if (S.appliedJson === S.demoJson) { storageClear(store); setSaveNote(store ? 'demo' : 'unavailable'); return; }
  const r = storageSave(store, serializeScenario(S.scenario, { target: S.target, donation: S.donation }));
  setSaveNote(r.ok ? 'ok' : r.error);
}
function tryRestore() {
  const r = storageLoad(store);
  if (!r.ok && r.error === 'unavailable') { setSaveNote('unavailable'); return null; }
  if (!r.ok) { storageClear(store); notify('Сохранённый сценарий повреждён или несовместим и пропущен (' + (r.errors && r.errors[0] || 'ошибка') + '). Открыт демонстрационный сценарий.', true); return null; }
  return r.empty ? null : r.data;
}
function applyData(data) {
  const sc = data.scenario;
  let dropped = 0;
  S.scenario = { people: sc.people, days: sc.days, budget_rub: sc.budget_rub, default_max_g_per_person: sc.default_max_g_per_person, targets: { ...sc.targets },
    products: sc.products.map(p => { const rec = reconcileSource(p, S.sources); if (p.src && !rec.src) dropped++; return { uid: ++UID, ...p, nutrients: { ...p.nutrients }, src: rec.src, modified: rec.modified }; }) };
  if (dropped) setTimeout(() => notify('У ' + dropped + ' продукт(ов) источник USDA не подтверждён справочником сервиса и снят: данные считаются пользовательскими.', true), 0);
  S.expanded = new Set(); S.query = ''; S.sortKey = ''; S.sortDir = 1; S.custom = null;
  if (data.target) S.target = data.target;
  if (data.donation != null) S.donation = data.donation;
  $('catQuery').value = '';
  renderParams(); renderHead(); renderCatalog(); showErrors([]); markDirty();
}

/* ---------- импорт CSV ---------- */
async function importCsvFile(file) {
  let text;
  try { text = await readFileText(file); } catch (e) { await reviewDialog({ title: 'Импорт не выполнен', intro: 'Не удалось прочитать файл: ' + e.message + '. Каталог не изменён.' }); return; }
  const r = parseCatalogCsv(text);
  if (r.errors.length) {
    const items = r.errors.slice(0, 30).map(e => 'Строка ' + e.line + ', поле «' + e.field + '»: ' + e.msg);
    if (r.errors.length > 30) items.push('…и ещё ' + (r.errors.length - 30) + ' ошибок');
    await reviewDialog({ title: 'Импорт не выполнен', intro: 'Найдено ошибок: ' + r.errors.length + '. Исправьте файл и повторите импорт. Текущий каталог не изменён.', items });
    return;
  }
  const items = r.products.slice(0, 6).map(p => p.name + ' — ' + fmt(p.pack_g, 0) + ' г, ' + rub(p.price_rub) + ', запас ' + fmt(p.stock, 0) + ' шт.').concat(r.products.length > 6 ? ['…и ещё ' + (r.products.length - 6)] : [], r.warnings);
  const ok = await reviewDialog({ title: 'Заменить каталог?',
    intro: 'Проверка пройдена: продуктов — ' + r.products.length + ' (разделитель «' + (r.delimiter === '\t' ? 'табуляция' : r.delimiter) + '»). Текущий каталог (' + S.scenario.products.length + ') будет заменён. Импортированные продукты считаются пользовательскими данными: источник USDA им не приписывается.',
    items, okLabel: 'Заменить каталог' });
  if (!ok) { catMsg('Импорт отменён, каталог не изменён.'); return; }
  S.scenario.products = r.products.map(p => ({ uid: ++UID, ...p, nutrients: { ...p.nutrients }, src: null, modified: false }));
  S.expanded = new Set(); S.query = ''; $('catQuery').value = '';
  renderCatalog(); markDirty();
  catMsg('Каталог заменён: ' + r.products.length + ' продуктов (пользовательские данные). Нажмите «Применить и пересчитать».');
}

/* ---------- сценарий JSON ---------- */
function downloadScenario() {
  const errs = validateScenario(); showErrors(errs);
  if (errs.length) { notify('Исправьте значения, чтобы скачать сценарий.', true); return; }
  downloadText('nutrihelp_scenario.json', JSON.stringify(serializeScenario(S.scenario, { target: S.target, donation: S.donation }), null, 2), 'application/json;charset=utf-8');
  notify('Сценарий скачан.');
}
async function loadScenarioFile(file) {
  let text;
  try { text = await readFileText(file); } catch (e) { await reviewDialog({ title: 'Файл не загружен', intro: 'Не удалось прочитать файл: ' + e.message + '. Текущий сценарий не изменён.' }); return; }
  const r = parseScenarioJson(text);
  if (!r.ok) { await reviewDialog({ title: 'Файл не загружен', intro: 'Файл не прошёл проверку. Текущий сценарий не изменён.', items: r.errors }); return; }
  const sc = r.data.scenario;
  const ok = await reviewDialog({ title: 'Заменить текущий сценарий?',
    intro: 'Люди: ' + fmt(sc.people, 0) + ', дней: ' + fmt(sc.days, 0) + ', бюджет: ' + rub(sc.budget_rub) + ', продуктов: ' + sc.products.length + (r.data.savedAt ? ', сохранён ' + r.data.savedAt.slice(0, 10) : '') + '. Все текущие изменения будут потеряны.',
    items: r.warnings, okLabel: 'Загрузить' });
  if (!ok) return;
  applyData(r.data); await loadAll();
}

/* ---------- экспорт результатов: только актуальные, подтверждённые расчёты ---------- */
const stKey = () => S.appliedJson + '|' + S.target + '|' + JSON.stringify(S.custom);
const fresh = k => !S.dirty && !!S[k] && !!S.rs && S.rs[k] === S.appliedJson;
const EXPORTS = {
  exCatalog: { file: 'nutrihelp_catalog.csv', ok: () => S.scenario && validateScenario().length === 0, rows: () => rowsCatalog(S.scenario.products), why: 'Исправьте некорректные значения каталога.' },
  exPlan: { file: 'nutrihelp_plan.csv', ok: () => fresh('base') && isOk(S.base.status), rows: () => rowsPlan(S.base.purchases) },
  exDonation: { file: () => 'nutrihelp_plan_donation_' + S.donation + '.csv', rows: () => rowsDonationPlan(S.base.purchases, S.donRes.res.purchases, S.donRes.amount),
    ok: () => fresh('base') && isOk(S.base.status) && S.donRes && S.donRes.json === S.appliedJson && S.donRes.amount === S.donation && isOk(S.donRes.res.status) && !$('donRes').classList.contains('loading') },
  exAnalytics: { file: 'nutrihelp_analytics.csv', ok: () => fresh('an'), rows: () => rowsAnalytics(S.an) },
  exStress: { file: 'nutrihelp_stress.csv', ok: () => !S.dirty && !!S.st && S.rs && S.rs.st === stKey(), rows: () => rowsStress(S.st, S.target) },
  exCompare: { file: 'nutrihelp_compare.csv', ok: () => fresh('cmp'), rows: () => rowsCompare(S.cmp) }
};
function exportReason() {
  return S.dirty ? 'Есть неприменённые изменения: результаты устарели. Нажмите «Применить и пересчитать».' : 'Результаты ещё не рассчитаны или расчёт не подтверждён решателем.';
}
function updateExportState() {
  for (const [id, ex] of Object.entries(EXPORTS)) {
    const el = $(id); if (!el) continue;
    const on = !!ex.ok();
    el.classList.toggle('is-off', !on); el.setAttribute('aria-disabled', String(!on)); el.title = on ? '' : (ex.why || exportReason());
  }
}
function initTransfer() {
  for (const [id, ex] of Object.entries(EXPORTS)) {
    $(id).addEventListener('click', () => {
      if (!ex.ok()) { notify(ex.why || exportReason(), true); return; }
      downloadCsv(typeof ex.file === 'function' ? ex.file() : ex.file, ex.rows()); notify('Файл «' + (typeof ex.file === 'function' ? ex.file() : ex.file) + '» скачан.');
    });
  }
  $('csvTemplate').addEventListener('click', () => { downloadCsv('nutrihelp_template.csv', rowsTemplate()); notify('Шаблон скачан: заполните его в Excel и импортируйте.'); });
  $('csvImport').addEventListener('click', () => $('csvFile').click());
  $('csvFile').addEventListener('change', async e => { const f = e.target.files[0]; e.target.value = ''; if (f) await importCsvFile(f); });
  $('jsonSave').addEventListener('click', downloadScenario);
  $('jsonLoad').addEventListener('click', () => $('jsonFile').click());
  $('jsonFile').addEventListener('change', async e => { const f = e.target.files[0]; e.target.value = ''; if (f) await loadScenarioFile(f); });
  updateExportState();
}
