#!/usr/bin/env bash
# Chrome Native Messaging launcher for youtube-srt local extractor.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
REPO_ROOT="$(cd "$ROOT/../.." && pwd)"
# Prefer repo-local venv; fall back to system python3.
if [[ -x "$ROOT/.venv/bin/python" ]]; then
  PY="$ROOT/.venv/bin/python"
else
  PY="$(command -v python3)"
fi
export PYTHONPATH="$ROOT${PYTHONPATH:+:$PYTHONPATH}"
# Homebrew tools (yt-dlp, ffmpeg, node) + optional repo .tools
export PATH="/opt/homebrew/bin:$REPO_ROOT/.tools/node-v22.17.0-darwin-arm64/bin:$REPO_ROOT/.tools:$PATH"
exec "$PY" -m media_extractor.native_host
