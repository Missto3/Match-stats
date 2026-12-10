"""Photo files: saved on upload, deleted once they are older than the retention period."""
import time
import uuid
from pathlib import Path

ALLOWED = {"image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp", "image/heic": ".heic", "image/heif": ".heif"}
MAX_BYTES = 15 * 1024 * 1024


def save(folder: Path, data: bytes, mime: str) -> str:
    folder.mkdir(parents=True, exist_ok=True)
    name = uuid.uuid4().hex + ALLOWED[mime]
    (folder / name).write_bytes(data)
    return name


def mime_of(name: str) -> str:
    """The media type of a saved photo, from its extension (names come from save())."""
    ext = "." + name.partition(".")[2]
    return next(m for m, e in ALLOWED.items() if e == ext)


def valid_name(name: str) -> bool:
    stem, dot, ext = name.partition(".")
    return len(stem) == 32 and all(c in "0123456789abcdef" for c in stem) and "." + ext in ALLOWED.values()


def cleanup(folder: Path, days: int, now: float | None = None) -> list[str]:
    """Deletes photos older than `days`. Returns the deleted file names."""
    if not folder.exists():
        return []
    cutoff = (now or time.time()) - days * 86400
    removed = []
    for f in folder.iterdir():
        if f.is_file() and valid_name(f.name) and f.stat().st_mtime < cutoff:
            f.unlink()
            removed.append(f.name)
    return removed
