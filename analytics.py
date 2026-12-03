"""Сценарная аналитика NutriHelp Impact: зависимость от бюджета, обратная задача, эффект пожертвований.

Прямая задача переиспользует optimizer.optimize (без изменений). Обратная задача — отдельная MILP:
минимизировать стоимость закупок при покрытии каждого нутриента не ниже заданного уровня, без бюджета.
Исходный сценарий никогда не изменяется: расчёты идут на глубоких копиях.
"""
import time
from typing import Annotated, Optional

import numpy as np
from pydantic import Field
from scipy.optimize import Bounds, LinearConstraint, milp

from optimizer import KEYS, NUTRIENTS, Scenario, effective_max_buy, optimize

BUDGET_PERCENTS = (0, 25, 50, 75, 100, 125, 150, 200)
TARGET_LEVELS_PCT = (70, 80, 90, 100)
DONATIONS_RUB = (1000, 5000, 10000)
MAX_BUDGET_RUB = 100_000_000  # тот же предел, что в Scenario.budget_rub
SOLVER_TIME_LIMIT_S = 8.0     # лимит одной MILP-задачи (как в optimizer.optimize)
VERIFY_TOL = 1e-6             # допуск проверки покрытия после решения (доли единицы)

NOTE_COVERAGE = ('Покрытие = (запас + закупка) / совокупная цель сценария по нутриенту. Это совокупный показатель, '
                 'он не равен числу полностью обеспеченных людей и не гарантирует равномерность распределения.')


class AnalyticsRequest(Scenario):
    """Тот же сценарий, что у /api/optimize, плюс необязательные параметры аналитики."""
    budget_percentages: list[Annotated[int, Field(ge=0, le=1000)]] = Field(default=list(BUDGET_PERCENTS), min_length=1, max_length=12)
    target_levels_pct: list[Annotated[int, Field(ge=1, le=100)]] = Field(default=list(TARGET_LEVELS_PCT), min_length=1, max_length=8)
    donations_rub: list[Annotated[int, Field(gt=0, le=MAX_BUDGET_RUB)]] = Field(default=list(DONATIONS_RUB), min_length=1, max_length=8)
    time_limit_s: float = Field(default=60.0, gt=0, le=120, allow_inf_nan=False)   # общий лимит ограничен для публичного сервера


def _arrays(s):
    """Запас-покрытие before, матрица a (нутриент × продукт, на единицу цели), цены, верхние границы закупки."""
    price = np.array([p.price_rub for p in s.products], dtype=float)
    stock = np.array([p.stock for p in s.products], dtype=float)
    caps = np.array([effective_max_buy(p, s) for p in s.products], dtype=float)
    target = np.array([s.targets_per_person_day[k] for k in KEYS]) * s.people * s.days
    values = np.array([[p.nutrients[k] for p in s.products] for k in KEYS])
    return values @ stock / target, values / target[:, None], price, caps


def _nutrient_rows(before, after):
    return [{'key': k, 'label': NUTRIENTS[k], 'before_pct': round(float(before[j]) * 100, 2),
             'coverage_pct': round(float(after[j]) * 100, 4),
             'capped_coverage_pct': round(float(min(max(after[j], 0.0), 1.0)) * 100, 2)}
            for j, k in enumerate(KEYS)]


def _deficient(rows, count=3):
    """Нутриенты с наименьшим ограниченным покрытием (только ниже 100%)."""
    low = sorted((r for r in rows if r['capped_coverage_pct'] < 100), key=lambda r: r['capped_coverage_pct'])
    return [{'key': r['key'], 'label': r['label'], 'capped_coverage_pct': r['capped_coverage_pct']} for r in low[:count]]


def _clip_stats(after):
    capped = np.clip(after, 0, 1)
    return round(float(capped.min()) * 100, 2), round(float(capped.mean()) * 100, 2)


def solve_budget(s: Scenario, budget_rub: int, deadline: Optional[float] = None) -> dict:
    """Прямая задача для одного бюджета через optimizer.optimize (исходный сценарий не меняется)."""
    base = {'budget_rub': budget_rub}
    if deadline is not None and time.monotonic() >= deadline:
        return {**base, 'status': 'skipped_time_limit', 'message': 'Исчерпан общий лимит времени аналитики.'}
    if budget_rub > MAX_BUDGET_RUB:
        return {**base, 'status': 'error', 'message': f'Бюджет превышает допустимый предел {MAX_BUDGET_RUB} ₽.'}
    c = s.model_copy(deep=True)
    c.budget_rub = int(budget_rub)
    try:
        r = optimize(c)
    except RuntimeError as exc:  # решатель не подтвердил оптимум (в т.ч. лимит времени)
        return {**base, 'status': 'solver_failed', 'message': str(exc)}
    rows = [{'key': x['key'], 'label': x['label'], 'before_pct': x['before_pct'], 'coverage_pct': x['after_pct'],
             'capped_coverage_pct': round(min(max(x['after_pct'], 0.0), 100.0), 2)} for x in r['nutrients']]
    return {**base, 'spent_rub': r['spent_rub'], 'remaining_rub': r['remaining_rub'],
            'min_coverage_pct': r['min_after_pct'], 'avg_coverage_pct': r['avg_after_pct'],
            'min_before_pct': r['min_before_pct'], 'avg_before_pct': r['avg_before_pct'],
            'nutrients': rows, 'most_deficient': _deficient(rows), 'purchases': r['purchases'],
            'status': r['status']}


def budget_analysis(s: Scenario, percents=BUDGET_PERCENTS, cache=None, deadline=None) -> list:
    """Оптимальные закупки для долей текущего бюджета; дубли бюджетов (в рублях) устраняются."""
    cache = {} if cache is None else cache
    out, seen = [], set()
    for pct in sorted(set(percents)):
        budget = int(round(s.budget_rub * pct / 100))
        if budget in seen:
            continue
        seen.add(budget)
        if budget not in cache:
            cache[budget] = solve_budget(s, budget, deadline)
        out.append({'budget_percent': pct, **cache[budget]})
    return out


def minimum_funding(s: Scenario, level_pct: int, time_limit: float = SOLVER_TIME_LIMIT_S) -> dict:
    """Обратная задача: min sum(price·x) при покрытии каждого нутриента >= level, x целые, 0 <= x <= лимит закупки.

    Бюджет сценария в ограничения не входит; используется только для сравнения (дефицит/избыток).
    """
    level = level_pct / 100
    before, a, price, caps = _arrays(s)
    res = {'target_level_pct': level_pct, 'current_budget_rub': s.budget_rub}
    reach = before + a @ caps
    if np.any(reach < level - 1e-12):
        limiting = [r for j, r in enumerate(_nutrient_rows(before, reach)) if reach[j] < level - 1e-12]
        return {**res, 'status': 'unreachable', 'min_cost_rub': None, 'funding_gap_rub': None,
                'message': 'Цель недостижима даже при закупке максимально разрешённого количества всех продуктов '
                           '(с учётом запасов и лимитов) и неограниченном бюджете.',
                'limiting_nutrients': [{'key': r['key'], 'label': r['label'], 'max_reachable_pct': r['coverage_pct']}
                                       for r in limiting]}
    if time_limit <= 0:
        return {**res, 'status': 'skipped_time_limit', 'min_cost_rub': None, 'funding_gap_rub': None,
                'message': 'Исчерпан общий лимит времени аналитики.'}
    n = len(s.products)
    r = milp(price, integrality=np.ones(n), bounds=Bounds(np.zeros(n), caps),
             constraints=LinearConstraint(-a, -np.inf, before - level - 1e-9),
             options={'time_limit': float(time_limit), 'mip_rel_gap': 0.})
    if r.status == 2:  # на случай расхождения численной проверки выше и решателя
        return {**res, 'status': 'unreachable', 'min_cost_rub': None, 'funding_gap_rub': None,
                'message': 'Решатель не нашёл допустимого решения: цель недостижима при заданных ограничениях.'}
    if r.status == 1 or not r.success:
        return {**res, 'status': 'time_limit' if r.status == 1 else 'solver_failed',
                'min_cost_rub': None, 'funding_gap_rub': None,
                'message': 'Оптимум не подтверждён (лимит времени или сбой решателя); результат не выдаётся как оптимальный.'}
    x = np.rint(r.x).astype(int)
    after = before + a @ x
    if np.any(x < 0) or np.any(x > caps) or np.any(after < level - VERIFY_TOL):
        return {**res, 'status': 'solver_failed', 'min_cost_rub': None, 'funding_gap_rub': None,
                'message': 'Проверка решения не пройдена (ограничения нарушены сверх допуска).'}
    cost = int(sum(int(q) * p.price_rub for q, p in zip(x, s.products)))
    rows = _nutrient_rows(before, after)
    return {**res, 'status': 'optimal_with_numerical_tolerance', 'min_cost_rub': cost,
            'funding_gap_rub': max(0, cost - s.budget_rub), 'budget_surplus_rub': max(0, s.budget_rub - cost),
            'achieved_min_coverage_pct': round(float(after.min()) * 100, 4),
            'avg_coverage_pct': _clip_stats(after)[1], 'nutrients': rows,
            'purchases': [{'name': p.name, 'packs': int(q), 'pack_g': p.pack_g, 'cost_rub': int(q) * p.price_rub}
                          for q, p in zip(x, s.products) if q]}


def donation_analysis(s: Scenario, donations=DONATIONS_RUB, cache=None, deadline=None) -> dict:
    """Сравнение текущего бюджета со сценариями «бюджет + пожертвование»."""
    cache = {} if cache is None else cache
    def get(b):
        if b not in cache:
            cache[b] = solve_budget(s, b, deadline)
        return cache[b]
    base = get(s.budget_rub)
    ok = lambda r: 'nutrients' in r
    out = []
    for d in sorted(set(donations)):
        new = get(s.budget_rub + d)
        item = {'donation_rub': d, 'budget_rub': s.budget_rub + d, 'status': new['status']}
        if ok(base) and ok(new):
            bn = {x['key']: x for x in base['nutrients']}
            item.update({
                'spent_rub': new['spent_rub'], 'min_coverage_pct': new['min_coverage_pct'],
                'avg_coverage_pct': new['avg_coverage_pct'],
                'min_gain_pp': round(new['min_coverage_pct'] - base['min_coverage_pct'], 2),
                'avg_gain_pp': round(new['avg_coverage_pct'] - base['avg_coverage_pct'], 2),
                'nutrients': [{'key': x['key'], 'label': x['label'], 'coverage_pct': x['coverage_pct'],
                               'delta_pp': round(x['coverage_pct'] - bn[x['key']]['coverage_pct'], 2),
                               'capped_delta_pp': round(x['capped_coverage_pct'] - bn[x['key']]['capped_coverage_pct'], 2)}
                              for x in new['nutrients']],
                'purchases': new['purchases']})
        else:
            item['message'] = new.get('message') or base.get('message') or 'Нет базового расчёта для сравнения.'
        out.append(item)
    base_view = {k: base[k] for k in ('budget_rub', 'status', 'min_coverage_pct', 'avg_coverage_pct') if k in base}
    return {'baseline': base_view, 'scenarios': out, 'unit': 'pp = процентные пункты'}


def analyze(s: Scenario, percents=BUDGET_PERCENTS, levels=TARGET_LEVELS_PCT, donations=DONATIONS_RUB,
            time_limit_s: float = 120.0) -> dict:
    """Полный аналитический расчёт. Общий лимит времени проверяется перед каждой подзадачей."""
    start = time.monotonic()
    deadline = start + time_limit_s
    cache = {}
    budgets = budget_analysis(s, percents, cache, deadline)
    funding = []
    for lv in sorted(set(levels)):
        funding.append(minimum_funding(s, lv, min(SOLVER_TIME_LIMIT_S, max(0.0, deadline - time.monotonic()))))
    donation = donation_analysis(s, donations, cache, deadline)
    return {
        'current_budget_rub': s.budget_rub, 'people': s.people, 'days': s.days,
        'budget_analysis': budgets, 'minimum_funding': funding, 'donation_analysis': donation,
        'units': {'money': 'руб.', 'coverage': '% от совокупной цели сценария', 'gain': 'процентные пункты (pp)'},
        'notes': [NOTE_COVERAGE,
                  'Статус optimal_with_numerical_tolerance: оптимум подтверждён решателем HiGHS (MIP gap 0) '
                  'с численной толерантностью; иные статусы означают, что оптимум не подтверждён.',
                  'Данные демо-сценария (цены, запасы, цели) условные; состав — справочные значения USDA.'],
        'elapsed_s': round(time.monotonic() - start, 3),
    }
