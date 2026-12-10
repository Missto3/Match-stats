import copy
import json
import os
import re
import time
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

from app import gemini, photos, validate
from app.main import create_app
from app.db import DB
from app.importer import import_nhl, import_pingpong
from conftest import NHL_GAME

ROOT = Path(__file__).resolve().parents[2]


# ---------- validation ----------
def test_nhl_valid_game_passes():
    assert validate.nhl(NHL_GAME) == []


def test_nhl_reports_missing_and_bad_values():
    g = copy.deepcopy(NHL_GAME)
    g["michal"]["shots"] = None
    g["marek"]["toa"] = "11.01"
    g["marek"]["pp"] = "one"
    errors = validate.nhl(g)
    assert "Mišo: shots is missing." in errors
    assert "Marek: toa must look like 02:00." in errors
    assert "Marek: pp must look like 1/2." in errors


def test_nhl_tie_rejected():
    g = copy.deepcopy(NHL_GAME)
    g["marek"]["goals"] = 3
    assert any("tied" in e for e in validate.nhl(g))


def test_set_scores():
    assert validate.set_ok(11, 8) and validate.set_ok(10, 12) and validate.set_ok(13, 11)
    assert not validate.set_ok(11, 10)  # must win by 2
    assert not validate.set_ok(9, 7)    # nobody reached 11
    assert not validate.set_ok(14, 10)  # past 11 the margin is exactly 2


def test_pingpong_match_rules():
    ok = {"played_on": "2026-11-17", "player_a": "michal", "player_b": "marek", "first_serve": "marek", "sets": [[11, 8], [11, 9], [7, 11], [10, 12], [4, 11]]}
    assert validate.pingpong(ok) == []
    too_many = dict(ok, sets=[[5, 11], [7, 11], [9, 11], [11, 3]])
    assert any("already over" in e for e in validate.pingpong(too_many))
    assert validate.pingpong(dict(ok, sets=[])) == ["Add at least one set."]
    assert any("not a finished set" in e for e in validate.pingpong(dict(ok, sets=[[11, 10]])))


def test_pingpong_players_must_be_two_known_people():
    ok = {"played_on": "2026-11-17", "player_a": "mato", "player_b": "pali", "first_serve": "pali", "sets": [[11, 8]]}
    assert validate.pingpong(ok) == []
    assert validate.pingpong(dict(ok, player_b="mato", first_serve=None)) == ["Pick two different players."]
    assert validate.pingpong(dict(ok, player_a="peter")) == ["Pick both players."]
    assert validate.pingpong(dict(ok, player_a=None)) == ["Pick both players."]
    assert validate.pingpong(dict(ok, first_serve="michal")) == ["First serve must be Maťo or Pali."]


# ---------- API: create, edit, delete, history ----------
def test_nhl_crud_and_history(client):
    r = client.post("/edit/api/nhl", json=NHL_GAME)
    assert r.status_code == 201
    game = r.json()
    assert game["created_by"] == "tester@example.com"
    assert game["michal"]["goals"] == 3

    changed = copy.deepcopy(NHL_GAME)
    changed["michal"]["shots"] = 21
    r = client.put(f"/edit/api/nhl/{game['id']}", json=changed, headers={"cf-access-authenticated-user-email": "marek@example.com"})
    assert r.status_code == 200 and r.json()["michal"]["shots"] == 21

    assert client.delete(f"/edit/api/nhl/{game['id']}").status_code == 200
    assert client.get("/api/nhl").json() == []

    hist = client.get("/edit/api/history").json()
    assert [h["action"] for h in hist] == ["delete", "update", "create"]
    assert hist[1]["user"] == "marek"  # only the part before @ leaves the server
    assert hist[1]["before"]["michal"]["shots"] == 20 and hist[1]["after"]["michal"]["shots"] == 21


def test_login_emails_show_as_player_names(settings, monkeypatch):
    monkeypatch.setenv("PLAYER_EMAILS", "michal:Miso@Example.com, pali:pali@example.com, nobody:x@example.com")
    from app.main import Settings
    with TestClient(create_app(Settings())) as c:
        miso = {"cf-access-authenticated-user-email": "miso@example.com"}
        assert c.get("/edit/api/me", headers=miso).json() == {"user": "Mišo", "player": "michal"}
        c.post("/edit/api/nhl", json=NHL_GAME, headers=miso)
        c.post("/edit/api/nhl", json=NHL_GAME, headers={"cf-access-authenticated-user-email": "stranger@example.com"})
        # The public list never carries an email: a known login shows the player, anyone else the part before @.
        assert [g["created_by"] for g in c.get("/api/nhl").json()] == ["Mišo", "stranger"]
        assert [h["user"] for h in c.get("/edit/api/history", headers=miso).json()] == ["stranger", "Mišo"]
        assert c.get("/edit/api/me").json() == {"user": "tester", "player": None}


def test_gmail_dots_and_tags_match(settings, monkeypatch):
    monkeypatch.setenv("PLAYER_EMAILS", "michal:michal.fekete22@gmail.com")
    from app.main import Settings
    with TestClient(create_app(Settings())) as c:
        for e in ("michalfekete22@gmail.com", "Michal.Fekete22+nhl@googlemail.com", "michal.fekete22@gmail.com"):
            assert c.get("/edit/api/me", headers={"cf-access-authenticated-user-email": e}).json()["player"] == "michal"
        # Other domains keep their dots: there they can be a different person.
        assert c.get("/edit/api/me", headers={"cf-access-authenticated-user-email": "michalfekete22@example.com"}).json()["player"] is None


def test_invalid_game_is_refused_with_reasons(client):
    bad = copy.deepcopy(NHL_GAME)
    bad["michal"]["goals"] = None
    r = client.post("/edit/api/nhl", json=bad)
    assert r.status_code == 422
    assert "Mišo: goals is missing." in r.json()["detail"]["errors"]
    assert client.get("/api/nhl").json() == []


def test_pingpong_crud(client):
    m = {"played_on": "2026-11-17", "player_a": "michal", "player_b": "marek", "first_serve": "marek", "sets": [[5, 11], [7, 11], [9, 11]], "photo": None}
    created = client.post("/edit/api/pingpong", json=m).json()
    assert created["sets"] == [[5, 11], [7, 11], [9, 11]]
    m2 = dict(m, sets=[[5, 11], [7, 11], [11, 9], [9, 11]])
    assert client.put(f"/edit/api/pingpong/{created['id']}", json=m2).json()["sets"][2] == [11, 9]
    assert client.put("/edit/api/pingpong/999", json=m2).status_code == 404
    other = client.post("/edit/api/pingpong", json=dict(m, player_a="pali", player_b="mato", first_serve="pali")).json()
    assert (other["player_a"], other["player_b"], other["first_serve"]) == ("pali", "mato", "pali")
    assert client.post("/edit/api/pingpong", json=dict(m, player_b="michal")).status_code == 422


def test_old_pingpong_matches_become_michal_vs_marek(tmp_path):
    # A database from before player_a/player_b existed.
    import sqlite3
    path = tmp_path / "old.db"
    con = sqlite3.connect(path)
    con.execute("CREATE TABLE pp_matches (id INTEGER PRIMARY KEY AUTOINCREMENT, played_on TEXT NOT NULL, first_serve TEXT, sets TEXT NOT NULL, photo TEXT, created_by TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)")
    con.execute("INSERT INTO pp_matches (played_on, first_serve, sets, created_at, updated_at) VALUES ('2026-11-01', 'marek', '[[11, 3]]', 'x', 'x')")
    con.commit(); con.close()
    m = DB(path).list("pingpong")[0]
    assert (m["player_a"], m["player_b"], m["sets"]) == ("michal", "marek", [[11, 3]])
    assert validate.pingpong(m) == []
    DB(path)  # opening again changes nothing
    assert DB(path).list("pingpong")[0]["player_a"] == "michal"


def test_unknown_sport_404(client):
    assert client.get("/api/golf").status_code == 404


# ---------- login only for changes ----------
@pytest.fixture
def public_client(settings, monkeypatch):
    # No Cloudflare Access header and no DEV_USER: a visitor with the link.
    settings.dev_user = ""
    with TestClient(create_app(settings)) as c:
        yield c


def test_visitor_can_read_but_not_change(public_client, settings):
    c = public_client
    gid = c.app.state.db.create("nhl", NHL_GAME, "michal@example.com")["id"]
    photo = photos.save(settings.photo_dir, b"img", "image/jpeg")
    assert c.get("/api/nhl").status_code == 200 and len(c.get("/api/nhl").json()) == 1
    assert c.get("/api/pingpong").status_code == 200
    assert c.get(f"/photos/{photo}").status_code == 200  # photos stay public
    assert c.get("/").status_code == 200
    assert c.post("/edit/api/nhl", json=NHL_GAME).status_code == 401
    assert c.put(f"/edit/api/nhl/{gid}", json=NHL_GAME).status_code == 401
    assert c.delete(f"/edit/api/nhl/{gid}").status_code == 401
    assert c.post("/edit/api/nhl/read", files={"photo": ("a.jpg", b"\xff\xd8", "image/jpeg")}).status_code == 401
    assert c.get("/edit/api/history").status_code == 401
    assert c.get("/edit/api/me").status_code == 401
    assert len(c.get("/api/nhl").json()) == 1


def test_old_public_write_routes_are_gone(client):
    assert client.post("/api/nhl", json=NHL_GAME).status_code == 405
    assert client.post("/api/pingpong/read", files={"photo": ("a.jpg", b"\xff\xd8", "image/jpeg")}).status_code in (404, 405)
    assert client.get("/api/history").status_code == 404
    assert client.get("/api/nhl").json() == []


def test_signed_in_person_can_change(public_client):
    who = {"cf-access-authenticated-user-email": "michal@example.com"}
    r = public_client.post("/edit/api/nhl", json=NHL_GAME, headers=who)
    assert r.status_code == 201 and r.json()["created_by"] == "michal@example.com"
    assert public_client.get("/edit/api/me", headers=who).json() == {"user": "michal", "player": None}


def test_page_links_versioned_assets(client):
    # A new app.js or style.css gets a new URL, so a cached old copy is never used.
    html = client.get("/").text
    assert re.search(r'src="/static/app\.js\?v=[0-9a-f]{10}"', html)
    assert re.search(r'href="/static/style\.css\?v=[0-9a-f]{10}"', html)
    assert re.search(r'href="/static/manifest\.json\?v=[0-9a-f]{10}"', html)  # the home-screen name
    v = re.search(r"app\.js\?v=([0-9a-f]{10})", html).group(1)
    assert client.get(f"/static/app.js?v={v}").status_code == 200


def test_login_goes_back_to_the_page(client):
    r = client.get("/edit/login?to=pingpong", follow_redirects=False)
    assert r.status_code == 303 and r.headers["location"] == "/#pingpong"
    r = client.get("/edit/login?to=https://evil.example", follow_redirects=False)
    assert r.headers["location"] == "/"


# ---------- photos ----------
def test_photo_upload_without_key_keeps_photo(client, settings):
    r = client.post("/edit/api/nhl/read", files={"photo": ("a.jpg", b"\xff\xd8fake", "image/jpeg")})
    body = r.json()
    assert r.status_code == 200 and body["reading"] is None and "GEMINI_API_KEY" in body["error"]
    assert (settings.photo_dir / body["photo"]).is_file()
    assert client.get(f"/photos/{body['photo']}").status_code == 200


def test_photo_rejects_other_files(client):
    r = client.post("/edit/api/nhl/read", files={"photo": ("a.txt", b"hello", "text/plain")})
    assert r.status_code == 415


def test_photo_path_traversal_blocked(client):
    assert client.get("/photos/..%2Fstats.db").status_code == 404
    assert client.get("/photos/stats.db").status_code == 404


def test_cleanup_deletes_only_old_photos(client, settings):
    folder = settings.photo_dir
    old = photos.save(folder, b"old", "image/jpeg")
    new = photos.save(folder, b"new", "image/jpeg")
    past = time.time() - 91 * 86400
    os.utime(folder / old, (past, past))
    game = dict(copy.deepcopy(NHL_GAME), photo=old)
    gid = client.post("/edit/api/nhl", json=game).json()["id"]
    client.app.state.run_cleanup()
    assert not (folder / old).exists() and (folder / new).exists()
    assert client.get("/api/nhl").json()[0]["photo"] is None
    assert gid


# ---------- Gemini parsing (no network) ----------
def fake_gemini(payload: dict, status: int = 200):
    def handler(request: httpx.Request):
        assert request.headers["x-goog-api-key"] == "k"
        body = json.loads(request.content)
        assert body["generationConfig"]["responseMimeType"] == "application/json"
        if status != 200:
            return httpx.Response(status, json={})
        return httpx.Response(200, json={"candidates": [{"content": {"parts": [{"text": json.dumps(payload)}]}}]})
    return httpx.Client(transport=httpx.MockTransport(handler))


def test_pingpong_reading_maps_names_and_star():
    raw = {"is_score_sheet": True, "left_name": "MAREK", "right_name": "MIŠO", "star_side": "left",
           "sets": [{"left": 11, "right": 5}, {"left": 11, "right": 7}, {"left": 11, "right": None}]}
    out = gemini.read_pingpong("k", "m", b"img", "image/jpeg", fake_gemini(raw))
    assert (out["player_a"], out["player_b"]) == ("marek", "michal")  # whiteboard order kept
    assert out["sets"] == [[11, 5], [11, 7], [11, None]]  # unreadable stays empty
    assert out["first_serve"] == "marek"
    assert out["names_matched"]


def test_pingpong_reading_new_players():
    raw = {"is_score_sheet": True, "left_name": "Pali", "right_name": "MAŤO", "star_side": "right", "sets": [{"left": 11, "right": 9}]}
    out = gemini.pingpong_from_raw(raw)
    assert (out["player_a"], out["player_b"], out["first_serve"], out["names_matched"]) == ("pali", "mato", "mato", True)
    unknown = gemini.pingpong_from_raw(dict(raw, left_name="Peter"))
    assert unknown["player_a"] is None and unknown["first_serve"] == "mato" and not unknown["names_matched"]


def test_name_matching():
    assert gemini.who("Mišo") == "michal" and gemini.who("Michal") == "michal"
    assert gemini.who("Marek") == "marek" and gemini.who("Peter") is None
    assert gemini.who("Maťo") == "mato" and gemini.who("MATO") == "mato" and gemini.who("Matej") == "mato"
    assert gemini.who("Pali") == "pali" and gemini.who("PALO") == "pali" and gemini.who("Pavol") == "pali"
    assert gemini.who("Tono") == "tono" and gemini.who("TÓNO") == "tono" and gemini.who("Anton") == "tono" and gemini.who("Toni") == "tono"


def test_app_js_knows_every_player():
    from app.players import PLAYERS
    js = (ROOT / "app" / "app" / "static" / "app.js").read_text(encoding="utf-8")
    line = next(l for l in js.splitlines() if l.startswith("const PLAYERS"))
    for pid, name in PLAYERS.items():
        assert f'{pid}: "{name}"' in line
    css = (ROOT / "app" / "app" / "static" / "style.css").read_text(encoding="utf-8")
    for pid in PLAYERS:
        assert css.count(f"--p-{pid}:") == 2, f"{pid} needs a colour for light and dark mode"


def test_gemini_errors_become_plain_messages():
    for status, words in ((429, "free limit"), (403, "API key"), (404, "no model")):
        try:
            gemini.read_nhl("k", "m", b"img", "image/jpeg", fake_gemini({}, status))
        except gemini.ReadError as e:
            assert words in str(e)
        else:
            raise AssertionError("expected ReadError")


def test_not_a_stats_screen():
    try:
        gemini.read_nhl("k", "m", b"img", "image/jpeg", fake_gemini({"is_stats_screen": False, "end_type": "unknown", "left": {}, "right": {}}))
    except gemini.ReadError as e:
        assert "doesn't look like" in str(e)
    else:
        raise AssertionError("expected ReadError")


# ---------- CSV import ----------
def test_import_existing_csv(tmp_path):
    db = DB(tmp_path / "s.db")
    assert import_nhl(db, ROOT / "matches.csv") == 1
    assert import_pingpong(db, ROOT / "pingpong.csv") == 2
    nhl = db.list("nhl")[0]
    assert nhl["michal"]["team"] == "WSH" and nhl["michal"]["passing"] == 83.8 and nhl["marek"]["pp"] == "0/1"
    for game in db.list("nhl"):
        assert validate.nhl(game) == []
    m1, m2 = db.list("pingpong")
    assert m1["sets"] == [[11, 8], [11, 9], [7, 11], [10, 12], [4, 11]] and m1["first_serve"] == "marek"
    assert m2["sets"] == [[5, 11], [7, 11], [9, 11]] and m2["first_serve"] == "marek"
    for match in (m1, m2):
        assert validate.pingpong(match) == []


def test_busy_model_falls_back_to_next():
    calls = []

    def handler(request: httpx.Request):
        model = request.url.path.split("/")[-1].split(":")[0]
        calls.append(model)
        if model == "busy":
            return httpx.Response(503, json={})
        raw = {"is_score_sheet": True, "left_name": "Michal", "right_name": "Marek", "star_side": "none", "sets": [{"left": 11, "right": 3}]}
        return httpx.Response(200, json={"candidates": [{"content": {"parts": [{"text": json.dumps(raw)}]}}]})

    out = gemini.read_pingpong("k", "busy, ok", b"img", "image/jpeg", httpx.Client(transport=httpx.MockTransport(handler)))
    assert calls == ["busy", "ok"] and out["sets"] == [[11, 3]] and out["first_serve"] is None


def _sheet_answer():
    raw = {"is_score_sheet": True, "left_name": "Michal", "right_name": "Marek", "star_side": "none", "sets": [{"left": 11, "right": 3}]}
    return httpx.Response(200, json={"candidates": [{"content": {"parts": [{"text": json.dumps(raw)}]}}]})


def test_busy_model_is_asked_again_after_a_pause(monkeypatch):
    waits, calls = [], []
    monkeypatch.setattr(gemini, "_sleep", waits.append)
    answers = {"a": [503, 503, 200], "b": [503, 404]}

    def handler(request: httpx.Request):
        model = request.url.path.split("/")[-1].split(":")[0]
        calls.append(model)
        status = answers[model].pop(0)
        return _sheet_answer() if status == 200 else httpx.Response(status, json={})

    out = gemini.read_pingpong("k", "a,b", b"img", "image/jpeg", httpx.Client(transport=httpx.MockTransport(handler)))
    # Round 1: both busy. Round 2: a busy again, b missing (dropped). Round 3: a answers.
    assert calls == ["a", "b", "a", "b", "a"] and waits == [0, 2, 5]
    assert out["sets"] == [[11, 3]]


def test_always_busy_gives_up_with_busy_message(monkeypatch):
    monkeypatch.setattr(gemini, "_sleep", lambda s: None)
    calls = []

    def handler(request: httpx.Request):
        calls.append(1)
        return httpx.Response(503, json={})

    try:
        gemini.read_nhl("k", "a,b", b"img", "image/jpeg", httpx.Client(transport=httpx.MockTransport(handler)))
    except gemini.ReadError as e:
        assert "busy" in str(e)
    else:
        raise AssertionError("expected ReadError")
    assert len(calls) == 6  # 2 models x 3 rounds


def test_reading_stops_before_the_deadline(monkeypatch):
    clock = [0.0]
    monkeypatch.setattr(gemini, "_now", lambda: clock[0])
    monkeypatch.setattr(gemini, "_sleep", lambda s: clock.__setitem__(0, clock[0] + s))
    timeouts = []

    def handler(request: httpx.Request):
        timeouts.append(request.extensions["timeout"]["read"])
        clock[0] += 30  # every answer is slow and busy
        return httpx.Response(503, json={})

    try:
        gemini.read_nhl("k", "a,b,c", b"img", "image/jpeg", httpx.Client(transport=httpx.MockTransport(handler)))
    except gemini.ReadError:
        pass
    # 0 s: a (45 s allowed), 30 s: b (45 s), 60 s: c gets only the 15 s left; then no time for another round.
    assert timeouts == [45, 45, 15]


def test_read_again_uses_the_saved_photo(settings, monkeypatch):
    from app.main import create_app
    from fastapi.testclient import TestClient
    monkeypatch.setattr(gemini, "_sleep", lambda s: None)
    state = {"status": 503, "bodies": []}

    def handler(request: httpx.Request):
        state["bodies"].append(json.loads(request.content)["contents"][0]["parts"][0]["inline_data"])
        return _sheet_answer() if state["status"] == 200 else httpx.Response(state["status"], json={})

    settings.api_key = "k"
    settings.model = "m"
    with TestClient(create_app(settings, httpx.Client(transport=httpx.MockTransport(handler)))) as c:
        first = c.post("/edit/api/pingpong/read", files={"photo": ("a.png", b"\x89PNGfake", "image/png")}).json()
        assert first["reading"] is None and "busy" in first["error"]
        state["status"] = 200
        again = c.post(f"/edit/api/pingpong/read/{first['photo']}").json()
        assert again["photo"] == first["photo"] and again["error"] is None and again["reading"]["sets"] == [[11, 3]]
        assert state["bodies"][-1] == state["bodies"][0] and state["bodies"][0]["mime_type"] == "image/png"
        assert c.post("/edit/api/pingpong/read/" + "0" * 32 + ".jpg").status_code == 404
        assert c.post("/edit/api/pingpong/read/..%2Fstats.db").status_code == 404
