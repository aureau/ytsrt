import {
  whisperResultToSrt,
  type WhisperTranscriptionResult,
} from "@youtube-srt/shared";
import type { Env, JobQueueMessage } from "./env";
import { WHISPER_MODEL, WORKER_FEATURES, WORKER_VERSION } from "./env";
import {
  handleAttachChunks,
  handleCreateJob,
  handleDownloadSrt,
  handleFailJob,
  handleGetJob,
  processExtractionJob,
} from "./jobs";
import { finalizeJob, processTranscribeChunk, transcribeAudioBuffer } from "./process";
import { handleGetUsage, recordTranscriptionUsage, resolveAudioSeconds } from "./usage";
import { json } from "./util";
export { MediaExtractorContainer } from "./extractor-container";

function withVersionHeaders(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("X-Youtube-Srt-Version", WORKER_VERSION);
  headers.set("X-Youtube-Srt-Features", WORKER_FEATURES.join(","));
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function isUploadFile(value: unknown): value is File {
  return typeof value === "object" && value !== null && typeof (value as File).arrayBuffer === "function";
}

async function readAudio(request: Request): Promise<ArrayBuffer> {
  const contentType = request.headers.get("content-type") ?? "";

  if (contentType.includes("multipart/form-data")) {
    const form = await request.formData();
    const file = form.get("audio") ?? form.get("file");
    if (!isUploadFile(file)) {
      throw new Error("multipart field 'audio' (or 'file') is required");
    }
    return file.arrayBuffer();
  }

  const body = await request.arrayBuffer();
  if (body.byteLength === 0) {
    throw new Error("request body is empty");
  }
  return body;
}

function matchJobPath(
  pathname: string,
): { jobId: string; action?: "download" | "chunks" | "fail" } | null {
  const match = pathname.match(/^\/v1\/jobs\/([^/]+)(?:\/(download|chunks|fail))?$/);
  if (!match) return null;
  return { jobId: match[1]!, action: match[2] as "download" | "chunks" | "fail" | undefined };
}

const handler: ExportedHandler<Env> = {
  async fetch(request, env, ctx) {
    return withVersionHeaders(await handleFetch(request, env, ctx));
  },

  async queue(batch, env) {
    for (const message of batch.messages) {
      try {
        const body = message.body as JobQueueMessage;
        if (body.type === "extract_job") {
          await processExtractionJob(env, body, message.attempts);
        } else if (body.type === "transcribe_chunk") {
          await processTranscribeChunk(env, body.jobId, body.chunkIndex, {
            queueAttempt: message.attempts,
            maxQueueAttempts: 5,
          });
        } else if (body.type === "finalize_job") {
          await finalizeJob(env, body.jobId);
        } else {
          console.error(JSON.stringify({ event: "unknown_queue_message", body }));
        }
        message.ack();
      } catch (error) {
        const errMessage = error instanceof Error ? error.message : "queue handler failed";
        console.error(JSON.stringify({ event: "queue_handler_error", message: errMessage }));
        message.retry();
      }
    }
  },
};

async function handleFetch(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  const url = new URL(request.url);

  if (request.method === "GET" && url.pathname === "/health") {
    return json({
      ok: true,
      version: WORKER_VERSION,
      features: [...WORKER_FEATURES],
      model: WHISPER_MODEL,
      extractorConfigured: Boolean(env.PUBLIC_BASE_URL && (env.MEDIA_EXTRACTOR ? env.YTSRT_JOB_TOKEN : env.EXTRACTOR_URL)),
      requiresJobToken: Boolean(env.YTSRT_JOB_TOKEN),
      routes: [
        "GET /health",
        "GET /v1/usage",
        "POST /spike/transcribe",
        "POST /v1/jobs",
        "POST /v1/jobs/:id/chunks",
        "POST /v1/jobs/:id/fail",
        "GET /v1/jobs/:id",
        "GET /v1/jobs/:id/download",
      ],
    });
  }

  if (request.method === "GET" && url.pathname === "/v1/usage") {
    return handleGetUsage(request, env);
  }

  if (request.method === "POST" && url.pathname === "/spike/transcribe") {
    try {
      const audio = await readAudio(request);
      const result = (await transcribeAudioBuffer(env, audio)) as WhisperTranscriptionResult;
      const srt = whisperResultToSrt(result);
      const audioSeconds = resolveAudioSeconds({
        transcriptionDuration: result.transcription_info?.duration,
        lastSegmentEnd: result.segments?.at(-1)?.end,
      });
      await recordTranscriptionUsage(env.DB, audioSeconds);
      const wantsJson = url.searchParams.get("format") === "json";

      if (wantsJson) {
        return json({ model: WHISPER_MODEL, srt, transcription: result });
      }

      return new Response(srt, {
        status: 200,
        headers: {
          "content-type": "application/x-subrip; charset=utf-8",
          "content-disposition": 'attachment; filename="transcript.srt"',
        },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "transcription failed";
      console.error(JSON.stringify({ event: "spike_transcribe_error", message }));
      return json({ error: message }, 500);
    }
  }

  if (request.method === "POST" && url.pathname === "/v1/jobs") {
    return handleCreateJob(request, env, ctx);
  }

  const jobPath = matchJobPath(url.pathname);
  if (jobPath) {
    if (request.method === "POST" && jobPath.action === "chunks") {
      return handleAttachChunks(request, env, jobPath.jobId);
    }
    if (request.method === "POST" && jobPath.action === "fail") {
      return handleFailJob(request, env, jobPath.jobId);
    }
    if (request.method === "GET" && jobPath.action === "download") {
      return handleDownloadSrt(request, env, jobPath.jobId);
    }
    if (request.method === "GET" && !jobPath.action) {
      return handleGetJob(request, env, jobPath.jobId);
    }
  }

  return json({ error: "not found" }, 404);
}

export default handler;
