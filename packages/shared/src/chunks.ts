import type { TranscriptSegment } from "./srt.ts";
import { shiftSegments } from "./srt.ts";
import type { WhisperTranscriptionResult } from "./whisper.ts";
import { whisperResultToSegments } from "./whisper.ts";

export type AudioChunkPlan = {
  index: number;
  /** Absolute start time of this chunk in the source audio (seconds). */
  offsetSeconds: number;
  /** Length of this chunk (seconds). The last chunk may be shorter. */
  durationSeconds: number;
};

/**
 * Plan time-based chunks. Never splits by bytes — callers must cut valid audio
 * files at these offsets (e.g. ffmpeg `-ss` / `-t`).
 */
export function planAudioChunks(
  totalDurationSeconds: number,
  chunkSeconds: number,
): AudioChunkPlan[] {
  if (!Number.isFinite(totalDurationSeconds) || totalDurationSeconds <= 0) {
    throw new Error("totalDurationSeconds must be positive");
  }
  if (!Number.isFinite(chunkSeconds) || chunkSeconds <= 0) {
    throw new Error("chunkSeconds must be positive");
  }

  const plans: AudioChunkPlan[] = [];
  let offset = 0;
  let index = 0;

  while (offset < totalDurationSeconds - 1e-6) {
    const durationSeconds = Math.min(chunkSeconds, totalDurationSeconds - offset);
    plans.push({ index, offsetSeconds: offset, durationSeconds });
    offset += durationSeconds;
    index += 1;
  }

  return plans;
}

export type ChunkTranscription = {
  offsetSeconds: number;
  segments: TranscriptSegment[];
};

/** Shift each chunk's segments by its source offset and concatenate in order. */
export function mergeChunkTranscriptions(
  chunks: ChunkTranscription[],
): TranscriptSegment[] {
  const ordered = [...chunks].sort((a, b) => a.offsetSeconds - b.offsetSeconds);
  const merged: TranscriptSegment[] = [];

  for (const chunk of ordered) {
    const shifted = shiftSegments(chunk.segments, chunk.offsetSeconds);
    for (const segment of shifted) {
      if (!segment.text.trim()) continue;
      merged.push(segment);
    }
  }

  return merged;
}

export function mergeWhisperChunkResults(
  chunks: Array<{ offsetSeconds: number; result: WhisperTranscriptionResult }>,
): TranscriptSegment[] {
  return mergeChunkTranscriptions(
    chunks.map((chunk) => ({
      offsetSeconds: chunk.offsetSeconds,
      segments: whisperResultToSegments(chunk.result),
    })),
  );
}
