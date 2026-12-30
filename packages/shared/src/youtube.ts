const ALLOWED_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtu.be",
  "www.youtu.be",
]);

const VIDEO_ID_RE = /^[\w-]{11}$/;

/** Validate host and return a canonical watch URL. Throws if invalid. */
export function normalizeYoutubeUrl(raw: string): string {
  const value = raw.trim();
  if (!value) {
    throw new Error("url is required");
  }

  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error("invalid url");
  }

  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_HOSTS.has(host)) {
    throw new Error(`unsupported host: ${host || "(none)"}`);
  }

  let videoId: string | null = null;
  if (host === "youtu.be" || host === "www.youtu.be") {
    videoId = parsed.pathname.replace(/^\//, "").split("/")[0] || null;
  } else {
    const path = parsed.pathname || "";
    if (path.startsWith("/watch")) {
      videoId = parsed.searchParams.get("v");
    } else if (
      path.startsWith("/shorts/") ||
      path.startsWith("/embed/") ||
      path.startsWith("/live/")
    ) {
      videoId = path.split("/")[2] ?? null;
    }
  }

  if (!videoId || !VIDEO_ID_RE.test(videoId)) {
    throw new Error("could not parse youtube video id");
  }

  return `https://www.youtube.com/watch?v=${videoId}`;
}

export function isYoutubeWatchUrl(raw: string): boolean {
  try {
    normalizeYoutubeUrl(raw);
    return true;
  } catch {
    return false;
  }
}
