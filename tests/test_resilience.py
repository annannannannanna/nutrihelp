import math
from pathlib import Path

import numpy as np
import pytest
from fastapi.testclient import TestClient

import analytics as A
import resilience as R
from app import app
from optimizer import KEYS, Product, Scenario, effective_max_buy, optimize

DEMO = Path(__file__).parents[1] / 'data/demo.json'
OK = 'optimal_with_numerical_tolerance'


def demo():
    return Scenario.model_validate_json(DEMO.read_text(encoding='utf-8'))


def prod(name, price, vals, stock=0, max_buy=3):
    return Product(name=name, pack_g=100, price_rub=price, stock=stock, max_buy=max_buy,
                   nutrients={k: v for k, v in zip(KEYS, vals)})


def small(budget=7, max_buy=3):
    """Цель 10 по каждому нутриенту: A — нечётные, B — чётные, C — 60% всех."""
    p = [prod('A', 4, [10, 0, 10, 0, 10, 0], max_buy=max_buy), prod('B', 3, [0, 10, 0, 10, 0, 10], max_buy=max_buy),
         prod('C', 5, [6] * 6, max_buy=max_buy)]
    return Scenario(people=1, days=1, budget_rub=budget, targets_per_person_day={k: 10 for k in KEYS}, products=p)


def preset(sid):
    return next(p for p in R.preset_scenarios() if p.id == sid)


@pytest.fixture(scope='module')
def stress():
    return R.stress_test(demo())


def by_id(res, sid):
    return next(x for x in res['scenarios'] if x['id'] == sid)


# ---- параметры стресс-сценариев ----
def test_price_growth_applied_with_ceiling_and_source_untouched():
    s = demo(); before = s.model_dump()
    m, ch = R.apply_stress(s, preset('price_plus_10'))
    for old, new in zip(s.products, m.products):
        assert new.price_rub == math.ceil(old.price_rub * 110 / 100 - 1e-9)
    assert m.budget_rub == s.budget_rub and ch['budget_rub_after'] == 22000
    assert s.model_dump() == before


def test_budget_cut_and_combined():
    s = demo()
    assert R.apply_stress(s, preset('budget_minus_20'))[0].budget_rub == 17600
    m, _ = R.apply_stress(s, preset('combined_price20_budget15'))
    assert m.budget_rub == 18700 and [p.price_rub for p in m.products][0] == 132   # 110 × 1.2


def test_unavailable_keeps_stock_and_blocks_purchases():
    s = demo(); milk = next(p for p in s.products if 'Молоко' in p.name); milk.stock = 7
    m, ch = R.apply_stress(s, preset('milk_unavailable'))
    mm = next(p for p in m.products if p.name == milk.name)
    assert mm.stock == 7 and mm.max_buy == 0 and effective_max_buy(mm, m) == 0
    assert ch['unavailable_products'] == [milk.name]
    r = R.run_stress(s, preset('milk_unavailable'), A.solve_budget(s, s.budget_rub))
    assert all(p['name'] != milk.name for p in r['purchases'])
    assert next(p for p in s.products if p.name == milk.name).max_buy == 150    # исходный сценарий не изменён


def test_stock_still_counts_for_coverage_when_unavailable():
    s = demo(); s.budget_rub = 0
    st = R.StressScenario(name='x', unavailable_products=[p.name for p in s.products])
    r = R.run_stress(s, st, A.solve_budget(s, 0))
    assert r['purchases'] == [] and r['delta_min_pp'] == 0 and r['delta_avg_pp'] == 0   # запасы дают то же покрытие
    assert r['avg_coverage_pct'] == A.solve_budget(s, 0)['avg_coverage_pct'] > 0


def test_stress_results_are_consistent(stress):
    base = stress['baseline']
    assert [x['id'] for x in stress['scenarios']] == ['price_plus_10', 'price_plus_20', 'price_plus_30',
                                                      'budget_minus_20', 'milk_unavailable', 'sardines_unavailable',
                                                      'combined_price20_budget15']
    for x in stress['scenarios']:
        assert x['status'] == OK and x['spent_rub'] <= x['budget_rub']
        assert x['delta_min_pp'] <= 0.011 and x['delta_avg_pp'] <= 0.011     # ухудшение условий не улучшает оптимум
        assert x['delta_min_pp'] == pytest.approx(x['min_coverage_pct'] - base['min_coverage_pct'], abs=0.011)
        assert len(x['nutrients']) == 6 and all('delta_pp' in n for n in x['nutrients'])
        assert x['description'] and x['changes']['applicable']
    ups = [by_id(stress, i)['min_coverage_pct'] for i in ('price_plus_10', 'price_plus_20', 'price_plus_30')]
    assert ups[0] >= ups[1] >= ups[2]
    assert by_id(stress, 'combined_price20_budget15')['min_coverage_pct'] <= by_id(stress, 'price_plus_20')['min_coverage_pct']


def test_missing_milk_and_sardines_not_applicable():
    s = demo(); s.products = [p for p in s.products if 'Молоко' not in p.name and 'Сардины' not in p.name]
    r = R.stress_test(s)
    assert by_id(r, 'milk_unavailable')['status'] == 'not_applicable'
    assert by_id(r, 'sardines_unavailable')['status'] == 'not_applicable' and 'message' in by_id(r, 'milk_unavailable')
    assert by_id(r, 'price_plus_10')['status'] == OK and r['recommendations']
    assert all(f['id'] not in ('milk_unavailable', 'sardines_unavailable') for f in r['resilience']['restoration_funding'])


def test_custom_scenario():
    s = demo()
    st = R.StressScenario(id='c1', name='Своё', price_change_pct=10, budget_change_pct=5,
                          product_price_change_pct={'Гречка': 50}, unavailable_products=['Рис'])
    r = R.stress_test(s, [st], include_presets=False)
    assert [x['id'] for x in r['scenarios']] == ['c1']
    c = r['scenarios'][0]
    assert c['changes']['budget_rub_after'] == 23100
    assert {x['name']: x['new_price_rub'] for x in c['changes']['price_changes']}['Гречка'] == math.ceil(110 * 1.1 * 1.5 - 1e-9)
    assert all(p['name'] != 'Рис' for p in c['purchases'])
    with pytest.raises(ValueError):
        R.apply_stress(s, R.StressScenario(name='bad', unavailable_products=['Нет такого']))


# ---- устойчивость ----
def test_resilience_assessment(stress):
    res = stress['resilience']
    assert res['worst_scenario']['id'] == 'milk_unavailable' and res['worst_scenario']['delta_min_pp'] < -30
    assert res['vulnerable_nutrients'][0]['key'] == 'calcium_mg'
    below = {x['id'] for x in res['scenarios_below_target']}
    assert 'price_plus_20' in below and all(by_id(stress, i)['min_coverage_pct'] < 90 for i in below)
    assert {f['id'] for f in res['restoration_funding']} == below


def test_restoration_funding_matches_inverse_problem(stress):
    f = next(x for x in stress['resilience']['restoration_funding'] if x['id'] == 'budget_minus_20')
    assert f['min_cost_rub'] == 24000 and f['additional_funding_rub'] == 6400   # против урезанного бюджета 17600
    assert f['additional_vs_original_budget_rub'] == 2000
    s = demo(); m, _ = R.apply_stress(s, preset('budget_minus_20'))
    assert A.solve_budget(m, m.budget_rub + f['additional_funding_rub'])['min_coverage_pct'] >= 90
    assert A.solve_budget(m, m.budget_rub + f['additional_funding_rub'] - 1)['min_coverage_pct'] < 90


def test_unreachable_target_reported_explicitly():
    s = small(max_buy=0)
    r = R.stress_test(s, target_level_pct=100)
    fs = r['resilience']['restoration_funding']
    assert fs and all(f['status'] == 'unreachable' and f['min_cost_rub'] is None
                      and f['additional_funding_rub'] is None and 'недостижима' in f['message'] for f in fs)
    assert any('недостижима' in x for x in r['recommendations'])


def test_stress_time_limit_does_not_fake_results():
    r = R.stress_test(demo(), time_limit_s=1e-9)
    assert r['baseline']['status'] == 'skipped_time_limit' and 'nutrients' not in r['baseline']
    assert all('delta_min_pp' not in x for x in r['scenarios']) and 'недоступна' in r['recommendations'][0]


def test_stress_does_not_mutate_input():
    s = demo(); before = s.model_dump()
    R.stress_test(s, [R.StressScenario(id='c', name='c', price_change_pct=5)])
    R.compare_strategies(s)
    assert s.model_dump() == before


# ---- стратегии ----
def test_small_scenario_known_comparison():
    c = R.compare_strategies(small(budget=7))
    st = {x['id']: x for x in c['strategies']}
    assert st['milp']['min_coverage_pct'] == 100 and st['milp']['avg_coverage_pct'] == 100 and st['milp']['spent_rub'] == 7
    for sid in ('equal_split', 'cheapest_first'):    # обе берут 2 упаковки B (6 ₽): чётные нутриенты 200%→100%, нечётные 0
        assert [(p['name'], p['packs']) for p in st[sid]['purchases']] == [('B', 2)]
        assert (st[sid]['spent_rub'], st[sid]['remaining_rub']) == (6, 1)
        assert st[sid]['min_coverage_pct'] == 0 and st[sid]['avg_coverage_pct'] == 50
    d = {x['baseline']: x for x in c['differences']}
    assert d['equal_split']['min_diff_pp'] == 100 and d['equal_split']['avg_diff_pp'] == 50
    assert d['equal_split']['spent_diff_rub'] == 1 and d['equal_split']['baseline_higher_nutrients'] == []


def test_equal_split_and_cheapest_first_known_plans():
    assert list(R.cheapest_first([5, 3, 4], [10, 2, 10], 20)) == [0, 2, 3]   # B до лимита 2 (6 ₽), затем A(4) ×3 = 12 → 18; остаток 2
    assert list(R.equal_split([10, 10], [5, 5], 40)) == [2, 2]               # 20 ₽ каждому → по 2 упаковки
    assert list(R.equal_split([10, 10], [1, 5], 40)) == [1, 3]               # остаток первого раунда уходит второму


@pytest.mark.parametrize('budget', [0, 1, 500, 5000, 22000, 60000])
def test_all_strategies_respect_budget_integrality_and_limits(budget):
    s = demo(); s.budget_rub = budget; s.default_max_g_per_person = 4000; s.products[0].max_g_per_person = 1500
    c = R.compare_strategies(s)
    by = {p.name: p for p in s.products}
    assert [x['id'] for x in c['strategies']] == ['milp', 'equal_split', 'cheapest_first']
    for st in c['strategies']:
        assert st['status'] and st['spent_rub'] <= budget and st['remaining_rub'] == budget - st['spent_rub']
        assert st['spent_rub'] == sum(p['cost_rub'] for p in st['purchases'])
        for p in st['purchases']:
            assert isinstance(p['packs'], int) and 0 < p['packs'] <= effective_max_buy(by[p['name']], s)


def test_evaluate_plan_nutrient_correctness():
    s = demo(); x = np.zeros(len(s.products), dtype=int); x[0] = 3; x[5] = 10
    r = R.evaluate_plan(s, x, 'test')
    for j, k in enumerate(KEYS):
        total = sum((p.stock + q) * p.nutrients[k] for p, q in zip(s.products, x))
        target = s.targets_per_person_day[k] * s.people * s.days
        assert r['nutrients'][j]['coverage_pct'] == pytest.approx(total / target * 100, abs=1e-3)
    assert r['spent_rub'] == 3 * s.products[0].price_rub + 10 * s.products[5].price_rub
    with pytest.raises(RuntimeError):
        R.evaluate_plan(s, np.full(len(s.products), 1000), 'test')    # нарушение лимитов/бюджета


def test_zero_budget_all_strategies():
    s = demo(); s.budget_rub = 0
    c = R.compare_strategies(s)
    assert all(x['purchases'] == [] and x['spent_rub'] == 0 for x in c['strategies'])
    assert c['strategies'][0]['status'] == OK
    assert len({x['min_coverage_pct'] for x in c['strategies']}) == 1 and all(d['min_diff_pp'] == 0 for d in c['differences'])


def test_no_available_products():
    s = demo()
    for p in s.products: p.max_buy = 0
    c = R.compare_strategies(s)
    assert all(x['purchases'] == [] for x in c['strategies']) and all(d['avg_diff_pp'] == 0 for d in c['differences'])


def test_baselines_deterministic():
    s = demo()
    a, b = R.compare_strategies(s), R.compare_strategies(s)
    for k in ('equal_split', 'cheapest_first'):
        assert next(x for x in a['strategies'] if x['id'] == k) == next(x for x in b['strategies'] if x['id'] == k)
    assert a['differences'] == b['differences']


def test_milp_not_worse_in_optimized_criterion_and_honest_about_others():
    for budget in (3000, 10000, 22000, 40000):
        s = demo(); s.budget_rub = budget
        for d in R.compare_strategies(s)['differences']:
            assert d['min_diff_pp'] >= -0.011               # MILP максимизирует именно минимум
            assert d['verdict'] and 'baseline_higher_nutrients' in d   # отставание по отдельным нутриентам не скрывается


def test_demo_comparison_reports_baseline_advantage_on_some_nutrients():
    c = R.compare_strategies(demo())
    d = {x['baseline']: x for x in c['differences']}
    assert d['equal_split']['baseline_higher_nutrients'] and 'выше по нутриентам' in d['equal_split']['verdict']


# ---- API ----
def test_api_stress_test():
    c = TestClient(app); d = c.get('/api/demo').json()
    r = c.post('/api/stress-test', json=d)
    assert r.status_code == 200
    j = r.json()
    assert len(j['scenarios']) == 7 and set(j) >= {'baseline', 'resilience', 'recommendations', 'notes', 'elapsed_s'}
    j2 = c.post('/api/stress-test', json={**d, 'include_presets': False, 'target_level_pct': 80, 'custom_scenarios': [
        {'id': 'u', 'name': 'U', 'price_change_pct': 15, 'unavailable_products': ['Рис']}]}).json()
    assert [x['id'] for x in j2['scenarios']] == ['u'] and j2['resilience']['target_level_pct'] == 80


def test_api_stress_test_validation():
    c = TestClient(app); d = c.get('/api/demo').json()
    ok = {'id': 'u', 'name': 'U'}
    for bad in ({'target_level_pct': 0}, {'target_level_pct': 101}, {'time_limit_s': 0}, {'budget_rub': -1},
                {'include_presets': False}, {'unknown': 1},
                {'custom_scenarios': [{**ok, 'unavailable_products': ['Нет']}]},
                {'custom_scenarios': [{**ok, 'price_change_pct': -100}]},
                {'custom_scenarios': [{**ok, 'budget_change_pct': -101}]},
                {'custom_scenarios': [{**ok, 'extra': 1}]},
                {'custom_scenarios': [ok, ok], 'include_presets': False},
                {'custom_scenarios': [{**ok, 'id': 'milk_unavailable'}]},
                {'custom_scenarios': [{**ok, 'unavailable_keywords': ['x']}]}):
        assert c.post('/api/stress-test', json={**d, **bad}).status_code == 422, bad


def test_api_compare():
    c = TestClient(app); d = c.get('/api/demo').json()
    r = c.post('/api/compare', json=d)
    assert r.status_code == 200
    j = r.json()
    assert [s['id'] for s in j['strategies']] == ['milp', 'equal_split', 'cheapest_first'] and len(j['differences']) == 2
    assert all('description' in s and 'nutrients' in s for s in j['strategies'])
    assert c.post('/api/compare', json={**d, 'budget_rub': -1}).status_code == 422
    assert c.post('/api/compare', json={**d, 'unknown': 1}).status_code == 422


def test_backward_compatibility():
    c = TestClient(app); d = c.get('/api/demo').json()
    assert c.post('/api/optimize', json=d).json() == optimize(demo())
    assert c.post('/api/analytics', json=d).status_code == 200
    assert c.post('/api/optimize', json={**d, 'target_level_pct': 90}).status_code == 422
    assert c.get('/').status_code == 200


def test_api_sources_and_static_assets():
    c = TestClient(app)
    j = c.get('/api/sources').json()
    names = {p['name'] for p in c.get('/api/demo').json()['products']}
    assert {p['product'] for p in j['products']} == names
    assert all(p['url'].startswith('https://fdc.nal.usda.gov/') for p in j['products'])
    for path in ('/static/styles.css', '/static/core.js', '/static/catalog.js', '/static/app.js',
                 '/static/logo.svg', '/static/favicon.svg'):
        assert c.get(path).status_code == 200, path
