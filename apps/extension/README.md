# extension

Chrome MV3 client. Load the built `dist/` folder as an unpacked extension.

Pinned extension id (from `manifest.json` key): `iegahniihgpilmjipjagfoiocmmegolj`

## one-time setup

```bash
# python deps for the local extractor companion
npm run install:py -w @youtube-srt/media-extractor

# register Chrome Native Messaging host (auto-launches extractor)
npm run install:native -w @youtube-srt/media-extractor

# build extension UI
npm run build:extension
```

Chrome → Extensions → Developer mode → Load unpacked → `apps/extension/dist`

Requires `yt-dlp` and `ffmpeg` on your PATH (Homebrew is fine).

## everyday use

1. Open a YouTube watch tab
2. Click the extension → **Transcribe**
3. Status flow:
   - Starting local container…
   - Extracting audio locally…
   - Uploading chunks to Cloudflare…
   - Exiting background processes…
   - Transcribing… → Download SRT

No need to run `dev:worker` or the extractor server. The extension launches the local helper via Native Messaging, uploads to the deployed worker (`https://youtube-srt-worker.peers.workers.dev`), then the helper exits.

Optional: Settings → “Cap download at 3 minutes” for cheap tests.

## optional local worker

If you want to hit a local worker instead, set API base URL to `http://127.0.0.1:8787` and run `npm run dev:worker`.
