#!/usr/bin/env python3
"""
temp harness for plan steps 3 + 4:

1. split a local audio file into time-based chunks (ffmpeg)
2. either:
   - --local-merge: transcribe each chunk via /spike/transcribe and merge offsets locally
   - default: upload chunks to POST /v1/jobs, poll D1-backed status, download SRT from R2

usage:
  python3 temp/chunk_job.py temp/out/nr1v2T1JMXY_cap180s.wav
  python3 temp/chunk_job.py temp/out/nr1v2T1JMXY_cap180s.wav --chunk-seconds 60
  python3 temp/chunk_job.py path.wav --local-merge
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT_DIR = Path(__file__).resolve().parent / "out"
DEFAULT_CHUNK_SECONDS = 60
BASE_URL = os.environ.get("SPIKE_BASE_URL", "http://127.0.0.1:8787")


def which_or_die(name: str) -> str:
    path = shutil.which(name)
    if not path:
        raise SystemExit(f"missing required binary: {name}")
    return path


def ensure_path() -> None:
    tools_dir = ROOT / ".tools"
    if tools_dir.is_dir():
        os.environ["PATH"] = f"{tools_dir}{os.pathsep}{os.environ.get('PATH', '')}"
    node_bin = tools_dir / "node-v22.17.0-darwin-arm64" / "bin"
    if node_bin.is_dir():
        os.environ["PATH"] = f"{node_bin}{os.pathsep}{os.environ.get('PATH', '')}"
    which_or_die("ffmpeg")
    which_or_die("ffprobe")


def probe_duration(path: Path) -> float:
    raw = subprocess.check_output(
        [
            which_or_die("ffprobe"),
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "json",
            str(path),
        ],
        text=True,
    )
    return float(json.loads(raw)["format"]["duration"])


def plan_chunks(total: float, chunk_seconds: float) -> list[dict]:
    plans = []
    offset = 0.0
    index = 0
    while offset < total - 1e-6:
        duration = min(chunk_seconds, total - offset)
        plans.append(
            {
                "index": index,
                "offsetSeconds": offset,
                "durationSeconds": duration,
            }
        )
        offset += duration
        index += 1
    return plans


def split_chunks(audio: Path, plans: list[dict], work_dir: Path) -> list[Path]:
    work_dir.mkdir(parents=True, exist_ok=True)
    paths: list[Path] = []
    for plan in plans:
        out = work_dir / f"chunk_{plan['index']:03d}.wav"
        cmd = [
            which_or_die("ffmpeg"),
            "-y",
            "-ss",
            str(plan["offsetSeconds"]),
            "-t",
            str(plan["durationSeconds"]),
            "-i",
            str(audio),
            "-ac",
            "1",
            "-ar",
            "16000",
            "-c:a",
            "pcm_s16le",
            str(out),
        ]
        print(" ", " ".join(cmd), file=sys.stderr)
        subprocess.run(cmd, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        paths.append(out)
    return paths


def http_json(url: str, method: str = "GET", data: bytes | None = None, headers: dict | None = None):
    req = urllib.request.Request(url, data=data, method=method, headers=headers or {})
    try:
        with urllib.request.urlopen(req, timeout=600) as resp:
            body = resp.read()
            ctype = resp.headers.get("content-type", "")
            if "application/json" in ctype:
                return resp.status, json.loads(body.decode("utf-8"))
            return resp.status, body
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        raise SystemExit(f"HTTP {exc.code} {url}: {body}") from exc


def wait_for_health(timeout_s: float = 90) -> None:
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        try:
            status, payload = http_json(f"{BASE_URL}/health")
            if status == 200 and isinstance(payload, dict) and payload.get("ok"):
                return
        except Exception:
            pass
        time.sleep(0.5)
    raise SystemExit(f"worker not healthy at {BASE_URL}/health")


def start_worker() -> subprocess.Popen:
    log_path = ROOT / "scripts" / ".spike-wrangler.log"
    log_path.parent.mkdir(parents=True, exist_ok=True)
    log = open(log_path, "w", encoding="utf-8")
    # apply local D1 migrations before serving
    subprocess.run(
        ["npx", "wrangler", "d1", "migrations", "apply", "youtube-srt-jobs", "--local"],
        cwd=str(ROOT / "apps" / "worker"),
        check=False,
        stdout=log,
        stderr=log,
    )
    child = subprocess.Popen(
        [
            "npx",
            "wrangler",
            "dev",
            "--ip",
            "127.0.0.1",
            "--port",
            "8787",
        ],
        cwd=str(ROOT / "apps" / "worker"),
        stdout=log,
        stderr=log,
    )
    return child


def local_merge(chunk_paths: list[Path], plans: list[dict], out_srt: Path) -> None:
    # Call the worker spike per chunk, then merge timestamps with the same offset rules.
    pieces = []
    for path, plan in zip(chunk_paths, plans):
        print(f"transcribing chunk {plan['index']} (offset={plan['offsetSeconds']})", file=sys.stderr)
        data = path.read_bytes()
        req = urllib.request.Request(
            f"{BASE_URL}/spike/transcribe?format=json",
            data=data,
            method="POST",
            headers={"content-type": "audio/wav"},
        )
        with urllib.request.urlopen(req, timeout=600) as resp:
            payload = json.loads(resp.read().decode("utf-8"))
        segments = payload["transcription"].get("segments") or []
        pieces.append(
            {
                "offsetSeconds": plan["offsetSeconds"],
                "segments": [
                    {"start": s["start"], "end": s["end"], "text": s["text"]} for s in segments
                ],
            }
        )

    # merge (same algorithm as packages/shared)
    ordered = sorted(pieces, key=lambda p: p["offsetSeconds"])
    merged = []
    for piece in ordered:
        off = piece["offsetSeconds"]
        for seg in piece["segments"]:
            text = (seg.get("text") or "").strip()
            if not text:
                continue
            merged.append(
                {
                    "start": seg["start"] + off,
                    "end": seg["end"] + off,
                    "text": text,
                }
            )

    lines = []
    for i, seg in enumerate(merged, start=1):
        def fmt(seconds: float) -> str:
            ms = int(round(seconds * 1000))
            h, ms = divmod(ms, 3_600_000)
            m, ms = divmod(ms, 60_000)
            s, ms = divmod(ms, 1_000)
            return f"{h:02d}:{m:02d}:{s:02d},{ms:03d}"

        lines.append(str(i))
        lines.append(f"{fmt(seg['start'])} --> {fmt(seg['end'])}")
        lines.append(seg["text"].replace("-->", "->"))
        lines.append("")

    out_srt.write_text("\n".join(lines), encoding="utf-8")
    print(f"wrote {out_srt} ({len(merged)} cues)", file=sys.stderr)


def job_api(chunk_paths: list[Path], plans: list[dict], out_srt: Path) -> None:
    boundary = "----youtubeSrtBoundary7f3a"
    body = bytearray()

    def add_field(name: str, value: str) -> None:
        body.extend(f"--{boundary}\r\n".encode())
        body.extend(f'Content-Disposition: form-data; name="{name}"\r\n\r\n'.encode())
        body.extend(value.encode("utf-8"))
        body.extend(b"\r\n")

    def add_file(name: str, filename: str, data: bytes, ctype: str) -> None:
        body.extend(f"--{boundary}\r\n".encode())
        body.extend(
            f'Content-Disposition: form-data; name="{name}"; filename="{filename}"\r\n'.encode()
        )
        body.extend(f"Content-Type: {ctype}\r\n\r\n".encode())
        body.extend(data)
        body.extend(b"\r\n")

    add_field("manifest", json.dumps(plans))
    for path in chunk_paths:
        add_file("chunk", path.name, path.read_bytes(), "audio/wav")
    body.extend(f"--{boundary}--\r\n".encode())

    print("creating job…", file=sys.stderr)
    status, payload = http_json(
        f"{BASE_URL}/v1/jobs",
        method="POST",
        data=bytes(body),
        headers={"content-type": f"multipart/form-data; boundary={boundary}"},
    )
    if status not in (200, 202) or not isinstance(payload, dict):
        raise SystemExit(f"unexpected create response: {status} {payload!r}")

    job_id = payload["job"]["id"]
    print(f"job {job_id}", file=sys.stderr)

    deadline = time.time() + 600
    while time.time() < deadline:
        _, state = http_json(f"{BASE_URL}/v1/jobs/{job_id}")
        job = state["job"]
        print(
            f"  status={job['status']} chunks={job['completedChunks']}/{job['chunkCount']}",
            file=sys.stderr,
        )
        if job["status"] == "completed":
            break
        if job["status"] == "failed":
            raise SystemExit(f"job failed: {job.get('error')}")
        time.sleep(1.5)
    else:
        raise SystemExit("timed out waiting for job")

    _, srt_bytes = http_json(f"{BASE_URL}/v1/jobs/{job_id}/download")
    if isinstance(srt_bytes, dict):
        raise SystemExit(f"download returned json: {srt_bytes}")
    out_srt.write_bytes(srt_bytes if srt_bytes.endswith(b"\n") else srt_bytes + b"\n")
    print(f"wrote {out_srt}", file=sys.stderr)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="chunk audio → whisper → merged srt")
    parser.add_argument("audio", type=Path, help="local wav/mp3/etc")
    parser.add_argument("--chunk-seconds", type=float, default=DEFAULT_CHUNK_SECONDS)
    parser.add_argument(
        "--local-merge",
        action="store_true",
        help="transcribe via /spike/transcribe and merge locally (no D1/queue/R2 job)",
    )
    parser.add_argument(
        "--no-worker",
        action="store_true",
        help="do not start wrangler; expect BASE_URL already up",
    )
    args = parser.parse_args(argv)

    ensure_path()
    audio = args.audio.resolve()
    if not audio.is_file():
        raise SystemExit(f"audio not found: {audio}")

    duration = probe_duration(audio)
    plans = plan_chunks(duration, args.chunk_seconds)
    print(
        f"duration={duration:.2f}s chunks={len(plans)} size={args.chunk_seconds}s",
        file=sys.stderr,
    )

    work_dir = OUT_DIR / f"{audio.stem}_chunks"
    if work_dir.exists():
        shutil.rmtree(work_dir)
    chunk_paths = split_chunks(audio, plans, work_dir)

    child = None
    try:
        if not args.no_worker:
            print("starting worker…", file=sys.stderr)
            child = start_worker()
            wait_for_health()
        else:
            wait_for_health(timeout_s=10)

        out_srt = OUT_DIR / f"{audio.stem}.chunked.srt"
        if args.local_merge:
            local_merge(chunk_paths, plans, out_srt)
        else:
            job_api(chunk_paths, plans, out_srt)

        print(out_srt.read_text(encoding="utf-8"))
        return 0
    finally:
        if child is not None and child.poll() is None:
            child.terminate()
            try:
                child.wait(timeout=5)
            except subprocess.TimeoutExpired:
                child.kill()


if __name__ == "__main__":
    raise SystemExit(main())
