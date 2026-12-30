import type { Env, JobChunkRow, JobRow, JobStatus } from "./env";
import { nowIso } from "./util";

export async function insertJob(
  db: D1Database,
  job: {
    id: string;
    chunkCount: number;
    status?: JobStatus;
    sourceUrl?: string | null;
  },
): Promise<void> {
  const ts = nowIso();
  const status = job.status ?? "queued";
  await db
    .prepare(
      `INSERT INTO jobs (
         id, status, error, chunk_count, completed_chunks, srt_r2_key, source_url, created_at, updated_at
       ) VALUES (?, ?, NULL, ?, 0, NULL, ?, ?, ?)`,
    )
    .bind(job.id, status, job.chunkCount, job.sourceUrl ?? null, ts, ts)
    .run();
}

export async function insertChunk(
  db: D1Database,
  chunk: {
    jobId: string;
    chunkIndex: number;
    offsetSeconds: number;
    durationSeconds: number;
    r2Key: string;
  },
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO job_chunks
         (job_id, chunk_index, offset_seconds, duration_seconds, status, r2_key, segments_r2_key, error)
       VALUES (?, ?, ?, ?, 'queued', ?, NULL, NULL)
       ON CONFLICT(job_id, chunk_index) DO NOTHING`,
    )
    .bind(
      chunk.jobId,
      chunk.chunkIndex,
      chunk.offsetSeconds,
      chunk.durationSeconds,
      chunk.r2Key,
    )
    .run();
}

export async function getJob(db: D1Database, jobId: string): Promise<JobRow | null> {
  return db.prepare(`SELECT * FROM jobs WHERE id = ?`).bind(jobId).first<JobRow>();
}

export async function getChunk(
  db: D1Database,
  jobId: string,
  chunkIndex: number,
): Promise<JobChunkRow | null> {
  return db
    .prepare(`SELECT * FROM job_chunks WHERE job_id = ? AND chunk_index = ?`)
    .bind(jobId, chunkIndex)
    .first<JobChunkRow>();
}

export async function listChunks(db: D1Database, jobId: string): Promise<JobChunkRow[]> {
  const result = await db
    .prepare(`SELECT * FROM job_chunks WHERE job_id = ? ORDER BY chunk_index ASC`)
    .bind(jobId)
    .all<JobChunkRow>();
  return result.results ?? [];
}

export async function setJobStatus(
  db: D1Database,
  jobId: string,
  status: JobStatus,
  extra: {
    error?: string | null;
    srtR2Key?: string | null;
    chunkCount?: number;
  } = {},
): Promise<void> {
  await db
    .prepare(
      `UPDATE jobs
       SET status = ?,
           error = COALESCE(?, error),
           srt_r2_key = COALESCE(?, srt_r2_key),
           chunk_count = COALESCE(?, chunk_count),
           updated_at = ?
       WHERE id = ?`,
    )
    .bind(
      status,
      extra.error ?? null,
      extra.srtR2Key ?? null,
      extra.chunkCount ?? null,
      nowIso(),
      jobId,
    )
    .run();
}

export async function setChunkProcessing(
  db: D1Database,
  jobId: string,
  chunkIndex: number,
): Promise<void> {
  await db
    .prepare(
      `UPDATE job_chunks SET status = 'processing', error = NULL WHERE job_id = ? AND chunk_index = ?`,
    )
    .bind(jobId, chunkIndex)
    .run();
  await setJobStatus(db, jobId, "processing");
}

export async function markExtractionFailed(db: D1Database, jobId: string, error: string): Promise<boolean> {
  const result = await db
    .prepare(
      `UPDATE jobs SET status = 'failed', error = ?, updated_at = ?
       WHERE id = ? AND status = 'extracting'`,
    )
    .bind(error, nowIso(), jobId)
    .run();
  return result.meta.changes > 0;
}

export async function markChunkCompleted(
  db: D1Database,
  jobId: string,
  chunkIndex: number,
  segmentsR2Key: string,
): Promise<{ completedChunks: number; chunkCount: number }> {
  const existing = await getChunk(db, jobId, chunkIndex);
  if (existing?.status === "completed") {
    const job = await getJob(db, jobId);
    if (!job) {
      throw new Error(`job ${jobId} missing after chunk complete`);
    }
    return { completedChunks: job.completed_chunks, chunkCount: job.chunk_count };
  }

  await db
    .prepare(
      `UPDATE job_chunks
       SET status = 'completed', segments_r2_key = ?, error = NULL
       WHERE job_id = ? AND chunk_index = ?`,
    )
    .bind(segmentsR2Key, jobId, chunkIndex)
    .run();

  await db
    .prepare(
      `UPDATE jobs
       SET completed_chunks = completed_chunks + 1, updated_at = ?
       WHERE id = ?`,
    )
    .bind(nowIso(), jobId)
    .run();

  const job = await getJob(db, jobId);
  if (!job) {
    throw new Error(`job ${jobId} missing after chunk complete`);
  }
  return { completedChunks: job.completed_chunks, chunkCount: job.chunk_count };
}

export async function markChunkFailed(
  db: D1Database,
  jobId: string,
  chunkIndex: number,
  error: string,
): Promise<void> {
  await db
    .prepare(
      `UPDATE job_chunks SET status = 'failed', error = ? WHERE job_id = ? AND chunk_index = ?`,
    )
    .bind(error, jobId, chunkIndex)
    .run();
  await setJobStatus(db, jobId, "failed", { error });
}

export function publicJob(job: JobRow) {
  return {
    id: job.id,
    status: job.status,
    error: job.error,
    chunkCount: job.chunk_count,
    completedChunks: job.completed_chunks,
    sourceUrl: job.source_url,
    createdAt: job.created_at,
    updatedAt: job.updated_at,
  };
}

export type { Env };
