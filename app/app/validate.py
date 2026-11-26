"""Checks a submitted game or match before it is saved. Returns a list of problems in plain words."""
import re

from .players import PLAYERS

NHL_STATS = {
    "goals": "int", "shots": "int", "hits": "int", "toa": "time", "passing": "pct",
    "faceoffs": "int", "pim": "time", "pp": "pp", "ppMin": "time", "shg": "int",
}
TIME_RE = re.compile(r"^\d{1,3}:[0-5]\d$")
PP_RE = re.compile(r"^\d+/\d+$")
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
MATCH_TARGET = 3


def nhl(data: dict) -> list[str]:
    errors = []
    if not DATE_RE.match(str(data.get("played_on", ""))):
        errors.append("Date must look like 2026-11-17.")
    if data.get("end_type") not in ("regulation", "overtime", "shootout"):
        errors.append("End must be regulation, overtime or shootout.")
    for who in ("michal", "marek"):
        side = data.get(who)
        if not isinstance(side, dict):
            errors.append(f"Missing stats for {PLAYERS[who]}.")
            continue
        if not str(side.get("team", "")).strip():
            errors.append(f"{PLAYERS[who]}: team is missing.")
        for key, kind in NHL_STATS.items():
            v = side.get(key)
            label = f"{PLAYERS[who]}: {key}"
            if v is None or v == "":
                errors.append(f"{label} is missing.")
            elif kind == "int" and not (isinstance(v, int) and not isinstance(v, bool) and v >= 0):
                errors.append(f"{label} must be a whole number.")
            elif kind == "pct" and not (isinstance(v, (int, float)) and 0 <= v <= 100):
                errors.append(f"{label} must be a percentage from 0 to 100.")
            elif kind == "time" and not TIME_RE.match(str(v)):
                errors.append(f"{label} must look like 02:00.")
            elif kind == "pp" and not PP_RE.match(str(v)):
                errors.append(f"{label} must look like 1/2.")
    if not errors and data["michal"]["goals"] == data["marek"]["goals"]:
        errors.append("The score is tied. An NHL game always has a winner.")
    return errors


def set_ok(m: int, k: int) -> bool:
    """A table tennis set: first to 11, but you must win by 2 (12:10, 13:11 ...)."""
    hi, lo = max(m, k), min(m, k)
    if hi < 11:
        return False
    if hi == 11:
        return lo <= 9
    return hi - lo == 2


def pingpong(data: dict) -> list[str]:
    errors = []
    if not DATE_RE.match(str(data.get("played_on", ""))):
        errors.append("Date must look like 2026-11-17.")
    a, b = data.get("player_a"), data.get("player_b")
    if a not in PLAYERS or b not in PLAYERS:
        errors.append("Pick both players.")
    elif a == b:
        errors.append("Pick two different players.")
    elif data.get("first_serve") not in (a, b, None):
        errors.append(f"First serve must be {PLAYERS[a]} or {PLAYERS[b]}.")
    sets = data.get("sets")
    if not isinstance(sets, list) or not sets:
        return errors + ["Add at least one set."]
    wins = [0, 0]
    for i, s in enumerate(sets, 1):
        if not (isinstance(s, list) and len(s) == 2 and all(isinstance(x, int) and not isinstance(x, bool) and x >= 0 for x in s)):
            errors.append(f"Set {i}: enter both scores as whole numbers.")
            continue
        if not set_ok(*s):
            errors.append(f"Set {i}: {s[0]}:{s[1]} is not a finished set (first to 11, win by 2).")
            continue
        if max(wins) >= MATCH_TARGET:
            errors.append(f"Set {i}: the match was already over after {wins[0]}:{wins[1]} in sets.")
        wins[0 if s[0] > s[1] else 1] += 1
    return errors
