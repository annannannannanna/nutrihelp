from pathlib import Path
import json
import os
import threading
from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from optimizer import Scenario, optimize
from analytics import AnalyticsRequest, analyze
from resilience import StressRequest, compare_strategies, stress_test

ROOT = Path(__file__).parent
app = FastAPI(title='NutriHelp', version='0.1.0')

# ---- ограничения для публичного сервера ----
MAX_BODY_BYTES = 1_000_000                       # реальный сценарий занимает десятки КБ
MAX_SOLVES = int(os.environ.get('NUTRIHELP_MAX_CONCURRENT', max(2, min(8, os.cpu_count() or 2))))
SOLVE_WAIT_S = float(os.environ.get('NUTRIHELP_QUEUE_WAIT_S', 25))
_slots = threading.BoundedSemaphore(MAX_SOLVES)  # одновременно считается не более MAX_SOLVES задач, остальные ждут в очереди
CSP = ("default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; "
       "object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'")


def limited(fn, *args):
    if not _slots.acquire(timeout=SOLVE_WAIT_S):
        raise HTTPException(status_code=503, detail='Сервер занят расчётами. Повторите запрос через несколько секунд.', headers={'Retry-After': '5'})
    try:
        return fn(*args)
    finally:
        _slots.release()


class BodyLimit:
    """Отклоняет слишком большие тела запросов до разбора JSON (413) и тела без Content-Length (411)."""
    def __init__(self, inner):
        self.inner = inner

    async def __call__(self, scope, receive, send):
        if scope['type'] == 'http' and scope['method'] in ('POST', 'PUT', 'PATCH'):
            cl = dict(scope['headers']).get(b'content-length')
            if cl is None:
                return await JSONResponse({'detail': 'Нужен заголовок Content-Length'}, status_code=411)(scope, receive, send)
            if not cl.isdigit() or int(cl) > MAX_BODY_BYTES:
                return await JSONResponse({'detail': 'Запрос слишком большой'}, status_code=413)(scope, receive, send)
        await self.inner(scope, receive, send)


app.add_middleware(BodyLimit)


@app.middleware('http')
async def security_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers.setdefault('Content-Security-Policy', CSP)
    response.headers.setdefault('X-Content-Type-Options', 'nosniff')
    response.headers.setdefault('Referrer-Policy', 'no-referrer')
    return response


@app.exception_handler(RequestValidationError)
async def validation_error(request: Request, exc: RequestValidationError):
    # Без эха входных данных: значения NaN/Infinity и большие тела не должны попадать в ответ (иначе 500).
    errors = [{'loc': [str(x) if not isinstance(x, int) else x for x in e.get('loc', ())], 'msg': str(e.get('msg', ''))[:300], 'type': str(e.get('type', ''))} for e in exc.errors()[:50]]
    return JSONResponse({'detail': errors}, status_code=422)

app.mount('/static', StaticFiles(directory=ROOT / 'static'), name='static')  # логотип и favicon

@app.api_route('/health', methods=['GET', 'HEAD'])
def health():
    return {'status': 'ok'}

@app.get('/')
def home():
    return FileResponse(ROOT / 'static/index.html')

@app.get('/api/demo')
def demo():
    return json.loads((ROOT / 'data/demo.json').read_text(encoding='utf-8'))

@app.get('/api/sources')
def sources():
    """Источники пищевой ценности демо-каталога (data/nutrition_sources.json) для отображения ссылок на USDA."""
    path = ROOT / 'data/nutrition_sources.json'
    if not path.exists():
        raise HTTPException(status_code=404, detail='Файл источников не найден')
    return json.loads(path.read_text(encoding='utf-8'))

@app.post('/api/analytics')
def analytics_endpoint(request: AnalyticsRequest):
    """Сценарная аналитика: бюджеты, обратная задача, пожертвования. Ошибки подзадач — в статусах ответа."""
    return limited(analyze, request, request.budget_percentages, request.target_levels_pct,
                   request.donations_rub, request.time_limit_s)

@app.post('/api/stress-test')
def stress_test_endpoint(request: StressRequest):
    """Стресс-сценарии (предустановленные и пользовательские), устойчивость и рекомендации."""
    return limited(stress_test, request, request.custom_scenarios, request.include_presets,
                   request.target_level_pct, request.time_limit_s)

@app.post('/api/compare')
def compare_endpoint(scenario: Scenario):
    """Сравнение MILP с двумя детерминированными базовыми стратегиями на одних данных."""
    return limited(compare_strategies, scenario)

@app.post('/api/optimize')
def calculate(scenario: Scenario):
    try:
        return limited(optimize, scenario)
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc


if __name__ == '__main__':   # python app.py — запуск без командной строки uvicorn; порт берётся из окружения (PORT)
    import uvicorn
    uvicorn.run(app, host=os.environ.get('HOST', '0.0.0.0'), port=int(os.environ.get('PORT', '8000')))
