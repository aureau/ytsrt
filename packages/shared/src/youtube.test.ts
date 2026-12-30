import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isYoutubeWatchUrl, normalizeYoutubeUrl } from "./youtube.ts";

describe("youtube url helpers", () => {
  it("normalizes watch and short urls", () => {
    assert.equal(
      normalizeYoutubeUrl("https://www.youtube.com/watch?v=nr1v2T1JMXY&t=10"),
      "https://www.youtube.com/watch?v=nr1v2T1JMXY",
    );
    assert.equal(
      normalizeYoutubeUrl("https://youtu.be/nr1v2T1JMXY"),
      "https://www.youtube.com/watch?v=nr1v2T1JMXY",
    );
    assert.equal(
      normalizeYoutubeUrl("https://www.youtube.com/shorts/nr1v2T1JMXY"),
      "https://www.youtube.com/watch?v=nr1v2T1JMXY",
    );
  });

  it("rejects non-youtube hosts", () => {
    assert.equal(isYoutubeWatchUrl("https://example.com/watch?v=nr1v2T1JMXY"), false);
    assert.throws(() => normalizeYoutubeUrl("https://example.com/watch?v=nr1v2T1JMXY"));
  });
});
