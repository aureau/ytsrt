from __future__ import annotations

import json
import shutil
import subprocess
import tempfile
from dataclasses import asdict, dataclass
from pathlib import Path


# Speech-optimized Opus bitrate — ~0.24 MB/min vs ~1.92 MB/min for 16 kHz WAV.
OPUS_BITRATE = "32k"
CHUNK_CONTENT_TYPE = "audio/ogg"


@dataclass
class ChunkPlan:
    index: int
    offsetSeconds: float
    durationSeconds: float
    path: str
    contentType: str = CHUNK_CONTENT_TYPE


@dataclass
class ExtractResult:
    videoId: str
    sourceDurationSeconds: float
    cappedDurationSeconds: float
    chunkSeconds: float
    maxSeconds: float | None
    chunks: list[ChunkPlan]

    def manifest(self) -> list[dict]:
        return [
            {
                "index": c.index,
                "offsetSeconds": c.offsetSeconds,
                "durationSeconds": c.durationSeconds,
            }
            for c in self.chunks
        ]

    def to_dict(self) -> dict:
        return {
            "videoId": self.videoId,
            "sourceDurationSeconds": self.sourceDurationSeconds,
            "cappedDurationSeconds": self.cappedDurationSeconds,
            "chunkSeconds": self.chunkSeconds,
            "maxSeconds": self.maxSeconds,
            "chunks": [asdict(c) for c in self.chunks],
        }


def which_or_die(name: str) -> str:
    path = shutil.which(name)
    if not path:
        raise RuntimeError(f"missing required binary: {name}")
    return path


def plan_chunks(total: float, chunk_seconds: float) -> list[tuple[int, float, float]]:
    plans: list[tuple[int, float, float]] = []
    offset = 0.0
    index = 0
    while offset < total - 1e-6:
        duration = min(chunk_seconds, total - offset)
        plans.append((index, offset, duration))
        offset += duration
        index += 1
    return plans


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


def _youtube_download_error(log_path: Path) -> str:
    # Keep raw downloader output out of hosted job responses and logs.
    with log_path.open("rb") as log:
        size = log.seek(0, 2)
        log.seek(max(0, size - 16_384))
        output = log.read().decode("utf-8", errors="replace").lower()

    if "sign in to confirm" in output or "login required" in output:
        return "YouTube required sign-in for the audio request."
    if "http error 403" in output:
        return "YouTube returned HTTP 403 while the extractor requested audio."
    if "http error 429" in output:
        return "YouTube rate-limited the audio request (HTTP 429)."
    if "video unavailable" in output:
        return "YouTube reported that the video is unavailable."
    if "requested format is not available" in output:
        return "YouTube did not offer a supported audio format for this request."
    return "YouTube audio download failed. The extractor did not recognize the downloader error."


def extract_youtube_audio(
    url: str,
    *,
    work_dir: Path,
    chunk_seconds: float = 60.0,
    max_seconds: float | None = None,
) -> ExtractResult:
    """
    Download youtube audio, optionally hard-cap duration, split into Opus/Ogg chunks.
    Caller owns cleanup of work_dir.
    """
    if chunk_seconds <= 0:
        raise ValueError("chunk_seconds must be positive")
    if max_seconds is not None and max_seconds <= 0:
        raise ValueError("max_seconds must be positive when set")

    work_dir.mkdir(parents=True, exist_ok=True)
    which_or_die("yt-dlp")
    which_or_die("ffmpeg")
    which_or_die("ffprobe")
    node_path = which_or_die("node")

    download_dir = work_dir / "download"
    chunks_dir = work_dir / "chunks"
    download_dir.mkdir(parents=True, exist_ok=True)
    chunks_dir.mkdir(parents=True, exist_ok=True)

    output_template = str(download_dir / "%(id)s.%(ext)s")
    download_cmd = [
        which_or_die("yt-dlp"),
        "--no-playlist",
        "--js-runtimes",
        f"node:{node_path}",
        "--remote-components",
        "ejs:github",
        "--retries",
        "5",
        "--fragment-retries",
        "5",
        "--retry-sleep",
        "2",
        "--format",
        "bestaudio/best",
        "--force-keyframes-at-cuts",
        "--write-info-json",
        "--output",
        output_template,
    ]
    if max_seconds is not None:
        download_cmd.extend(["--download-sections", f"*0-{max_seconds}"])
    download_cmd.append(url)

    try:
        # Never write to the parent stdout — Chrome Native Messaging owns it.
        log_path = work_dir / "yt-dlp.log"
        with open(log_path, "wb") as log:
            subprocess.run(
                download_cmd,
                check=True,
                cwd=str(work_dir),
                stdout=log,
                stderr=subprocess.STDOUT,
            )
    except subprocess.CalledProcessError as exc:
        raise RuntimeError(_youtube_download_error(log_path)) from exc

    info_files = sorted(download_dir.glob("*.info.json"), key=lambda p: p.stat().st_mtime, reverse=True)
    if not info_files:
        raise RuntimeError("yt-dlp finished without info json")
    info = json.loads(info_files[0].read_text(encoding="utf-8"))
    if info.get("_type") == "playlist" or "entries" in info:
        raise RuntimeError("playlists are not supported")

    video_id = str(info["id"])
    source_duration = float(info.get("duration") or 0)
    candidates = sorted(download_dir.glob(f"{video_id}.*"), key=lambda p: p.stat().st_mtime, reverse=True)
    media = [
        p
        for p in candidates
        if not p.name.endswith(".info.json") and p.suffix.lower() not in {".json", ".part", ".ytdl"}
    ]
    if not media:
        raise RuntimeError(f"downloaded media missing for id={video_id}")
    downloaded = media[0]

    # normalize to mono 16k wav, enforce hard cap even if ranges were ignored
    normalized = work_dir / f"{video_id}_normalized.wav"
    ffmpeg_cmd = [
        which_or_die("ffmpeg"),
        "-y",
        "-i",
        str(downloaded),
        "-ac",
        "1",
        "-ar",
        "16000",
        "-c:a",
        "pcm_s16le",
    ]
    if max_seconds is not None:
        ffmpeg_cmd.extend(["-t", str(max_seconds)])
    ffmpeg_cmd.append(str(normalized))
    subprocess.run(ffmpeg_cmd, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    capped_duration = probe_duration(normalized)
    if max_seconds is not None and capped_duration > max_seconds + 0.5:
        raise RuntimeError(f"cap failed: got {capped_duration:.2f}s limit={max_seconds}")

    plans = plan_chunks(capped_duration, chunk_seconds)
    chunks: list[ChunkPlan] = []
    for index, offset, duration in plans:
        out = chunks_dir / f"chunk_{index:03d}.ogg"
        subprocess.run(
            [
                which_or_die("ffmpeg"),
                "-y",
                "-ss",
                str(offset),
                "-t",
                str(duration),
                "-i",
                str(normalized),
                "-ac",
                "1",
                "-ar",
                "16000",
                "-c:a",
                "libopus",
                "-b:a",
                OPUS_BITRATE,
                "-application",
                "voip",
                str(out),
            ],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        chunks.append(
            ChunkPlan(
                index=index,
                offsetSeconds=offset,
                durationSeconds=duration,
                path=str(out),
                contentType=CHUNK_CONTENT_TYPE,
            )
        )

    return ExtractResult(
        videoId=video_id,
        sourceDurationSeconds=source_duration or capped_duration,
        cappedDurationSeconds=capped_duration,
        chunkSeconds=chunk_seconds,
        maxSeconds=max_seconds,
        chunks=chunks,
    )


def extract_in_temp(
    url: str,
    *,
    chunk_seconds: float = 60.0,
    max_seconds: float | None = None,
) -> tuple[ExtractResult, tempfile.TemporaryDirectory[str]]:
    tmp = tempfile.TemporaryDirectory(prefix="media-extractor-")
    result = extract_youtube_audio(
        url,
        work_dir=Path(tmp.name),
        chunk_seconds=chunk_seconds,
        max_seconds=max_seconds,
    )
    return result, tmp
