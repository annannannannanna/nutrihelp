from pathlib import Path
import json
from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from optimizer import Scenario, optimize
from analytics import AnalyticsRequest, analyze

ROOT = Path(__file__).parent
app = FastAPI(title='NutriHelp', version='0.1.0')

@app.get('/')
def home():
    return FileResponse(ROOT / 'static/index.html')

@app.get('/api/demo')
def demo():
    return json.loads((ROOT / 'data/demo.json').read_text(encoding='utf-8'))

@app.post('/api/analytics')
def analytics_endpoint(request: AnalyticsRequest):
    """Сценарная аналитика: бюджеты, обратная задача, пожертвования. Ошибки подзадач — в статусах ответа."""
    return analyze(request, request.budget_percentages, request.target_levels_pct,
                   request.donations_rub, request.time_limit_s)

@app.post('/api/optimize')
def calculate(scenario: Scenario):
    try:
        return optimize(scenario)
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
