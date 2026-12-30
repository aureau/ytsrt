"""
Chrome Native Messaging host for youtube-srt.

Protocol: 4-byte little-endian length prefix + UTF-8 JSON on stdin/stdout.
Launched by Chrome when the extension calls chrome.runtime.connectNative.

IMPORTANT: stdout is reserved for the Chrome protocol. Never print() or let
child processes (yt-dlp, ffmpeg) write to stdout.
"""

from __future__ import annotations

import json
import os
import shutil
import struct
import sys
import traceback
from pathlib import Path
from typing import Any

from .extract import extract_in_temp
from .submit import submit_chunks_to_worker
from .version import EXTRACTOR_FEATURES, EXTRACTOR_VERSION
from .youtube import normalize_youtube_url

ROOT = Path(__file__).resolve().parents[3]
LOG_PATH = Path.home() / "Library" / "Logs" / "youtube-srt-native-host.log"


def _log(line: str) -> None:
    try:
        LOG_PATH.parent.mkdir(parents=True, exist_ok=True)
        with open(LOG_PATH, "a", encoding="utf-8") as fh:
            fh.write(line.rstrip() + "\n")
    except Exception:
        pass


def ensure_path() -> None:
    tools = ROOT / ".tools"
    if tools.is_dir():
        os.environ["PATH"] = f"{tools}{os.pathsep}{os.environ.get('PATH', '')}"
        node = tools / "node-v22.17.0-darwin-arm64" / "bin"
        if node.is_dir():
            os.environ["PATH"] = f"{node}{os.pathsep}{os.environ.get('PATH', '')}"
    brew_bin = Path("/opt/homebrew/bin")
    if brew_bin.is_dir():
        os.environ["PATH"] = f"{brew_bin}{os.pathsep}{os.environ.get('PATH', '')}"
    if not shutil.which("yt-dlp"):
        raise RuntimeError("yt-dlp not found on PATH — brew install yt-dlp")
    if not shutil.which("ffmpeg"):
        raise RuntimeError("ffmpeg not found on PATH — brew install ffmpeg")


def read_message() -> dict[str, Any] | None:
    raw_len = sys.stdin.buffer.read(4)
    if not raw_len or len(raw_len) < 4:
        return None
    (length,) = struct.unpack("<I", raw_len)
    if length == 0 or length > 10_000_000:
        raise RuntimeError(f"invalid native message length: {length}")
    data = sys.stdin.buffer.read(length)
    if len(data) < length:
        return None
    return json.loads(data.decode("utf-8"))


def send_message(payload: dict[str, Any]) -> None:
    encoded = json.dumps(payload, separators=(",", ":")).encode("utf-8")
    sys.stdout.buffer.write(struct.pack("<I", len(encoded)))
    sys.stdout.buffer.write(encoded)
    sys.stdout.buffer.flush()


def handle_extract_and_submit(msg: dict[str, Any]) -> None:
    send_message({"type": "phase", "phase": "starting_local"})
    ensure_path()

    url = normalize_youtube_url(str(msg.get("url", "")))
    worker = str(msg.get("workerBaseUrl") or "").rstrip("/")
    if not worker:
        raise RuntimeError("workerBaseUrl is required")

    chunk_seconds = float(msg.get("chunkSeconds") or 60)
    max_seconds_raw = msg.get("maxSeconds")
    max_seconds = float(max_seconds_raw) if max_seconds_raw is not None else None

    send_message({"type": "phase", "phase": "extracting"})
    _log(f"extract start url={url} worker={worker} max={max_seconds}")
    result, tmp = extract_in_temp(
        url,
        chunk_seconds=chunk_seconds,
        max_seconds=max_seconds,
    )
    try:
        def on_progress(phase: str) -> None:
            send_message({"type": "phase", "phase": phase})

        job = submit_chunks_to_worker(worker, result, on_progress=on_progress)
        send_message({"type": "phase", "phase": "exiting_local"})
        send_message({"type": "job", "job": job, "url": url})
        _log(f"extract done job={job.get('id')}")
    finally:
        tmp.cleanup()


def main() -> int:
    _log(f"native host started version={EXTRACTOR_VERSION} features={list(EXTRACTOR_FEATURES)}")
    while True:
        try:
            msg = read_message()
        except Exception as exc:  # noqa: BLE001
            _log(f"bad message: {exc}")
            send_message({"type": "error", "error": f"bad message: {exc}"})
            return 1

        if msg is None:
            _log("stdin closed; exiting")
            return 0

        try:
            if msg.get("type") == "ping":
                send_message(
                    {
                        "type": "pong",
                        "ok": True,
                        "version": EXTRACTOR_VERSION,
                        "features": list(EXTRACTOR_FEATURES),
                        "installPath": str(Path(__file__).resolve()),
                    }
                )
                continue
            if msg.get("type") == "extractAndSubmit":
                handle_extract_and_submit(msg)
                continue
            send_message({"type": "error", "error": f"unknown type: {msg.get('type')}"})
        except Exception as exc:  # noqa: BLE001
            _log(f"handler error: {exc}\n{traceback.format_exc()}")
            try:
                send_message({"type": "error", "error": str(exc)})
            except Exception:
                pass
            return 1

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
