"""Command line helpers: python -m app.cli import-csv matches.csv pingpong.csv"""
import sys
from pathlib import Path

from .db import DB
from .importer import import_nhl, import_pingpong
from .main import Settings


def main(argv: list[str]) -> int:
    if len(argv) != 3 or argv[0] != "import-csv":
        print("usage: python -m app.cli import-csv <matches.csv> <pingpong.csv>")
        return 2
    s = Settings()
    db = DB(s.data_dir / "stats.db")
    if db.count("nhl") or db.count("pingpong"):
        print("The database already has games. Import only into an empty database.")
        return 1
    print(f"NHL games imported: {import_nhl(db, Path(argv[1]))}")
    print(f"Ping-pong matches imported: {import_pingpong(db, Path(argv[2]))}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
