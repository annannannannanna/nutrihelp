"""Integer purchasing optimizer for aggregate supplemental food aid targets."""
import math
from typing import Annotated, Optional
import numpy as np
from scipy.optimize import Bounds, LinearConstraint, milp
from pydantic import BaseModel, ConfigDict, Field, model_validator

NUTRIENTS = {'protein_g': 'Белок, г', 'fiber_g': 'Клетчатка, г', 'iron_mg': 'Железо, мг', 'calcium_mg': 'Кальций, мг', 'vitamin_c_mg': 'Витамин C, мг', 'b12_ug': 'Витамин B12, мкг'}
KEYS = list(NUTRIENTS)
Nonneg = Annotated[float, Field(ge=0, le=1e8, allow_inf_nan=False)]
Positive = Annotated[float, Field(gt=0, le=1e8, allow_inf_nan=False)]
Count = Annotated[int, Field(ge=0, le=100000)]

class Product(BaseModel):
    model_config = ConfigDict(extra='forbid')
    name: str = Field(min_length=1, max_length=100)
    pack_g: int = Field(gt=0, le=100000)
    price_rub: int = Field(gt=0, le=1000000)
    stock: Count
    max_buy: Count
    # Необязательный лимит: максимум граммов продукта на одного получателя за весь период помощи.
    max_g_per_person: Optional[Positive] = None
    nutrients: dict[str, Nonneg]
    @model_validator(mode='after')
    def complete(self):
        if set(self.nutrients) != set(KEYS):
            raise ValueError('Нужны все шесть показателей пищевой ценности на упаковку')
        return self

class Scenario(BaseModel):
    model_config = ConfigDict(extra='forbid')
    people: int = Field(gt=0, le=10000)
    days: int = Field(gt=0, le=365)
    budget_rub: int = Field(ge=0, le=100000000)
    targets_per_person_day: dict[str, Positive]
    # Необязательный лимит по умолчанию (г на человека за период) для продуктов без собственного.
    default_max_g_per_person: Optional[Positive] = None
    products: list[Product] = Field(min_length=1, max_length=100)
    @model_validator(mode='after')
    def complete(self):
        if set(self.targets_per_person_day) != set(KEYS):
            raise ValueError('Нужны все шесть положительных целевых значений')
        if len({p.name for p in self.products}) != len(self.products):
            raise ValueError('Названия продуктов должны быть уникальны')
        return self

def effective_max_buy(p: Product, s: Scenario) -> int:
    """Максимум упаковок к закупке: max_buy и лимит на человека (с учётом веса упаковки и запаса)."""
    limit = p.max_g_per_person if p.max_g_per_person is not None else s.default_max_g_per_person
    if limit is None:
        return p.max_buy
    total_packs = math.floor(limit * s.people / p.pack_g + 1e-9)
    return max(0, min(p.max_buy, total_packs - p.stock))

def optimize(s: Scenario) -> dict:
    n, m = len(s.products), len(KEYS)
    # Variables: integer purchase counts x, capped coverage q, min coverage z.
    price = np.array([p.price_rub for p in s.products], dtype=float)
    stock = np.array([p.stock for p in s.products], dtype=float)
    caps = np.array([effective_max_buy(p, s) for p in s.products], dtype=float)
    target = np.array([s.targets_per_person_day[k] for k in KEYS]) * s.people * s.days
    values = np.array([[p.nutrients[k] for p in s.products] for k in KEYS])
    before = values @ stock / target
    a = values / target[:, None]
    d = n + m + 1
    bounds = Bounds(np.zeros(d), np.r_[caps, np.ones(m+1)])
    integrality = np.r_[np.ones(n), np.zeros(m+1)]
    rows, upper = [], []
    row = np.zeros(d); row[:n] = price; rows.append(row); upper.append(s.budget_rub)
    for j in range(m):
        row = np.zeros(d); row[:n] = -a[j]; row[n+j] = 1
        rows.append(row); upper.append(before[j])
        row = np.zeros(d); row[-1] = 1; row[n+j] = -1
        rows.append(row); upper.append(0.)
    def solve(c):
        result = milp(c, integrality=integrality, bounds=bounds,
                      constraints=LinearConstraint(np.array(rows), -np.inf, np.array(upper)),
                      options={'time_limit': 8., 'mip_rel_gap': 0.})
        if not result.success:
            raise RuntimeError('Оптимальное решение не подтверждено; попробуйте уменьшить каталог.')
        return result.x
    # Lexicographic goals, within numerical tolerance.
    tol = 1e-7
    c = np.zeros(d); c[-1] = -1; first = solve(c)
    row = c.copy(); rows.append(row); upper.append(-first[-1] + tol)
    c = np.zeros(d); c[n:n+m] = -1; second = solve(c)
    rows.append(c.copy()); upper.append(-sum(second[n:n+m]) + tol)
    c = np.zeros(d); c[:n] = price; final = solve(c)
    x = np.rint(final[:n]).astype(int)
    spent = sum(int(q) * p.price_rub for q, p in zip(x, s.products))
    if spent > s.budget_rub or np.any(x < 0) or np.any(x > caps):
        raise RuntimeError('Нарушение ограничений в результате оптимизации')
    after = before + a @ x
    capped_before = np.clip(before, 0, 1); capped_after = np.clip(after, 0, 1)
    return {
        'spent_rub': spent, 'remaining_rub': s.budget_rub - spent,
        'min_before_pct': round(float(capped_before.min()) * 100, 2),
        'min_after_pct': round(float(capped_after.min()) * 100, 2),
        'avg_before_pct': round(float(capped_before.mean()) * 100, 2),
        'avg_after_pct': round(float(capped_after.mean()) * 100, 2),
        'nutrients': [{'key': k, 'label': NUTRIENTS[k], 'target': round(float(target[j]), 3),
                       'before_pct': round(float(before[j])*100, 2), 'after_pct': round(float(after[j])*100, 2)} for j,k in enumerate(KEYS)],
        'purchases': [{'name': p.name, 'packs': int(q), 'pack_g': p.pack_g, 'cost_rub': int(q)*p.price_rub}
                      for q,p in zip(x,s.products) if q],
        'status': 'optimal_with_numerical_tolerance', 'data_kind': 'demo_unverified',
    }
