import copy
import csv
import json
import sys
from decimal import Decimal
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parents[1] / 'scripts'))
import import_usda as etl

NUT_NAMES = {k: (v[1], v[2]) for k, v in etl.NUTRIENT_MAP.items()}


def write_csv(path, header, rows):
    with open(path, 'w', encoding='utf-8', newline='') as f:
        w = csv.writer(f, quoting=csv.QUOTE_ALL)
        w.writerow(header)
        w.writerows(rows)


def make_raw(tmp_path, amounts=None, units=None, extra_foods=()):
    """Две искусственные записи: 1 (обычная, 450 г) и 2 (консервы)."""
    raw = tmp_path / 'raw'
    raw.mkdir()
    write_csv(raw / 'food.csv', ['fdc_id', 'data_type', 'description', 'food_category_id', 'publication_date'],
              [['1', 'sr_legacy_food', 'Test grain, dry', '20', '2019-04-01'],
               ['2', 'sr_legacy_food', 'Test fish, drained', '15', '2019-04-01'],
               ['3', 'sr_legacy_food', 'Unrelated', '1', '2019-04-01'], *extra_foods])
    units = units or {}
    write_csv(raw / 'nutrient.csv', ['id', 'name', 'unit_name', 'nutrient_nbr', 'rank'],
              [[v[0], v[1], units.get(k, v[2]), '0', '0'] for k, v in etl.NUTRIENT_MAP.items()])
    amounts = amounts if amounts is not None else {
        '1': {'protein_g': '10', 'fiber_g': '2.5', 'iron_mg': '1', 'calcium_mg': '20',
              'vitamin_c_mg': '0', 'b12_ug': '0'},
        '2': {'protein_g': '20', 'fiber_g': '0', 'iron_mg': '2', 'calcium_mg': '300',
              'vitamin_c_mg': '0', 'b12_ug': '8'}}
    rows, n = [], 1
    for fid, vals in amounts.items():
        for k, v in vals.items():
            rows.append([str(n), fid, etl.NUTRIENT_MAP[k][0], v, '1', '', '', '', '', '', '']); n += 1
    rows.append([str(n), '3', '1003', '99', '1', '', '', '', '', '', ''])  # посторонний продукт
    write_csv(raw / 'food_nutrient.csv',
              ['id', 'fdc_id', 'nutrient_id', 'amount', 'data_points', 'derivation_id', 'min', 'max', 'median',
               'footnote', 'min_year_acquired'], rows)
    return raw


MAPPING = {
    'Крупа': dict(fdc_id='1', description='Test grain, dry', edible_fraction='1', note='n1'),
    'Рыба': dict(fdc_id='2', description='Test fish, drained', edible_fraction='0.5', note='n2'),
}


def scenario():
    zero = {k: 0 for k in etl.NUTRIENT_MAP}
    return {'people': 1, 'days': 1, 'budget_rub': 100, 'targets_per_person_day': {k: 1 for k in etl.NUTRIENT_MAP},
            'products': [
                {'name': 'Крупа', 'pack_g': 450, 'price_rub': 10, 'stock': 3, 'max_buy': 5, 'nutrients': dict(zero)},
                {'name': 'Рыба', 'pack_g': 240, 'price_rub': 20, 'stock': 0, 'max_buy': 5, 'nutrients': dict(zero)}]}


def test_per_pack_mass_scaling(tmp_path):
    new, doc = etl.build(scenario(), make_raw(tmp_path), MAPPING)
    grain, fish = new['products']
    assert grain['nutrients'] == {'protein_g': 45.0, 'fiber_g': 11.25, 'iron_mg': 4.5, 'calcium_mg': 90.0,
                                  'vitamin_c_mg': 0.0, 'b12_ug': 0.0}
    # Рыба: 240 г × доля 0.5 = 120 г съедобной массы
    assert fish['nutrients']['protein_g'] == 24.0 and fish['nutrients']['calcium_mg'] == 360.0
    assert fish['nutrients']['b12_ug'] == 9.6
    assert doc['products'][1]['edible_fraction'] == 0.5


def test_per_pack_uses_decimal_rounding():
    assert etl.per_pack(Decimal('0.47'), 1000, '1') == 4.7
    assert etl.per_pack(Decimal('1.001'), 1, '1') == 0.01


def test_non_catalog_fields_preserved_and_sources_recorded(tmp_path):
    s = scenario()
    new, doc = etl.build(s, make_raw(tmp_path), MAPPING)
    for a, b in zip(new['products'], s['products']):
        assert {k: v for k, v in a.items() if k != 'nutrients'} == {k: v for k, v in b.items() if k != 'nutrients'}
    assert {k: new[k] for k in new if k != 'products'} == {k: s[k] for k in s if k != 'products'}
    src = doc['products'][0]
    assert src['fdc_id'] == 1 and src['usda_description'] == 'Test grain, dry'
    assert src['publication_date'] == '2019-04-01' and src['url'].endswith('/1/nutrients')
    assert src['per_100g']['iron_mg'] == {'nutrient_id': 1089, 'unit': 'MG', 'amount': 1.0}
    assert src['per_100g']['b12_ug']['unit'] == 'UG'


def test_missing_value_is_error_not_zero(tmp_path):
    amounts = {'1': {'protein_g': '10', 'fiber_g': '2.5', 'iron_mg': '1', 'calcium_mg': '20', 'vitamin_c_mg': '0'},
               '2': {k: '1' for k in etl.NUTRIENT_MAP}}  # у 1 нет b12_ug
    with pytest.raises(etl.ImportErrorUSDA, match='b12_ug'):
        etl.build(scenario(), make_raw(tmp_path, amounts), MAPPING)


def test_empty_amount_counts_as_missing(tmp_path):
    amounts = {'1': {k: '1' for k in etl.NUTRIENT_MAP}, '2': {k: '1' for k in etl.NUTRIENT_MAP}}
    amounts['2']['fiber_g'] = ''
    with pytest.raises(etl.ImportErrorUSDA, match='fiber_g'):
        etl.build(scenario(), make_raw(tmp_path, amounts), MAPPING)


def test_unit_mismatch_is_error(tmp_path):
    with pytest.raises(etl.ImportErrorUSDA, match='1089'):
        etl.build(scenario(), make_raw(tmp_path, units={'iron_mg': 'G'}), MAPPING)


def test_description_mismatch_and_ambiguity(tmp_path):
    raw = make_raw(tmp_path)
    bad = copy.deepcopy(MAPPING); bad['Крупа']['description'] = 'Other'
    with pytest.raises(etl.ImportErrorUSDA, match='Крупа'):
        etl.build(scenario(), raw, bad)
    dup = copy.deepcopy(MAPPING); dup['Рыба']['fdc_id'] = '1'
    with pytest.raises(etl.ImportErrorUSDA, match='нескольким'):
        etl.build(scenario(), raw, dup)


def test_unknown_product_and_missing_food(tmp_path):
    s = scenario(); s['products'][0]['name'] = 'Неизвестный'
    with pytest.raises(etl.ImportErrorUSDA, match='не совпадают'):
        etl.build(s, make_raw(tmp_path), MAPPING)


def test_repeatable_output(tmp_path):
    raw = make_raw(tmp_path)
    a = etl.build(scenario(), raw, MAPPING)
    b = etl.build(scenario(), raw, MAPPING)
    assert etl.dump(a[0]) == etl.dump(b[0]) and etl.dump(a[1]) == etl.dump(b[1])


def test_real_mapping_is_unambiguous():
    ids = [m['fdc_id'] for m in etl.MAPPING.values()]
    assert len(ids) == len(set(ids)) == 11
    demo = json.loads((Path(__file__).parents[1] / 'data/demo.json').read_text(encoding='utf-8'))
    assert {p['name'] for p in demo['products']} == set(etl.MAPPING)


def test_main_does_not_write_on_failure(tmp_path):
    data = tmp_path / 'data'; data.mkdir()
    (data / 'demo.json').write_text(json.dumps(scenario()), encoding='utf-8')
    before = (data / 'demo.json').read_text()
    # В искусственных CSV нет реальных FDC ID, поэтому реальная таблица соответствий должна отклониться.
    assert etl.main(['--raw', str(make_raw(tmp_path)), '--data', str(data)]) == 1
    assert (data / 'demo.json').read_text() == before
    assert sorted(p.name for p in data.iterdir()) == ['demo.json']
