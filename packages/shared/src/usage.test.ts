import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  FREE_DAILY_NEURONS,
  WHISPER_TURBO_NEURONS_PER_MINUTE,
  buildUsageSnapshot,
  estimateAudioMinutesLeft,
  estimateNeuronsFromAudioSeconds,
  estimateVideosLeft,
  nextUtcMidnight,
  utcDateKey,
} from "./usage.ts";

describe("usage helpers", () => {
  it("estimates neurons from audio seconds", () => {
    const neurons = estimateNeuronsFromAudioSeconds(60);
    assert.equal(neurons, WHISPER_TURBO_NEURONS_PER_MINUTE);
  });

  it("estimates videos left from remaining neurons", () => {
    // ~10k free / (46.63 * 10 min) ≈ 21 videos of 10 minutes
    const left = estimateVideosLeft(FREE_DAILY_NEURONS, 10 * 60);
    assert.equal(left, Math.floor(FREE_DAILY_NEURONS / (WHISPER_TURBO_NEURONS_PER_MINUTE * 10)));
  });

  it("builds a usage snapshot with optional video estimate", () => {
    const now = new Date("2026-07-24T20:00:00.000Z");
    const snap = buildUsageSnapshot({
      dateUTC: "2026-07-24",
      neuronsUsed: 2829,
      audioSecondsUsed: 3640,
      requestCount: 61,
      model: "@cf/openai/whisper-large-v3-turbo",
      videoSeconds: 600,
      now,
    });

    assert.equal(snap.dateUTC, "2026-07-24");
    assert.equal(snap.resetsAt, "2026-07-25T00:00:00.000Z");
    assert.equal(snap.neuronsLeft, FREE_DAILY_NEURONS - 2829);
    assert.ok(snap.audioMinutesLeft > 0);
    assert.equal(snap.estimate?.videoSeconds, 600);
    assert.equal(
      snap.estimate?.videosLeftLikeThis,
      estimateVideosLeft(snap.neuronsLeft, 600),
    );
    assert.equal(utcDateKey(now), "2026-07-24");
    assert.equal(nextUtcMidnight(now).toISOString(), "2026-07-25T00:00:00.000Z");
    assert.equal(estimateAudioMinutesLeft(0), 0);
  });
});
