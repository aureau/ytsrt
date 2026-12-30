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

from .extract import extract_in_temp, extract_youtube_audio
from .submit import submit_chunks_to_worker
from .youtube import normalize_youtube_url

ROOT = Path(__file__).resolve().parents[3]
DEFAULT_WORKER = os.environ.get("SPIKE_BASE_URL", "http://127.0.0.1:8787")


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
        raise SystemExit("yt-dlp not found on PATH")
    if not shutil.which("ffmpeg"):
        raise SystemExit("ffmpeg not found on PATH")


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
        detail = exc.read().decode("utf-8", errors="replace")
        raise SystemExit(f"HTTP {exc.code} {url}: {detail}") from exc


def wait_for_worker(base: str, timeout_s: float = 90) -> None:
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        try:
            status, payload = http_json(f"{base}/health")
            if status == 200 and isinstance(payload, dict) and payload.get("ok"):
                return
        except Exception:
            pass
        time.sleep(0.5)
    raise SystemExit(f"worker not healthy at {base}/health")


def start_worker() -> subprocess.Popen:
    log_path = ROOT / "scripts" / ".spike-wrangler.log"
    log_path.parent.mkdir(parents=True, exist_ok=True)
    log = open(log_path, "w", encoding="utf-8")
    subprocess.run(
        ["npx", "wrangler", "d1", "migrations", "apply", "youtube-srt-jobs", "--local"],
        cwd=str(ROOT / "apps" / "worker"),
        check=False,
        stdout=log,
        stderr=log,
    )
    return subprocess.Popen(
        ["npx", "wrangler", "dev", "--ip", "127.0.0.1", "--port", "8787"],
        cwd=str(ROOT / "apps" / "worker"),
        stdout=log,
        stderr=log,
    )


def submit_job(base: str, result, poll: bool) -> str:
    try:
        job = submit_chunks_to_worker(base, result)
    except RuntimeError as exc:
        raise SystemExit(str(exc)) from exc

    job_id = job["id"]
    print(f"job {job_id}", file=sys.stderr)
    if not poll:
        return job_id

    deadline = time.time() + 3600
    while time.time() < deadline:
        _, state = http_json(f"{base}/v1/jobs/{job_id}")
        job_state = state["job"]
        print(
            f"  status={job_state['status']} chunks={job_state['completedChunks']}/{job_state['chunkCount']}",
            file=sys.stderr,
        )
        if job_state["status"] == "completed":
            _, srt = http_json(f"{base}/v1/jobs/{job_id}/download")
            if isinstance(srt, dict):
                raise SystemExit(f"download returned json: {srt}")
            out = ROOT / "temp" / "out" / f"{result.videoId}.srt"
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_bytes(srt if srt.endswith(b"\n") else srt + b"\n")
            print(f"wrote {out}", file=sys.stderr)
            print(out.read_text(encoding="utf-8"))
            return job_id
        if job_state["status"] == "failed":
            raise SystemExit(f"job failed: {job_state.get('error')}")
        time.sleep(2)
    raise SystemExit("timed out waiting for job")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="media extractor for youtube-srt")
    sub = parser.add_subparsers(dest="command", required=True)

    extract = sub.add_parser("extract", help="download/normalize/chunk only")
    extract.add_argument("url")
    extract.add_argument("--chunk-seconds", type=float, default=60)
    extract.add_argument("--max-seconds", type=float, default=None)
    extract.add_argument("--out-dir", type=Path, required=True)

    submit = sub.add_parser("submit", help="extract then create a worker transcription job")
    submit.add_argument("url")
    submit.add_argument("--chunk-seconds", type=float, default=60)
    submit.add_argument(
        "--max-seconds",
        type=float,
        default=None,
        help="hard cap download length (omit for full video)",
    )
    submit.add_argument("--worker", default=DEFAULT_WORKER)
    submit.add_argument("--no-worker", action="store_true", help="expect worker already running")
    submit.add_argument("--no-poll", action="store_true", help="create job and exit")
    return parser


def main(argv: list[str] | None = None) -> int:
    ensure_path()
    args = build_parser().parse_args(argv)
    url = normalize_youtube_url(args.url)

    if args.command == "extract":
        args.out_dir.mkdir(parents=True, exist_ok=True)
        result = extract_youtube_audio(
            url,
            work_dir=args.out_dir,
            chunk_seconds=args.chunk_seconds,
            max_seconds=args.max_seconds,
        )
        print(json.dumps(result.to_dict(), indent=2))
        return 0

    if args.command == "submit":
        child = None
        try:
            if not args.no_worker:
                print("starting worker…", file=sys.stderr)
                child = start_worker()
                wait_for_worker(args.worker)
            else:
                wait_for_worker(args.worker, timeout_s=10)

            print(
                f"extracting url={url} chunk={args.chunk_seconds}s max={args.max_seconds}",
                file=sys.stderr,
            )
            result, tmp = extract_in_temp(
                url,
                chunk_seconds=args.chunk_seconds,
                max_seconds=args.max_seconds,
            )
            try:
                submit_job(args.worker, result, poll=not args.no_poll)
            finally:
                tmp.cleanup()
            return 0
        finally:
            if child is not None and child.poll() is None:
                child.terminate()
                try:
                    child.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    child.kill()

    raise SystemExit(f"unknown command {args.command}")


if __name__ == "__main__":
    raise SystemExit(main())
