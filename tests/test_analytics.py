import copy
import itertools
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

import analytics as A
from app import app
from optimizer import KEYS, Product, Scenario, effective_max_buy, optimize

DEMO = Path(__file__).parents[1] / 'data/demo.json'
OK = 'optimal_with_numerical_tolerance'


def demo():
    return Scenario.model_validate_json(DEMO.read_text(encoding='utf-8'))


def prod(name, price, nutrient_values, stock=0, max_buy=3, pack_g=100):
    return Product(name=name, pack_g=pack_g, price_rub=price, stock=stock, max_buy=max_buy,
                   nutrients={k: v for k, v in zip(KEYS, nutrient_values)})


def small(budget=0, stock_a=0):
    """Цель 10 по каждому нутриенту. A закрывает нечётные, B — чётные, C — понемногу всё."""
    p = [prod('A', 4, [10, 0, 10, 0, 10, 0], stock=stock_a),
         prod('B', 3, [0, 10, 0, 10, 0, 10]),
         prod('C', 5, [6] * 6)]
    return Scenario(people=1, days=1, budget_rub=budget, targets_per_person_day={k: 10 for k in KEYS}, products=p)


@pytest.fixture(scope='module')
def full():
    return A.analyze(demo())


# ---- прямая задача по бюджетам ----
def test_zero_budget_buys_nothing():
    r = A.budget_analysis(small(budget=0))
    assert len(r) == 1 and r[0]['budget_rub'] == 0       # 8 процентов от 0 сведены к одному сценарию
    assert r[0]['spent_rub'] == 0 and r[0]['purchases'] == []
    assert r[0]['min_coverage_pct'] == 0 and r[0]['status'] == OK


def test_budget_dedup_and_order():
    r = A.budget_analysis(demo(), [100, 100, 50, 0, 0])
    assert [x['budget_percent'] for x in r] == [0, 50, 100]
    s = demo(); s.budget_rub = 1
    r = A.budget_analysis(s, [0, 25, 50, 200])      # 0, 0.25, 0.5 ₽ округляются до 0 ₽ — остаётся один сценарий
    assert [x['budget_rub'] for x in r] == [0, 2] and [x['budget_percent'] for x in r] == [0, 200]


def test_budget_result_fields(full):
    assert [b['budget_percent'] for b in full['budget_analysis']] == [0, 25, 50, 75, 100, 125, 150, 200]
    for b in full['budget_analysis']:
        assert b['status'] == OK and b['spent_rub'] <= b['budget_rub']
        assert {x['key'] for x in b['nutrients']} == set(KEYS)
        assert all(d['capped_coverage_pct'] < 100 for d in b['most_deficient']) and len(b['most_deficient']) <= 3
        assert sum(p['cost_rub'] for p in b['purchases']) == b['spent_rub']


def test_min_coverage_nondecreasing_with_budget(full):
    mins = [b['min_coverage_pct'] for b in full['budget_analysis']]
    avgs = [b['avg_coverage_pct'] for b in full['budget_analysis']]
    assert all(b >= a - 0.011 for a, b in zip(mins, mins[1:]))   # округление до 0.01
    assert mins[0] == 0 and mins[-1] == 100
    assert all(b >= a - 0.011 for a, b in zip(avgs, avgs[1:]))


def test_budget_100_matches_core_optimizer(full):
    r = optimize(demo()); b100 = next(b for b in full['budget_analysis'] if b['budget_percent'] == 100)
    assert (b100['spent_rub'], b100['min_coverage_pct'], b100['avg_coverage_pct']) == \
           (r['spent_rub'], r['min_after_pct'], r['avg_after_pct'])


# ---- обратная задача ----
def test_inverse_known_exact_solutions():
    s = small()
    r = A.minimum_funding(s, 100)          # A+B = 7 ₽ дешевле, чем 2×C = 10 ₽
    assert r['status'] == OK and r['min_cost_rub'] == 7
    assert sorted((p['name'], p['packs']) for p in r['purchases']) == [('A', 1), ('B', 1)]
    r = A.minimum_funding(s, 60)           # одна C даёт 60% по всем и стоит 5 ₽ (A+B стоят 7)
    assert r['min_cost_rub'] == 5 and r['purchases'][0]['name'] == 'C'
    assert A.minimum_funding(small(stock_a=1), 100)['min_cost_rub'] == 3   # запас A закрывает нечётные


def test_inverse_matches_exhaustive_search():
    s = small()
    caps = [p.max_buy for p in s.products]
    for level in (30, 70, 90, 100):
        best = min(sum(q * p.price_rub for q, p in zip(x, s.products))
                   for x in itertools.product(*[range(c + 1) for c in caps])
                   if all(sum(q * p.nutrients[k] for q, p in zip(x, s.products)) >= level / 10 - 1e-9 for k in KEYS))
        assert A.minimum_funding(s, level)['min_cost_rub'] == best


def test_inverse_ignores_budget_and_reports_gap():
    s = small(budget=2)
    r = A.minimum_funding(s, 100)
    assert r['min_cost_rub'] == 7 and r['funding_gap_rub'] == 5 and r['budget_surplus_rub'] == 0
    s.budget_rub = 20
    r = A.minimum_funding(s, 100)
    assert r['min_cost_rub'] == 7 and r['funding_gap_rub'] == 0 and r['budget_surplus_rub'] == 13


def test_inverse_existing_stock_sufficient():
    s = small()
    for p in s.products: p.stock = 5
    r = A.minimum_funding(s, 100)
    assert r['status'] == OK and r['min_cost_rub'] == 0 and r['purchases'] == [] and r['funding_gap_rub'] == 0


def test_inverse_unreachable_is_explicit_not_zero():
    s = small()
    for p in s.products: p.max_buy = 0
    r = A.minimum_funding(s, 100)
    assert r['status'] == 'unreachable' and r['min_cost_rub'] is None and r['funding_gap_rub'] is None
    assert 'недостижима' in r['message'] and len(r['limiting_nutrients']) == 6
    # недостижимо также из-за лимита на человека: 1 г на человека — купить почти ничего нельзя
    d = demo(); d.default_max_g_per_person = 1
    r = A.minimum_funding(d, 100)
    assert r['status'] == 'unreachable' and r['min_cost_rub'] is None


def test_inverse_integer_packs_and_purchase_limits():
    s = demo()
    s.default_max_g_per_person = 3000      # на 100 человек: ограничивает закупку с учётом упаковки и запаса
    s.products[0].max_g_per_person = 2000
    for level in (70, 100):
        r = A.minimum_funding(s, level)
        by = {p.name: p for p in s.products}
        if r['status'] != OK:
            assert r['min_cost_rub'] is None; continue
        for x in r['purchases']:
            assert isinstance(x['packs'], int) and x['packs'] > 0
            assert x['packs'] <= effective_max_buy(by[x['name']], s) <= by[x['name']].max_buy
            assert x['cost_rub'] == x['packs'] * by[x['name']].price_rub
        assert r['min_cost_rub'] == sum(x['cost_rub'] for x in r['purchases'])
        assert r['achieved_min_coverage_pct'] >= level - 1e-4


def test_inverse_levels_on_demo(full):
    f = full['minimum_funding']
    assert [x['target_level_pct'] for x in f] == [70, 80, 90, 100]
    costs = [x['min_cost_rub'] for x in f]
    assert all(c is not None for c in costs) and costs == sorted(costs)
    assert all(x['achieved_min_coverage_pct'] >= x['target_level_pct'] - 1e-4 for x in f)
    # согласованность с прямой задачей: при бюджете = min_cost цель 100% достигается
    r = A.solve_budget(demo(), f[-1]['min_cost_rub'])
    assert r['min_coverage_pct'] == 100.0
    assert A.solve_budget(demo(), f[-1]['min_cost_rub'] - 1)['min_coverage_pct'] < 100.0


def test_inverse_time_limit_not_reported_as_optimal():
    r = A.minimum_funding(small(), 100, time_limit=0)
    assert r['status'] == 'skipped_time_limit' and r['min_cost_rub'] is None


# ---- пожертвования ----
def test_donations(full):
    d = full['donation_analysis']
    assert [x['donation_rub'] for x in d['scenarios']] == [1000, 5000, 10000]
    base = d['baseline']
    for x in d['scenarios']:
        assert x['min_gain_pp'] >= -0.011 and x['avg_gain_pp'] >= -0.011
        assert x['min_gain_pp'] == pytest.approx(x['min_coverage_pct'] - base['min_coverage_pct'], abs=0.011)
        assert len(x['nutrients']) == 6 and all('delta_pp' in n for n in x['nutrients'])
    assert d['scenarios'][-1]['avg_gain_pp'] > 0
    assert 'unit' in d


# ---- общие свойства ----
def test_scenario_not_mutated():
    s = demo(); before = s.model_dump()
    A.analyze(s, [0, 100], [100], [1000])
    assert s.model_dump() == before


def test_total_time_limit_marks_skipped_not_zero():
    r = A.analyze(demo(), [50, 100], [100], [1000], time_limit_s=1e-9)
    assert all(b['status'] == 'skipped_time_limit' and 'spent_rub' not in b for b in r['budget_analysis'])
    assert r['minimum_funding'][0]['status'] == 'skipped_time_limit'
    assert r['donation_analysis']['scenarios'][0]['status'] == 'skipped_time_limit'


# ---- API ----
def test_api_analytics():
    c = TestClient(app); d = c.get('/api/demo').json()
    d.update(budget_percentages=[0, 100], target_levels_pct=[90], donations_rub=[1000])
    r = c.post('/api/analytics', json=d)
    assert r.status_code == 200
    j = r.json()
    assert set(j) >= {'budget_analysis', 'minimum_funding', 'donation_analysis', 'units', 'notes', 'elapsed_s'}
    assert [b['budget_percent'] for b in j['budget_analysis']] == [0, 100]
    assert j['minimum_funding'][0]['target_level_pct'] == 90
    assert len(j['donation_analysis']['scenarios']) == 1


def test_api_analytics_defaults_and_validation():
    c = TestClient(app); d = c.get('/api/demo').json()
    j = c.post('/api/analytics', json=d).json()
    assert len(j['budget_analysis']) == 8 and len(j['minimum_funding']) == 4 and len(j['donation_analysis']['scenarios']) == 3
    for bad in ({'budget_rub': -1}, {'target_levels_pct': [0]}, {'target_levels_pct': [101]}, {'donations_rub': [-5]},
                {'budget_percentages': []}, {'time_limit_s': 0}, {'unknown': 1}):
        assert c.post('/api/analytics', json={**d, **bad}).status_code == 422, bad


def test_api_analytics_unreachable_reported():
    c = TestClient(app); d = c.get('/api/demo').json()
    for p in d['products']: p['max_buy'] = 0
    j = c.post('/api/analytics', json={**d, 'target_levels_pct': [100]}).json()
    f = j['minimum_funding'][0]
    assert f['status'] == 'unreachable' and f['min_cost_rub'] is None


def test_backward_compatibility_optimize_and_demo_unchanged():
    c = TestClient(app); d = c.get('/api/demo').json()
    assert 'budget_percentages' not in d
    r = c.post('/api/optimize', json=d)
    assert r.status_code == 200 and r.json() == optimize(demo())
    assert c.post('/api/optimize', json={**d, 'budget_percentages': [100]}).status_code == 422  # optimize строг, как раньше
    assert c.get('/').status_code == 200
