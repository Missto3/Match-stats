"""Who plays ping-pong. NHL is only ever Michal vs Marek.

Keep this list in sync with PLAYERS at the top of static/app.js.
"""
import unicodedata

# id -> name shown in the app
PLAYERS = {"michal": "Mišo", "marek": "Marek", "mato": "Maťo", "pali": "Pali", "tono": "Tono"}

# How a name may be written on the whiteboard, without accents and in lower case.
# Checked in this order; the first prefix that matches wins.
ALIASES = (
    ("marek", ("mar",)),
    ("mato", ("mat",)),
    ("michal", ("mi",)),
    ("pali", ("pal", "pav")),
    ("tono", ("ton", "ant")),
)


def plain(name: str) -> str:
    return "".join(c for c in unicodedata.normalize("NFD", name) if unicodedata.category(c) != "Mn").lower().strip()


def who(name: str | None) -> str | None:
    """Matches a handwritten name to a player id ("Mišo" -> michal, "MAŤO" -> mato, "Palo" -> pali, "Tóno" -> tono)."""
    if not name:
        return None
    n = plain(name)
    for pid, prefixes in ALIASES:
        if n.startswith(prefixes):
            return pid
    return None
