from pathlib import Path
import json
from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from optimizer import Scenario, optimize

ROOT = Path(__file__).parent
app = FastAPI(title='NutriHelp', version='0.1.0')

@app.get('/')
def home():
    return FileResponse(ROOT / 'static/index.html')

@app.get('/api/demo')
def demo():
    return json.loads((ROOT / 'data/demo.json').read_text(encoding='utf-8'))

@app.post('/api/optimize')
def calculate(scenario: Scenario):
    try:
        return optimize(scenario)
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
