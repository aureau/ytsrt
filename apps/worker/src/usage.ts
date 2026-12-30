import {
  buildUsageSnapshot,
  estimateNeuronsFromAudioSeconds,
  utcDateKey,
  type UsageSnapshot,
} from "@youtube-srt/shared";
import type { Env } from "./env";
import { WHISPER_MODEL } from "./env";
import { json, nowIso } from "./util";

type DailyUsageRow = {
  day_utc: string;
  audio_seconds: number;
  neurons: number;
  request_count: number;
  updated_at: string;
};

export async function recordTranscriptionUsage(
  db: D1Database,
  audioSeconds: number,
): Promise<void> {
  const seconds = Number.isFinite(audioSeconds) && audioSeconds > 0 ? audioSeconds : 0;
  const neurons = estimateNeuronsFromAudioSeconds(seconds);
  const day = utcDateKey();
  const ts = nowIso();

  await db
    .prepare(
      `INSERT INTO daily_usage (day_utc, audio_seconds, neurons, request_count, updated_at)
       VALUES (?, ?, ?, 1, ?)
       ON CONFLICT(day_utc) DO UPDATE SET
         audio_seconds = audio_seconds + excluded.audio_seconds,
         neurons = neurons + excluded.neurons,
         request_count = request_count + 1,
         updated_at = excluded.updated_at`,
    )
    .bind(day, seconds, neurons, ts)
    .run();
}

async function getTodayUsage(db: D1Database): Promise<DailyUsageRow | null> {
  return db
    .prepare(`SELECT * FROM daily_usage WHERE day_utc = ?`)
    .bind(utcDateKey())
    .first<DailyUsageRow>();
}

export async function getUsageSnapshot(
  db: D1Database,
  options: { videoSeconds?: number } = {},
): Promise<UsageSnapshot> {
  const row = await getTodayUsage(db);
  return buildUsageSnapshot({
    dateUTC: utcDateKey(),
    neuronsUsed: row?.neurons ?? 0,
    audioSecondsUsed: row?.audio_seconds ?? 0,
    requestCount: row?.request_count ?? 0,
    model: WHISPER_MODEL,
    videoSeconds: options.videoSeconds,
  });
}

export async function handleGetUsage(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const videoSecondsRaw = url.searchParams.get("videoSeconds");
  let videoSeconds: number | undefined;

  if (videoSecondsRaw != null && videoSecondsRaw !== "") {
    const parsed = Number(videoSecondsRaw);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      return json({ error: "videoSeconds must be a positive number" }, 400);
    }
    videoSeconds = parsed;
  }

  const usage = await getUsageSnapshot(env.DB, { videoSeconds });
  return json({ usage });
}

/** Prefer declared chunk duration; fall back to whisper metadata / last cue end. */
export function resolveAudioSeconds(input: {
  durationSeconds?: number | null;
  transcriptionDuration?: number | null;
  lastSegmentEnd?: number | null;
}): number {
  if (input.durationSeconds != null && input.durationSeconds > 0) {
    return input.durationSeconds;
  }
  if (input.transcriptionDuration != null && input.transcriptionDuration > 0) {
    return input.transcriptionDuration;
  }
  if (input.lastSegmentEnd != null && input.lastSegmentEnd > 0) {
    return input.lastSegmentEnd;
  }
  return 0;
}
