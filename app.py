from pathlib import Path
import json
from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from optimizer import Scenario, optimize
from analytics import AnalyticsRequest, analyze
from resilience import StressRequest, compare_strategies, stress_test

ROOT = Path(__file__).parent
app = FastAPI(title='NutriHelp', version='0.1.0')
app.mount('/static', StaticFiles(directory=ROOT / 'static'), name='static')  # логотип и favicon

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
    return analyze(request, request.budget_percentages, request.target_levels_pct,
                   request.donations_rub, request.time_limit_s)

@app.post('/api/stress-test')
def stress_test_endpoint(request: StressRequest):
    """Стресс-сценарии (предустановленные и пользовательские), устойчивость и рекомендации."""
    return stress_test(request, request.custom_scenarios, request.include_presets,
                       request.target_level_pct, request.time_limit_s)

@app.post('/api/compare')
def compare_endpoint(scenario: Scenario):
    """Сравнение MILP с двумя детерминированными базовыми стратегиями на одних данных."""
    return compare_strategies(scenario)

@app.post('/api/optimize')
def calculate(scenario: Scenario):
    try:
        return optimize(scenario)
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
