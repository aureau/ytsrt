import { isYoutubeWatchUrl, normalizeYoutubeUrl } from "@youtube-srt/shared";

export { isYoutubeWatchUrl, normalizeYoutubeUrl };

export async function getActiveTabYoutubeUrl(): Promise<string | null> {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const tab = tabs[0];
  if (!tab?.url) return null;
  try {
    return normalizeYoutubeUrl(tab.url);
  } catch {
    return null;
  }
}

/** Best-effort duration from the page's <video> element. */
export async function getActiveTabVideoSeconds(): Promise<number | undefined> {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const tab = tabs[0];
  if (!tab?.id) return undefined;

  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => {
        const video = document.querySelector("video");
        const duration = video?.duration;
        return Number.isFinite(duration) && (duration as number) > 0 ? (duration as number) : null;
      },
    });
    const value = results[0]?.result;
    return typeof value === "number" ? value : undefined;
  } catch {
    return undefined;
  }
}
