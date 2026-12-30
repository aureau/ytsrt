# youtube srt extension

chrome extension + cloudflare backend that turns a youtube video into an `.srt` file.

this repository is the new implementation. `../yt-whisper` is the local reference project.

## layout

```text
apps/
  extension/          # chrome mv3 client (`npm run build:extension`)
  worker/             # cloudflare worker api + workers ai
services/
  media-extractor/    # yt-dlp + ffmpeg (CLI + HTTP)
packages/
  shared/             # srt + usage helpers shared by worker/extension
fixtures/             # short sample audio for the terminal spike
scripts/              # local spike runner
```

## first spike (terminal)

prove workers ai whisper returns usable timestamps, then convert them to valid srt — before any extension work.

### prerequisites

- node 20+
- a cloudflare account logged in via wrangler (`npx wrangler login`)
- workers ai enabled on the account

if node is not on your path, this repo may include a local toolchain under `.tools/` (gitignored).

### run

```bash
npm install
npm run spike
```

optional:

```bash
npm run spike -- fixtures/sample-short.wav
npm run spike -- fixtures/sample-short.wav --json
```

this starts the worker with `wrangler dev` (Workers AI remote; D1/R2/Queues local),
posts the sample wav to `POST /spike/transcribe`, and writes `fixtures/sample-short.srt`.

### youtube test harness

download the first three minutes of a youtube video's audio and send it through
the same workers ai → srt flow:

```bash
npm run temp:youtube -- 'https://www.youtube.com/watch?v=VIDEO_ID'
```

the download is capped twice: yt-dlp requests only `0–180` seconds, then ffmpeg
enforces the 180-second maximum while producing 16 kHz mono wav audio. temporary
audio, metadata, and srt output are written under the gitignored `temp/out/`.

### chunking + job api (steps 3–4)

split a longer local wav into time-based chunks, retain offsets, and either merge
locally or run through the durable job pipeline (D1 status, Queue consumer, R2):

```bash
# step 3: ffmpeg split → whisper per chunk → offset merge
npm run temp:chunk -- temp/out/nr1v2T1JMXY_cap180s.wav --local-merge

# step 4: upload chunks → queue → poll → download srt
npm run temp:chunk -- temp/out/nr1v2T1JMXY_cap180s.wav
```

optional remote resource bootstrap (for deploy):

```bash
npm run setup:cf
```

### media extractor

```bash
# short capped end-to-end (extract → job api → srt)
npm run extract:job -- 'https://www.youtube.com/watch?v=nr1v2T1JMXY' --max-seconds 180

# full-length timing test (do not run casually — uses more whisper minutes)
npm run extract:job -- 'https://www.youtube.com/watch?v=KjVVH0EPTSM'
```

see `services/media-extractor/README.md`.

### worker routes

- `GET /health`
- `GET /v1/usage` → daily Whisper allotment estimate (`?videoSeconds=` optional)
- `POST /spike/transcribe` → srt body
- `POST /spike/transcribe?format=json` → `{ srt, transcription }`
- `POST /v1/jobs` → multipart chunks **or** JSON `{ url }` (needs extractor)
- `POST /v1/jobs/:id/chunks` → extractor attaches audio chunks
- `POST /v1/jobs/:id/fail` → mark extraction failed
- `GET /v1/jobs/:id` → status
- `GET /v1/jobs/:id/download` → srt when completed

### chrome extension

```bash
npm run install:py -w @youtube-srt/media-extractor
npm run install:native -w @youtube-srt/media-extractor
npm run build:extension
# Chrome → Load unpacked → apps/extension/dist
```

Clicking **Transcribe** auto-starts a local native-messaging helper (yt-dlp/ffmpeg),
uploads chunks to the deployed Cloudflare worker, then exits the helper.
No always-on local `dev:worker` / extractor server required.

see `apps/extension/README.md`.

## license notes

srt timestamp formatting is adapted from yt-whisper (mit). preserve upstream copyright when copying more of that project.
