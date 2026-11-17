import os
import sys
from pathlib import Path

os.environ["STATS_NO_AUTOAPP"] = "1"
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import pytest
from fastapi.testclient import TestClient

from app.main import Settings, create_app


@pytest.fixture
def settings(tmp_path, monkeypatch):
    monkeypatch.setenv("ENV_FILE", str(tmp_path / "missing.env"))
    monkeypatch.setenv("DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("GEMINI_API_KEY", "")
    monkeypatch.setenv("DEV_USER", "tester@example.com")
    return Settings()


@pytest.fixture
def client(settings):
    with TestClient(create_app(settings)) as c:
        yield c


NHL_GAME = {
    "played_on": "2026-11-17", "end_type": "regulation", "photo": None,
    "michal": {"team": "WSH", "goals": 3, "shots": 20, "hits": 14, "toa": "10:28", "passing": 83.8,
               "faceoffs": 8, "pim": "02:00", "pp": "1/1", "ppMin": "00:52", "shg": 0},
    "marek": {"team": "PIT", "goals": 2, "shots": 7, "hits": 10, "toa": "11:01", "passing": 63.6,
              "faceoffs": 9, "pim": "02:00", "pp": "0/1", "ppMin": "01:51", "shg": 0},
}
