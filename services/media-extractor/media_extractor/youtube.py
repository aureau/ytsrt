from __future__ import annotations

import re
from urllib.parse import parse_qs, urlparse

ALLOWED_HOSTS = {
    "youtube.com",
    "www.youtube.com",
    "m.youtube.com",
    "music.youtube.com",
    "youtu.be",
    "www.youtu.be",
}


def normalize_youtube_url(raw: str) -> str:
    """Validate host and return a canonical watch URL. Raises ValueError if invalid."""
    value = raw.strip()
    if not value:
        raise ValueError("url is required")

    parsed = urlparse(value)
    host = (parsed.hostname or "").lower()
    if host not in ALLOWED_HOSTS:
        raise ValueError(f"unsupported host: {host or '(none)'}")

    video_id: str | None = None
    if host in {"youtu.be", "www.youtu.be"}:
        video_id = parsed.path.lstrip("/").split("/")[0] or None
    else:
        path = parsed.path or ""
        if path.startswith("/watch"):
            video_id = parse_qs(parsed.query).get("v", [None])[0]
        elif path.startswith("/shorts/") or path.startswith("/embed/") or path.startswith("/live/"):
            video_id = path.split("/")[2] if len(path.split("/")) > 2 else None

    if not video_id or not re.fullmatch(r"[\w-]{11}", video_id):
        raise ValueError("could not parse youtube video id")

    return f"https://www.youtube.com/watch?v={video_id}"
