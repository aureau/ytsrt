import { parseVtt, type TranscriptSegment } from "./srt.ts";

export type WhisperSegment = {
  start: number;
  end: number;
  text: string;
};

export type WhisperTranscriptionResult = {
  text?: string;
  word_count?: number;
  segments?: WhisperSegment[];
  vtt?: string;
  transcription_info?: {
    language?: string;
    language_probability?: number;
    duration?: number;
    duration_after_vad?: number;
  };
};

/** Extract cue-sized segments from a Workers AI whisper response. */
export function whisperResultToSegments(
  result: WhisperTranscriptionResult,
): TranscriptSegment[] {
  if (result.segments && result.segments.length > 0) {
    return result.segments.map((segment) => ({
      start: segment.start,
      end: segment.end,
      text: segment.text,
    }));
  }

  if (result.vtt) {
    return parseVtt(result.vtt);
  }

  if (result.text?.trim()) {
    return [
      {
        start: 0,
        end: result.transcription_info?.duration ?? 1,
        text: result.text,
      },
    ];
  }

  return [];
}
