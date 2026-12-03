"""Воспроизводимый импорт состава продуктов из USDA FoodData Central (SR Legacy).

Читает food.csv, food_nutrient.csv, nutrient.csv (только стандартная библиотека),
пересчитывает значения со 100 г на массу упаковки, обновляет data/demo.json,
пишет data/nutrition_sources.json и пересчитывает data/demo_result.json.
Если данных не хватает или соответствие неоднозначно, ничего не записывается.

Запуск из корня проекта:  .venv/bin/python scripts/import_usda.py [--raw data/usda_raw]
"""
import argparse
import csv
import hashlib
import json
import os
import sys
import tempfile
from decimal import Decimal
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

# Ключ показателя оптимизатора -> (ID нутриента USDA, ожидаемое имя, ожидаемая единица в nutrient.csv).
NUTRIENT_MAP = {
    'protein_g': ('1003', 'Protein', 'G'),
    'fiber_g': ('1079', 'Fiber, total dietary', 'G'),
    'iron_mg': ('1089', 'Iron, Fe', 'MG'),
    'calcium_mg': ('1087', 'Calcium, Ca', 'MG'),
    'vitamin_c_mg': ('1162', 'Vitamin C, total ascorbic acid', 'MG'),
    'b12_ug': ('1178', 'Vitamin B-12', 'UG'),
}

CANNED_NOTE = ('Консервы: pack_g считается массой нетто всего содержимого банки (твёрдая часть и жидкость); '
               'используется запись USDA «solids and liquids», поэтому доля съедобной массы = 1.0.')
SARDINE_NOTE = ('Допущение: запись USDA описывает только твёрдую часть без жидкости (drained solids with bone). '
                'Принято, что она составляет 70% массы нетто банки (консервативное допущение проекта, '
                'не значение USDA); масло/заливка в расчёт не включены. Для реальных банок проверить по маркировке.')
DEFAULT_NOTE = 'Допущение: pack_g считается массой съедобной части (отходы и потери не учитываются).'

# Однозначное соответствие. description — точное название записи USDA (проверяется при каждом запуске).
MAPPING = {
    'Гречка': dict(fdc_id='170685', description='Buckwheat groats, roasted, dry',
                   edible_fraction='1', note=DEFAULT_NOTE),
    'Рис': dict(fdc_id='169756', description='Rice, white, long-grain, regular, raw, unenriched',
                edible_fraction='1',
                note=DEFAULT_NOTE + ' Выбран длиннозерный рис: у среднезерного (169760) и круглозерного (168931) '
                                    'нет данных по клетчатке.'),
    'Макароны': dict(fdc_id='168927', description='Pasta, dry, unenriched',
                     edible_fraction='1', note=DEFAULT_NOTE),
    'Чечевица': dict(fdc_id='172420', description='Lentils, raw',
                     edible_fraction='1', note=DEFAULT_NOTE),
    'Фасоль консервированная': dict(fdc_id='175195',
                                    description='Beans, kidney, red, mature seeds, canned, solids and liquids',
                                    edible_fraction='1', note=CANNED_NOTE),
    'Молоко ультрапастеризованное': dict(
        fdc_id='171265', description='Milk, whole, 3.25% milkfat, with added vitamin D',
        edible_fraction='1',
        note=DEFAULT_NOTE + ' Обычное цельное молоко: данных об ультрапастеризации в SR Legacy нет. '
                            'Запись 172217 (без добавленных A и D) даёт те же шесть значений.'),
    'Сардины консервированные': dict(fdc_id='175139',
                                     description='Fish, sardine, Atlantic, canned in oil, drained solids with bone',
                                     edible_fraction='0.7', note=SARDINE_NOTE),
    'Капуста': dict(fdc_id='169975', description='Cabbage, raw',
                    edible_fraction='1',
                    note=DEFAULT_NOTE + ' Для сырых овощей кочерыга и потери при очистке не вычтены.'),
    'Морковь': dict(fdc_id='170393', description='Carrots, raw',
                    edible_fraction='1',
                    note=DEFAULT_NOTE + ' Для сырых овощей ботва и потери при очистке не вычтены.'),
    'Яблоки': dict(fdc_id='171688',
                   description="Apples, raw, with skin (Includes foods for USDA's Food Distribution Program)",
                   edible_fraction='1',
                   note=DEFAULT_NOTE + ' Сердцевина и черешки не вычтены.'),
    'Овсяные хлопья': dict(fdc_id='173904', description='Cereals, oats, regular and quick, not fortified, dry',
                           edible_fraction='1', note=DEFAULT_NOTE),
}


class ImportErrorUSDA(Exception):
    """Данные отсутствуют или соответствие неоднозначно; каталог не изменяется."""


def sha256(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''):
            h.update(chunk)
    return h.hexdigest()


def load_nutrient_defs(path):
    """Проверяет, что ID, названия и единицы в nutrient.csv соответствуют ожидаемым."""
    defs = {}
    with open(path, encoding='utf-8', newline='') as f:
        for r in csv.DictReader(f):
            defs[r['id']] = (r['name'], r['unit_name'])
    for key, (nid, name, unit) in NUTRIENT_MAP.items():
        if nid not in defs:
            raise ImportErrorUSDA(f'В nutrient.csv нет нутриента {nid} ({key})')
        if defs[nid] != (name, unit):
            raise ImportErrorUSDA(f'Нутриент {nid}: ожидалось {(name, unit)}, в файле {defs[nid]}')
    return {key: NUTRIENT_MAP[key][2] for key in NUTRIENT_MAP}


def load_foods(path, ids):
    """Потоково читает food.csv, оставляя только нужные fdc_id."""
    found = {}
    with open(path, encoding='utf-8', newline='') as f:
        for r in csv.DictReader(f):
            if r['fdc_id'] in ids:
                if r['fdc_id'] in found:
                    raise ImportErrorUSDA(f"Дубликат fdc_id {r['fdc_id']} в food.csv")
                found[r['fdc_id']] = r
    return found


def load_values(path, ids):
    """Потоково читает food_nutrient.csv; возвращает {fdc_id: {nutrient_id: Decimal}}."""
    wanted = {v[0] for v in NUTRIENT_MAP.values()}
    out = {i: {} for i in ids}
    with open(path, encoding='utf-8', newline='') as f:
        for r in csv.DictReader(f):
            if r['fdc_id'] in out and r['nutrient_id'] in wanted:
                if r['nutrient_id'] in out[r['fdc_id']]:
                    raise ImportErrorUSDA(f"Дубликат нутриента {r['nutrient_id']} для {r['fdc_id']}")
                if r['amount'].strip() == '':
                    continue  # пустое значение = данных нет (не ноль)
                out[r['fdc_id']][r['nutrient_id']] = Decimal(r['amount'])
    return out


def per_pack(per100, pack_g, edible_fraction):
    """Значение на упаковку = значение на 100 г × съедобная масса (г) / 100, округление до 0.001."""
    value = per100 * Decimal(pack_g) * Decimal(edible_fraction) / Decimal(100)
    return float(value.quantize(Decimal('0.001')))


def build(scenario, raw_dir, mapping=None):
    """Возвращает (новый сценарий, словарь источников). Исключение — ничего не записывать."""
    mapping = MAPPING if mapping is None else mapping
    raw_dir = Path(raw_dir)
    names = [p['name'] for p in scenario['products']]
    if set(names) != set(mapping) or len(names) != len(set(names)):
        raise ImportErrorUSDA(f'Продукты demo.json не совпадают с таблицей соответствий: '
                              f'{sorted(set(names) ^ set(mapping))}')
    units = load_nutrient_defs(raw_dir / 'nutrient.csv')
    ids = {m['fdc_id'] for m in mapping.values()}
    if len(ids) != len(mapping):
        raise ImportErrorUSDA('Один FDC ID сопоставлен нескольким продуктам')
    foods = load_foods(raw_dir / 'food.csv', ids)
    values = load_values(raw_dir / 'food_nutrient.csv', ids)
    problems = []
    new, sources = json.loads(json.dumps(scenario)), []
    for p in new['products']:
        m = mapping[p['name']]
        fid = m['fdc_id']
        food = foods.get(fid)
        if food is None:
            problems.append(f"{p['name']}: fdc_id {fid} нет в food.csv"); continue
        if food['description'] != m['description']:
            problems.append(f"{p['name']}: название {food['description']!r} ≠ ожидаемому {m['description']!r}"); continue
        if food['data_type'] != 'sr_legacy_food':
            problems.append(f"{p['name']}: data_type {food['data_type']}, нужен sr_legacy_food"); continue
        missing = [k for k, (nid, _, _) in NUTRIENT_MAP.items() if nid not in values[fid]]
        if missing:
            problems.append(f"{p['name']} ({fid}): нет данных {missing}"); continue
        p['nutrients'] = {k: per_pack(values[fid][NUTRIENT_MAP[k][0]], p['pack_g'], m['edible_fraction'])
                          for k in NUTRIENT_MAP}
        sources.append({
            'product': p['name'], 'fdc_id': int(fid), 'usda_description': food['description'],
            'data_type': food['data_type'], 'publication_date': food['publication_date'],
            'url': f'https://fdc.nal.usda.gov/fdc-app.html#/food-details/{fid}/nutrients',
            'per_100g': {k: {'nutrient_id': int(NUTRIENT_MAP[k][0]), 'unit': units[k],
                             'amount': float(values[fid][NUTRIENT_MAP[k][0]])} for k in NUTRIENT_MAP},
            'pack_g': p['pack_g'], 'edible_fraction': float(m['edible_fraction']),
            'assumption': m['note'],
        })
    if problems:
        raise ImportErrorUSDA('; '.join(problems))
    doc = {
        'source': 'USDA FoodData Central, SR Legacy (https://fdc.nal.usda.gov/download-datasets/)',
        'files_sha256': {n: sha256(raw_dir / n) for n in ('food.csv', 'food_nutrient.csv', 'nutrient.csv')},
        'method': 'nutrients_per_pack = amount_per_100g * pack_g * edible_fraction / 100, округление до 0.001',
        'disclaimer': 'Справочные значения USDA не являются точными характеристиками российских торговых марок. '
                      'Цены и остатки в demo.json демонстрационные.',
        'products': sources,
    }
    return new, doc


def dump(obj):
    return json.dumps(obj, ensure_ascii=False, indent=2) + '\n'


def atomic_write_all(files):
    """Сначала пишет все временные файлы, затем заменяет назначения (без частичной записи при ошибке)."""
    tmps = []
    try:
        for path, text in files:
            fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=path.name + '.', suffix='.tmp')
            with os.fdopen(fd, 'w', encoding='utf-8') as f:
                f.write(text)
            tmps.append((tmp, path))
        for tmp, path in tmps:
            os.replace(tmp, path)
    finally:
        for tmp, _ in tmps:
            if os.path.exists(tmp):
                os.unlink(tmp)


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument('--raw', default=str(ROOT / 'data/usda_raw'))
    ap.add_argument('--data', default=str(ROOT / 'data'))
    a = ap.parse_args(argv)
    data = Path(a.data)
    sys.path.insert(0, str(ROOT))
    from optimizer import Scenario, optimize
    try:
        scenario = json.loads((data / 'demo.json').read_text(encoding='utf-8'))
        new, doc = build(scenario, a.raw)
        result = optimize(Scenario.model_validate(new))  # ошибка здесь тоже отменяет запись
    except (ImportErrorUSDA, OSError, ValueError, RuntimeError) as exc:
        print(f'Импорт отменён, файлы не изменены: {exc}', file=sys.stderr)
        return 1
    atomic_write_all([(data / 'demo.json', dump(new)), (data / 'nutrition_sources.json', dump(doc)),
                      (data / 'demo_result.json', dump(result))])
    print(f"Готово: {len(doc['products'])} продуктов; FDC ID: " +
          ', '.join(str(s['fdc_id']) for s in doc['products']))
    return 0


if __name__ == '__main__':
    sys.exit(main())
