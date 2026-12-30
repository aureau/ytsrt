#!/Users/mir/Documents/dirs/youtube-srt-extension/services/media-extractor/.venv/bin/python
from __future__ import annotations

import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
REPO_ROOT = ROOT.parents[1]

os.environ["PATH"] = (
    "/opt/homebrew/bin:/usr/local/bin:"
    f"{REPO_ROOT / '.tools' / 'node-v22.17.0-darwin-arm64' / 'bin'}:"
    f"{REPO_ROOT / '.tools'}:"
    f"{os.environ.get('PATH', '/usr/bin:/bin')}"
)
# Make the package importable even if Chrome gives us a blank env.
sys.path.insert(0, str(ROOT))

from media_extractor.native_host import main

raise SystemExit(main())
