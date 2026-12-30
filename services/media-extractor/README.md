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
