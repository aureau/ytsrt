import type { UsageSnapshot } from "@youtube-srt/shared";

export type UsageStatusOptions = {
  /** Worker base URL, e.g. http://127.0.0.1:8787 */
  apiBaseUrl: string;
  /** Optional current video length for “~N like this” estimate. */
  videoSeconds?: number;
  /** Poll interval while mounted; default 30s. */
  pollIntervalMs?: number;
  /** Called whenever usage is refreshed. */
  onUpdate?: (usage: UsageSnapshot) => void;
  /** Called on fetch errors. */
  onError?: (error: Error) => void;
};

/**
 * Thin status UI for later wiring into the MV3 popup/side panel.
 * Not routed into the extension shell yet — import and mount when ready.
 *
 * ```ts
 * const status = createUsageStatus({ apiBaseUrl: "http://127.0.0.1:8787", videoSeconds: 600 });
 * root.append(status.el);
 * status.start();
 * // later: status.setVideoSeconds(1800); status.stop();
 * ```
 */
export function createUsageStatus(options: UsageStatusOptions) {
  const pollIntervalMs = options.pollIntervalMs ?? 30_000;
  let videoSeconds = options.videoSeconds;
  let timer: ReturnType<typeof setInterval> | null = null;
  let lastUsage: UsageSnapshot | null = null;

  const el = document.createElement("div");
  el.className = "yt-srt-usage-status";
  el.setAttribute("role", "status");
  el.setAttribute("aria-live", "polite");
  el.textContent = "Usage: loading…";

  function render(usage: UsageSnapshot): void {
    lastUsage = usage;
    const minutesLeft = Math.max(0, usage.audioMinutesLeft).toFixed(0);
    const usedPct = Math.min(
      100,
      Math.round((usage.neuronsUsed / usage.dailyFreeNeurons) * 100),
    );

    let text = `${minutesLeft} min Whisper left today · ${usedPct}% of free used`;
    if (usage.estimate) {
      text += ` · ~${usage.estimate.videosLeftLikeThis} more like this`;
    }
    el.textContent = text;
    el.title = `Resets ${usage.resetsAt} · ${usage.neuronsUsed.toFixed(0)} / ${usage.dailyFreeNeurons} neurons`;
  }

  async function refresh(): Promise<UsageSnapshot | null> {
    try {
      const url = new URL("/v1/usage", options.apiBaseUrl);
      if (videoSeconds != null && videoSeconds > 0) {
        url.searchParams.set("videoSeconds", String(videoSeconds));
      }
      const res = await fetch(url);
      if (!res.ok) {
        throw new Error(`usage ${res.status}`);
      }
      const body = (await res.json()) as { usage: UsageSnapshot };
      render(body.usage);
      options.onUpdate?.(body.usage);
      return body.usage;
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      el.textContent = "Usage: unavailable";
      options.onError?.(err);
      return null;
    }
  }

  function start(): void {
    void refresh();
    if (timer) clearInterval(timer);
    timer = setInterval(() => {
      void refresh();
    }, pollIntervalMs);
  }

  function stop(): void {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  function setVideoSeconds(next: number | undefined): void {
    videoSeconds = next;
    void refresh();
  }

  function getLastUsage(): UsageSnapshot | null {
    return lastUsage;
  }

  return { el, start, stop, refresh, setVideoSeconds, getLastUsage };
}
