import assert from "node:assert/strict";
import { test } from "node:test";
import {
  mergeChunkTranscriptions,
  planAudioChunks,
} from "./chunks.ts";
import { segmentsToSrt } from "./srt.ts";

test("planAudioChunks covers the full duration without gaps", () => {
  const plans = planAudioChunks(150, 60);
  assert.deepEqual(plans, [
    { index: 0, offsetSeconds: 0, durationSeconds: 60 },
    { index: 1, offsetSeconds: 60, durationSeconds: 60 },
    { index: 2, offsetSeconds: 120, durationSeconds: 30 },
  ]);
});

test("mergeChunkTranscriptions shifts by offsets before concatenating", () => {
  const merged = mergeChunkTranscriptions([
    {
      offsetSeconds: 60,
      segments: [{ start: 0.5, end: 1.5, text: " second " }],
    },
    {
      offsetSeconds: 0,
      segments: [{ start: 0, end: 1, text: "first" }],
    },
  ]);

  assert.deepEqual(merged, [
    { start: 0, end: 1, text: "first" },
    { start: 60.5, end: 61.5, text: " second " },
  ]);

  const srt = segmentsToSrt(merged);
  assert.match(srt, /00:00:00,000 --> 00:00:01,000/);
  assert.match(srt, /00:01:00,500 --> 00:01:01,500/);
});
