# syntax=docker/dockerfile:1
FROM node:22-slim AS node-runtime

FROM python:3.12-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg ca-certificates curl \
  && rm -rf /var/lib/apt/lists/* \
  && curl -fsSL -o /usr/local/bin/yt-dlp https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp \
  && chmod a+rx /usr/local/bin/yt-dlp

COPY --from=node-runtime /usr/local/bin/node /usr/local/bin/node

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY media_extractor ./media_extractor

ENV EXTRACTOR_HOST=0.0.0.0
ENV EXTRACTOR_PORT=8790
EXPOSE 8790

CMD ["python", "-m", "media_extractor.server"]
