import { segmentsToSrt, shiftSegments } from "./srt.ts";
import {
  whisperResultToSegments,
  type WhisperTranscriptionResult,
} from "./whisper.ts";

export {
  formatTimestamp,
  parseVtt,
  parseVttTimestamp,
  processSegment,
  segmentsToSrt,
  shiftSegments,
  type TranscriptSegment,
} from "./srt.ts";

export {
  whisperResultToSegments,
  type WhisperSegment,
  type WhisperTranscriptionResult,
} from "./whisper.ts";

export {
  mergeChunkTranscriptions,
  mergeWhisperChunkResults,
  planAudioChunks,
  type AudioChunkPlan,
  type ChunkTranscription,
} from "./chunks.ts";

export {
  FREE_DAILY_NEURONS,
  WHISPER_TURBO_NEURONS_PER_MINUTE,
  buildUsageSnapshot,
  estimateAudioMinutesLeft,
  estimateNeuronsFromAudioSeconds,
  estimateVideosLeft,
  nextUtcMidnight,
  utcDateKey,
  type UsageSnapshot,
} from "./usage.ts";

export {
  isYoutubeWatchUrl,
  normalizeYoutubeUrl,
} from "./youtube.ts";
/**
 * Prefer API segments for cue-sized SRT lines; fall back to VTT if needed.
 */
export function whisperResultToSrt(
  result: WhisperTranscriptionResult,
  options: { lineLength?: number; offsetSeconds?: number } = {},
): string {
  const { lineLength = 0, offsetSeconds = 0 } = options;
  let segments = whisperResultToSegments(result);

  if (offsetSeconds !== 0) {
    segments = shiftSegments(segments, offsetSeconds);
  }

  return segmentsToSrt(segments, { lineLength });
}
