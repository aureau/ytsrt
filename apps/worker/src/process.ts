import {
  mergeChunkTranscriptions,
  segmentsToSrt,
  whisperResultToSegments,
  type TranscriptSegment,
  type WhisperTranscriptionResult,
} from "@youtube-srt/shared";
import type { Env } from "./env";
import { WHISPER_MODEL } from "./env";
import {
  getChunk,
  getJob,
  listChunks,
  markChunkCompleted,
  markChunkFailed,
  setChunkProcessing,
  setJobStatus,
} from "./db";
import { isTransientError, TransientTranscriptionError } from "./errors";
import { recordTranscriptionUsage, resolveAudioSeconds } from "./usage";
import {
  arrayBufferToBase64,
  chunkSegmentsKey,
  jobSrtKey,
} from "./util";

const AI_ATTEMPTS = 3;

async function sleep(ms: number): Promise<void> {
  const scheduler = (globalThis as { scheduler?: { wait: (ms: number) => Promise<void> } }).scheduler;
  if (scheduler?.wait) {
    await scheduler.wait(ms);
    return;
  }
  await new Promise((resolve) => setTimeout(resolve, ms));
}

export async function transcribeAudioBuffer(
  env: Env,
  audio: ArrayBuffer,
): Promise<WhisperTranscriptionResult> {
  const base64 = arrayBufferToBase64(audio);
  let lastError: unknown;

  for (let attempt = 1; attempt <= AI_ATTEMPTS; attempt += 1) {
    try {
      return (await env.AI.run(WHISPER_MODEL, {
        audio: base64,
        task: "transcribe",
      })) as WhisperTranscriptionResult;
    } catch (error) {
      lastError = error;
      const transient = isTransientError(error);
      console.error(
        JSON.stringify({
          event: "ai_run_error",
          attempt,
          transient,
          message: error instanceof Error ? error.message : String(error),
        }),
      );
      if (!transient || attempt === AI_ATTEMPTS) {
        break;
      }
      await sleep(1000 * attempt);
    }
  }

  const message = lastError instanceof Error ? lastError.message : "transcription failed";
  if (isTransientError(lastError)) {
    throw new TransientTranscriptionError(message);
  }
  throw lastError instanceof Error ? lastError : new Error(message);
}

export async function processTranscribeChunk(
  env: Env,
  jobId: string,
  chunkIndex: number,
  options: { queueAttempt?: number; maxQueueAttempts?: number } = {},
): Promise<void> {
  const queueAttempt = options.queueAttempt ?? 1;
  const maxQueueAttempts = options.maxQueueAttempts ?? 5;

  const job = await getJob(env.DB, jobId);
  if (!job) {
    console.error(JSON.stringify({ event: "chunk_missing_job", jobId, chunkIndex }));
    return;
  }
  if (job.status === "failed" || job.status === "completed") {
    return;
  }

  const chunk = await getChunk(env.DB, jobId, chunkIndex);
  if (!chunk) {
    console.error(JSON.stringify({ event: "chunk_missing_row", jobId, chunkIndex }));
    return;
  }
  if (chunk.status === "completed") {
    // keep the chain moving if a duplicate delivery arrives after success
    if (chunkIndex + 1 < job.chunk_count) {
      await env.JOB_QUEUE.send({
        type: "transcribe_chunk",
        jobId,
        chunkIndex: chunkIndex + 1,
      });
    } else if (job.completed_chunks >= job.chunk_count) {
      await env.JOB_QUEUE.send({ type: "finalize_job", jobId });
    }
    return;
  }

  await setChunkProcessing(env.DB, jobId, chunkIndex);

  try {
    const object = await env.MEDIA.get(chunk.r2_key);
    if (!object) {
      throw new Error(`missing audio object ${chunk.r2_key}`);
    }

    const audio = await object.arrayBuffer();
    const result = await transcribeAudioBuffer(env, audio);
    const segments = whisperResultToSegments(result);
    const segmentsKey = chunkSegmentsKey(jobId, chunkIndex);

    await env.MEDIA.put(segmentsKey, JSON.stringify(segments), {
      httpMetadata: { contentType: "application/json" },
    });

    const { completedChunks, chunkCount } = await markChunkCompleted(
      env.DB,
      jobId,
      chunkIndex,
      segmentsKey,
    );

    const audioSeconds = resolveAudioSeconds({
      durationSeconds: chunk.duration_seconds,
      transcriptionDuration: result.transcription_info?.duration,
      lastSegmentEnd: segments.at(-1)?.end,
    });
    await recordTranscriptionUsage(env.DB, audioSeconds);

    console.log(
      JSON.stringify({
        event: "chunk_completed",
        jobId,
        chunkIndex,
        completedChunks,
        chunkCount,
      }),
    );

    if (completedChunks >= chunkCount) {
      await env.JOB_QUEUE.send({ type: "finalize_job", jobId });
    } else {
      // serialize whisper load: one chunk in flight for long videos
      await env.JOB_QUEUE.send({
        type: "transcribe_chunk",
        jobId,
        chunkIndex: chunkIndex + 1,
      });
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "chunk transcription failed";
    const transient =
      error instanceof TransientTranscriptionError || isTransientError(error);

    console.error(
      JSON.stringify({
        event: "chunk_failed",
        jobId,
        chunkIndex,
        queueAttempt,
        maxQueueAttempts,
        transient,
        message,
      }),
    );

    if (transient && queueAttempt < maxQueueAttempts) {
      // let the queue retry this message; do not fail the whole job yet
      throw error instanceof Error ? error : new Error(message);
    }

    await markChunkFailed(env.DB, jobId, chunkIndex, message);
  }
}

export async function finalizeJob(env: Env, jobId: string): Promise<void> {
  const job = await getJob(env.DB, jobId);
  if (!job) {
    console.error(JSON.stringify({ event: "finalize_missing_job", jobId }));
    return;
  }
  if (job.status === "completed") {
    return;
  }
  if (job.status === "failed") {
    return;
  }

  const chunks = await listChunks(env.DB, jobId);
  if (chunks.length === 0) {
    await setJobStatus(env.DB, jobId, "failed", { error: "job has no chunks" });
    return;
  }

  if (chunks.some((chunk) => chunk.status !== "completed" || !chunk.segments_r2_key)) {
    // another chunk still in flight; finalize will be re-queued when the last completes
    return;
  }

  try {
    const transcriptions: Array<{ offsetSeconds: number; segments: TranscriptSegment[] }> = [];

    for (const chunk of chunks) {
      const object = await env.MEDIA.get(chunk.segments_r2_key!);
      if (!object) {
        throw new Error(`missing segments object ${chunk.segments_r2_key}`);
      }
      const segments = (await object.json()) as TranscriptSegment[];
      transcriptions.push({
        offsetSeconds: chunk.offset_seconds,
        segments,
      });
    }

    const merged = mergeChunkTranscriptions(transcriptions);
    const srt = segmentsToSrt(merged);
    const srtKey = jobSrtKey(jobId);

    await env.MEDIA.put(srtKey, srt, {
      httpMetadata: { contentType: "application/x-subrip; charset=utf-8" },
    });

    await setJobStatus(env.DB, jobId, "completed", { srtR2Key: srtKey });
    console.log(JSON.stringify({ event: "job_completed", jobId, cues: merged.length }));
  } catch (error) {
    const message = error instanceof Error ? error.message : "finalize failed";
    console.error(JSON.stringify({ event: "finalize_failed", jobId, message }));
    await setJobStatus(env.DB, jobId, "failed", { error: message });
  }
}
