"""Стресс-тестирование, сравнение стратегий закупки и оценка устойчивости NutriHelp Impact.

Использует optimizer.optimize (через analytics.solve_budget) и обратную задачу analytics.minimum_funding.
Исходный сценарий никогда не изменяется: все расчёты идут на глубоких копиях.
"""
import time
from decimal import ROUND_CEILING, ROUND_FLOOR, Decimal
from typing import Annotated, Optional

import numpy as np
from pydantic import BaseModel, ConfigDict, Field, model_validator

import analytics as A
from analytics import _arrays, _clip_stats, _deficient, _nutrient_rows
from optimizer import KEYS, Scenario

NOTE_MODEL = ('Результаты — моделирование на демонстрационных ценах, остатках и условных целях. '
              'Они не доказывают реальную экономию или эффективность работы благотворительного фонда.')
EPS_PP = 0.005  # разности меньше полупроцентного пункта сотой считаются равенством (округление до 0.01)

MILK_KEYWORDS = ('молоко', 'milk')
SARDINE_KEYWORDS = ('сардин', 'sardine')


# ------------------------------------------------------------------ стресс-сценарии
class StressScenario(BaseModel):
    """Описание стресс-сценария (предустановленного или пользовательского)."""
    model_config = ConfigDict(extra='forbid')
    id: str = Field(default='custom', min_length=1, max_length=60)
    name: str = Field(min_length=1, max_length=100)
    description: str = Field(default='', max_length=500)
    price_change_pct: float = Field(default=0.0, ge=-90, le=1000, allow_inf_nan=False)
    budget_change_pct: float = Field(default=0.0, ge=-100, le=1000, allow_inf_nan=False)
    product_price_change_pct: dict[str, Annotated[float, Field(ge=-90, le=1000, allow_inf_nan=False)]] = Field(default_factory=dict, max_length=100)
    unavailable_products: list[str] = Field(default_factory=list, max_length=100)
    # Для предустановок: поиск продуктов по ключевым словам в названии (если список не пуст).
    unavailable_keywords: list[str] = Field(default_factory=list, max_length=10)


def preset_scenarios():
    return [
        StressScenario(id='price_plus_10', name='Рост цен на 10%', price_change_pct=10,
                       description='Цены всех продуктов выше на 10% (округление вверх до рубля).'),
        StressScenario(id='price_plus_20', name='Рост цен на 20%', price_change_pct=20,
                       description='Цены всех продуктов выше на 20%.'),
        StressScenario(id='price_plus_30', name='Рост цен на 30%', price_change_pct=30,
                       description='Цены всех продуктов выше на 30%.'),
        StressScenario(id='budget_minus_20', name='Сокращение бюджета на 20%', budget_change_pct=-20,
                       description='Бюджет ниже на 20% (округление вниз до рубля).'),
        StressScenario(id='milk_unavailable', name='Молоко недоступно для закупки',
                       description='Дополнительные закупки молока невозможны; складской остаток сохраняется.',
                       unavailable_keywords=list(MILK_KEYWORDS)),
        StressScenario(id='sardines_unavailable', name='Сардины недоступны для закупки',
                       description='Дополнительные закупки консервированных сардин невозможны; остаток сохраняется.',
                       unavailable_keywords=list(SARDINE_KEYWORDS)),
        StressScenario(id='combined_price20_budget15', name='Цены +20% и бюджет −15%',
                       price_change_pct=20, budget_change_pct=-15,
                       description='Одновременный рост цен на 20% и сокращение бюджета на 15%.'),
    ]


def _price(old: int, global_pct, product_pct) -> int:
    factor = (Decimal(100) + Decimal(str(global_pct))) * (Decimal(100) + Decimal(str(product_pct))) / Decimal(10000)
    return max(1, int((Decimal(old) * factor).to_integral_value(rounding=ROUND_CEILING)))


def apply_stress(s: Scenario, st: StressScenario):
    """Возвращает (изменённая копия сценария, описание изменений). Если сценарий неприменим — (None, описание)."""
    names = {p.name for p in s.products}
    unknown = [n for n in list(st.product_price_change_pct) + st.unavailable_products if n not in names]
    if unknown:
        raise ValueError(f'Неизвестные продукты: {unknown}')
    unavailable = list(st.unavailable_products)
    if st.unavailable_keywords:
        found = [p.name for p in s.products if any(k in p.name.lower() for k in st.unavailable_keywords)]
        if not found:
            return None, {'applicable': False, 'reason': 'В каталоге нет подходящих продуктов (поиск по названию: '
                                                          + ', '.join(st.unavailable_keywords) + ').'}
        unavailable += [n for n in found if n not in unavailable]
    c = s.model_copy(deep=True)
    price_changes = []
    for p in c.products:
        new = _price(p.price_rub, st.price_change_pct, st.product_price_change_pct.get(p.name, 0))
        if new != p.price_rub:
            price_changes.append({'name': p.name, 'old_price_rub': p.price_rub, 'new_price_rub': new})
        p.price_rub = new
        if p.name in unavailable:
            p.max_buy = 0  # запас (stock) сохраняется и учитывается в покрытии
    c.budget_rub = int((Decimal(s.budget_rub) * (Decimal(100) + Decimal(str(st.budget_change_pct))) / 100)
                       .to_integral_value(rounding=ROUND_FLOOR))
    return c, {'applicable': True, 'price_change_pct': st.price_change_pct, 'budget_change_pct': st.budget_change_pct,
               'product_price_change_pct': st.product_price_change_pct, 'unavailable_products': unavailable,
               'budget_rub_before': s.budget_rub, 'budget_rub_after': c.budget_rub, 'price_changes': price_changes}


def _with_deltas(res, base):
    """Добавляет изменение покрытия относительно исходного сценария (процентные пункты)."""
    if 'nutrients' not in res or 'nutrients' not in base:
        return res
    bn = {x['key']: x for x in base['nutrients']}
    res['delta_min_pp'] = round(res['min_coverage_pct'] - base['min_coverage_pct'], 2)
    res['delta_avg_pp'] = round(res['avg_coverage_pct'] - base['avg_coverage_pct'], 2)
    for x in res['nutrients']:
        x['delta_pp'] = round(x['capped_coverage_pct'] - bn[x['key']]['capped_coverage_pct'], 2)
    return res


def run_stress(s: Scenario, st: StressScenario, base: dict, deadline=None) -> dict:
    head = {'id': st.id, 'name': st.name, 'description': st.description}
    modified, changes = apply_stress(s, st)
    if modified is None:
        return {**head, 'status': 'not_applicable', 'changes': changes, 'message': changes['reason']}
    res = A.solve_budget(modified, modified.budget_rub, deadline)
    return _with_deltas({**head, 'changes': changes, **res}, base)


# ------------------------------------------------------------------ базовые стратегии
def equal_split(price, caps, budget):
    """Равномерное распределение: бюджет делится поровну между доступными продуктами (caps > 0).

    Раунд: share = остаток // число продуктов, которые ещё можно покупать и хотя бы одна упаковка которых по карману;
    каждый берёт min(остаток лимита, share // цена) упаковок в порядке каталога. Нераспределённый остаток снова
    делится поровну в следующем раунде. Если ни один продукт не может купить упаковку за долю, покупается одна
    упаковка самого дешёвого (при равной цене — первого в каталоге). Повторяется, пока что-то можно купить.
    """
    n = len(price); x = np.zeros(n, dtype=int); left = int(budget)
    price = [int(p) for p in price]; caps = [int(c) for c in caps]
    while True:
        cand = [i for i in range(n) if x[i] < caps[i] and price[i] <= left]
        if not cand:
            break
        share = left // len(cand); bought = 0
        for i in cand:
            q = min(caps[i] - x[i], share // price[i])
            if q > 0:
                x[i] += q; left -= q * price[i]; bought += q
        if bought == 0:
            j = min(cand, key=lambda i: (price[i], i)); x[j] += 1; left -= price[j]
    return x


def cheapest_first(price, caps, budget):
    """Последовательная закупка самых дешёвых упаковок.

    Продукты сортируются по цене упаковки (при равенстве — по порядку каталога). По очереди каждый покупается
    до лимита или пока хватает средств; остаток бюджета переходит к следующему (более дорогому) продукту.
    """
    n = len(price); x = np.zeros(n, dtype=int); left = int(budget)
    for i in sorted(range(n), key=lambda i: (int(price[i]), i)):
        q = min(int(caps[i]), left // int(price[i]))
        x[i] = q; left -= q * int(price[i])
    return x


def evaluate_plan(s: Scenario, x, status: str) -> dict:
    """Единая оценка плана: нутриенты по тем же формулам, что и в оптимизаторе; проверка бюджета и лимитов."""
    before, a, price, caps = _arrays(s)
    x = np.asarray(x, dtype=int)
    spent = int(sum(int(q) * p.price_rub for q, p in zip(x, s.products)))
    if spent > s.budget_rub or np.any(x < 0) or np.any(x > caps):
        raise RuntimeError('План нарушает бюджет или лимиты закупки')
    after = before + a @ x
    rows = _nutrient_rows(before, after)
    mn, avg = _clip_stats(after)
    return {'budget_rub': s.budget_rub, 'spent_rub': spent, 'remaining_rub': s.budget_rub - spent,
            'min_coverage_pct': mn, 'avg_coverage_pct': avg, 'nutrients': rows, 'most_deficient': _deficient(rows),
            'purchases': [{'name': p.name, 'packs': int(q), 'pack_g': p.pack_g, 'cost_rub': int(q) * p.price_rub}
                          for q, p in zip(x, s.products) if q], 'status': status}


STRATEGIES = {
    'milp': ('Оптимизация (MILP)', 'Целочисленная оптимизация: максимизирует минимальное покрытие, затем среднее, '
                                    'затем минимизирует стоимость (optimizer.optimize).'),
    'equal_split': ('Равномерное распределение бюджета', equal_split.__doc__),
    'cheapest_first': ('Самые дешёвые упаковки первыми', cheapest_first.__doc__),
}


def compare_strategies(s: Scenario, deadline=None) -> dict:
    """Три метода на одних данных: сценарий, бюджет, запасы и лимиты (caps) общие."""
    results = {}
    milp = A.solve_budget(s, s.budget_rub, deadline)
    results['milp'] = milp
    _, _, price, caps = _arrays(s)
    for sid, fn in (('equal_split', equal_split), ('cheapest_first', cheapest_first)):
        results[sid] = evaluate_plan(s, fn(price, caps, s.budget_rub), 'deterministic_heuristic')
    strategies = [{'id': sid, 'name': STRATEGIES[sid][0], 'description': ' '.join(STRATEGIES[sid][1].split()),
                   **results[sid]} for sid in STRATEGIES]
    diffs = []
    if 'nutrients' in milp:
        mn = {x['key']: x for x in milp['nutrients']}
        for sid in ('equal_split', 'cheapest_first'):
            b = results[sid]
            nut = [{'key': x['key'], 'label': x['label'],
                    'diff_pp': round(mn[x['key']]['capped_coverage_pct'] - x['capped_coverage_pct'], 2)}
                   for x in b['nutrients']]
            d = {'baseline': sid, 'min_diff_pp': round(milp['min_coverage_pct'] - b['min_coverage_pct'], 2),
                 'avg_diff_pp': round(milp['avg_coverage_pct'] - b['avg_coverage_pct'], 2),
                 'spent_diff_rub': milp['spent_rub'] - b['spent_rub'], 'nutrients': nut,
                 'milp_higher_nutrients': [x['key'] for x in nut if x['diff_pp'] > EPS_PP],
                 'baseline_higher_nutrients': [x['key'] for x in nut if x['diff_pp'] < -EPS_PP]}
            d['verdict'] = _verdict(d, STRATEGIES[sid][0])
            diffs.append(d)
    return {'budget_rub': s.budget_rub, 'strategies': strategies, 'differences': diffs,
            'criteria': 'Положительная разность = MILP выше базовой стратегии (в процентных пунктах покрытия с ограничением 100%).',
            'notes': ['MILP оптимизирует лексикографический критерий (минимум покрытия → среднее → стоимость), '
                      'поэтому по отдельным нутриентам и по стоимости базовая стратегия может оказаться лучше.',
                      'Базовые алгоритмы детерминированы и используют те же бюджет, остатки и лимиты закупки.',
                      NOTE_MODEL]}


def _verdict(d, base_name):
    def cmp(v, what):
        return (f'MILP выше по {what} на {v} пп' if v > EPS_PP else
                f'«{base_name}» выше по {what} на {-v} пп' if v < -EPS_PP else f'по {what} разницы нет')
    text = f"{cmp(d['min_diff_pp'], 'минимальному покрытию')}; {cmp(d['avg_diff_pp'], 'среднему покрытию')}"
    if d['baseline_higher_nutrients']:
        text += f"; базовая стратегия выше по нутриентам: {', '.join(d['baseline_higher_nutrients'])}"
    return text


# ------------------------------------------------------------------ устойчивость
def assess_resilience(s: Scenario, base: dict, results: list, target_level_pct: int, deadline=None) -> dict:
    ok = [r for r in results if 'delta_min_pp' in r]
    skipped = [r['id'] for r in results if r['status'] not in ('not_applicable',) and 'delta_min_pp' not in r]
    out = {'target_level_pct': target_level_pct, 'baseline_min_coverage_pct': base.get('min_coverage_pct'),
           'unassessed_scenarios': skipped}
    worst = min(ok, key=lambda r: (r['delta_min_pp'], r['id']), default=None)
    out['worst_scenario'] = ({'id': worst['id'], 'name': worst['name'], 'delta_min_pp': worst['delta_min_pp'],
                              'min_coverage_pct': worst['min_coverage_pct']}
                             if worst and worst['delta_min_pp'] < 0 else None)
    vul = []
    for j, k in enumerate(KEYS):
        drops = [(r['nutrients'][j]['delta_pp'], r['id']) for r in ok]
        if not drops:
            continue
        d, sid = min(drops)
        vul.append({'key': k, 'label': base['nutrients'][j]['label'], 'max_drop_pp': d, 'worst_scenario_id': sid,
                    'scenarios_with_drop': sum(1 for x, _ in drops if x < -EPS_PP),
                    'times_most_deficient': sum(1 for r in ok if r['most_deficient'] and r['most_deficient'][0]['key'] == k)})
    vul.sort(key=lambda v: (v['max_drop_pp'], -v['scenarios_with_drop'], v['key']))
    out['vulnerable_nutrients'] = [v for v in vul if v['max_drop_pp'] < -EPS_PP][:3]
    below = [r for r in ok if r['min_coverage_pct'] < target_level_pct]
    out['baseline_below_target'] = bool(base.get('min_coverage_pct', 100) < target_level_pct)
    out['scenarios_below_target'] = [{'id': r['id'], 'name': r['name'], 'min_coverage_pct': r['min_coverage_pct']}
                                     for r in below]
    return out


def restoration_funding(s: Scenario, st: StressScenario, target_level_pct: int, deadline=None) -> dict:
    """Сколько нужно средств для цели в стресс-сценарии (обратная задача на изменённом сценарии)."""
    modified, _ = apply_stress(s, st)
    tl = A.SOLVER_TIME_LIMIT_S if deadline is None else min(A.SOLVER_TIME_LIMIT_S, max(0.0, deadline - time.monotonic()))
    r = A.minimum_funding(modified, target_level_pct, tl)
    out = {'id': st.id, 'name': st.name, 'status': r['status'], 'stressed_budget_rub': modified.budget_rub,
           'min_cost_rub': r.get('min_cost_rub'), 'additional_funding_rub': r.get('funding_gap_rub'),
           'additional_vs_original_budget_rub': None}
    if r.get('min_cost_rub') is not None:
        out['additional_vs_original_budget_rub'] = max(0, r['min_cost_rub'] - s.budget_rub)
    if r['status'] == 'unreachable':
        out['message'] = 'Цель недостижима даже при неограниченном бюджете (из-за запасов и лимитов закупки).'
        out['limiting_nutrients'] = r.get('limiting_nutrients', [])
    elif 'message' in r:
        out['message'] = r['message']
    return out


def recommendations(base, results, resil, funding) -> list:
    """Детерминированные рекомендации по шаблонам на основе вычисленных значений (без LLM)."""
    t = resil['target_level_pct']; rec = []
    if resil['baseline_below_target']:
        rec.append(f"Уже в исходном сценарии минимальное покрытие {base['min_coverage_pct']}% ниже цели {t}%.")
    w = resil['worst_scenario']
    if w:
        rec.append(f"Наибольшее снижение минимального покрытия — «{w['name']}»: {w['delta_min_pp']} пп "
                   f"(до {w['min_coverage_pct']}%).")
    else:
        rec.append('Ни один рассчитанный стресс-сценарий не снизил минимальное покрытие.')
    for v in resil['vulnerable_nutrients'][:2]:
        rec.append(f"Уязвимый нутриент: {v['label']} — снижение до {v['max_drop_pp']} пп "
                   f"(сценарий {v['worst_scenario_id']}); снижается в {v['scenarios_with_drop']} сценариях.")
    if resil['scenarios_below_target']:
        names = ', '.join(f"«{x['name']}» ({x['min_coverage_pct']}%)" for x in resil['scenarios_below_target'])
        rec.append(f'Покрытие ниже цели {t}% в сценариях: {names}.')
    else:
        rec.append(f'Во всех рассчитанных сценариях минимальное покрытие не ниже цели {t}%.')
    for f in funding:
        if f['status'] == 'unreachable':
            rec.append(f"«{f['name']}»: цель {t}% недостижима даже при неограниченном бюджете.")
        elif f.get('additional_funding_rub'):
            rec.append(f"«{f['name']}»: для цели {t}% нужно ещё {f['additional_funding_rub']} ₽ к бюджету сценария "
                       f"({f['additional_vs_original_budget_rub']} ₽ сверх исходного бюджета).")
        elif f['status'] != 'optimal_with_numerical_tolerance':
            rec.append(f"«{f['name']}»: потребность в финансировании не определена ({f['status']}).")
    rec.append('Рекомендации сформированы по шаблонам из расчётов на демонстрационных данных; не заменяют экспертную оценку.')
    return rec


def stress_test(s: Scenario, custom=(), include_presets=True, target_level_pct=90, time_limit_s=120.0) -> dict:
    start = time.monotonic(); deadline = start + time_limit_s
    base = A.solve_budget(s, s.budget_rub, deadline)
    defs = (preset_scenarios() if include_presets else []) + list(custom)
    results = [run_stress(s, st, base, deadline) for st in defs]
    resil = assess_resilience(s, base, results, target_level_pct, deadline)
    funding = []
    if 'nutrients' in base:
        below = {x['id'] for x in resil['scenarios_below_target']}
        funding = [restoration_funding(s, st, target_level_pct, deadline) for st in defs if st.id in below]
    resil['restoration_funding'] = funding
    recs = recommendations(base, results, resil, funding) if 'nutrients' in base else \
        ['Базовый сценарий не рассчитан (' + base['status'] + '); оценка устойчивости недоступна.']
    return {'baseline': base, 'scenarios': results, 'resilience': resil, 'recommendations': recs,
            'notes': [A.NOTE_COVERAGE, NOTE_MODEL,
                      'Недоступность продукта: max_buy = 0 для дополнительных закупок, складской остаток сохраняется.',
                      'Цены округляются вверх до рубля, бюджет — вниз.'],
            'elapsed_s': round(time.monotonic() - start, 3)}


# ------------------------------------------------------------------ запросы API
class StressRequest(Scenario):
    custom_scenarios: list[StressScenario] = Field(default_factory=list, max_length=10)
    include_presets: bool = True
    target_level_pct: int = Field(default=90, ge=1, le=100)
    time_limit_s: float = Field(default=60.0, gt=0, le=120, allow_inf_nan=False)   # общий лимит ограничен для публичного сервера

    @model_validator(mode='after')
    def check_custom(self):
        names = {p.name for p in self.products}
        ids = [c.id for c in self.custom_scenarios]
        if len(set(ids)) != len(ids):
            raise ValueError('id пользовательских сценариев должны быть уникальны')
        if set(ids) & {p.id for p in preset_scenarios()} and self.include_presets:
            raise ValueError('id пользовательского сценария совпадает с предустановленным')
        for c in self.custom_scenarios:
            bad = [n for n in list(c.product_price_change_pct) + c.unavailable_products if n not in names]
            if bad:
                raise ValueError(f'Сценарий {c.id}: неизвестные продукты {bad}')
            if c.unavailable_keywords:
                raise ValueError('unavailable_keywords доступно только в предустановленных сценариях')
        if not self.include_presets and not self.custom_scenarios:
            raise ValueError('Нет сценариев для расчёта')
        return self
