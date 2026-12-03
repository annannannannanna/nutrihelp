"""Регрессионные тесты финального аудита: устойчивость публичного сервера, заголовки, запуск, отсутствие секретов."""
import json
import os
import re
import socket
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

import app as app_module
from app import app

ROOT = Path(__file__).parents[1]
CT = {'content-type': 'application/json'}


@pytest.fixture(scope='module')
def client():
    return TestClient(app, raise_server_exceptions=False)


def demo(client):
    return client.get('/api/demo').json()


def test_health_get_and_head(client):
    assert client.get('/health').json() == {'status': 'ok'}
    assert client.head('/health').status_code == 200


def test_nan_in_json_is_422_not_500(client):
    body = json.dumps(demo(client)).replace('22000', 'NaN')
    for path in ('/api/optimize', '/api/compare', '/api/analytics', '/api/stress-test'):
        r = client.post(path, content=body, headers=CT)
        assert r.status_code == 422, (path, r.status_code)
    r = client.post('/api/optimize', content='{"people": Infinity}', headers=CT)
    assert r.status_code == 422


def test_validation_errors_do_not_echo_input(client):
    d = demo(client); d['products'][0]['name'] = ''; d['people'] = 'SECRET-INPUT-VALUE'
    r = client.post('/api/optimize', json=d)
    assert r.status_code == 422 and 'SECRET-INPUT-VALUE' not in r.text
    detail = r.json()['detail']
    assert isinstance(detail, list) and all({'loc', 'msg'} <= set(e) for e in detail)


def test_body_size_limit(client):
    big = json.dumps({**demo(client), 'pad': 'x' * (app_module.MAX_BODY_BYTES + 10)})
    assert client.post('/api/optimize', content=big, headers=CT).status_code == 413
    assert client.post('/api/optimize', content=iter([b'{}']), headers=CT).status_code == 411   # без Content-Length
    assert client.post('/api/optimize', json=demo(client)).status_code == 200                    # обычный запрос проходит


def test_total_time_limit_is_capped(client):
    d = demo(client)
    for path in ('/api/analytics', '/api/stress-test'):
        assert client.post(path, json={**d, 'time_limit_s': 121}).status_code == 422
        assert client.post(path, json={**d, 'time_limit_s': 0}).status_code == 422
    small = {**d, 'budget_percentages': [100], 'target_levels_pct': [90], 'donations_rub': [1000], 'time_limit_s': 120}
    assert client.post('/api/analytics', json=small).status_code == 200


def test_security_headers(client):
    for path in ('/', '/api/demo', '/static/app.js'):
        h = client.get(path).headers
        assert "default-src 'self'" in h['content-security-policy'] and "script-src 'self'" in h['content-security-policy']
        assert "frame-ancestors 'none'" in h['content-security-policy']
        assert h['x-content-type-options'] == 'nosniff' and h['referrer-policy'] == 'no-referrer'


def test_busy_server_returns_503_then_recovers(client, monkeypatch):
    import threading
    slots = threading.BoundedSemaphore(1)
    monkeypatch.setattr(app_module, '_slots', slots)
    monkeypatch.setattr(app_module, 'SOLVE_WAIT_S', 0.05)
    d = demo(client)
    assert slots.acquire(timeout=1)
    try:
        for path in ('/api/optimize', '/api/compare', '/api/analytics', '/api/stress-test'):
            r = client.post(path, json=d)
            assert r.status_code == 503 and r.headers['retry-after'] == '5', path
    finally:
        slots.release()
    assert client.post('/api/optimize', json=d).status_code == 200      # слот освобождается, в том числе после ошибок


def test_slot_is_released_after_solver_exception(monkeypatch):
    import threading
    slots = threading.BoundedSemaphore(1)
    monkeypatch.setattr(app_module, '_slots', slots)
    with pytest.raises(RuntimeError):
        app_module.limited(lambda: (_ for _ in ()).throw(RuntimeError('boom')))
    assert slots.acquire(timeout=0.1)


def test_runs_on_port_from_environment():
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0)); port = s.getsockname()[1]
    env = {**os.environ, 'PORT': str(port), 'HOST': '127.0.0.1'}
    proc = subprocess.Popen([sys.executable, 'app.py'], cwd=ROOT, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        for _ in range(60):
            try:
                with urllib.request.urlopen('http://127.0.0.1:%d/health' % port, timeout=1) as r:
                    assert json.load(r) == {'status': 'ok'}
                    break
            except OSError:
                time.sleep(0.25)
        else:
            pytest.fail('сервер не запустился на порту из окружения')
    finally:
        proc.terminate(); proc.wait(timeout=10)


def test_no_secrets_or_local_paths_in_project_files():
    skip = {'.git', '.venv', '__pycache__', '.pytest_cache', 'usda_raw'}
    pat = re.compile(r'(/Users/\w+|/home/\w+/|sk-[A-Za-z0-9]{20,}|ANTHROPIC_API_KEY|BEGIN (RSA |EC )?PRIVATE KEY)')
    bad = []
    for path in ROOT.rglob('*'):
        if path.is_file() and not (set(path.relative_to(ROOT).parts) & skip) and path.suffix in {'.py', '.js', '.html', '.css', '.json', '.md', '.txt', '.svg', '.yml', '.toml'}:
            if path.name == 'test_security.py':
                continue
            if pat.search(path.read_text(encoding='utf-8', errors='ignore')):
                bad.append(str(path.relative_to(ROOT)))
    assert bad == []
    req = (ROOT / 'requirements.txt').read_text().lower()
    assert 'anthropic' not in req and 'claude' not in req
    gi = (ROOT / '.gitignore').read_text()
    assert '.env' in gi and '/data/usda_raw/' in gi and '.venv/' in gi


def test_site_needs_neither_raw_usda_csv_nor_api_keys(client, monkeypatch):
    # приложение стартует и считает без data/usda_raw и без переменных с ключами
    for k in list(os.environ):
        if 'API_KEY' in k or 'ANTHROPIC' in k:
            monkeypatch.delenv(k, raising=False)
    assert client.get('/api/sources').status_code == 200 and client.get('/api/demo').status_code == 200
    assert client.post('/api/optimize', json=client.get('/api/demo').json()).status_code == 200
