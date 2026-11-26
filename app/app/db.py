"""SQLite storage: NHL games, ping-pong matches and an audit log of every change."""
from __future__ import annotations

import json
import sqlite3
from datetime import datetime, timezone
from pathlib import Path

SCHEMA = """
CREATE TABLE IF NOT EXISTS nhl_games (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    played_on TEXT NOT NULL,
    end_type TEXT NOT NULL DEFAULT 'regulation',
    michal TEXT NOT NULL,
    marek TEXT NOT NULL,
    photo TEXT,
    created_by TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS pp_matches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    played_on TEXT NOT NULL,
    player_a TEXT,
    player_b TEXT,
    first_serve TEXT,
    sets TEXT NOT NULL,
    photo TEXT,
    created_by TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL,
    user TEXT,
    entity TEXT NOT NULL,
    entity_id INTEGER NOT NULL,
    action TEXT NOT NULL,
    before TEXT,
    after TEXT
);
"""

TABLES = {"nhl": "nhl_games", "pingpong": "pp_matches"}
JSON_FIELDS = {"nhl": ("michal", "marek"), "pingpong": ("sets",)}
FIELDS = {
    "nhl": ("played_on", "end_type", "michal", "marek", "photo"),
    "pingpong": ("played_on", "player_a", "player_b", "first_serve", "sets", "photo"),
}


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


class DB:
    def __init__(self, path: Path):
        path.parent.mkdir(parents=True, exist_ok=True)
        self.conn = sqlite3.connect(path, check_same_thread=False)
        self.conn.row_factory = sqlite3.Row
        self.conn.executescript(SCHEMA)
        self._add_pingpong_players()
        self.conn.commit()

    def _add_pingpong_players(self):
        # Before more players joined, every ping-pong match was Michal (first points) vs Marek.
        cols = {r["name"] for r in self.conn.execute("PRAGMA table_info(pp_matches)")}
        for col in ("player_a", "player_b"):
            if col not in cols:
                self.conn.execute(f"ALTER TABLE pp_matches ADD COLUMN {col} TEXT")
        self.conn.execute("UPDATE pp_matches SET player_a = 'michal' WHERE player_a IS NULL")
        self.conn.execute("UPDATE pp_matches SET player_b = 'marek' WHERE player_b IS NULL")

    def _row(self, sport: str, row: sqlite3.Row | None) -> dict | None:
        if row is None:
            return None
        d = dict(row)
        for f in JSON_FIELDS[sport]:
            d[f] = json.loads(d[f])
        return d

    def list(self, sport: str) -> list[dict]:
        rows = self.conn.execute(f"SELECT * FROM {TABLES[sport]} ORDER BY played_on, id").fetchall()
        return [self._row(sport, r) for r in rows]

    def get(self, sport: str, item_id: int) -> dict | None:
        row = self.conn.execute(f"SELECT * FROM {TABLES[sport]} WHERE id = ?", (item_id,)).fetchone()
        return self._row(sport, row)

    def _values(self, sport: str, data: dict) -> list:
        out = []
        for f in FIELDS[sport]:
            v = data.get(f)
            out.append(json.dumps(v) if f in JSON_FIELDS[sport] else v)
        return out

    def create(self, sport: str, data: dict, user: str | None, at: str | None = None) -> dict:
        ts = at or now()
        cols = FIELDS[sport] + ("created_by", "created_at", "updated_at")
        cur = self.conn.execute(
            f"INSERT INTO {TABLES[sport]} ({', '.join(cols)}) VALUES ({', '.join('?' * len(cols))})",
            self._values(sport, data) + [user, ts, ts],
        )
        item = self.get(sport, cur.lastrowid)
        self._audit(user, sport, item["id"], "create", None, item)
        self.conn.commit()
        return item

    def update(self, sport: str, item_id: int, data: dict, user: str | None) -> dict | None:
        before = self.get(sport, item_id)
        if before is None:
            return None
        merged = {f: data.get(f, before.get(f)) for f in FIELDS[sport]}
        sets = ", ".join(f"{f} = ?" for f in FIELDS[sport])
        self.conn.execute(
            f"UPDATE {TABLES[sport]} SET {sets}, updated_at = ? WHERE id = ?",
            self._values(sport, merged) + [now(), item_id],
        )
        after = self.get(sport, item_id)
        self._audit(user, sport, item_id, "update", before, after)
        self.conn.commit()
        return after

    def delete(self, sport: str, item_id: int, user: str | None) -> dict | None:
        before = self.get(sport, item_id)
        if before is None:
            return None
        self.conn.execute(f"DELETE FROM {TABLES[sport]} WHERE id = ?", (item_id,))
        self._audit(user, sport, item_id, "delete", before, None)
        self.conn.commit()
        return before

    def _audit(self, user, sport, item_id, action, before, after):
        self.conn.execute(
            "INSERT INTO audit (at, user, entity, entity_id, action, before, after) VALUES (?, ?, ?, ?, ?, ?, ?)",
            (now(), user, sport, item_id, action,
             json.dumps(before) if before else None, json.dumps(after) if after else None),
        )

    def audit(self, limit: int = 50) -> list[dict]:
        rows = self.conn.execute("SELECT * FROM audit ORDER BY id DESC LIMIT ?", (limit,)).fetchall()
        out = []
        for r in rows:
            d = dict(r)
            d["before"] = json.loads(d["before"]) if d["before"] else None
            d["after"] = json.loads(d["after"]) if d["after"] else None
            out.append(d)
        return out

    def count(self, sport: str) -> int:
        return self.conn.execute(f"SELECT COUNT(*) FROM {TABLES[sport]}").fetchone()[0]

    def clear_photo(self, photo: str) -> None:
        for table in TABLES.values():
            self.conn.execute(f"UPDATE {table} SET photo = NULL WHERE photo = ?", (photo,))
        self.conn.commit()
