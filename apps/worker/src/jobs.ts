import { normalizeYoutubeUrl } from "@youtube-srt/shared";
import type { Env, JobQueueMessage } from "./env";
import { DEFAULT_CHUNK_SECONDS } from "./env";
import { getJob, insertChunk, insertJob, listChunks, markExtractionFailed, publicJob, setJobStatus } from "./db";
import { chunkAudioKey, json, newJobId } from "./util";

type UploadedChunk = {
  index: number;
  offsetSeconds: number;
  durationSeconds: number;
  bytes: ArrayBuffer;
  contentType: string;
};

type ParsedUpload = {
  chunks: UploadedChunk[];
  expectedChunkCount: number;
};

function isUploadFile(value: unknown): value is File {
  return typeof value === "object" && value !== null && typeof (value as File).arrayBuffer === "function";
}

function parseNumber(value: unknown, label: string): number {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${label} is required`);
  }
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) {
    throw new Error(`${label} must be a non-negative number`);
  }
  return n;
}

function parseOptionalPositiveInt(value: unknown): number | undefined {
  if (typeof value !== "string" || value.trim() === "") {
    return undefined;
  }
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error("expectedChunkCount must be a positive integer");
  }
  return n;
}

/**
 * Accept either:
 * - one `audio` file (treated as a single chunk at offset 0), or
 * - N `chunk` files plus parallel `offsetSeconds` / `durationSeconds` fields
 *   (or a single `manifest` JSON: [{index,offsetSeconds,durationSeconds}])
 *
 * Optional `expectedChunkCount` enables multi-request uploads under the CF body limit.
 */
async function readUploadedChunks(request: Request): Promise<ParsedUpload> {
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.includes("multipart/form-data")) {
    throw new Error("Content-Type must be multipart/form-data");
  }

  const form = await request.formData();
  const expectedFromForm = parseOptionalPositiveInt(form.get("expectedChunkCount"));

  const audio = form.get("audio");
  if (isUploadFile(audio)) {
    const bytes = await audio.arrayBuffer();
    if (bytes.byteLength === 0) {
      throw new Error("audio file is empty");
    }
    const durationSeconds = form.has("durationSeconds")
      ? parseNumber(form.get("durationSeconds"), "durationSeconds")
      : 0;
    return {
      chunks: [
        {
          index: 0,
          offsetSeconds: 0,
          durationSeconds,
          bytes,
          contentType: audio.type || "application/octet-stream",
        },
      ],
      expectedChunkCount: expectedFromForm ?? 1,
    };
  }

  const chunkFiles = [...form.getAll("chunk")].flatMap((entry) =>
    isUploadFile(entry) ? [entry] : [],
  );
  if (chunkFiles.length === 0) {
    throw new Error("provide multipart field 'audio' or one or more 'chunk' files");
  }

  let metas: Array<{ index: number; offsetSeconds: number; durationSeconds: number }> = [];

  const manifestRaw = form.get("manifest");
  if (typeof manifestRaw === "string" && manifestRaw.trim()) {
    const manifest = JSON.parse(manifestRaw) as Array<{
      index?: number;
      offsetSeconds: number;
      durationSeconds: number;
    }>;
    if (!Array.isArray(manifest) || manifest.length !== chunkFiles.length) {
      throw new Error("manifest length must match number of chunk files");
    }
    // Parallel order with files — do not re-sort independently of chunkFiles.
    metas = manifest.map((item, i) => ({
      index: item.index ?? i,
      offsetSeconds: item.offsetSeconds,
      durationSeconds: item.durationSeconds,
    }));
  } else {
    const offsetFields = form.getAll("offsetSeconds");
    const durationFields = form.getAll("durationSeconds");
    if (offsetFields.length !== chunkFiles.length || durationFields.length !== chunkFiles.length) {
      throw new Error("offsetSeconds and durationSeconds count must match chunk files");
    }
    metas = chunkFiles.map((_, i) => ({
      index: i,
      offsetSeconds: parseNumber(offsetFields[i], `offsetSeconds[${i}]`),
      durationSeconds: parseNumber(durationFields[i], `durationSeconds[${i}]`),
    }));
  }

  const chunks: UploadedChunk[] = [];
  for (let i = 0; i < chunkFiles.length; i += 1) {
    const file: File = chunkFiles[i]!;
    const meta = metas[i]!;
    const bytes = await file.arrayBuffer();
    if (bytes.byteLength === 0) {
      throw new Error(`chunk[${meta.index}] is empty`);
    }
    if (!Number.isInteger(meta.index) || meta.index < 0) {
      throw new Error(`chunk index must be a non-negative integer (got ${meta.index})`);
    }
    if (!Number.isFinite(meta.offsetSeconds) || meta.offsetSeconds < 0) {
      throw new Error(`offsetSeconds[${meta.index}] must be a non-negative number`);
    }
    if (!Number.isFinite(meta.durationSeconds) || meta.durationSeconds < 0) {
      throw new Error(`durationSeconds[${meta.index}] must be a non-negative number`);
    }
    chunks.push({
      index: meta.index,
      offsetSeconds: meta.offsetSeconds,
      durationSeconds: meta.durationSeconds,
      bytes,
      contentType: file.type || "application/octet-stream",
    });
  }

  const maxIndex = Math.max(...chunks.map((c) => c.index));
  const expectedChunkCount = expectedFromForm ?? maxIndex + 1;
  if (expectedChunkCount < chunks.length) {
    throw new Error("expectedChunkCount is smaller than the number of uploaded chunks");
  }
  for (const chunk of chunks) {
    if (chunk.index >= expectedChunkCount) {
      throw new Error(
        `chunk index ${chunk.index} is out of range for expectedChunkCount ${expectedChunkCount}`,
      );
    }
  }

  return { chunks, expectedChunkCount };
}

async function storeChunks(env: Env, jobId: string, chunks: UploadedChunk[]): Promise<void> {
  for (const chunk of chunks) {
    const key = chunkAudioKey(jobId, chunk.index);
    await env.MEDIA.put(key, chunk.bytes, {
      httpMetadata: { contentType: chunk.contentType },
    });
    await insertChunk(env.DB, {
      jobId,
      chunkIndex: chunk.index,
      offsetSeconds: chunk.offsetSeconds,
      durationSeconds: chunk.durationSeconds,
      r2Key: key,
    });
  }
}

/** Enqueue transcription once every expected chunk row is present. */
async function enqueueIfComplete(env: Env, jobId: string): Promise<boolean> {
  const job = await getJob(env.DB, jobId);
  if (!job) {
    throw new Error(`job ${jobId} missing while checking upload completeness`);
  }
  if (job.chunk_count <= 0) {
    return false;
  }
  if (job.status !== "extracting") {
    return false;
  }

  const stored = await listChunks(env.DB, jobId);
  if (stored.length < job.chunk_count) {
    return false;
  }

  await setJobStatus(env.DB, jobId, "queued");
  await env.JOB_QUEUE.send({
    type: "transcribe_chunk",
    jobId,
    chunkIndex: 0,
  });
  return true;
}

export async function dispatchExtraction(
  env: Env,
  jobId: string,
  url: string,
  options: { maxSeconds?: number; chunkSeconds?: number } = {},
): Promise<void> {
  const extractorBase = env.EXTRACTOR_URL?.replace(/\/$/, "");
  if (!extractorBase) {
    await setJobStatus(env.DB, jobId, "failed", {
      error: "EXTRACTOR_URL is not configured on the worker",
    });
    return;
  }

  const workerBase = (env.PUBLIC_BASE_URL ?? "").replace(/\/$/, "");
  if (!workerBase) {
    await setJobStatus(env.DB, jobId, "failed", {
      error: "PUBLIC_BASE_URL is not configured on the worker",
    });
    return;
  }

  try {
    const res = await fetch(`${extractorBase}/extract-for-job`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        url,
        jobId,
        workerBaseUrl: workerBase,
        chunkSeconds: options.chunkSeconds ?? DEFAULT_CHUNK_SECONDS,
        maxSeconds: options.maxSeconds ?? null,
      }),
    });
    if (!res.ok) {
      const detail = await res.text();
      throw new Error(`extractor ${res.status}: ${detail.slice(0, 400)}`);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "extractor dispatch failed";
    console.error(JSON.stringify({ event: "extract_dispatch_error", jobId, message }));
    await markExtractionFailed(env.DB, jobId, message);
  }
}

export function extractorConfigured(env: Env): boolean {
  return Boolean(
    env.EXTRACTOR_URL && env.PUBLIC_BASE_URL &&
    ((!env.EXTRACTOR_TOKEN && !env.YTSRT_JOB_TOKEN) || (env.EXTRACTOR_TOKEN && env.YTSRT_JOB_TOKEN)),
  );
}

async function handleCreateJobFromUrl(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  if (!env.EXTRACTOR_URL) {
    return json({ error: "media extractor is not configured (EXTRACTOR_URL)" }, 503);
  }
  if (!env.PUBLIC_BASE_URL) {
    return json({ error: "PUBLIC_BASE_URL is not configured" }, 503);
  }
  if (!extractorConfigured(env)) {
    return json({ error: "The hosted extractor needs EXTRACTOR_TOKEN and YTSRT_JOB_TOKEN" }, 503);
  }
  if (env.YTSRT_JOB_TOKEN && request.headers.get("Authorization") !== `Bearer ${env.YTSRT_JOB_TOKEN}`) {
    return json({ error: "A valid transcription token is required" }, 401);
  }

  let body: { url?: string; maxSeconds?: number; chunkSeconds?: number };
  try {
    body = (await request.json()) as { url?: string; maxSeconds?: number; chunkSeconds?: number };
  } catch {
    return json({ error: "invalid json body" }, 400);
  }

  let url: string;
  try {
    url = normalizeYoutubeUrl(body.url ?? "");
  } catch (error) {
    const message = error instanceof Error ? error.message : "invalid youtube url";
    return json({ error: message }, 400);
  }

  const maxSeconds =
    body.maxSeconds != null && Number.isFinite(body.maxSeconds) && body.maxSeconds > 0
      ? body.maxSeconds
      : undefined;
  const chunkSeconds =
    body.chunkSeconds != null && Number.isFinite(body.chunkSeconds) && body.chunkSeconds > 0
      ? body.chunkSeconds
      : DEFAULT_CHUNK_SECONDS;

  const jobId = newJobId();
  await insertJob(env.DB, {
    id: jobId,
    chunkCount: 0,
    status: "extracting",
    sourceUrl: url,
  });

  if (env.EXTRACTOR_TOKEN) {
    try {
      await env.JOB_QUEUE.send({ type: "extract_job", jobId, url, maxSeconds, chunkSeconds });
    } catch {
      const error = "Could not queue the audio extraction.";
      await markExtractionFailed(env.DB, jobId, error);
      return json({ error }, 503);
    }
  } else {
    ctx.waitUntil(dispatchExtraction(env, jobId, url, { maxSeconds, chunkSeconds }));
  }

  const job = await getJob(env.DB, jobId);
  return json({ job: publicJob(job!) }, 202);
}

export async function processExtractionJob(
  env: Env,
  message: Extract<JobQueueMessage, { type: "extract_job" }>,
  attempt: number,
): Promise<void> {
  const job = await getJob(env.DB, message.jobId);
  if (job?.status !== "extracting") return;

  try {
    if (!env.EXTRACTOR_URL || !env.EXTRACTOR_TOKEN || !env.PUBLIC_BASE_URL) {
      throw new Error("The hosted audio extractor is not configured.");
    }
    const target = new URL("/extract-for-job?wait=true", env.EXTRACTOR_URL);
    if (target.protocol !== "https:") throw new Error("The hosted audio extractor requires HTTPS.");
    const response = await fetch(target, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${env.EXTRACTOR_TOKEN}`,
      },
      redirect: "manual",
      signal: AbortSignal.timeout(13 * 60_000),
      body: JSON.stringify({
        jobId: message.jobId,
        url: message.url,
        workerBaseUrl: env.PUBLIC_BASE_URL,
        maxSeconds: message.maxSeconds,
        chunkSeconds: message.chunkSeconds,
      }),
    });
    if (response.status === 502 && response.headers.get("content-type")?.includes("application/json")) {
      const failure = (await response.json()) as { completed?: boolean; error?: unknown } | null;
      if (failure?.completed === false && typeof failure.error === "string" && failure.error.trim()) {
        await markExtractionFailed(env.DB, message.jobId, failure.error.trim().slice(0, 1000));
        return;
      }
    } else {
      await response.body?.cancel();
    }
    if (!response.ok) throw new Error(`Audio extractor returned HTTP ${response.status}.`);
    if ((await getJob(env.DB, message.jobId))?.status === "extracting") {
      throw new Error("The extractor finished before any transcription was queued.");
    }
  } catch (error) {
    if ((await getJob(env.DB, message.jobId))?.status !== "extracting") return;
    if (attempt < 5) throw error;
    await markExtractionFailed(env.DB, message.jobId, error instanceof Error ? error.message : "Audio extraction failed.");
  }
}

export async function handleCreateJob(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  const contentType = request.headers.get("content-type") ?? "";

  if (contentType.includes("application/json")) {
    return handleCreateJobFromUrl(request, env, ctx);
  }

  try {
    const { chunks, expectedChunkCount } = await readUploadedChunks(request);
    const jobId = newJobId();

    await insertJob(env.DB, {
      id: jobId,
      chunkCount: expectedChunkCount,
      status: "extracting",
    });
    await storeChunks(env, jobId, chunks);
    await enqueueIfComplete(env, jobId);

    const job = await getJob(env.DB, jobId);
    return json({ job: publicJob(job!) }, 202);
  } catch (error) {
    const message = error instanceof Error ? error.message : "failed to create job";
    console.error(JSON.stringify({ event: "create_job_error", message }));
    return json({ error: message }, 400);
  }
}

/**
 * Attach extracted audio chunks to an existing `extracting` job (called by media-extractor).
 * Supports multi-batch uploads when the full Opus payload would exceed the CF body limit.
 */
export async function handleAttachChunks(
  request: Request,
  env: Env,
  jobId: string,
): Promise<Response> {
  const job = await getJob(env.DB, jobId);
  if (!job) {
    return json({ error: "job not found" }, 404);
  }
  if (job.status !== "extracting") {
    return json({ error: "job is not awaiting extraction", status: job.status }, 409);
  }

  try {
    const { chunks, expectedChunkCount } = await readUploadedChunks(request);
    if (chunks.length === 0) {
      throw new Error("no chunks provided");
    }

    if (job.chunk_count === 0) {
      await setJobStatus(env.DB, jobId, "extracting", { chunkCount: expectedChunkCount });
    } else if (job.chunk_count !== expectedChunkCount) {
      throw new Error(
        `expectedChunkCount ${expectedChunkCount} does not match job chunk_count ${job.chunk_count}`,
      );
    }

    await storeChunks(env, jobId, chunks);
    await enqueueIfComplete(env, jobId);

    const updated = await getJob(env.DB, jobId);
    return json({ job: publicJob(updated!) }, 200);
  } catch (error) {
    const message = error instanceof Error ? error.message : "failed to attach chunks";
    console.error(JSON.stringify({ event: "attach_chunks_error", jobId, message }));
    await markExtractionFailed(env.DB, jobId, message);
    return json({ error: message }, 400);
  }
}

export async function handleFailJob(request: Request, env: Env, jobId: string): Promise<Response> {
  const job = await getJob(env.DB, jobId);
  if (!job) {
    return json({ error: "job not found" }, 404);
  }
  let message = "extraction failed";
  try {
    const body = (await request.json()) as { error?: string };
    if (typeof body.error === "string" && body.error.trim()) {
      message = body.error.trim().slice(0, 1000);
    }
  } catch {
    // keep default message
  }

  if (!(await markExtractionFailed(env.DB, jobId, message))) {
    return json({ error: "job is not awaiting extraction" }, 409);
  }
  const updated = await getJob(env.DB, jobId);
  return json({ job: publicJob(updated!) });
}

export async function handleGetJob(_request: Request, env: Env, jobId: string): Promise<Response> {
  const job = await getJob(env.DB, jobId);
  if (!job) {
    return json({ error: "job not found" }, 404);
  }

  const chunks = await listChunks(env.DB, jobId);
  return json({
    job: publicJob(job),
    chunks: chunks.map((chunk) => ({
      index: chunk.chunk_index,
      offsetSeconds: chunk.offset_seconds,
      durationSeconds: chunk.duration_seconds,
      status: chunk.status,
      error: chunk.error,
    })),
  });
}

export async function handleDownloadSrt(
  _request: Request,
  env: Env,
  jobId: string,
): Promise<Response> {
  const job = await getJob(env.DB, jobId);
  if (!job) {
    return json({ error: "job not found" }, 404);
  }
  if (job.status !== "completed" || !job.srt_r2_key) {
    return json({ error: "srt not ready", status: job.status }, 409);
  }

  const object = await env.MEDIA.get(job.srt_r2_key);
  if (!object) {
    return json({ error: "srt object missing" }, 500);
  }

  return new Response(object.body, {
    status: 200,
    headers: {
      "content-type": "application/x-subrip; charset=utf-8",
      "content-disposition": `attachment; filename="${jobId}.srt"`,
    },
  });
}
