from __future__ import annotations

import json
import sys
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Callable, Sequence

from .extract import CHUNK_CONTENT_TYPE, ChunkPlan
from .version import EXTRACTOR_VERSION


ProgressFn = Callable[[str], None]

# One Opus/60s chunk is ~200–400 KiB. Keep batches tiny: CF Free/Pro is 100 MB on
# paper, but large multiparts still 413 in practice on workers.dev.
MAX_UPLOAD_BYTES = 1 * 1024 * 1024

# Must match WORKER_FEATURES on the deployed worker (GET /health).
REQUIRED_WORKER_FEATURES = frozenset({"batched-uploads", "expectedChunkCount", "opus-chunks"})


def _log(msg: str) -> None:
    line = f"[submit] version={EXTRACTOR_VERSION} {msg}"
    print(line, file=sys.stderr, flush=True)
    try:
        log_path = Path.home() / "Library" / "Logs" / "youtube-srt-native-host.log"
        log_path.parent.mkdir(parents=True, exist_ok=True)
        with open(log_path, "a", encoding="utf-8") as fh:
            fh.write(line + "\n")
    except Exception:
        pass


def http_json(
    url: str,
    method: str = "GET",
    data: bytes | None = None,
    headers: dict | None = None,
    timeout: float = 600,
):
    # workers.dev Browser Integrity Check blocks the default Python-urllib UA (1010).
    merged = {
        "User-Agent": "youtube-srt-media-extractor/0.1 (compatible; Chrome/135.0.0.0)",
        "Accept": "application/json, */*;q=0.8",
    }
    if headers:
        merged.update(headers)
    if data is not None:
        merged.setdefault("Content-Length", str(len(data)))
    req = urllib.request.Request(url, data=data, method=method, headers=merged)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            body = resp.read()
            ctype = resp.headers.get("content-type", "")
            if "application/json" in ctype:
                return resp.status, json.loads(body.decode("utf-8"))
            return resp.status, body
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")
        size = len(data) if data is not None else 0
        raise RuntimeError(f"HTTP {exc.code} {url} (body={size} bytes): {detail}") from exc


def assert_worker_supports_batched_uploads(base: str) -> dict[str, Any]:
    """Fail fast if the remote worker predates batched Opus uploads."""
    status, payload = http_json(f"{base.rstrip('/')}/health")
    if status != 200 or not isinstance(payload, dict) or not payload.get("ok"):
        raise RuntimeError(f"worker health check failed at {base}/health: {status} {payload!r}")

    version = payload.get("version")
    features = payload.get("features")
    feature_set = set(features) if isinstance(features, list) else set()
    missing = sorted(REQUIRED_WORKER_FEATURES - feature_set)
    _log(f"worker health version={version!r} features={sorted(feature_set)}")
    if missing:
        raise RuntimeError(
            f"worker at {base} is outdated (version={version!r}); "
            f"missing features {missing}. "
            f"Deploy apps/worker (`npx wrangler deploy`) and confirm "
            f"GET {base.rstrip('/')}/health shows version + features."
        )
    return payload


def partition_chunks(
    chunks: Sequence[ChunkPlan],
    *,
    max_bytes: int = MAX_UPLOAD_BYTES,
) -> list[list[ChunkPlan]]:
    """
    Split chunks into multipart batches that stay under max_bytes.

    Default max is 1 MiB so typical 60s Opus files upload one-per-request.
    """
    if max_bytes <= 0:
        raise ValueError("max_bytes must be positive")

    batches: list[list[ChunkPlan]] = []
    current: list[ChunkPlan] = []
    current_size = 0

    for chunk in chunks:
        size = Path(chunk.path).stat().st_size
        # Rough multipart framing overhead per part.
        framed = size + 256
        if framed > max_bytes:
            # Still allow a single oversized chunk through alone (better error at HTTP).
            if current:
                batches.append(current)
                current = []
                current_size = 0
            batches.append([chunk])
            continue
        if current and current_size + framed > max_bytes:
            batches.append(current)
            current = []
            current_size = 0
        current.append(chunk)
        current_size += framed

    if current:
        batches.append(current)
    return batches


def build_chunks_multipart(
    chunks: Sequence[ChunkPlan],
    *,
    expected_chunk_count: int,
    boundary: str,
) -> bytes:
    body = bytearray()

    def add_field(name: str, value: str) -> None:
        body.extend(f"--{boundary}\r\n".encode())
        body.extend(f'Content-Disposition: form-data; name="{name}"\r\n\r\n'.encode())
        body.extend(value.encode("utf-8"))
        body.extend(b"\r\n")

    def add_file(name: str, filename: str, data: bytes, content_type: str) -> None:
        body.extend(f"--{boundary}\r\n".encode())
        body.extend(
            f'Content-Disposition: form-data; name="{name}"; filename="{filename}"\r\n'.encode()
        )
        body.extend(f"Content-Type: {content_type}\r\n\r\n".encode())
        body.extend(data)
        body.extend(b"\r\n")

    add_field("expectedChunkCount", str(expected_chunk_count))
    add_field(
        "manifest",
        json.dumps(
            [
                {
                    "index": c.index,
                    "offsetSeconds": c.offsetSeconds,
                    "durationSeconds": c.durationSeconds,
                }
                for c in chunks
            ]
        ),
    )
    for chunk in chunks:
        data = Path(chunk.path).read_bytes()
        suffix = Path(chunk.path).suffix or ".ogg"
        content_type = getattr(chunk, "contentType", None) or CHUNK_CONTENT_TYPE
        add_file("chunk", f"chunk_{chunk.index:03d}{suffix}", data, content_type)
    body.extend(f"--{boundary}--\r\n".encode())
    return bytes(body)


def attach_chunk_batches(
    base: str,
    job_id: str,
    batches: Sequence[Sequence[ChunkPlan]],
    *,
    expected_chunk_count: int,
    on_progress: ProgressFn | None = None,
) -> dict[str, Any]:
    """POST one or more chunk batches to an existing extracting job."""
    if not batches:
        raise ValueError("no chunk batches to upload")

    assert_worker_supports_batched_uploads(base)

    job: dict[str, Any] | None = None
    total_batches = len(batches)
    for batch_index, batch in enumerate(batches):
        if on_progress:
            on_progress("uploading")
        boundary = f"----mediaExtractorBoundaryAttach{batch_index}9c2"
        body = build_chunks_multipart(
            batch,
            expected_chunk_count=expected_chunk_count,
            boundary=boundary,
        )
        indexes = ",".join(str(c.index) for c in batch)
        _log(
            f"attach batch {batch_index + 1}/{total_batches} "
            f"job={job_id} chunks=[{indexes}] body={len(body)} bytes"
        )
        status, payload = http_json(
            f"{base.rstrip('/')}/v1/jobs/{job_id}/chunks",
            method="POST",
            data=body,
            headers={"content-type": f"multipart/form-data; boundary={boundary}"},
        )
        if status not in (200, 202) or not isinstance(payload, dict) or "job" not in payload:
            raise RuntimeError(
                f"unexpected attach response batch {batch_index + 1}/{total_batches}: "
                f"{status} {payload!r}"
            )
        job = payload["job"]

    if job is None:
        raise RuntimeError("attach produced no job")
    return job


def submit_chunks_to_worker(
    base: str,
    result,
    on_progress: ProgressFn | None = None,
) -> dict[str, Any]:
    """
    Upload Opus chunks to the worker, one small batch per request.

    First batch → POST /v1/jobs (sets expectedChunkCount).
    Remaining → POST /v1/jobs/:id/chunks until complete.
    """
    if on_progress:
        on_progress("uploading")

    chunks: list[ChunkPlan] = list(result.chunks)
    if not chunks:
        raise RuntimeError("no chunks to upload")

    assert_worker_supports_batched_uploads(base)

    expected = len(chunks)
    batches = partition_chunks(chunks)
    total_bytes = sum(Path(c.path).stat().st_size for c in chunks)
    _log(
        f"upload start chunks={expected} batches={len(batches)} "
        f"audio_bytes={total_bytes} max_batch={MAX_UPLOAD_BYTES}"
    )

    boundary = "----mediaExtractorBoundaryNative9c2"
    first_body = build_chunks_multipart(
        batches[0],
        expected_chunk_count=expected,
        boundary=boundary,
    )
    _log(
        f"create batch 1/{len(batches)} "
        f"chunks=[{','.join(str(c.index) for c in batches[0])}] body={len(first_body)} bytes"
    )

    status, payload = http_json(
        f"{base.rstrip('/')}/v1/jobs",
        method="POST",
        data=first_body,
        headers={"content-type": f"multipart/form-data; boundary={boundary}"},
    )
    if status not in (200, 202) or not isinstance(payload, dict) or "job" not in payload:
        raise RuntimeError(f"unexpected create response: {status} {payload!r}")

    job = payload["job"]
    if len(batches) == 1:
        return job

    job_id = job["id"]
    return attach_chunk_batches(
        base,
        job_id,
        batches[1:],
        expected_chunk_count=expected,
        on_progress=on_progress,
    )
