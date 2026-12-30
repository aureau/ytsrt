export const DEFAULT_API_BASE_URL = "https://youtube-srt-worker.peers.workers.dev";
export const NATIVE_HOST_NAME = "com.youtubesrt.extractor";

export type JobPublic = {
  id: string;
  status: "extracting" | "queued" | "processing" | "completed" | "failed";
  error: string | null;
  chunkCount: number;
  completedChunks: number;
  sourceUrl: string | null;
  createdAt: string;
  updatedAt: string;
};

/** Local native-host lifecycle shown in the popup before Cloudflare owns the job. */
export type LocalPhase =
  | "starting_local"
  | "extracting"
  | "uploading"
  | "exiting_local"
  | null;

export type ActiveJobState = {
  jobId: string;
  url: string;
  status: JobPublic["status"];
  error: string | null;
  chunkCount: number;
  completedChunks: number;
  updatedAt: string;
  localPhase?: LocalPhase;
};

const STORAGE_KEYS = {
  apiBaseUrl: "apiBaseUrl",
  activeJob: "activeJob",
} as const;

export async function getApiBaseUrl(): Promise<string> {
  const stored = await chrome.storage.local.get(STORAGE_KEYS.apiBaseUrl);
  const value = stored[STORAGE_KEYS.apiBaseUrl];
  return typeof value === "string" && value.trim() ? value.replace(/\/$/, "") : DEFAULT_API_BASE_URL;
}

export async function setApiBaseUrl(url: string): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEYS.apiBaseUrl]: url.replace(/\/$/, "") });
}

export async function getActiveJob(): Promise<ActiveJobState | null> {
  const stored = await chrome.storage.local.get(STORAGE_KEYS.activeJob);
  const value = stored[STORAGE_KEYS.activeJob];
  return value && typeof value === "object" ? (value as ActiveJobState) : null;
}

export async function setActiveJob(job: ActiveJobState | null): Promise<void> {
  if (job) {
    await chrome.storage.local.set({ [STORAGE_KEYS.activeJob]: job });
  } else {
    await chrome.storage.local.remove(STORAGE_KEYS.activeJob);
  }
}

export async function fetchJob(
  apiBaseUrl: string,
  jobId: string,
): Promise<{ job: JobPublic }> {
  const res = await fetch(`${apiBaseUrl}/v1/jobs/${jobId}`);
  const body = (await res.json()) as { job?: JobPublic; error?: string };
  if (!res.ok || !body.job) {
    throw new Error(body.error ?? `get job failed (${res.status})`);
  }
  return { job: body.job };
}

export function downloadUrl(apiBaseUrl: string, jobId: string): string {
  return `${apiBaseUrl}/v1/jobs/${jobId}/download`;
}

export type WorkerHealth = {
  ok: boolean;
  version?: string;
  features?: string[];
  model?: string;
};

export async function fetchWorkerHealth(apiBaseUrl: string): Promise<WorkerHealth> {
  const res = await fetch(`${apiBaseUrl.replace(/\/$/, "")}/health`);
  const body = (await res.json()) as WorkerHealth & { error?: string };
  if (!res.ok || !body.ok) {
    throw new Error(body.error ?? `health failed (${res.status})`);
  }
  return body;
}
