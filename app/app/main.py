"""Michal vs Marek: EA NHL and ping-pong results, read from photos with Gemini."""
import asyncio
import contextlib
import hashlib
import logging
import os
from pathlib import Path

from fastapi import FastAPI, File, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, HTMLResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from starlette.concurrency import run_in_threadpool

from . import gemini, photos, validate
from .db import DB
from .players import PLAYERS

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


def email_key(email: str) -> str:
    """One form for every way of writing the same address: lower case, and for Gmail without dots
    and +tags, since Gmail delivers michal.fekete22+x@gmail.com to michalfekete22@gmail.com."""
    local, _, domain = email.strip().lower().partition("@")
    if domain in ("gmail.com", "googlemail.com"):
        local = local.split("+")[0].replace(".", "")
        domain = "gmail.com"
    return f"{local}@{domain}" if domain else local


class Settings:
    def __init__(self):
        load_env_file(Path(os.environ.get("ENV_FILE", ".env")))
        self.api_key = os.environ.get("GEMINI_API_KEY", "")
        self.model = os.environ.get("GEMINI_MODEL", "gemini-3.1-flash-lite,gemini-flash-lite-latest,gemini-flash-latest")
        self.data_dir = Path(os.environ.get("DATA_DIR", "data"))
        self.photo_days = int(os.environ.get("PHOTO_RETENTION_DAYS", "90"))
        self.dev_user = os.environ.get("DEV_USER", "")
        # Who is who: PLAYER_EMAILS=michal:someone@gmail.com,marek:other@gmail.com (player id : login email).
        self.player_emails = {}
        for pair in os.environ.get("PLAYER_EMAILS", "").split(","):
            pid, _, email = pair.partition(":")
            if pid.strip() in PLAYERS and email.strip():
                self.player_emails[email_key(email)] = pid.strip()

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

    app = FastAPI(title="Match stats", lifespan=lifespan)
    app.state.db = db
    app.state.settings = s
    app.state.run_cleanup = run_cleanup

    def user(request: Request) -> str:
        # Cloudflare Access puts the signed-in person's email in this header.
        return request.headers.get("cf-access-authenticated-user-email") or s.dev_user or "unknown"

    def editor(request: Request) -> str:
        # Everything under /edit sits behind Cloudflare Access; without a signed-in person, refuse.
        u = request.headers.get("cf-access-authenticated-user-email") or s.dev_user
        if not u:
            raise HTTPException(401, "Log in to change anything.")
        return u

    unmatched: set[str] = set()

    def player_of(u: str | None) -> str | None:
        """The player id behind a login email (or a bare player id, as DEV_USER uses)."""
        if not u:
            return None
        u = u.strip().lower()
        return s.player_emails.get(email_key(u)) or (u if u in PLAYERS else None)

    def shown(u: str | None) -> str | None:
        """What the app shows for whoever added or changed something: the player's name,
        otherwise only the part before @, so no email leaves the server."""
        if not u:
            return u
        pid = player_of(u)
        return PLAYERS[pid] if pid else u.split("@")[0]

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

    # Reading is public. Everything that changes data, reads a photo with Gemini or shows
    # who changed what lives under /edit, which Cloudflare Access protects.
    @app.get("/api/{sport}")
    def list_items(sport: str):
        sport_or_404(sport)
        return [{**item, "created_by": shown(item.get("created_by"))} for item in db.list(sport)]

    @app.get("/edit/login")
    def login(to: str = ""):
        # Cloudflare Access asks for the login before this runs; then go back to the page.
        return RedirectResponse("/" + ("#" + to if to in SPORTS else ""), status_code=303)

    @app.get("/edit/api/me")
    def me_editor(request: Request):
        u = editor(request)
        pid = player_of(u)
        if pid is None and u not in unmatched:
            # Once per login, so `docker compose logs` shows which address to put in PLAYER_EMAILS.
            unmatched.add(u)
            log.warning("login %s is not in PLAYER_EMAILS (%d addresses known)", u, len(s.player_emails))
        return {"user": shown(u), "player": pid}

    @app.get("/edit/api/history")
    def history(request: Request, limit: int = 50):
        editor(request)
        return [{**r, "user": shown(r.get("user"))} for r in db.audit(min(max(limit, 1), 500))]

    @app.post("/edit/api/{sport}", status_code=201)
    def create(sport: str, data: dict, request: Request):
        u = editor(request)
        sport_or_404(sport)
        check(sport, data)
        return db.create(sport, data, u)

    @app.put("/edit/api/{sport}/{item_id}")
    def update(sport: str, item_id: int, data: dict, request: Request):
        u = editor(request)
        sport_or_404(sport)
        check(sport, data)
        item = db.update(sport, item_id, data, u)
        if item is None:
            raise HTTPException(404, "Not found.")
        return item

    @app.delete("/edit/api/{sport}/{item_id}")
    def delete(sport: str, item_id: int, request: Request):
        u = editor(request)
        sport_or_404(sport)
        if db.delete(sport, item_id, u) is None:
            raise HTTPException(404, "Not found.")
        return {"deleted": item_id}

    @app.post("/edit/api/{sport}/read")
    async def read_photo(sport: str, request: Request, photo: UploadFile = File(...)):
        editor(request)
        sport_or_404(sport)
        mime = (photo.content_type or "").lower()
        if mime not in photos.ALLOWED:
            raise HTTPException(415, "Send a JPEG, PNG, WebP or HEIC photo.")
        data = await photo.read()
        if len(data) > photos.MAX_BYTES:
            raise HTTPException(413, "The photo is larger than 15 MB.")
        name = photos.save(s.photo_dir, data, mime)
        return await read_saved(sport, name, data, mime)

    # "Try again" after a failed reading: reads the photo already saved, so nothing is uploaded twice.
    @app.post("/edit/api/{sport}/read/{name}")
    async def read_again(sport: str, name: str, request: Request):
        editor(request)
        sport_or_404(sport)
        path = s.photo_dir / name
        if not photos.valid_name(name) or not path.is_file():
            raise HTTPException(404, "This photo is gone. Take or choose it again.")
        mime = photos.mime_of(name)
        return await read_saved(sport, name, path.read_bytes(), mime)

    async def read_saved(sport: str, name: str, data: bytes, mime: str) -> dict:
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

    # Cloudflare and browsers cache /static for hours. A version taken from the file's content
    # changes the URL whenever the file changes, so a new deploy is picked up at once.
    page = (STATIC / "index.html").read_text(encoding="utf-8")
    for asset in ("app.js", "style.css", "manifest.json"):
        version = hashlib.sha256((STATIC / asset).read_bytes()).hexdigest()[:10]
        page = page.replace(f'"/static/{asset}"', f'"/static/{asset}?v={version}"')

    @app.get("/")
    def index():
        return HTMLResponse(page, headers={"Cache-Control": "no-cache"})

    app.mount("/static", StaticFiles(directory=STATIC), name="static")
    return app


app = create_app() if os.environ.get("STATS_NO_AUTOAPP") != "1" else None
