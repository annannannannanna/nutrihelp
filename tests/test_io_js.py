"""Запуск JS-тестов static/io.js (CSV, сценарий JSON, localStorage, происхождение данных) через Node.js (Linux/macOS) или osascript (macOS).
Без них тесты пропускаются; синтаксис и содержимое статических файлов проверяются всегда."""
import json
import re
import shutil
import subprocess
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app import app

ROOT = Path(__file__).parents[1]
STATIC = ROOT / 'static'
PRELUDE = '''
const KEYS = ['protein_g','fiber_g','iron_mg','calcium_mg','vitamin_c_mg','b12_ug'];
const LABELS = {protein_g:'Белок, г',fiber_g:'Клетчатка, г',iron_mg:'Железо, мг',calcium_mg:'Кальций, мг',vitamin_c_mg:'Витамин C, мг',b12_ug:'Витамин B12, мкг'};
'''


HAS_JS = shutil.which('node') is not None or shutil.which('osascript') is not None


def run_js(tmp_path, source):
    """Node.js (Linux/macOS) или JavaScriptCore через osascript (macOS); новые зависимости не нужны."""
    script = tmp_path / 'run.js'
    if shutil.which('node'):
        script.write_text('const out = (new Function(%s))();\nconsole.log(out);\n' % json.dumps(source), encoding='utf-8')
        return subprocess.run(['node', str(script)], capture_output=True, text=True, timeout=120)
    script.write_text('var src = %s;\nvar out = (new Function(src))();\nout;\n' % json.dumps(source), encoding='utf-8')
    return subprocess.run(['osascript', '-l', 'JavaScript', str(script)], capture_output=True, text=True, timeout=120)


@pytest.mark.skipif(not HAS_JS, reason='нужен Node.js или osascript')
def test_io_js_unit_tests(tmp_path):
    source = PRELUDE + (STATIC / 'io.js').read_text(encoding='utf-8') + '\n' + (ROOT / 'tests/js/io_test.js').read_text(encoding='utf-8')
    r = run_js(tmp_path, source)
    assert r.returncode == 0, r.stderr
    res = json.loads(r.stdout.strip())
    assert res['failed'] == [], res['failed']
    assert res['passed'] >= 40


@pytest.mark.skipif(not HAS_JS, reason='нужен Node.js или osascript')
@pytest.mark.parametrize('name', ['core.js', 'io.js', 'catalog.js', 'transfer.js', 'app.js'])
def test_js_syntax(tmp_path, name):
    r = run_js(tmp_path, 'return "ok";' + '\n' + 'function __syntax(){' + (STATIC / name).read_text(encoding='utf-8') + '\n}')
    assert r.returncode == 0 and r.stdout.strip() == 'ok', r.stderr


def test_static_texts_and_assets():
    html = (STATIC / 'index.html').read_text(encoding='utf-8')
    assert '/api/' not in html                                  # технические эндпоинты не упоминаются в описаниях
    for f in STATIC.glob('*'):
        if f.suffix in {'.html', '.js', '.css'}:
            text = f.read_text(encoding='utf-8')
            for bad in ('численной толерантностью', 'численная толерантность', 'точный расчёт', 'точно хватает'):
                assert bad not in text, (f.name, bad)
    order = re.findall(r'/static/(\w+\.js)', html)
    assert order == ['core.js', 'io.js', 'catalog.js', 'transfer.js', 'app.js']
    c = TestClient(app)
    for name in order + ['styles.css', 'logo.svg', 'favicon.svg']:
        assert c.get('/static/' + name).status_code == 200, name


def test_every_export_button_exists_in_html():
    html = (STATIC / 'index.html').read_text(encoding='utf-8')
    for id_ in ('csvImport', 'csvTemplate', 'exCatalog', 'jsonSave', 'jsonLoad', 'exPlan', 'exDonation', 'exAnalytics', 'exStress', 'exCompare', 'dlgR', 'toast', 'saveNote'):
        assert 'id="%s"' % id_ in html, id_
