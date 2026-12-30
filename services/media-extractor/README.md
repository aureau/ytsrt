# media extractor

downloads youtube audio with `yt-dlp`, normalizes with `ffmpeg`, and splits into
time-based wav chunks (offsets preserved for srt merge).

this is the piece workers cannot run natively. the same image can run as a private
cloudflare container. the desktop CLI and native helper also use this package.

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

## Cloudflare Containers

Cloudflare Containers runs the extractor when a job arrives. On Workers Paid,
use the existing Worker, D1 database, R2 bucket, and queue. The private
container has no public HTTP route. The Worker sends URL jobs to it through a
Durable Object and the extractor uploads chunks back to the Worker.

From the repository root, with Wrangler signed in and Docker running:

```bash
npx wrangler secret put YTSRT_JOB_TOKEN --config apps/worker/wrangler.jsonc
npm run deploy:containers -w @youtube-srt/worker
```

Choose a strong random `YTSRT_JOB_TOKEN` and save it in your password manager.
Subline prompts for it the first time it starts a URL job. `/health` reports
`extractorConfigured` and `requiresJobToken`. The desktop helper's multipart
upload flow uses its existing endpoints.

The deploy script generates an opt-in Wrangler configuration from the existing
Worker configuration. For a Git-connected deployment, the same command can
run in [Cloudflare Workers Builds](https://developers.cloudflare.com/containers/guides/deploy/#deploy-with-workers-builds).
