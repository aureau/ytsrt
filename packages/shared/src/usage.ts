/** Cloudflare Workers AI free daily neuron allotment (resets 00:00 UTC). */
export const FREE_DAILY_NEURONS = 10_000;

/** @cf/openai/whisper-large-v3-turbo — neurons per audio minute (CF pricing docs). */
export const WHISPER_TURBO_NEURONS_PER_MINUTE = 46.63;

export type UsageSnapshot = {
  dateUTC: string;
  resetsAt: string;
  dailyFreeNeurons: number;
  neuronsUsed: number;
  neuronsLeft: number;
  audioSecondsUsed: number;
  audioMinutesUsed: number;
  audioMinutesLeft: number;
  requestCount: number;
  model: string;
  neuronsPerAudioMinute: number;
  source: "local_counter";
  /** Present when caller passes a video duration for “how many like this”. */
  estimate?: {
    videoSeconds: number;
    videosLeftLikeThis: number;
  };
};

export function utcDateKey(date: Date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

/** Instant of the next UTC midnight after `date` (when free neurons reset). */
export function nextUtcMidnight(date: Date = new Date()): Date {
  const next = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1));
  return next;
}

export function estimateNeuronsFromAudioSeconds(
  audioSeconds: number,
  neuronsPerMinute: number = WHISPER_TURBO_NEURONS_PER_MINUTE,
): number {
  if (!Number.isFinite(audioSeconds) || audioSeconds <= 0) return 0;
  return (audioSeconds / 60) * neuronsPerMinute;
}

export function estimateAudioMinutesLeft(
  neuronsLeft: number,
  neuronsPerMinute: number = WHISPER_TURBO_NEURONS_PER_MINUTE,
): number {
  if (!Number.isFinite(neuronsLeft) || neuronsLeft <= 0 || neuronsPerMinute <= 0) {
    return 0;
  }
  return neuronsLeft / neuronsPerMinute;
}

/**
 * How many more videos of `videoSeconds` length fit in remaining free neurons.
 * Floors to a whole number; fractional leftover minutes are ignored.
 */
export function estimateVideosLeft(
  neuronsLeft: number,
  videoSeconds: number,
  neuronsPerMinute: number = WHISPER_TURBO_NEURONS_PER_MINUTE,
): number {
  if (!Number.isFinite(videoSeconds) || videoSeconds <= 0) return 0;
  const cost = estimateNeuronsFromAudioSeconds(videoSeconds, neuronsPerMinute);
  if (cost <= 0) return 0;
  return Math.floor(Math.max(0, neuronsLeft) / cost);
}

export function buildUsageSnapshot(input: {
  dateUTC: string;
  neuronsUsed: number;
  audioSecondsUsed: number;
  requestCount: number;
  model: string;
  videoSeconds?: number;
  now?: Date;
}): UsageSnapshot {
  const now = input.now ?? new Date();
  const neuronsUsed = Math.max(0, input.neuronsUsed);
  const neuronsLeft = Math.max(0, FREE_DAILY_NEURONS - neuronsUsed);
  const audioSecondsUsed = Math.max(0, input.audioSecondsUsed);
  const audioMinutesLeft = estimateAudioMinutesLeft(neuronsLeft);

  const snapshot: UsageSnapshot = {
    dateUTC: input.dateUTC,
    resetsAt: nextUtcMidnight(now).toISOString(),
    dailyFreeNeurons: FREE_DAILY_NEURONS,
    neuronsUsed,
    neuronsLeft,
    audioSecondsUsed,
    audioMinutesUsed: audioSecondsUsed / 60,
    audioMinutesLeft,
    requestCount: Math.max(0, input.requestCount),
    model: input.model,
    neuronsPerAudioMinute: WHISPER_TURBO_NEURONS_PER_MINUTE,
    source: "local_counter",
  };

  if (input.videoSeconds != null && Number.isFinite(input.videoSeconds) && input.videoSeconds > 0) {
    snapshot.estimate = {
      videoSeconds: input.videoSeconds,
      videosLeftLikeThis: estimateVideosLeft(neuronsLeft, input.videoSeconds),
    };
  }

  return snapshot;
}
