import {
  fetchJob,
  getActiveJob,
  getApiBaseUrl,
  NATIVE_HOST_NAME,
  setActiveJob,
  type ActiveJobState,
  type JobPublic,
  type LocalPhase,
} from "./lib/api";

const POLL_ALARM = "yt-srt-poll";
const LOCAL_JOB_ID = "local-pending";

type StartMessage = {
  type: "startJob";
  url: string;
  maxSeconds?: number;
};

type DownloadMessage = {
  type: "downloadSrt";
  jobId: string;
};

type ClearMessage = { type: "clearJob" };

type PingMessage = { type: "pingNative" };

type IncomingMessage = StartMessage | DownloadMessage | ClearMessage | PingMessage;

type NativeOut =
  | { type: "phase"; phase: LocalPhase }
  | { type: "job"; job: JobPublic; url?: string }
  | { type: "error"; error: string }
  | {
      type: "pong";
      ok: boolean;
      version?: string;
      features?: string[];
      installPath?: string;
    };

let nativePort: chrome.runtime.Port | null = null;

function toActiveJob(job: JobPublic, url: string, localPhase: LocalPhase = null): ActiveJobState {
  return {
    jobId: job.id,
    url: job.sourceUrl ?? url,
    status: job.status,
    error: job.error,
    chunkCount: job.chunkCount,
    completedChunks: job.completedChunks,
    updatedAt: job.updatedAt,
    localPhase,
  };
}

async function setLocalPhase(phase: LocalPhase, url: string, error: string | null = null): Promise<void> {
  const existing = await getActiveJob();
  await setActiveJob({
    jobId: existing?.jobId && existing.jobId !== LOCAL_JOB_ID ? existing.jobId : LOCAL_JOB_ID,
    url: existing?.url ?? url,
    status: error ? "failed" : "extracting",
    error,
    chunkCount: existing?.chunkCount ?? 0,
    completedChunks: existing?.completedChunks ?? 0,
    updatedAt: new Date().toISOString(),
    localPhase: phase,
  });
}

function disconnectNative(reason: string): void {
  if (!nativePort) return;
  try {
    nativePort.disconnect();
  } catch {
    // ignore
  }
  nativePort = null;
  console.log(JSON.stringify({ event: "native_disconnect", reason }));
}

async function pollOnce(): Promise<void> {
  const active = await getActiveJob();
  if (!active || active.jobId === LOCAL_JOB_ID) {
    return;
  }
  if (active.status === "completed" || active.status === "failed") {
    await chrome.alarms.clear(POLL_ALARM);
    return;
  }

  try {
    const apiBaseUrl = await getApiBaseUrl();
    const { job } = await fetchJob(apiBaseUrl, active.jobId);
    const next = toActiveJob(job, active.url, null);
    await setActiveJob(next);

    if (job.status === "completed") {
      await chrome.alarms.clear(POLL_ALARM);
      await chrome.notifications.create(`job-${job.id}`, {
        type: "basic",
        iconUrl: "icons/icon128.png",
        title: "YouTube SRT ready",
        message: "Subtitle file is ready to download.",
      });
    } else if (job.status === "failed") {
      await chrome.alarms.clear(POLL_ALARM);
    }
  } catch (error) {
    console.error("poll failed", error);
  }
}

function startJobViaNative(url: string, maxSeconds?: number): Promise<ActiveJobState> {
  return new Promise((resolve, reject) => {
    disconnectNative("restart");

    void setLocalPhase("starting_local", url);

    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      fn();
    };

    try {
      nativePort = chrome.runtime.connectNative(NATIVE_HOST_NAME);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      void setLocalPhase(null, url, message).then(() =>
        reject(new Error(message)),
      );
      return;
    }

    nativePort.onDisconnect.addListener(() => {
      const err = chrome.runtime.lastError?.message;
      nativePort = null;
      // Chrome reports "Native host has exited" whenever the helper process ends,
      // including after a successful job when we disconnect on purpose.
      if (!settled && err) {
        finish(() => {
          void setLocalPhase(null, url, err).then(() => reject(new Error(err)));
        });
      }
    });

    nativePort.onMessage.addListener((message: NativeOut) => {
      void (async () => {
        if (message.type === "phase") {
          await setLocalPhase(message.phase, url);
          return;
        }
        if (message.type === "error") {
          finish(() => {
            void setLocalPhase(null, url, message.error).then(() => {
              disconnectNative("error");
              reject(new Error(message.error));
            });
          });
          return;
        }
        if (message.type === "job") {
          // Mark settled BEFORE disconnect so Chrome's "host exited" is ignored.
          const cloud = toActiveJob(message.job, message.url ?? url, null);
          finish(() => {
            void (async () => {
              await setLocalPhase("exiting_local", url);
              await setActiveJob(
                toActiveJob(message.job, message.url ?? url, "exiting_local"),
              );
              disconnectNative("job_ready");
              await new Promise((r) => setTimeout(r, 600));
              await setActiveJob(cloud);
              await chrome.alarms.create(POLL_ALARM, { periodInMinutes: 1 });
              void pollOnce();
              resolve(cloud);
            })();
          });
        }
      })();
    });

    void getApiBaseUrl().then((workerBaseUrl) => {
      nativePort?.postMessage({
        type: "extractAndSubmit",
        url,
        workerBaseUrl,
        ...(maxSeconds != null ? { maxSeconds } : {}),
      });
    });
  });
}

function pingNative(): Promise<
  | { ok: true; version?: string; features?: string[]; installPath?: string }
  | { ok: false; error: string }
> {
  return new Promise((resolve) => {
    let settled = false;
    let port: chrome.runtime.Port;
    try {
      port = chrome.runtime.connectNative(NATIVE_HOST_NAME);
    } catch (error) {
      resolve({
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
      return;
    }

    const done = (
      result:
        | { ok: true; version?: string; features?: string[]; installPath?: string }
        | { ok: false; error: string },
    ) => {
      if (settled) return;
      settled = true;
      try {
        port.disconnect();
      } catch {
        // ignore
      }
      resolve(result);
    };

    port.onDisconnect.addListener(() => {
      const err = chrome.runtime.lastError?.message ?? "Native host has exited.";
      done({ ok: false, error: err });
    });

    port.onMessage.addListener((message: NativeOut) => {
      if (message.type === "pong" && message.ok) {
        done({
          ok: true,
          version: message.version,
          features: message.features,
          installPath: message.installPath,
        });
      } else if (message.type === "error") {
        done({ ok: false, error: message.error });
      }
    });

    port.postMessage({ type: "ping" });
    setTimeout(() => done({ ok: false, error: "ping timed out (host did not reply)" }), 4000);
  });
}

chrome.runtime.onInstalled.addListener(() => {
  void chrome.alarms.clear(POLL_ALARM);
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === POLL_ALARM) {
    void pollOnce();
  }
});

chrome.runtime.onMessage.addListener((message: IncomingMessage, _sender, sendResponse) => {
  void (async () => {
    try {
      if (message.type === "startJob") {
        const active = await startJobViaNative(message.url, message.maxSeconds);
        sendResponse({ ok: true, active });
        return;
      }
      if (message.type === "clearJob") {
        disconnectNative("clear");
        await setActiveJob(null);
        await chrome.alarms.clear(POLL_ALARM);
        sendResponse({ ok: true });
        return;
      }
      if (message.type === "pingNative") {
        const result = await pingNative();
        sendResponse(result);
        return;
      }
      if (message.type === "downloadSrt") {
        const apiBaseUrl = await getApiBaseUrl();
        const downloadHref = `${apiBaseUrl}/v1/jobs/${message.jobId}/download`;
        await chrome.downloads.download({
          url: downloadHref,
          filename: `${message.jobId}.srt`,
          saveAs: true,
        });
        sendResponse({ ok: true });
        return;
      }
      sendResponse({ ok: false, error: "unknown message" });
    } catch (error) {
      const errMessage = error instanceof Error ? error.message : String(error);
      sendResponse({ ok: false, error: errMessage });
    }
  })();
  return true;
});
