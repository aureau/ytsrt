from __future__ import annotations

import hmac
import json
import logging
import os
import urllib.request
from pathlib import Path
from threading import Lock
from uuid import UUID

from fastapi import BackgroundTasks, FastAPI, Header, HTTPException
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel, Field

from .extract import extract_in_temp
from .submit import attach_chunk_batches, partition_chunks
from .youtube import normalize_youtube_url

logger = logging.getLogger("media_extractor")
app = FastAPI(title="youtube-srt media extractor", version="0.1.0")
running_jobs: set[str] = set()
jobs_lock = Lock()


class ExtractRequest(BaseModel):
    url: str
    chunkSeconds: float = Field(default=60, gt=0)
    maxSeconds: float | None = Field(default=None, gt=0)


class ExtractForJobRequest(BaseModel):
    url: str
    jobId: str
    workerBaseUrl: str
    chunkSeconds: float = Field(default=60, gt=0)
    maxSeconds: float | None = Field(default=None, gt=0)


def _on_render() -> bool:
    return os.environ.get("RENDER") == "true"


@app.get("/health")
def health() -> dict:
    if _on_render() and not all(
        os.environ.get(key) for key in ("EXTRACTOR_TOKEN", "WORKER_BASE_URL")
    ):
        raise HTTPException(status_code=503, detail="Hosted extractor configuration is incomplete")
    return {"ok": True, "service": "media-extractor"}


@app.post("/extract")
def extract(body: ExtractRequest):
    """
    Download + normalize + chunk a youtube url.
    Returns JSON metadata; chunk files are available under /extract/files/... only for
    the lifetime of this process's temp dirs tracked below.
    For job submission, prefer the CLI `extract-and-submit` path or multipart endpoint.
    """
    if _on_render():
        raise HTTPException(status_code=404)
    try:
        url = normalize_youtube_url(body.url)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    try:
        result, tmp = extract_in_temp(
            url,
            chunk_seconds=body.chunkSeconds,
            max_seconds=body.maxSeconds,
        )
    except Exception as exc:  # noqa: BLE001 - surface extractor failures
        raise HTTPException(status_code=500, detail=str(exc)) from exc

    # keep temp dir alive by stashing on app state
    if not hasattr(app.state, "temps"):
        app.state.temps = []
    app.state.temps.append(tmp)

    payload = result.to_dict()
    payload["workDir"] = tmp.name
    return JSONResponse(payload)


@app.get("/extract/file")
def extract_file(path: str):
    """Read a chunk file produced by a prior /extract call (local/dev only)."""
    if _on_render():
        raise HTTPException(status_code=404)
    # only allow files under system temp media-extractor prefixes
    candidate = Path(path).resolve()
    if "media-extractor-" not in str(candidate):
        raise HTTPException(status_code=400, detail="path not allowed")
    if not candidate.is_file():
        raise HTTPException(status_code=404, detail="file not found")
    return FileResponse(candidate, media_type="audio/ogg", filename=candidate.name)


def _fail_job(worker_base: str, job_id: str, message: str) -> None:
    url = f"{worker_base.rstrip('/')}/v1/jobs/{job_id}/fail"
    payload = json.dumps({"error": message}).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=payload,
        method="POST",
        headers={"content-type": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=30):
            return
    except Exception:  # noqa: BLE001
        logger.exception("failed to report job failure jobId=%s", job_id)


def _upload_chunks_to_worker(worker_base: str, job_id: str, result) -> None:
    chunks = list(result.chunks)
    if not chunks:
        raise RuntimeError("no chunks to upload")
    batches = partition_chunks(chunks)
    attach_chunk_batches(
        worker_base,
        job_id,
        batches,
        expected_chunk_count=len(chunks),
    )

def _run_extract_for_job(body: ExtractForJobRequest) -> str | None:
    tmp = None
    try:
        url = normalize_youtube_url(body.url)
        result, tmp = extract_in_temp(
            url,
            chunk_seconds=body.chunkSeconds,
            max_seconds=body.maxSeconds,
        )
        _upload_chunks_to_worker(body.workerBaseUrl, body.jobId, result)
        logger.info(
            "extract-for-job done jobId=%s chunks=%s",
            body.jobId,
            len(result.chunks),
        )
        return None
    except Exception as exc:  # noqa: BLE001
        logger.exception("extract-for-job error jobId=%s", body.jobId)
        message = str(exc) or "Audio extraction failed."
        if not _on_render():
            _fail_job(body.workerBaseUrl, body.jobId, message)
        return message
    finally:
        if tmp is not None:
            tmp.cleanup()


@app.post("/extract-for-job")
def extract_for_job(
    body: ExtractForJobRequest,
    background_tasks: BackgroundTasks,
    wait: bool = False,
    authorization: str = Header(default=""),
):
    """Extract audio and upload its chunks to a pre-created Worker job."""
    hosted = _on_render()
    if hosted:
        secret = os.environ.get("EXTRACTOR_TOKEN")
        worker = os.environ.get("WORKER_BASE_URL", "").rstrip("/")
        if not secret or not worker.startswith("https://"):
            raise HTTPException(status_code=503, detail="Hosted extractor configuration is incomplete")
        if not hmac.compare_digest(authorization.encode(), f"Bearer {secret}".encode()):
            raise HTTPException(status_code=401, detail="Extractor authorization is required")
        if body.workerBaseUrl.rstrip("/") != worker:
            raise HTTPException(status_code=400, detail="Worker callback URL does not match")
        try:
            if str(UUID(body.jobId)) != body.jobId:
                raise ValueError("non-canonical job ID")
        except ValueError as exc:
            raise HTTPException(status_code=400, detail="Invalid Worker job ID") from exc

    try:
        normalize_youtube_url(body.url)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    if not body.jobId.strip():
        raise HTTPException(status_code=400, detail="jobId is required")
    if not body.workerBaseUrl.strip():
        raise HTTPException(status_code=400, detail="workerBaseUrl is required")

    if wait or hosted:
        # The queue request remains open while the private Cloudflare container works.
        with jobs_lock:
            if body.jobId in running_jobs or (hosted and running_jobs):
                return JSONResponse({"inProgress": True}, status_code=409)
            running_jobs.add(body.jobId)
        try:
            error = _run_extract_for_job(body)
            if error is not None:
                return JSONResponse({"completed": False, "error": error}, status_code=502)
            return JSONResponse({"completed": True})
        finally:
            with jobs_lock:
                running_jobs.remove(body.jobId)

    background_tasks.add_task(_run_extract_for_job, body)
    return JSONResponse({"accepted": True, "jobId": body.jobId}, status_code=202)


def main() -> None:
    import uvicorn

    host = os.environ.get("EXTRACTOR_HOST", "127.0.0.1")
    port = int(os.environ.get("PORT", "10000") if _on_render() else os.environ.get("EXTRACTOR_PORT", "8790"))
    uvicorn.run("media_extractor.server:app", host=host, port=port, reload=False)


if __name__ == "__main__":
    main()
