# media extractor

downloads youtube audio with `yt-dlp`, normalizes with `ffmpeg`, and splits into
time-based wav chunks (offsets preserved for srt merge).

this is the piece workers cannot run natively. docker image is included for later
cloudflare containers / fly / railway deployment; local CLI works today.

## chrome native messaging (recommended for personal use)

registers a host Chrome can launch on demand — no always-on server:

```bash
npm run install:py -w @youtube-srt/media-extractor
npm run install:native -w @youtube-srt/media-extractor
```

the extension then starts/stops this helper automatically when you click Transcribe.

```bash
# install python deps once
npm run install:py -w @youtube-srt/media-extractor

# short capped test → extract + worker job + download srt
npm run extract:job -- 'https://www.youtube.com/watch?v=nr1v2T1JMXY' --max-seconds 180

# full video (no cap) — use for long-form timing tests
npm run extract:job -- 'https://www.youtube.com/watch?v=KjVVH0EPTSM'
```

## http service

```bash
npm run dev -w @youtube-srt/media-extractor
# GET  http://127.0.0.1:8790/health
# POST http://127.0.0.1:8790/extract  {"url":"...","chunkSeconds":60,"maxSeconds":180}
# POST http://127.0.0.1:8790/extract-for-job
#      {"url":"...","jobId":"...","workerBaseUrl":"http://127.0.0.1:8787","maxSeconds":180}
```

`extract-for-job` runs in the background, then uploads wav chunks to
`POST /v1/jobs/:id/chunks` on the worker.

## docker (when docker is available)

```bash
docker build -t youtube-srt-media-extractor services/media-extractor
docker run --rm -p 8790:8790 youtube-srt-media-extractor
```

## Render Free

Deploy the root `render.yaml` as a Render Blueprint or create a Free Docker
web service with `services/media-extractor` as its root and `/health` as its
health check. Set `EXTRACTOR_TOKEN` to a strong random value and
`WORKER_BASE_URL` to the public HTTPS origin of your transcription Worker.
The Render service requires the bearer token and accepts callbacks only to
that Worker. The local file and extraction routes are disabled on Render.

Store the same `EXTRACTOR_TOKEN` on the Worker. Set `EXTRACTOR_URL` to the
Render service's HTTPS URL, and set a separate `YTSRT_JOB_TOKEN` for Subline.
These are Worker secrets installed with Wrangler or the Cloudflare dashboard.
Deploy the Worker with its usual `wrangler.jsonc` config. Subline 0.2.8 or
newer prompts for the device token when starting its first job. The Render
service token stays between the Worker and Render.

Render's Free service sleeps when idle. The Worker uses its queue for
authenticated extraction so it can wait for the service to wake and retry a
failed connection. Test using an authorized Spanish speech video before
connecting the service to Subline.
