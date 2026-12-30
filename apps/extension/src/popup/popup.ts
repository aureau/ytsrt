import { createUsageStatus } from "../components/usage-status";
import {
  fetchJob,
  fetchWorkerHealth,
  getActiveJob,
  getApiBaseUrl,
  setActiveJob,
  setApiBaseUrl,
  type ActiveJobState,
} from "../lib/api";
import { getActiveTabVideoSeconds, getActiveTabYoutubeUrl } from "../lib/youtube";

const urlInput = document.getElementById("url") as HTMLInputElement;
const primaryAction = document.getElementById("primary-action") as HTMLButtonElement;
const primaryText = document.getElementById("primary-action-text") as HTMLSpanElement;
const primaryMeta = document.getElementById("primary-action-meta") as HTMLSpanElement;
const primaryCta = document.getElementById("primary-action-cta") as HTMLSpanElement;
const primaryIcon = primaryAction.querySelector(".primary-action-icon") as HTMLSpanElement;
const downloadBtn = document.getElementById("download") as HTMLButtonElement;
const clearBtn = document.getElementById("clear") as HTMLButtonElement;
const statusEl = document.getElementById("status") as HTMLParagraphElement;
const progressBar = document.getElementById("progress-bar") as HTMLDivElement;
const usageRoot = document.getElementById("usage-root") as HTMLDivElement;
const apiBaseInput = document.getElementById("api-base") as HTMLInputElement;
const cap180 = document.getElementById("cap-180") as HTMLInputElement;
const saveSettings = document.getElementById("save-settings") as HTMLButtonElement;
const testNativeBtn = document.getElementById("test-native") as HTMLButtonElement;
const extIdEl = document.getElementById("ext-id") as HTMLParagraphElement;
const workerVersionEl = document.getElementById("worker-version") as HTMLParagraphElement;

let currentUrl: string | null = null;
let videoSeconds: number | undefined;
let usage: ReturnType<typeof createUsageStatus> | null = null;
let pollTimer: ReturnType<typeof setInterval> | null = null;
let videoHint = "Open a YouTube watch page, then click the extension.";

type PrimaryState = "empty" | "ready" | "busy" | "done" | "error";

function setStatus(text: string, tone: "ok" | "warn" | "err" | "" = ""): void {
  statusEl.textContent = text;
  if (tone === "ok" || tone === "err") statusEl.dataset.tone = tone;
  else delete statusEl.dataset.tone;
}

function setProgress(
  completed: number,
  total: number,
  status: string,
  localPhase?: string | null,
): void {
  if (localPhase === "starting_local") {
    progressBar.style.width = "4%";
    return;
  }
  if (localPhase === "extracting") {
    progressBar.style.width = "18%";
    return;
  }
  if (localPhase === "uploading") {
    progressBar.style.width = "32%";
    return;
  }
  if (localPhase === "exiting_local") {
    progressBar.style.width = "40%";
    return;
  }
  if (status === "extracting") {
    progressBar.style.width = "8%";
    return;
  }
  if (total <= 0) {
    progressBar.style.width = status === "queued" ? "45%" : "0%";
    return;
  }
  const pct = Math.max(45, Math.min(100, 45 + Math.round((completed / total) * 55)));
  progressBar.style.width = `${pct}%`;
}

function setPrimaryState(state: PrimaryState, text: string, meta: string, cta: string): void {
  primaryAction.dataset.state = state;
  primaryText.textContent = text;
  primaryMeta.textContent = meta;
  primaryCta.textContent = cta;
  if (state === "done") primaryIcon.textContent = "✓";
  else if (state === "busy") primaryIcon.textContent = "…";
  else if (state === "error") primaryIcon.textContent = "!";
  else primaryIcon.textContent = "▶";
}

function shortUrl(url: string): string {
  try {
    const id = new URL(url).searchParams.get("v");
    return id ? `youtube.com/watch?v=${id}` : url;
  } catch {
    return url;
  }
}

function renderIdleReady(): void {
  downloadBtn.hidden = true;
  clearBtn.hidden = true;
  setProgress(0, 0, "idle");
  if (currentUrl) {
    primaryAction.disabled = false;
    setPrimaryState("ready", shortUrl(currentUrl), videoHint, "Transcribe");
    setStatus("");
  } else {
    primaryAction.disabled = true;
    setPrimaryState("empty", "Open a YouTube video", "Then click to start", "Transcribe");
    setStatus("");
  }
}

function renderJob(job: ActiveJobState | null): void {
  if (!job) {
    renderIdleReady();
    return;
  }

  clearBtn.hidden = false;
  const localBusy = Boolean(job.localPhase);
  const cloudBusy =
    job.status === "extracting" || job.status === "queued" || job.status === "processing";
  const busy = localBusy || cloudBusy;

  primaryAction.disabled = busy || !currentUrl;

  if (job.localPhase === "starting_local") {
    setPrimaryState("busy", shortUrl(job.url), "Starting local container…", "Working");
    setStatus("Starting local container…");
  } else if (job.localPhase === "extracting") {
    setPrimaryState("busy", shortUrl(job.url), "Extracting audio locally…", "Working");
    setStatus("Extracting audio locally…");
  } else if (job.localPhase === "uploading") {
    setPrimaryState("busy", shortUrl(job.url), "Uploading chunks to Cloudflare…", "Working");
    setStatus("Uploading chunks to Cloudflare…");
  } else if (job.localPhase === "exiting_local") {
    setPrimaryState("busy", shortUrl(job.url), "Exiting background processes…", "Working");
    setStatus("Exiting background processes…");
  } else if (job.status === "extracting" || job.status === "queued") {
    setPrimaryState("busy", shortUrl(job.url), "Queued for transcription…", "Working");
    setStatus("Queued for transcription…");
  } else if (job.status === "processing") {
    setPrimaryState(
      "busy",
      shortUrl(job.url),
      `Transcribing ${job.completedChunks}/${job.chunkCount} chunks…`,
      "Working",
    );
    setStatus(`Transcribing ${job.completedChunks}/${job.chunkCount} chunks…`);
  } else if (job.status === "completed") {
    setPrimaryState("done", shortUrl(job.url), "SRT ready to download", "Done");
    setStatus("Ready — download your SRT.", "ok");
  } else if (job.status === "failed") {
    setPrimaryState("error", shortUrl(job.url), job.error ?? "Transcription failed", "Retry");
    setStatus(job.error ? `Failed: ${job.error}` : "Failed", "err");
    primaryAction.disabled = !currentUrl;
  }

  setProgress(job.completedChunks, job.chunkCount, job.status, job.localPhase);
  downloadBtn.hidden = job.status !== "completed" || Boolean(job.localPhase);
}

async function refreshJobFromStorage(): Promise<void> {
  const stored = await getActiveJob();
  if (!stored) {
    renderJob(null);
    return;
  }

  if (stored.localPhase || stored.jobId === "local-pending") {
    renderJob(stored);
    return;
  }

  if (stored.status === "completed" || stored.status === "failed") {
    renderJob(stored);
    return;
  }

  try {
    const apiBaseUrl = await getApiBaseUrl();
    const { job } = await fetchJob(apiBaseUrl, stored.jobId);
    const next: ActiveJobState = {
      jobId: job.id,
      url: job.sourceUrl ?? stored.url,
      status: job.status,
      error: job.error,
      chunkCount: job.chunkCount,
      completedChunks: job.completedChunks,
      updatedAt: job.updatedAt,
      localPhase: null,
    };
    await setActiveJob(next);
    renderJob(next);
    if (job.status === "completed" || job.status === "failed") {
      usage?.refresh();
    }
  } catch {
    renderJob(stored);
  }
}

function startLocalPoll(): void {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = setInterval(() => {
    void refreshJobFromStorage();
  }, 1500);
}

async function refreshWorkerVersion(apiBaseUrl: string): Promise<void> {
  workerVersionEl.textContent = "Worker: checking…";
  try {
    const health = await fetchWorkerHealth(apiBaseUrl);
    const version = health.version ?? "unknown";
    const features = (health.features ?? []).join(", ") || "none";
    workerVersionEl.textContent = `Worker ${version} · ${features}`;
  } catch (error) {
    const message = error instanceof Error ? error.message : "unreachable";
    workerVersionEl.textContent = `Worker unreachable · ${message}`;
  }
}

async function initUsage(apiBaseUrl: string): Promise<void> {
  usage?.stop();
  usageRoot.replaceChildren();
  usage = createUsageStatus({
    apiBaseUrl,
    videoSeconds,
    pollIntervalMs: 30_000,
  });
  usageRoot.append(usage.el);
  usage.start();
}

function startTranscription(): void {
  if (!currentUrl || primaryAction.disabled) return;
  primaryAction.disabled = true;
  setPrimaryState("busy", shortUrl(currentUrl), "Starting local container…", "Working");
  setStatus("Starting local container…");
  setProgress(0, 0, "extracting", "starting_local");

  const maxSeconds = cap180.checked ? 180 : undefined;
  chrome.runtime.sendMessage(
    { type: "startJob", url: currentUrl, maxSeconds },
    (response: { ok?: boolean; error?: string } | undefined) => {
      if (chrome.runtime.lastError) {
        setPrimaryState("error", shortUrl(currentUrl!), chrome.runtime.lastError.message ?? "extension error", "Retry");
        setStatus(chrome.runtime.lastError.message ?? "extension error", "err");
        primaryAction.disabled = false;
        return;
      }
      if (!response?.ok) {
        const err = response?.error ?? "Failed to start";
        const hint = err.includes("Specified native messaging host not found")
          ? `${err} — run: npm run install:native -w @youtube-srt/media-extractor`
          : err;
        setPrimaryState("error", shortUrl(currentUrl!), hint, "Retry");
        setStatus(hint, "err");
        primaryAction.disabled = false;
        return;
      }
      void refreshJobFromStorage();
    },
  );
}

async function init(): Promise<void> {
  extIdEl.textContent = `Extension id: ${chrome.runtime.id}`;

  const apiBaseUrl = await getApiBaseUrl();
  apiBaseInput.value = apiBaseUrl;
  void refreshWorkerVersion(apiBaseUrl);

  currentUrl = await getActiveTabYoutubeUrl();
  videoSeconds = await getActiveTabVideoSeconds();

  if (currentUrl) {
    urlInput.value = currentUrl;
    videoHint = videoSeconds
      ? `Detected · ${Math.round(videoSeconds / 60)} min`
      : "Detected YouTube URL";
  } else {
    urlInput.value = "";
    videoHint = "Open a YouTube watch page, then click the extension.";
  }

  await initUsage(apiBaseUrl);
  if (videoSeconds) usage?.setVideoSeconds(videoSeconds);

  // Don't greet with a stale failure from last session — clear failed jobs on open.
  const stored = await getActiveJob();
  if (stored?.status === "failed") {
    await setActiveJob(null);
  }

  await refreshJobFromStorage();
  startLocalPoll();
}

primaryAction.addEventListener("click", () => {
  void (async () => {
    const job = await getActiveJob();
    if (job?.status === "failed" || primaryAction.dataset.state === "error") {
      startTranscription();
      return;
    }
    if (job?.status === "completed") return;
    startTranscription();
  })();
});

downloadBtn.addEventListener("click", async () => {
  const job = await getActiveJob();
  if (!job || job.jobId === "local-pending") return;
  chrome.runtime.sendMessage({ type: "downloadSrt", jobId: job.jobId }, (response) => {
    if (!response?.ok) {
      setStatus(response?.error ?? "Download failed", "err");
    }
  });
});

clearBtn.addEventListener("click", () => {
  chrome.runtime.sendMessage({ type: "clearJob" }, () => {
    void refreshJobFromStorage();
    setStatus("");
  });
});

saveSettings.addEventListener("click", () => {
  void (async () => {
    const next = apiBaseInput.value.trim().replace(/\/$/, "");
    if (!next) return;
    await setApiBaseUrl(next);
    await initUsage(next);
    await refreshWorkerVersion(next);
    if (videoSeconds) usage?.setVideoSeconds(videoSeconds);
    setStatus("Settings saved", "ok");
  })();
});

testNativeBtn.addEventListener("click", () => {
  setStatus("Pinging local helper…");
  chrome.runtime.sendMessage(
    {
      type: "pingNative",
    },
    (
      response:
        | { ok?: boolean; error?: string; version?: string; features?: string[]; installPath?: string }
        | undefined,
    ) => {
      if (chrome.runtime.lastError) {
        setStatus(chrome.runtime.lastError.message ?? "ping failed", "err");
        return;
      }
      if (response?.ok) {
        const version = response.version ?? "unknown";
        const features = (response.features ?? []).join(", ") || "none";
        setStatus(`Local helper OK · ${version} · ${features}`, "ok");
      } else {
        setStatus(
          `Local helper failed: ${response?.error ?? "unknown"} · check ~/Library/Logs/youtube-srt-native-host.log`,
          "err",
        );
      }
    },
  );
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.activeJob) {
    void refreshJobFromStorage();
  }
});

void init();
