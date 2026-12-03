import json
from pathlib import Path
import itertools
from fastapi.testclient import TestClient
from optimizer import Scenario, Product, KEYS, optimize
from app import app


def fixture():
    return Scenario.model_validate_json((Path(__file__).parents[1] / 'data/demo.json').read_text())

def test_demo():
    s=fixture(); r=optimize(s)
    assert 0 < r['spent_rub'] <= s.budget_rub
    assert r['min_after_pct'] > r['min_before_pct']
    assert all(x['after_pct'] >= x['before_pct'] for x in r['nutrients'])
    caps={p.name:p.max_buy for p in s.products}
    assert all(0 < x['packs'] <= caps[x['name']] for x in r['purchases'])
    assert sum(x['cost_rub'] for x in r['purchases']) == r['spent_rub']

def test_zero_budget():
    s=fixture(); s.budget_rub=0; r=optimize(s)
    assert r['purchases']==[] and r['spent_rub']==0
    assert r['avg_before_pct']==r['avg_after_pct']

def test_no_availability():
    s=fixture()
    for p in s.products: p.max_buy=0
    assert optimize(s)['purchases']==[]

def test_already_met():
    s=fixture(); s.targets_per_person_day={k:0.00001 for k in KEYS}
    # Milk/fish are absent initially, so add one pack of each.
    for p in s.products: p.stock=100
    r=optimize(s); assert r['spent_rub']==0 and r['min_after_pct']==100

def test_against_exhaustive_search():
    p=[Product(name='A',pack_g=100,price_rub=3,stock=0,max_buy=4,nutrients={k: 2 if i%2 else 4 for i,k in enumerate(KEYS)}),
       Product(name='B',pack_g=100,price_rub=4,stock=0,max_buy=4,nutrients={k: 5 if i%2 else 1 for i,k in enumerate(KEYS)})]
    s=Scenario(people=1,days=1,budget_rub=11,targets_per_person_day={k:10 for k in KEYS},products=p)
    def score(a,b):
        q=[min(1,(a*p[0].nutrients[k]+b*p[1].nutrients[k])/10) for k in KEYS]
        return (round(min(q),8),round(sum(q)/len(q),8),-(3*a+4*b))
    best=max(score(a,b) for a,b in itertools.product(range(5),repeat=2) if 3*a+4*b<=11)
    r=optimize(s); assert (r['min_after_pct']/100,r['avg_after_pct']/100,-r['spent_rub'])==best

def test_api():
    c=TestClient(app); assert c.get('/').status_code==200
    d=c.get('/api/demo').json(); assert c.post('/api/optimize',json=d).status_code==200
    d['budget_rub']=-1; assert c.post('/api/optimize',json=d).status_code==422


from optimizer import effective_max_buy

def test_limit_absent_keeps_behavior():
    s=fixture()
    assert all(effective_max_buy(p,s)==p.max_buy for p in s.products)

def test_limit_accounts_for_pack_weight_and_stock():
    s=fixture()  # 100 человек
    p=s.products[0]  # пачка 900 г, запас 25
    p.max_g_per_person=900  # 100 пачек всего, минус запас 25
    assert effective_max_buy(p,s)==75
    p.max_g_per_person=450  # 50 пачек всего, минус запас 25
    assert effective_max_buy(p,s)==25
    p.max_g_per_person=200  # 22 пачки всего < запаса
    assert effective_max_buy(p,s)==0

def test_limit_never_exceeds_max_buy_and_default_override():
    s=fixture(); s.default_max_g_per_person=10**6
    assert all(effective_max_buy(p,s)==p.max_buy for p in s.products)
    s.default_max_g_per_person=900; s.products[1].max_g_per_person=9000
    assert effective_max_buy(s.products[0],s)==75       # по умолчанию
    assert effective_max_buy(s.products[1],s)==min(s.products[1].max_buy,1000-30)  # персональный приоритет

def test_optimizer_respects_limits():
    s=fixture(); s.default_max_g_per_person=300
    r=optimize(s)
    by={p.name:p for p in s.products}
    for x in r['purchases']:
        p=by[x['name']]
        assert (x['packs']+p.stock)*p.pack_g <= 300*s.people
    s.products[3].max_g_per_person=450*1  # чечевица: 1 пачка на человека → 100 пачек, лимит строже default нет
    assert all(x['packs']<=effective_max_buy(by[x['name']],s) for x in optimize(s)['purchases'])

def test_limit_api_validation_and_compat():
    c=TestClient(app); d=c.get('/api/demo').json()
    assert c.post('/api/optimize',json=d).status_code==200
    d['default_max_g_per_person']=500; assert c.post('/api/optimize',json=d).status_code==200
    d['products'][0]['max_g_per_person']=0; assert c.post('/api/optimize',json=d).status_code==422
