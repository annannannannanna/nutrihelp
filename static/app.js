'use strict';
/* Отрисовка результатов, потоки данных и инициализация. Состояние — S (core.js, catalog.js). */

const LEVELS = [70, 80, 90, 100];
const SEVERE = 60;   // ниже этого минимального покрытия сценарий подсвечивается красным (порог только для подсветки)
let loadToken = 0, stToken = 0, donToken = 0, donCtl = null, donTimer = null;
const short = label => String(label).split(',')[0];
const lcFirst = t => t.charAt(0).toLowerCase() + t.slice(1);
function plural(n, a, b, c) { const m = Math.abs(n) % 100, k = m % 10; return m > 10 && m < 20 ? c : k === 1 ? a : k > 1 && k < 5 ? b : c; }
const levelFund = l => S.an && S.an.minimum_funding.find(f => f.target_level_pct === l);

/* ================= ОБЗОР ================= */
const R_G = 88, C_G = 2 * Math.PI * R_G, L_G = C_G * 0.75;
function initGauge() {
  for (const id of ['gTrack', 'gVal']) $(id).setAttribute('transform', 'rotate(135 110 110)');
  $('gTrack').setAttribute('stroke-dasharray', L_G + ' ' + C_G); $('gVal').setAttribute('stroke-dasharray', '0 ' + C_G);
}
function setTick(t) {
  const a = (135 + 270 * t / 100) * Math.PI / 180, c = Math.cos(a), s = Math.sin(a), k = $('gTick');
  k.setAttribute('x1', 110 + (R_G - 15) * c); k.setAttribute('y1', 110 + (R_G - 15) * s);
  k.setAttribute('x2', 110 + (R_G + 15) * c); k.setAttribute('y2', 110 + (R_G + 15) * s);
}
function buildSeg() {
  const seg = $('targetSeg');
  seg.replaceChildren(...LEVELS.map(l => h('button', { type: 'button', role: 'radio', 'data-l': l, onclick: () => setTarget(l) }, l + '%')));
  seg.addEventListener('keydown', e => {
    const i = LEVELS.indexOf(S.target); let n = i;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') n = Math.min(LEVELS.length - 1, i + 1);
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') n = Math.max(0, i - 1); else return;
    e.preventDefault(); setTarget(LEVELS[n]); seg.querySelector('[aria-checked=true]').focus();
  });
  updateSeg();
}
function updateSeg() {
  document.querySelectorAll('#targetSeg button').forEach(b => { const on = Number(b.dataset.l) === S.target; b.setAttribute('aria-checked', String(on)); b.tabIndex = on ? 0 : -1; });
}
function renderFacts() {
  const p = S.applied; if (!p) return;
  $('factPeople').textContent = fmt(p.people, 0);
  $('factDays').textContent = fmt(p.days, 0) + NBSP + plural(p.days, 'день', 'дня', 'дней');
  $('factBudget').textContent = rub(p.budget_rub);
}
function renderHero() {
  const b = S.base; if (!b) return;
  const min = b.min_after_pct, t = S.target, bud = b.spent_rub + b.remaining_rub;
  ['bigPct', 'story', 'needAmt'].forEach(id => skel($(id), false));
  $('bigPct').textContent = fmt(min, 1) + '%';
  $('gVal').setAttribute('stroke-dasharray', (L_G * clamp(min) / 100) + ' ' + C_G); setTick(t);
  $('gaugeBox').setAttribute('aria-label', 'Минимальное покрытие ' + fmt(min, 1) + '% при цели ' + t + '%');
  $('story').replaceChildren('На ', h('em', null, rub(bud)), ' оптимизация поднимает минимальное покрытие нутриентов с ', h('em', null, fmt(b.min_before_pct, 1) + '%'),
    ' до ', h('em', null, fmt(min, 1) + '%'), ' — плановые закупки подобраны расчётом, а не на глаз.');
  updateSeg();
  const f = levelFund(t), amt = $('needAmt'); amt.classList.remove('ok');
  if (!S.an) { amt.textContent = '—'; $('needLbl').textContent = 'Расчёт финансирования недоступен'; $('needSub').textContent = 'Не удалось получить данные аналитики.'; }
  else if (!f) { amt.textContent = '—'; $('needLbl').textContent = 'Цель ' + t + '%'; $('needSub').textContent = 'Нет данных для этой цели.'; }
  else if (f.status === 'unreachable') { amt.textContent = 'Недостижима'; $('needLbl').textContent = 'Цель ' + t + '%'; $('needSub').textContent = 'Недостижима даже при неограниченном бюджете: мешают запасы и лимиты закупки.'; }
  else if (f.min_cost_rub == null) { amt.textContent = '—'; $('needLbl').textContent = 'Цель ' + t + '%'; $('needSub').textContent = 'Оптимум не подтверждён решателем: ' + statusText(f.status) + '.'; }
  else if (f.funding_gap_rub > 0) { $('needLbl').textContent = 'Для цели ' + t + '% не хватает'; amt.textContent = '+' + rub(f.funding_gap_rub); $('needSub').textContent = 'Минимальный бюджет цели: ' + rub(f.min_cost_rub) + ' при текущих ' + rub(bud) + '.'; }
  else { amt.classList.add('ok'); $('needLbl').textContent = 'Цель ' + t + '% достижима в рамках бюджета'; amt.textContent = 'Хватает'; $('needSub').textContent = 'Минимальный бюджет цели: ' + rub(f.min_cost_rub) + ', запас ' + rub(f.budget_surplus_rub) + '.'; }
  const fl = $('factNeedLbl'), fv = $('factNeed');
  if (!S.an || !f) { fl.textContent = 'До цели ' + t + '%'; fv.textContent = '—'; }
  else if (f.status === 'unreachable') { fl.textContent = 'Цель ' + t + '%'; fv.textContent = 'недостижима'; }
  else if (f.min_cost_rub == null) { fl.textContent = 'Цель ' + t + '%'; fv.textContent = 'не подтверждена'; }
  else if (f.funding_gap_rub > 0) { fl.textContent = 'Не хватает до цели ' + t + '%'; fv.textContent = '+' + rub(f.funding_gap_rub); }
  else { fl.textContent = 'Цель ' + t + '%'; fv.textContent = 'в рамках бюджета'; }
  $('stats').replaceChildren(...[['Бюджет', rub(bud)], ['Потрачено', rub(b.spent_rub)], ['Среднее покрытие', fmt(b.avg_after_pct, 1) + '%'], ['До закупок (мин.)', fmt(b.min_before_pct, 1) + '%']]
    .map(([k, v]) => h('div', null, h('span', null, k), h('b', { class: 'num' }, v))));
  const weakest = [...b.nutrients].sort((x, y) => x.before_pct - y.before_pct), w0 = weakest[0].before_pct;
  const names = weakest.filter(n => n.before_pct - w0 < 0.005).slice(0, 2).map(n => short(n.label)).join(', ');
  $('zeroNote').replaceChildren(h('b', null, '«' + fmt(b.min_before_pct, 1) + '% до закупок»'), ' — это покрытие самого дефицитного нутриента (' + names + '), а не отсутствие продовольствия: имеющиеся запасы уже дают в среднем ' + fmt(b.avg_before_pct, 1) + '% целей.');
}
function setTarget(l) { S.target = l; renderHero(); renderCurve(); renderDonNote(); renderFundTable(); loadStress(); persistApplied(); updateExportState(); }

function renderAsideCompare() {
  const box = $('asideCompare'), head = box.querySelector('h3'); box.replaceChildren(head);
  if (!S.cmp) { box.append(h('p', null, 'Сравнение недоступно.')); return; }
  const names = { milp: 'Оптимизация', equal_split: 'Поровну', cheapest_first: 'Дешёвое сначала' };
  for (const s of S.cmp.strategies) box.append(h('div', { class: 'mini' + (s.id === 'milp' ? ' lead' : '') }, h('span', { class: 'n' }, names[s.id]), bar({ after: s.min_coverage_pct, thin: true }), h('span', { class: 'v' }, fmt(s.min_coverage_pct, 0) + '%')));
  const d = Object.fromEntries(S.cmp.differences.map(x => [x.baseline, x]));
  if (d.equal_split && d.cheapest_first) box.append(h('p', null, 'По минимальному покрытию оптимизация выше равномерного деления на ', h('b', null, pp(d.equal_split.min_diff_pp)), ' и покупки «дешёвое сначала» на ', h('b', null, pp(d.cheapest_first.min_diff_pp)), ' (по самому слабому нутриенту).'));
  const hi = new Set(S.cmp.differences.flatMap(x => x.baseline_higher_nutrients));
  const lab = k => lcFirst(short(LABELS[k] || k));
  if (hi.size) box.append(h('p', null, 'Но простые методы дают больше по: ' + [...hi].map(lab).join(', ') + ' — оптимизация выравнивает самый слабый показатель.'));
  box.append(h('a', { class: 'more', href: '#compare' }, 'Подробнее о методах →')); grow(box);
}
function renderAsideRisk() {
  const box = $('asideRisk'), head = box.querySelector('h3'); box.replaceChildren(head);
  if (!S.st) { box.append(h('p', null, 'Стресс-тест недоступен.')); return; }
  const r = S.st.resilience, w = r.worst_scenario, ok = S.st.scenarios.filter(x => 'delta_min_pp' in x);
  if (!w) { box.append(h('p', null, 'Ни один стресс-сценарий не снизил минимальное покрытие.')); return; }
  box.append(h('div', { class: 'risk-big num' + (w.min_coverage_pct < SEVERE ? ' sev' : '') }, pp(w.delta_min_pp)), h('div', { class: 'risk-name' }, w.name),
    h('p', null, 'Минимальное покрытие падает до ', h('b', null, fmt(w.min_coverage_pct, 1) + '%'), '. Цель ', h('b', null, r.target_level_pct + '%'), ' не достигается в ', h('b', null, r.scenarios_below_target.length + ' из ' + ok.length), ' сценариев.'));
  const v = r.vulnerable_nutrients[0]; if (v) box.append(h('p', null, 'Самый уязвимый нутриент: ', h('b', null, short(v.label)), ' (до ', pp(v.max_drop_pp), ').'));
  box.append(h('a', { class: 'more', href: '#risks' }, 'Все сценарии →'));
}

/* ================= ФИНАНСЫ ================= */
function donMax() { const f = levelFund(S.target); let m = 30000; if (f && f.funding_gap_rub) m = Math.max(m, Math.ceil(f.funding_gap_rub * 1.4 / 5000) * 5000); return m; }
function buildDonation() {
  const m = donMax(); $('donRange').max = m;
  const presets = [0, 1000, 5000, 10000, Math.min(25000, m)].filter((v, i, a) => a.indexOf(v) === i);
  $('chips').replaceChildren(...presets.map(v => h('button', { type: 'button', class: 'chip', 'aria-pressed': 'false', 'data-v': v, onclick: () => setDonation(v) }, v ? '+' + rub(v) : 'Без пожертвования')));
  renderDonNote();
}
function renderDonNote() {
  const f = levelFund(S.target), mk = $('donMark'), m = Number($('donRange').max);
  if (f && f.funding_gap_rub > 0 && f.funding_gap_rub <= m) {
    const p = f.funding_gap_rub / m * 100; mk.hidden = false; mk.style.left = p + '%'; mk.className = 'mark' + (p < 22 ? ' al' : p > 78 ? ' ar' : '');
    mk.replaceChildren(h('span', null, 'цель ' + S.target + '%: ' + rub(f.funding_gap_rub)));
  } else mk.hidden = true;
  $('donNote').textContent = !f ? '' : f.status === 'unreachable' ? 'Цель ' + S.target + '% недостижима при текущих лимитах закупки.' :
    f.funding_gap_rub > 0 ? 'Оранжевая отметка на шкале — сумма, достаточная для цели ' + S.target + '% по расчёту модели с её допущениями (минимум по обратной задаче).' :
    f.funding_gap_rub === 0 ? 'Для цели ' + S.target + '% текущего бюджета уже достаточно.' : '';
}
function setDonation(v) {
  const cap = S.applied ? Math.max(0, Math.min(1000000, 1e8 - S.applied.budget_rub)) : 1000000;
  v = Math.max(0, Math.min(cap, Math.round(v) || 0)); S.donation = v;
  $('donAmt').textContent = rub(v); $('donRange').value = Math.min(v, Number($('donRange').max));
  if (document.activeElement !== $('donNum')) $('donNum').value = v;
  document.querySelectorAll('#chips .chip').forEach(c => c.setAttribute('aria-pressed', String(Number(c.dataset.v) === v)));
  clearTimeout(donTimer); $('donRes').classList.add('loading'); updateExportState(); donTimer = setTimeout(runDonation, 220);
}
async function runDonation() {
  if (!S.base || !S.applied) return;
  const tok = ++donToken; if (donCtl) donCtl.abort(); donCtl = new AbortController();
  const amount = S.donation, json = S.appliedJson;
  try {
    let res;
    if (amount === 0) res = S.base;
    else { busy(true); try { res = await api('/api/optimize', { ...S.applied, budget_rub: S.applied.budget_rub + amount }, donCtl.signal); } finally { busy(false); } }
    if (tok !== donToken) return;
    S.donRes = { amount, res, json }; renderDonation(); banner(null); persistApplied(); updateExportState();
  } catch (e) { if (e.name === 'AbortError' || tok !== donToken) return; $('donRes').classList.remove('loading'); banner('Расчёт пожертвования: ' + e.message); }
}
function renderDonation() {
  const { amount, res } = S.donRes, b = S.base; $('donRes').classList.remove('loading');
  const dMin = res.min_after_pct - b.min_after_pct, dAvg = res.avg_after_pct - b.avg_after_pct;
  const gain = (k, v, d) => h('div', null, h('div', { class: 'k' }, k), h('div', { class: 'v num' }, fmt(v, 1) + '%'), h('div', { class: 'd' + (Math.abs(d) < .005 ? ' zero' : '') }, Math.abs(d) < .005 ? 'без изменений' : pp(d)));
  $('gain').replaceChildren(gain('Минимальное покрытие', res.min_after_pct, dMin), gain('Среднее покрытие', res.avg_after_pct, dAvg),
    h('div', null, h('div', { class: 'k' }, 'Потрачено'), h('div', { class: 'v num' }, rub(res.spent_rub)), h('div', { class: 'd zero' }, 'из ' + rub(res.spent_rub + res.remaining_rub))));
  const wrap = $('donNut');
  const nutText = (n, bn) => { const d = n.after_pct - bn.after_pct; return [fmt(n.after_pct, 1) + '%', h('small', null, Math.abs(d) < .005 ? 'без изменений' : pp(d))]; };
  if (wrap.childElementCount === res.nutrients.length) {   // обновление на месте: ширина полос плавно меняется
    res.nutrients.forEach((n, i) => {
      const row = wrap.children[i], bn = b.nutrients[i];
      row.querySelector('.ghost').dataset.w = clamp(bn.after_pct); row.querySelector('.fill').dataset.w = clamp(n.after_pct);
      row.querySelector('.tick').style.left = S.target + '%'; const p = row.querySelector('.p'); p.className = 'p' + (n.after_pct > 100.005 ? ' over' : ''); p.replaceChildren(...nutText(n, bn));
    });
  } else wrap.replaceChildren(...res.nutrients.map((n, i) => { const bn = b.nutrients[i];
    return h('div', { class: 'nrow' }, h('span', null, n.label), bar({ base: bn.after_pct, after: n.after_pct, target: S.target }), h('span', { class: 'p' + (n.after_pct > 100.005 ? ' over' : '') }, ...nutText(n, bn))); }));
  grow(wrap);
  const m = new Map();
  for (const p of b.purchases) m.set(p.name, { a: p.packs, b: 0 });
  for (const p of res.purchases) { const e = m.get(p.name) || { a: 0, b: 0 }; e.b = p.packs; m.set(p.name, e); }
  const rows = [...m].sort((x, y) => (y[1].b - y[1].a) - (x[1].b - x[1].a) || x[0].localeCompare(y[0], 'ru'));
  $('donPlan').replaceChildren(...(rows.length ? rows.map(([n, e]) => { const d = e.b - e.a;
    return h('tr', { class: d > 0 ? 'up' : d < 0 ? 'down' : '' }, h('td', null, n), h('td', { class: 'r' }, fmt(e.a, 0)), h('td', { class: 'r' }, fmt(e.b, 0)), h('td', { class: 'r d' }, d ? sgn(d) + fmt(Math.abs(d), 0) : '0')); })
    : [h('tr', null, h('td', { colspan: 4 }, 'Дополнительные закупки не требуются или невозможны в рамках ограничений.'))]));
  if (amount > 0 && res.remaining_rub > 0 && res.min_after_pct >= 99.995) $('donNote').textContent = 'Все цели достигнуты при расходе ' + rub(res.spent_rub) + ' — остаток ' + rub(res.remaining_rub) + ' для покрытия не нужен.';
  else renderDonNote();
  renderCurve(); updateExportState();
}
function renderCurve() {
  const box = $('curve'); box.replaceChildren(); if (!S.an || !S.applied) return;
  const pts = S.an.budget_analysis.filter(x => x.min_coverage_pct != null);
  if (pts.length < 2) { box.append(h('p', { class: 'note' }, 'Недостаточно рассчитанных точек для графика.')); return; }
  const bud = S.applied.budget_rub, f = levelFund(S.target);
  const dp = S.donRes && S.donRes.amount > 0 ? { x: bud + S.donRes.amount, y: S.donRes.res.min_after_pct, a: S.donRes.res.avg_after_pct, s: S.donRes.res.spent_rub } : null;
  const need = f && f.min_cost_rub != null ? f.min_cost_rub : null;
  const xmax = Math.max(...pts.map(p => p.budget_rub), dp ? dp.x : 0, need || 0, 1), W = 760, H = 240, L = 46, Rr = 16, T = 16, B = 36;
  const X = v => L + (W - L - Rr) * v / xmax, Y = v => T + (H - T - B) * (1 - v / 100);
  const svg = sv('svg', { viewBox: `0 0 ${W} ${H}`, role: 'group', 'aria-label': 'Зависимость минимального покрытия от бюджета' });
  for (const g of [0, 50, 100]) svg.append(sv('line', { x1: L, x2: W - Rr, y1: Y(g), y2: Y(g), stroke: '#DAD6C8', 'stroke-width': 1 }), sv('text', { x: L - 8, y: Y(g) + 4, 'text-anchor': 'end' }, g + '%'));
  svg.append(sv('line', { x1: L, x2: W - Rr, y1: Y(S.target), y2: Y(S.target), stroke: '#C68D4D', 'stroke-width': 2, 'stroke-dasharray': '5 5' }), sv('text', { x: L + 8, y: Y(S.target) - 7, 'text-anchor': 'start', class: 'lbl' }, 'цель ' + S.target + '%'));
  svg.append(sv('polyline', { points: pts.map(p => X(p.budget_rub) + ',' + Y(p.min_coverage_pct)).join(' '), fill: 'none', stroke: '#A7BD9C', 'stroke-width': 3, 'stroke-linejoin': 'round' }));
  for (const p of pts) {
    const cur = p.budget_percent === 100;
    const tip = 'Бюджет ' + rub(p.budget_rub) + ' (' + p.budget_percent + '% текущего): минимальное покрытие ' + fmt(p.min_coverage_pct, 1) + '%, среднее ' + fmt(p.avg_coverage_pct, 1) + '%, потрачено ' + rub(p.spent_rub) + '.';
    svg.append(sv('circle', { cx: X(p.budget_rub), cy: Y(p.min_coverage_pct), r: cur ? 7 : 5, fill: cur ? '#164D3D' : '#fff', stroke: '#164D3D', 'stroke-width': 2.5, tabindex: 0, role: 'img', 'aria-label': tip, 'data-tip': tip }));
    if (cur || p.budget_percent === 0 || p.budget_percent === 200) svg.append(sv('text', { x: X(p.budget_rub), y: H - 12, 'text-anchor': p.budget_percent === 0 ? 'start' : p.budget_percent === 200 ? 'end' : 'middle', class: cur ? 'lbl' : '' }, cur ? 'сейчас ' + rub(p.budget_rub) : rub(p.budget_rub)));
  }
  if (need != null) {
    const tip = 'Минимальный бюджет для цели ' + S.target + '%: ' + rub(need) + (need > bud ? ' (на ' + rub(need - bud) + ' больше текущего).' : ' (текущего бюджета хватает).');
    svg.append(sv('line', { x1: X(need), x2: X(need), y1: T, y2: H - B, stroke: '#C68D4D', 'stroke-width': 3 }),
      sv('line', { x1: X(need), x2: X(need), y1: T, y2: H - B, stroke: 'transparent', 'stroke-width': 16, tabindex: 0, role: 'img', 'aria-label': tip, 'data-tip': tip }),
      sv('text', { x: X(need) + (need > xmax * .6 ? -8 : 8), y: H - B - 10, 'text-anchor': need > xmax * .6 ? 'end' : 'start', class: 'lbl' }, 'минимум для цели: ' + rub(need)));
  }
  if (dp) { const tip = 'С пожертвованием: бюджет ' + rub(dp.x) + ' → минимальное покрытие ' + fmt(dp.y, 1) + '%, среднее ' + fmt(dp.a, 1) + '%, потрачено ' + rub(dp.s) + '.';
    svg.append(sv('circle', { cx: X(dp.x), cy: Y(dp.y), r: 8, fill: '#C68D4D', stroke: '#fff', 'stroke-width': 3, tabindex: 0, role: 'img', 'aria-label': tip, 'data-tip': tip })); }
  box.append(svg);
}
function statusCell(st, msg) { return h('span', { class: 'status' + (isOk(st) ? '' : st === 'time_limit' || st === 'skipped_time_limit' ? ' warn' : ' bad'), title: msg || '' }, statusText(st)); }
function renderBudgetTable() {
  const body = $('budgetBody');
  if (!S.an) { body.replaceChildren(h('tr', null, h('td', { colspan: 8 }, 'Аналитика недоступна.'))); return; }
  body.replaceChildren(...S.an.budget_analysis.flatMap(b => {
    const ok = b.min_coverage_pct != null && isOk(b.status);
    const pr = h('tr', { class: 'planrow' }, h('td', { colspan: 8 }));
    const def = ok ? (b.most_deficient.length ? b.most_deficient.map(d => lcFirst(short(d.label))).join(', ') : '—') : (b.message || '—');
    const tr = h('tr', { class: b.budget_percent === 100 ? 'cur' : '' },
      h('td', null, rub(b.budget_rub)), h('td', { class: 'r' }, b.budget_percent + '%'),
      h('td', { class: 'r' }, ok ? rub(b.spent_rub) : '—'), h('td', { class: 'r' }, ok ? fmt(b.min_coverage_pct, 1) + '%' : '—'), h('td', { class: 'r' }, ok ? fmt(b.avg_coverage_pct, 1) + '%' : '—'),
      h('td', { class: 'sm' }, def), h('td', null, statusCell(b.status, b.message)),
      h('td', null, ok ? planButton(pr, () => h('div', null, h('p', { class: 'note', style: 'margin:0 0 6px' }, 'Остаток бюджета: ' + rub(b.remaining_rub) + '.'), planTable(b.purchases)), pr.firstChild) : null));
    return [tr, pr];
  }));
}
function renderFundTable() {
  const body = $('fundBody');
  if (!S.an) { body.replaceChildren(h('tr', null, h('td', { colspan: 6 }, 'Аналитика недоступна.'))); return; }
  body.replaceChildren(...S.an.minimum_funding.flatMap(f => {
    const pr = h('tr', { class: 'planrow' }, h('td', { colspan: 6 }));
    const has = f.min_cost_rub != null;
    let vs;
    if (f.status === 'unreachable') vs = h('span', { class: 'status bad' }, 'недостижима');
    else if (!has) vs = '—';
    else if (f.funding_gap_rub > 0) vs = h('span', null, 'не хватает ', h('b', null, '+' + rub(f.funding_gap_rub)));
    else vs = h('span', null, 'запас ', h('b', null, rub(f.budget_surplus_rub)));
    const stCell = h('td', null, statusCell(f.status, f.message), f.status === 'unreachable' && f.limiting_nutrients ? h('div', { class: 'deficit' }, 'ограничивают: ' + f.limiting_nutrients.map(n => lcFirst(short(n.label))).join(', ')) : null,
      !has && f.status !== 'unreachable' && f.message ? h('div', { class: 'deficit' }, f.message) : null);
    const tr = h('tr', { class: f.target_level_pct === S.target ? 'cur' : '' },
      h('td', null, f.target_level_pct + '%'), h('td', { class: 'r' }, has ? rub(f.min_cost_rub) : '—'), h('td', { class: 'r' }, vs),
      h('td', { class: 'r' }, has ? fmt(f.achieved_min_coverage_pct, 1) + '%' : '—'), stCell,
      h('td', null, has ? planButton(pr, () => planTable(f.purchases, 'Дополнительные закупки не нужны: запасов достаточно.'), pr.firstChild) : null));
    return [tr, pr];
  }));
}

/* ================= СРАВНЕНИЕ ================= */
function renderCompare() {
  const rows = $('stratRows');
  if (!S.cmp) { rows.replaceChildren(h('p', null, 'Сравнение недоступно.')); return; }
  const d = Object.fromEntries(S.cmp.differences.map(x => [x.baseline, x]));
  rows.replaceChildren(...S.cmp.strategies.map(s => {
    const box = h('div', { class: 'planbox' });
    return h('div', { class: 'srow' + (s.id === 'milp' ? ' lead' : '') },
      h('div', { class: 'srow-h' }, h('b', null, s.name, ' ', info(s.description)), h('span', { class: 'num' }, fmt(s.min_coverage_pct, 1) + '%')),
      bar({ after: s.min_coverage_pct }),
      h('div', { class: 'meta' }, 'среднее ' + fmt(s.avg_coverage_pct, 1) + '% · потрачено ' + rub(s.spent_rub) + ' · остаток ' + rub(s.remaining_rub),
        d[s.id] ? h('span', { class: 'diff' }, 'оптимизация ' + pp(d[s.id].min_diff_pp)) : null),
      h('div', { class: 'meta' }, s.status === 'deterministic_heuristic' ? 'Детерминированный алгоритм' : isOk(s.status) ? 'Оптимум подтверждён решателем с учётом допустимой погрешности вычислений' : 'Статус: ' + statusText(s.status), ' · ', planButton(box, () => planTable(s.purchases), box, 'Полный план закупок')),
      box);
  }));
  grow(rows);
  $('matHead').replaceChildren(h('tr', null, h('th', null, 'Нутриент'), ...S.cmp.strategies.map(s => h('th', { class: 'r' }, s.id === 'milp' ? 'Оптим.' : s.id === 'equal_split' ? 'Поровну' : 'Дешёвое'))));
  $('matBody').replaceChildren(...S.cmp.strategies[0].nutrients.map((n, i) => {
    const vals = S.cmp.strategies.map(s => s.nutrients[i].capped_coverage_pct), mx = Math.max(...vals);
    return h('tr', null, h('td', null, n.label), ...vals.map(v => h('td', { class: 'r' + (v >= mx - .005 ? ' best' : '') }, fmt(v, 1) + '%')));
  }));
  const names = { equal_split: 'Равномерное распределение', cheapest_first: 'Самые дешёвые упаковки' };
  const parts = S.cmp.differences.map(x => { const hi = x.nutrients.filter(n => n.diff_pp < -.005);
    return hi.length ? names[x.baseline] + ' выше оптимизации по: ' + hi.map(n => lcFirst(short(n.label)) + ' (' + pp(-n.diff_pp) + ')').join(', ') : null; }).filter(Boolean);
  $('beatNote').textContent = parts.length ? parts.join('. ') + '.' : 'В этом сценарии ни по одному нутриенту базовые методы не превосходят оптимизацию.';
  $('stratNote').textContent = 'Оптимизируется минимум покрытия, а не каждый показатель, поэтому отдельные нутриенты у простых методов могут быть выше. Это моделирование на демонстрационных данных.';
}

/* ================= РИСКИ ================= */
function renderRisks() {
  const rows = $('stRows'), sum = $('riskSummary');
  if (!S.st) { rows.replaceChildren(h('p', null, 'Стресс-тест недоступен.')); sum.replaceChildren(); $('vul').replaceChildren(); $('recs').replaceChildren(); $('recsCount').textContent = ''; return; }
  const r = S.st.resilience, t = S.target, base = S.st.baseline, fund = Object.fromEntries(r.restoration_funding.map(f => [f.id, f]));
  const ok = S.st.scenarios.filter(x => 'delta_min_pp' in x);
  /* краткое резюме */
  const w = r.worst_scenario, v0 = r.vulnerable_nutrients[0];
  const unreach = r.restoration_funding.filter(f => f.status === 'unreachable');
  const reach = r.restoration_funding.filter(f => f.additional_funding_rub != null);
  const worstF = reach.reduce((m, f) => !m || f.additional_funding_rub > m.additional_funding_rub ? f : m, null);
  const belowBase = base.min_coverage_pct < t;
  const item = (k, v, c, sev) => h('div', null, h('div', { class: 'k' }, k), h('div', { class: 'v num' + (sev ? ' sev' : '') }, v), h('div', { class: 'c' }, c));
  const f4 = unreach.length ? item('Нужно дополнительно', 'цель недостижима', 'в сценариях: ' + unreach.map(f => f.name).join(', '), true)
    : worstF && worstF.additional_funding_rub > 0 ? item('Наибольшая потребность', '+' + rub(worstF.additional_funding_rub), worstF.name + ' — сверх бюджета сценария')
    : item('Нужно дополнительно', 'не требуется', 'цель ' + t + '% достигается во всех рассчитанных сценариях');
  sum.replaceChildren(
    w ? item('Наибольшее снижение', pp(w.delta_min_pp), w.name + ' → ' + fmt(w.min_coverage_pct, 1) + '%', w.min_coverage_pct < SEVERE) : item('Наибольшее снижение', 'нет', 'ни один сценарий не снизил покрытие'),
    item('Цель ' + t + '% не достигнута', r.scenarios_below_target.length + ' из ' + ok.length, belowBase ? 'исходный сценарий сам ниже цели на ' + fmt(t - base.min_coverage_pct, 1) + PP : 'исходный сценарий цель достигает'),
    v0 ? item('Уязвимый нутриент', short(v0.label), pp(v0.max_drop_pp) + ' в худшем сценарии') : item('Уязвимый нутриент', 'нет', 'снижений не обнаружено'),
    f4);
  $('targetNote').textContent = belowBase
    ? 'Исходный сценарий: ' + fmt(base.min_coverage_pct, 1) + '% — на ' + fmt(t - base.min_coverage_pct, 1) + PP + ' ниже цели ' + t + '%. Поэтому «снижение к исходному» и «недостижение цели» показаны отдельно.'
    : 'Исходный сценарий: ' + fmt(base.min_coverage_pct, 1) + '% — цель ' + t + '% достигнута. «Снижение к исходному» и «достижение цели» показаны отдельно.';
  /* строки */
  rows.replaceChildren(...S.st.scenarios.flatMap(x => {
    const mine = S.custom && x.id === S.custom.id;
    if (x.status === 'not_applicable') return [h('div', { class: 'strow na' }, h('div', { class: 'nm' }, x.name), h('div', { class: 'st' }, 'Неприменимо: ' + x.message))];
    if (!('delta_min_pp' in x)) return [h('div', { class: 'strow' + (mine ? ' mine' : '') }, h('div', { class: 'nm' }, x.name), h('div', { class: 'st' }, h('span', { class: 'status bad' }, statusText(x.status)), ' ' + (x.message || '')))];
    const f = fund[x.id], sev = x.min_coverage_pct < SEVERE, hit = x.min_coverage_pct >= t;
    let goal;
    if (hit) goal = h('div', { class: 'goal' }, h('span', { class: 'status' }, 'цель достигнута'));
    else if (f && f.status === 'unreachable') goal = h('div', { class: 'goal' }, h('span', { class: 'status bad' }, 'цель недостижима'), h('small', null, 'при любом бюджете'));
    else if (f && f.additional_funding_rub == null) goal = h('div', { class: 'goal' }, h('span', { class: 'status bad' }, statusText(f.status)), h('small', null, f.message || ''));
    else goal = h('div', { class: 'goal' }, h('span', { class: 'status warn' }, 'не достигнута'), h('small', null, fmt(t - x.min_coverage_pct, 1) + PP + ' до цели' + (f ? ' · ещё +' + rub(f.additional_funding_rub) : '')));
    const pl = h('div', { class: 'stplan' });
    const row = h('div', { class: 'strow' + (mine ? ' mine' : '') },
      h('div', { class: 'nm' }, x.name, info(x.description + ' Бюджет сценария: ' + rub(x.budget_rub) + '.')),
      bar({ base: base.min_coverage_pct, after: x.min_coverage_pct, target: t, risk: sev }),
      h('div', { class: 'val' + (sev ? ' sev' : '') }, fmt(x.min_coverage_pct, 0) + '%', h('div', { class: 'dl' }, pp(x.delta_min_pp))), goal,
      planButton(pl, () => h('div', null, h('p', { class: 'note', style: 'margin:0 0 6px' }, 'Бюджет сценария: ' + rub(x.budget_rub) + ', потрачено ' + rub(x.spent_rub) + '. Цены в плане — после изменения.'), planTable(x.purchases)), pl));
    return [row, pl];
  }));
  grow(rows);
  const vul = r.vulnerable_nutrients;
  $('vul').replaceChildren(...(vul.length ? vul.map(v => h('div', null, h('span', null, v.label), h('b', null, pp(v.max_drop_pp)))) : [h('div', null, 'Снижений не обнаружено.')]));
  const names = Object.fromEntries(S.st.scenarios.map(x => [x.id, x.name]));
  const pretty = tx => ruText(tx.replace(/\b[a-z]+(?:_[a-z0-9]+)+\b/g, id => names[id] ? '«' + names[id] + '»' : id));
  const recs = S.st.recommendations.filter(x => !x.startsWith('Рекомендации сформированы'));
  $('recsCount').textContent = '(' + recs.length + ')';
  $('recs').replaceChildren(...recs.map(x => h('li', null, pretty(x))), h('li', { style: 'font-size:14px;color:var(--muted)' }, 'Выводы собраны по шаблонам из расчётов на демонстрационных данных; не заменяют экспертную оценку.'));
}
async function loadStress() {
  if (!S.applied) return null;
  const tok = ++stToken; busy(true); $('stRows').classList.add('loading-block');
  const key = stKey();
  try {
    const body = { ...S.applied, target_level_pct: S.target, time_limit_s: 60 };
    if (S.custom) body.custom_scenarios = [S.custom];
    const st = await api('/api/stress-test', body);
    if (tok !== stToken) return null;
    S.st = st; if (S.rs) S.rs.st = key; renderRisks(); renderAsideRisk(); updateExportState(); return null;
  } catch (e) {
    if (tok !== stToken) return null;
    S.st = null; renderRisks(); renderAsideRisk(); updateExportState(); return e.message;
  } finally { busy(false); if (tok === stToken) $('stRows').classList.remove('loading-block'); }
}
/* пользовательский стресс-сценарий */
function renderCustomBuilder() {
  if (!S.applied) return;
  $('cProducts').replaceChildren(...S.applied.products.map(p => h('div', { class: 'pr' }, h('span', null, p.name),
    h('input', { type: 'number', step: 'any', min: -90, max: 1000, placeholder: '0', 'data-pname': p.name, 'aria-label': p.name + ': личное изменение цены, %' }),
    h('span', { class: 'chk' }, h('input', { type: 'checkbox', 'data-unav': p.name, 'aria-label': p.name + ': недоступен для закупки' }), 'нет'))));
  if (S.custom) { $('cName').value = S.custom.name; $('cPrice').value = S.custom.price_change_pct; $('cBudget').value = S.custom.budget_change_pct;
    for (const i of document.querySelectorAll('#cProducts [data-pname]')) { const v = S.custom.product_price_change_pct[i.dataset.pname]; if (v != null) i.value = v; }
    for (const i of document.querySelectorAll('#cProducts [data-unav]')) i.checked = S.custom.unavailable_products.includes(i.dataset.unav); }
}
function collectCustom() {
  const errs = [], name = $('cName').value.trim();
  if (!name) errs.push('Введите название');
  const num = (el, lo, hi, label) => { const raw = el.value.trim(), v = raw === '' ? 0 : Number(raw);
    if (!Number.isFinite(v) || v < lo || v > hi) { errs.push(label + ': допустимо от ' + lo + ' до ' + hi); el.setAttribute('aria-invalid', 'true'); return 0; }
    el.setAttribute('aria-invalid', 'false'); return v; };
  const price = num($('cPrice'), -90, 1000, 'Изменение цен'), budget = num($('cBudget'), -100, 1000, 'Изменение бюджета');
  const per = {}, unav = [];
  for (const i of document.querySelectorAll('#cProducts [data-pname]')) { const raw = i.value.trim(); if (raw === '') continue; const v = num(i, -90, 1000, i.dataset.pname + ': личное изменение цены'); if (v !== 0) per[i.dataset.pname] = v; }
  for (const i of document.querySelectorAll('#cProducts [data-unav]')) if (i.checked) unav.push(i.dataset.unav);
  return { errs, scenario: { id: 'custom', name, description: 'Пользовательский сценарий.', price_change_pct: price, budget_change_pct: budget, product_price_change_pct: per, unavailable_products: unav } };
}
async function runCustom() {
  const st = $('cStatus'); st.style.color = '';
  const { errs, scenario } = collectCustom();
  if (errs.length) { st.style.color = 'var(--risk)'; st.textContent = errs[0]; return; }
  S.custom = scenario; st.textContent = 'Считаем…'; $('cRun').disabled = true;
  const err = await loadStress(); $('cRun').disabled = false;
  if (err) { S.custom = null; st.style.color = 'var(--risk)'; st.textContent = 'Не удалось рассчитать: ' + err; await loadStress(); }
  else { st.textContent = 'Сценарий рассчитан — он отмечен в списке выше.'; const row = document.querySelector('#stRows .strow.mine'); if (row) row.scrollIntoView({ block: 'center', behavior: 'smooth' }); }
}
function resetCustom() {
  S.custom = null; $('cName').value = 'Мой сценарий'; $('cPrice').value = 0; $('cBudget').value = 0; $('cStatus').textContent = '';
  document.querySelectorAll('#cProducts input').forEach(i => { if (i.type === 'checkbox') i.checked = false; else i.value = ''; });
  loadStress();
}

/* ================= ЗАКУПКИ ================= */
function renderPlan() {
  const b = S.base; if (!b) return;
  $('planBars').replaceChildren(...b.nutrients.map(n => h('div', { class: 'nrow', style: 'grid-template-columns:150px minmax(0,1fr) 130px' }, h('span', null, n.label), bar({ base: n.before_pct, after: n.after_pct, target: S.target }),
    h('span', { class: 'p' + (n.after_pct > 100.005 ? ' over' : '') }, fmt(n.after_pct, 1) + '%', h('small', null, 'было ' + fmt(n.before_pct, 1) + '%')))));
  grow($('planBars'));
  $('planBox').replaceChildren(planTable(b.purchases), h('p', { class: 'note' }, 'Потрачено ' + rub(b.spent_rub) + ', остаток бюджета ' + rub(b.remaining_rub) + '. План — только дополнительные закупки; запасы уже учтены в покрытии.'));
}

/* ================= ЗАГРУЗКА ================= */
function loading(on) { ['stage', 'donRes'].forEach(id => $(id).classList.toggle('loading-block', on)); }
async function loadAll() {
  if (!S.scenario) return;
  const errs = validateScenario(); showErrors(errs);
  if (errs.length) { $('status').className = 'err'; $('status').textContent = 'Есть некорректные значения (' + errs.length + ').'; const bad = document.querySelector('#catalog [aria-invalid=true]'); if (bad) bad.focus(); return; }
  const tok = ++loadToken; stToken++;
  const payload = toPayload(); S.applied = payload; S.appliedJson = JSON.stringify(payload); S.dirty = false; $('dirtyNote').hidden = true; $('navApply').hidden = true;
  S.rs = {}; persistApplied();
  if (S.custom) {   // имена продуктов могли измениться — убираем устаревшие ссылки
    const names = new Set(payload.products.map(p => p.name));
    S.custom.unavailable_products = S.custom.unavailable_products.filter(n => names.has(n));
    for (const n of Object.keys(S.custom.product_price_change_pct)) if (!names.has(n)) delete S.custom.product_price_change_pct[n];
  }
  renderFacts(); renderCustomBuilder();
  updateExportState(); $('run').disabled = true; $('status').className = ''; $('status').textContent = 'Выполняется расчёт…'; banner(null); loading(true); busy(true);
  const pSt = loadStress();
  try {
    const payloadJson = S.appliedJson;
    const res = await Promise.allSettled([api('/api/optimize', payload), api('/api/analytics', { ...payload, budget_percentages: [0, 25, 50, 75, 100, 125, 150, 200], target_levels_pct: LEVELS, donations_rub: [1000], time_limit_s: 60 }), api('/api/compare', payload)]);
    if (tok !== loadToken) return;
    const keys = ['base', 'an', 'cmp'], msgs = [];
    keys.forEach((k, i) => { if (res[i].status === 'fulfilled') { S[k] = res[i].value; S.rs[k] = payloadJson; } else { S[k] = null; msgs.push(res[i].reason.message); } });
    S.donRes = null;
    if (!S.base) {
      ['bigPct', 'story', 'needAmt'].forEach(id => skel($(id), false));
      $('bigPct').textContent = '—'; $('story').textContent = 'Не удалось выполнить расчёт: ' + (msgs[0] || 'ошибка.'); $('needAmt').textContent = '—'; $('needLbl').textContent = ''; $('needSub').textContent = ''; $('stats').replaceChildren(); $('zeroNote').textContent = '';
      $('status').className = 'err'; $('status').textContent = msgs[0] || 'Ошибка расчёта.'; banner(msgs[0]);
    } else { $('status').textContent = 'Расчёт выполнен.'; if (msgs.length) banner('Часть данных недоступна: ' + msgs[0]); }
    renderHero(); renderAsideCompare(); renderCompare(); renderPlan(); renderBudgetTable(); renderFundTable(); buildDonation(); renderCurve();
    if (S.base) setDonation(S.donation);
    updateExportState();
  } finally { busy(false); if (tok === loadToken) { loading(false); $('run').disabled = false; } }
  await pSt;
}

/* ================= НАВИГАЦИЯ ================= */
function initNav() {
  const links = [...document.querySelectorAll('#nav a')], ids = links.map(a => a.getAttribute('href').slice(1));
  const setActive = id => links.forEach(a => a.setAttribute('aria-current', String(a.getAttribute('href') === '#' + id)));
  const update = () => {   // активный раздел — последний, верх которого уже прошёл линию под закреплённой шапкой
    let cur = ids[0];
    for (const id of ids) { const el = $(id); if (el && el.getBoundingClientRect().top <= 140) cur = id; }
    if (innerHeight + scrollY >= document.documentElement.scrollHeight - 4) cur = ids[ids.length - 1];
    setActive(cur); $('topbar').classList.toggle('scrolled', scrollY > 8);
  };
  update(); addEventListener('scroll', update, { passive: true }); addEventListener('resize', update);
  links.forEach(a => a.addEventListener('click', () => setTimeout(update, 600)));
  document.querySelectorAll('[data-setup]').forEach(a => a.addEventListener('click', () => setTimeout(() => { const i = $('inPeople'); if (i) i.focus({ preventScroll: true }); }, 500)));
  $('navApply').addEventListener('click', () => loadAll());
}

/* ================= ИНИЦИАЛИЗАЦИЯ ================= */
async function init() {
  initGauge(); buildSeg(); initCatalogControls(); initTransfer(); initNav();
  $('donRange').addEventListener('input', e => setDonation(Number(e.target.value)));
  $('donNum').addEventListener('input', e => { const v = Number(e.target.value); if (e.target.value !== '' && v >= 0) setDonation(v); });
  $('donNum').addEventListener('blur', e => { e.target.value = S.donation; });
  $('run').addEventListener('click', () => loadAll());
  $('cRun').addEventListener('click', runCustom); $('cReset').addEventListener('click', resetCustom);
  $('catRestore').addEventListener('click', async () => { try { if (await restoreDemo()) await loadAll(); } catch (e) { banner('Не удалось восстановить демо-сценарий: ' + e.message); } });
  try {
    const [tpl, src] = await Promise.all([apiGet('/api/demo'), apiGet('/api/sources').catch(() => null)]);
    loadScenario(tpl, src); S.demoJson = JSON.stringify(toPayload());
    const saved = tryRestore(); if (saved) applyData(saved); else { renderParams(); renderHead(); renderCatalog(); setSaveNote(store ? 'demo' : 'unavailable'); }
    if (saved) { updateSeg(); notify('Восстановлен сохранённый сценарий' + (saved.savedAt ? ' от ' + saved.savedAt.slice(0, 10) : '') + '. Чтобы вернуться к демо-данным, нажмите «Восстановить демо-сценарий» в каталоге.'); }
    if (src) $('srcMeta').textContent = 'Загружено записей USDA: ' + src.products.length + '. Методика пересчёта: ' + src.method + '. Контрольные суммы исходных файлов хранятся в data/nutrition_sources.json.';
    $('run').disabled = false; await loadAll();
  } catch (e) { banner('Не удалось загрузить сценарий: ' + e.message); }
}
init();
