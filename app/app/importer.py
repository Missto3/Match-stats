"""One-off import of the games kept in the old CSV files (matches.csv, pingpong.csv)."""
import csv
from pathlib import Path

from .db import DB

STAT_COLS = ["shots", "hits", "toa", "passing", "faceoffs", "pim", "pp", "ppMin", "shg"]
CSV_NAMES = {"toa": "toa", "passing": "passing_pct", "faceoffs": "faceoffs_won", "pim": "pim", "pp": "pp", "ppMin": "pp_minutes", "shg": "shg", "shots": "shots", "hits": "hits"}
INTS = {"goals", "shots", "hits", "faceoffs", "shg"}


def _num(key, v):
    if key in INTS:
        return int(v)
    if key == "passing":
        return float(v)
    return v


def import_nhl(db: DB, path: Path, user: str = "import") -> int:
    n = 0
    with open(path, newline="", encoding="utf-8-sig") as f:
        for r in csv.DictReader(f):
            game = {"played_on": r["date"], "end_type": r["end_type"], "photo": None}
            for who in ("michal", "marek"):
                side = {"team": r[f"{who}_team"], "goals": int(r[f"{who}_goals"])}
                for key in STAT_COLS:
                    side[key] = _num(key, r[f"{who}_{CSV_NAMES[key]}"])
                game[who] = side
            db.create("nhl", game, user)
            n += 1
    return n


def import_pingpong(db: DB, path: Path, user: str = "import") -> int:
    """Rows are sets in order; sets are grouped into matches of first to 3 set wins."""
    with open(path, newline="", encoding="utf-8-sig") as f:
        rows = sorted(csv.DictReader(f), key=lambda r: int(r["n"]))
    matches, cur, wins = [], None, [0, 0]
    for r in rows:
        if cur is None:
            serve = (r["first_serve"] or "").strip().lower() or None
            cur = {"played_on": r["date"], "player_a": "michal", "player_b": "marek", "first_serve": serve, "sets": [], "photo": None}
            wins = [0, 0]
            matches.append(cur)
        m, k = int(r["michal_points"]), int(r["marek_points"])
        cur["sets"].append([m, k])
        wins[0 if m > k else 1] += 1
        if max(wins) >= 3:
            cur = None
    for match in matches:
        db.create("pingpong", match, user)
    return len(matches)
