#!/usr/bin/env python3
"""
temp harness: download a youtube video's audio (hard-capped at 3 minutes),
then send it through the existing workers-ai → srt spike.

usage:
  python3 temp/youtube_to_srt.py <youtube-url>
  python3 temp/youtube_to_srt.py <youtube-url> --json
  npm run temp:youtube -- <youtube-url>

requires: yt-dlp, ffmpeg, node/npm (wrangler login already done for the spike)
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT_DIR = Path(__file__).resolve().parent / "out"
MAX_SECONDS = 180  # hard cap for testing — never send more than this to whisper
MODEL_HINT = "@cf/openai/whisper-large-v3-turbo"


def which_or_die(name: str) -> str:
    path = shutil.which(name)
    if not path:
        raise SystemExit(f"missing required binary: {name}")
    return path


def ensure_tools() -> None:
    tools_dir = ROOT / ".tools"
    if tools_dir.is_dir():
        os.environ["PATH"] = f"{tools_dir}{os.pathsep}{os.environ.get('PATH', '')}"
    which_or_die("ffmpeg")
    which_or_die("ffprobe")
    which_or_die("yt-dlp")
    # node may live in repo-local .tools
    tools_node = tools_dir / "node-v22.17.0-darwin-arm64" / "bin"
    if tools_node.is_dir():
        os.environ["PATH"] = f"{tools_node}{os.pathsep}{os.environ.get('PATH', '')}"
    which_or_die("node")
    which_or_die("npm")


def download_capped_audio(url: str) -> tuple[Path, dict]:
    """Download best audio for `url`, never longer than MAX_SECONDS."""
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    # wipe previous temp downloads so we don't mix ids
    for stale in OUT_DIR.glob("*"):
        if stale.is_file() and stale.suffix != ".srt":
            # keep prior .srt outputs; remove media intermediates
            if stale.suffix in {
                ".wav",
                ".mp3",
                ".m4a",
                ".webm",
                ".opus",
                ".ogg",
                ".part",
                ".ytdl",
                ".json",
            }:
                stale.unlink(missing_ok=True)

    output_template = str(OUT_DIR / "%(id)s.%(ext)s")
    download_cmd = [
        which_or_die("yt-dlp"),
        "--no-playlist",
        "--format",
        "bestaudio/best",
        "--download-sections",
        f"*0-{MAX_SECONDS}",
        "--force-keyframes-at-cuts",
        "--write-info-json",
        "--output",
        output_template,
        url,
    ]
    print("downloading:", " ".join(download_cmd), file=sys.stderr)
    subprocess.run(download_cmd, check=True)

    info_files = sorted(OUT_DIR.glob("*.info.json"), key=lambda p: p.stat().st_mtime, reverse=True)
    if not info_files:
        raise SystemExit("download finished but yt-dlp metadata was not found")
    info = json.loads(info_files[0].read_text(encoding="utf-8"))
    if info.get("_type") == "playlist" or "entries" in info:
        raise SystemExit("playlists are not supported in this temp harness")

    vid = info.get("id")
    candidates = sorted(OUT_DIR.glob(f"{vid}.*"), key=lambda p: p.stat().st_mtime, reverse=True)
    candidates = [
        p
        for p in candidates
        if p.suffix.lower() not in {".srt", ".json", ".part", ".ytdl"}
        and not p.name.endswith(".info.json")
    ]
    if not candidates:
        raise SystemExit(f"download finished but media file was not found for id={vid}")
    downloaded = candidates[0]

    duration = info.get("duration")
    if isinstance(duration, (int, float)) and duration > MAX_SECONDS:
        print(
            f"source duration is {duration:.1f}s; hard-capping output to {MAX_SECONDS}s",
            file=sys.stderr,
        )

    capped = OUT_DIR / f"{info['id']}_cap{MAX_SECONDS}s.wav"
    # always re-encode through ffmpeg so the cap is enforced even if ranges were ignored
    cmd = [
        which_or_die("ffmpeg"),
        "-y",
        "-i",
        str(downloaded),
        "-t",
        str(MAX_SECONDS),
        "-ac",
        "1",
        "-ar",
        "16000",
        "-c:a",
        "pcm_s16le",
        str(capped),
    ]
    print("normalizing + capping:", " ".join(cmd), file=sys.stderr)
    subprocess.run(cmd, check=True)

    # probe actual duration
    probe = subprocess.run(
        [
            which_or_die("ffprobe"),
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "json",
            str(capped),
        ],
        check=True,
        capture_output=True,
        text=True,
    )
    probed = float(json.loads(probe.stdout)["format"]["duration"])
    if probed > MAX_SECONDS + 0.5:
        raise SystemExit(f"cap failed: output is {probed:.2f}s (limit {MAX_SECONDS}s)")

    meta = {
        "id": info.get("id"),
        "title": info.get("title"),
        "source_duration": duration,
        "capped_duration": probed,
        "max_seconds": MAX_SECONDS,
        "audio": str(capped),
        "model": MODEL_HINT,
    }
    meta_path = OUT_DIR / f"{info['id']}_meta.json"
    # structured logs for the product avoid titles; this temp harness keeps title for local debug only
    meta_path.write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")
    print(f"wrote {capped} ({probed:.2f}s)", file=sys.stderr)
    return capped, meta


def run_spike(audio_path: Path, as_json: bool) -> None:
    cmd = ["npm", "run", "spike", "--", str(audio_path)]
    if as_json:
        cmd.append("--json")
    print("running:", " ".join(cmd), file=sys.stderr)
    subprocess.run(cmd, cwd=str(ROOT), check=True)


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="temp: youtube → ≤3min audio → workers ai srt",
    )
    parser.add_argument("url", help="youtube watch url")
    parser.add_argument(
        "--json",
        action="store_true",
        help="also request raw whisper json from the spike",
    )
    parser.add_argument(
        "--download-only",
        action="store_true",
        help="stop after writing the capped wav (skip srt)",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv or sys.argv[1:])
    ensure_tools()

    print(f"hard cap: {MAX_SECONDS}s", file=sys.stderr)
    audio_path, meta = download_capped_audio(args.url)
    print(json.dumps({k: meta[k] for k in ("id", "capped_duration", "audio")}, indent=2))

    if args.download_only:
        return 0

    run_spike(audio_path, as_json=args.json)
    srt_path = audio_path.with_suffix(".srt")
    if srt_path.exists():
        print(f"srt: {srt_path}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
