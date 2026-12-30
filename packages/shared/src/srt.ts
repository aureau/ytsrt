/**
 * SRT helpers adapted from yt-whisper (MIT).
 * Copyright (c) yt-whisper contributors.
 */

export type TranscriptSegment = {
  start: number;
  end: number;
  text: string;
};

export function formatTimestamp(
  seconds: number,
  options: { alwaysIncludeHours?: boolean; decimalMarker?: string } = {},
): string {
  if (!Number.isFinite(seconds) || seconds < 0) {
    throw new Error("non-negative timestamp expected");
  }

  const { alwaysIncludeHours = false, decimalMarker = "." } = options;
  let milliseconds = Math.round(seconds * 1000);

  const hours = Math.floor(milliseconds / 3_600_000);
  milliseconds -= hours * 3_600_000;

  const minutes = Math.floor(milliseconds / 60_000);
  milliseconds -= minutes * 60_000;

  const secs = Math.floor(milliseconds / 1_000);
  milliseconds -= secs * 1_000;

  const hoursMarker =
    alwaysIncludeHours || hours > 0 ? `${String(hours).padStart(2, "0")}:` : "";

  return `${hoursMarker}${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}${decimalMarker}${String(milliseconds).padStart(3, "0")}`;
}

function breakLine(line: string, length: number): string {
  let breakIndex = Math.min(Math.floor(line.length / 2), length);

  while (breakIndex > 1) {
    if (line[breakIndex - 1] === " ") {
      break;
    }
    breakIndex -= 1;
  }

  if (breakIndex > 1) {
    return `${line.slice(0, breakIndex - 1)}\n${line.slice(breakIndex)}`;
  }

  return line;
}

export function processSegment(
  segment: TranscriptSegment,
  lineLength = 0,
): TranscriptSegment {
  let text = segment.text.trim();
  if (lineLength > 0 && text.length > lineLength) {
    text = breakLine(text, lineLength);
  }

  return { ...segment, text };
}

/** Shift segment timestamps by an audio-chunk offset (seconds). */
export function shiftSegments(
  segments: TranscriptSegment[],
  offsetSeconds: number,
): TranscriptSegment[] {
  return segments.map((segment) => ({
    ...segment,
    start: segment.start + offsetSeconds,
    end: segment.end + offsetSeconds,
  }));
}

export function segmentsToSrt(
  segments: Iterable<TranscriptSegment>,
  options: { lineLength?: number } = {},
): string {
  const { lineLength = 0 } = options;
  const lines: string[] = [];
  let index = 1;

  for (const raw of segments) {
    const segment = processSegment(raw, lineLength);
    if (!segment.text) continue;

    lines.push(
      String(index),
      `${formatTimestamp(segment.start, { alwaysIncludeHours: true, decimalMarker: "," })} --> ${formatTimestamp(segment.end, { alwaysIncludeHours: true, decimalMarker: "," })}`,
      segment.text.replaceAll("-->", "->"),
      "",
    );
    index += 1;
  }

  return lines.join("\n");
}

/** Convert WebVTT cue timestamps (e.g. 00:01.230 or 00:00:01.230) to seconds. */
export function parseVttTimestamp(value: string): number {
  const parts = value.trim().split(":");
  if (parts.length === 2) {
    const [minutes, seconds] = parts;
    return Number(minutes) * 60 + Number(seconds);
  }
  if (parts.length === 3) {
    const [hours, minutes, seconds] = parts;
    return Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds);
  }
  throw new Error(`unsupported vtt timestamp: ${value}`);
}

/**
 * Parse a WebVTT string into segments.
 * Whisper may emit word-level cues; callers can keep them or prefer `segments` from the API.
 */
export function parseVtt(vtt: string): TranscriptSegment[] {
  const segments: TranscriptSegment[] = [];
  const blocks = vtt.replace(/^\uFEFF?WEBVTT[^\n]*\n+/i, "").split(/\n\s*\n/);

  for (const block of blocks) {
    const lines = block
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    if (lines.length === 0) continue;

    const timingLine = lines.find((line) => line.includes("-->"));
    if (!timingLine) continue;

    const [startRaw, endRaw] = timingLine.split("-->").map((part) => part.trim());
    const text = lines
      .filter((line) => line !== timingLine && !/^\d+$/.test(line))
      .join(" ")
      .trim();

    if (!text) continue;

    segments.push({
      start: parseVttTimestamp(startRaw.split(/\s+/)[0]!),
      end: parseVttTimestamp(endRaw.split(/\s+/)[0]!),
      text,
    });
  }

  return segments;
}
