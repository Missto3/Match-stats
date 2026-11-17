"""Michal vs Marek: EA NHL and ping-pong results, read from photos with Gemini."""
import asyncio
import contextlib
import logging
import os
from pathlib import Path

from fastapi import FastAPI, File, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from starlette.concurrency import run_in_threadpool

from . import gemini, photos, validate
from .db import DB

log = logging.getLogger("stats")
STATIC = Path(__file__).parent / "static"
SPORTS = ("nhl", "pingpong")


def load_env_file(path: Path) -> None:
    """Minimal .env loader for running outside Docker; real environment variables win."""
    if not path.is_file():
        return
    for line in path.read_text(encoding="utf-8-sig").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


class Settings:
    def __init__(self):
        load_env_file(Path(os.environ.get("ENV_FILE", ".env")))
        self.api_key = os.environ.get("GEMINI_API_KEY", "")
        self.model = os.environ.get("GEMINI_MODEL", "gemini-3.1-flash-lite,gemini-flash-lite-latest,gemini-flash-latest")
        self.data_dir = Path(os.environ.get("DATA_DIR", "data"))
        self.photo_days = int(os.environ.get("PHOTO_RETENTION_DAYS", "90"))
        self.dev_user = os.environ.get("DEV_USER", "")

    @property
    def photo_dir(self) -> Path:
        return self.data_dir / "photos"


def create_app(settings: Settings | None = None, http_client=None) -> FastAPI:
    s = settings or Settings()
    db = DB(s.data_dir / "stats.db")

    def run_cleanup():
        for name in photos.cleanup(s.photo_dir, s.photo_days):
            db.clear_photo(name)
            log.info("deleted old photo %s", name)

    @contextlib.asynccontextmanager
    async def lifespan(app):
        async def daily():
            while True:
                await run_in_threadpool(run_cleanup)
                await asyncio.sleep(86400)
        task = asyncio.create_task(daily())
        yield
        task.cancel()

    app = FastAPI(title="Michal vs Marek", lifespan=lifespan)
    app.state.db = db
    app.state.settings = s
    app.state.run_cleanup = run_cleanup

    def user(request: Request) -> str:
        # Cloudflare Access puts the signed-in person's email in this header.
        return request.headers.get("cf-access-authenticated-user-email") or s.dev_user or "unknown"

    def sport_or_404(sport: str):
        if sport not in SPORTS:
            raise HTTPException(404, "Unknown sport.")

    def check(sport: str, data: dict):
        errors = validate.nhl(data) if sport == "nhl" else validate.pingpong(data)
        if data.get("photo") and not photos.valid_name(data["photo"]):
            errors.append("Unknown photo.")
        if errors:
            raise HTTPException(422, {"errors": errors})

    @app.get("/api/me")
    def me(request: Request):
        return {"user": user(request), "reader": bool(s.api_key), "photo_days": s.photo_days}

    @app.get("/api/history")
    def history(limit: int = 50):
        return db.audit(min(max(limit, 1), 500))

    @app.get("/api/{sport}")
    def list_items(sport: str):
        sport_or_404(sport)
        return db.list(sport)

    @app.post("/api/{sport}", status_code=201)
    def create(sport: str, data: dict, request: Request):
        sport_or_404(sport)
        check(sport, data)
        return db.create(sport, data, user(request))

    @app.put("/api/{sport}/{item_id}")
    def update(sport: str, item_id: int, data: dict, request: Request):
        sport_or_404(sport)
        check(sport, data)
        item = db.update(sport, item_id, data, user(request))
        if item is None:
            raise HTTPException(404, "Not found.")
        return item

    @app.delete("/api/{sport}/{item_id}")
    def delete(sport: str, item_id: int, request: Request):
        sport_or_404(sport)
        if db.delete(sport, item_id, user(request)) is None:
            raise HTTPException(404, "Not found.")
        return {"deleted": item_id}

    @app.post("/api/{sport}/read")
    async def read_photo(sport: str, photo: UploadFile = File(...)):
        sport_or_404(sport)
        mime = (photo.content_type or "").lower()
        if mime not in photos.ALLOWED:
            raise HTTPException(415, "Send a JPEG, PNG, WebP or HEIC photo.")
        data = await photo.read()
        if len(data) > photos.MAX_BYTES:
            raise HTTPException(413, "The photo is larger than 15 MB.")
        name = photos.save(s.photo_dir, data, mime)
        if not s.api_key:
            return {"photo": name, "reading": None, "error": "Photo reading is off: GEMINI_API_KEY is not set. Fill in the form by hand."}
        reader = gemini.read_nhl if sport == "nhl" else gemini.read_pingpong
        try:
            reading = await run_in_threadpool(reader, s.api_key, s.model, data, mime, http_client)
        except gemini.ReadError as e:
            return {"photo": name, "reading": None, "error": str(e)}
        return {"photo": name, "reading": reading, "error": None}

    @app.get("/photos/{name}")
    def photo_file(name: str):
        path = s.photo_dir / name
        if not photos.valid_name(name) or not path.is_file():
            raise HTTPException(404, "This photo is gone. Photos are kept for %d days." % s.photo_days)
        return FileResponse(path)

    @app.get("/")
    def index():
        return FileResponse(STATIC / "index.html", headers={"Cache-Control": "no-cache"})

    app.mount("/static", StaticFiles(directory=STATIC), name="static")
    return app


app = create_app() if os.environ.get("STATS_NO_AUTOAPP") != "1" else None
