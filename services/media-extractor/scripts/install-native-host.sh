#!/usr/bin/env bash
# Install / refresh Chrome Native Messaging host from this repo.
# Chrome does NOT read the repo in-place — it runs a copy under
# ~/Library/Application Support/YouTubeSRT. Always re-run after extractor changes.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
REPO_ROOT="$(cd "$ROOT/../.." && pwd)"
HOST_NAME="com.youtubesrt.extractor"
EXT_ID_FILE="$REPO_ROOT/apps/extension/.keys/extension-id.txt"
APP_DIR="$HOME/Library/Application Support/YouTubeSRT"
ENTRY_PY="$APP_DIR/native-host"
PKG_SRC="$ROOT/media_extractor"
PKG_DST="$APP_DIR/media_extractor"

if [[ $# -ge 1 && -n "${1:-}" ]]; then
  EXT_ID="$1"
elif [[ -f "$EXT_ID_FILE" ]]; then
  EXT_ID="$(tr -d '[:space:]' < "$EXT_ID_FILE")"
else
  echo "usage: $0 <chrome-extension-id>"
  echo "or regenerate apps/extension/.keys first"
  exit 1
fi

if [[ ! -d "$PKG_SRC" ]]; then
  echo "missing package at $PKG_SRC" >&2
  exit 1
fi

mkdir -p "$APP_DIR"
rm -rf "$PKG_DST"
# Prefer rsync when available so we never copy __pycache__ / .venv leftovers.
if command -v rsync >/dev/null 2>&1; then
  rsync -a --delete \
    --exclude '__pycache__' \
    --exclude '*.pyc' \
    --exclude '.venv' \
    "$PKG_SRC/" "$PKG_DST/"
else
  cp -R "$PKG_SRC" "$PKG_DST"
  find "$PKG_DST" -type d -name '__pycache__' -prune -exec rm -rf {} + 2>/dev/null || true
fi

VERSION="$(python3 - "$PKG_DST/version.py" <<'PY'
from pathlib import Path
import re
import sys
text = Path(sys.argv[1]).read_text(encoding="utf-8")
m = re.search(r'EXTRACTOR_VERSION\s*=\s*"([^"]+)"', text)
print(m.group(1) if m else "unknown")
PY
)"

cat > "$ENTRY_PY" <<EOF
#!/usr/bin/python3
import os
import sys

APP_DIR = r"$APP_DIR"
os.environ["PATH"] = (
    "/opt/homebrew/bin:/usr/local/bin:"
    + os.environ.get("PATH", "/usr/bin:/bin")
)
sys.path.insert(0, APP_DIR)

from media_extractor.native_host import main

raise SystemExit(main())
EOF
chmod +x "$ENTRY_PY"

HOST_DIR="$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts"
mkdir -p "$HOST_DIR"
HOST_JSON="$HOST_DIR/$HOST_NAME.json"

ALLOWED=$(python3 - <<PY
ids = {"$EXT_ID", "ipbdpfgfcpcoceggojjaahgehpgnndmh"}
print(",\n    ".join(f'"chrome-extension://{i}/"' for i in sorted(ids)))
PY
)

cat > "$HOST_JSON" <<EOF
{
  "name": "$HOST_NAME",
  "description": "YouTube SRT local media extractor",
  "path": "$ENTRY_PY",
  "type": "stdio",
  "allowed_origins": [
    $ALLOWED
  ]
}
EOF

for alt in \
  "$HOME/Library/Application Support/Chromium/NativeMessagingHosts" \
  "$HOME/Library/Application Support/Google/Chrome Canary/NativeMessagingHosts"
do
  if [[ -d "$(dirname "$alt")" ]]; then
    mkdir -p "$alt"
    cp "$HOST_JSON" "$alt/$HOST_NAME.json"
  fi
done

echo "installed native host:"
echo "  manifest: $HOST_JSON"
echo "  path:     $ENTRY_PY"
echo "  package:  $PKG_DST"
echo "  version:  $VERSION"
echo "  allowed extension id: $EXT_ID"
echo
echo "Chrome runs THIS copy, not the git repo. Re-run this script after extractor changes."
echo "Verify in the extension: Settings → Test local helper (should show version $VERSION)."
