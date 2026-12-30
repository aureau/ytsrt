import assert from "node:assert/strict";
import { test } from "node:test";
import {
  formatTimestamp,
  parseVtt,
  segmentsToSrt,
  shiftSegments,
} from "./srt.ts";

test("formatTimestamp uses srt-style commas when requested", () => {
  assert.equal(
    formatTimestamp(3661.5, { alwaysIncludeHours: true, decimalMarker: "," }),
    "01:01:01,500",
  );
});

test("segmentsToSrt writes numbered cues", () => {
  const srt = segmentsToSrt([
    { start: 0, end: 1.25, text: " Hello " },
    { start: 1.25, end: 2.5, text: "world-->ok" },
  ]);

  assert.equal(
    srt,
    [
      "1",
      "00:00:00,000 --> 00:00:01,250",
      "Hello",
      "",
      "2",
      "00:00:01,250 --> 00:00:02,500",
      "world->ok",
      "",
    ].join("\n"),
  );
});

test("shiftSegments preserves cue lengths", () => {
  const shifted = shiftSegments([{ start: 1, end: 2, text: "a" }], 30);
  assert.deepEqual(shifted, [{ start: 31, end: 32, text: "a" }]);
});

test("parseVtt reads simple cues", () => {
  const segments = parseVtt(
    ["WEBVTT", "", "00:00.000 --> 00:01.000", "hello", "", "00:01.000 --> 00:02.000", "world"].join(
      "\n",
    ),
  );
  assert.deepEqual(segments, [
    { start: 0, end: 1, text: "hello" },
    { start: 1, end: 2, text: "world" },
  ]);
});
