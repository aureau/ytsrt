/**
 * Shared Env bindings for the youtube-srt worker.
 * Regenerate with `npm run cf-typegen -w @youtube-srt/worker` after wrangler config changes.
 */
export interface Env {
  AI: Ai;
  DB: D1Database;
  MEDIA: R2Bucket;
  JOB_QUEUE: Queue<JobQueueMessage>;
  /** Bearer token for requests from the Worker to the hosted extractor. */
  EXTRACTOR_TOKEN?: string;
  /** Device token for starting jobs through the hosted extractor. */
  YTSRT_JOB_TOKEN?: string;
  /** Base URL for the media-extractor service (local or container). */
  EXTRACTOR_URL?: string;
  /** Public base URL of this worker, sent to the extractor for chunk upload callbacks. */
  PUBLIC_BASE_URL?: string;
}

export type JobStatus = "extracting" | "queued" | "processing" | "completed" | "failed";
export type ChunkStatus = "queued" | "processing" | "completed" | "failed";

export type JobQueueMessage =
  | {
      type: "extract_job";
      jobId: string;
      url: string;
      maxSeconds?: number;
      chunkSeconds: number;
    }
  | {
      type: "transcribe_chunk";
      jobId: string;
      chunkIndex: number;
    }
  | {
      type: "finalize_job";
      jobId: string;
    };

export type JobRow = {
  id: string;
  status: JobStatus;
  error: string | null;
  chunk_count: number;
  completed_chunks: number;
  srt_r2_key: string | null;
  source_url: string | null;
  created_at: string;
  updated_at: string;
};

export type JobChunkRow = {
  job_id: string;
  chunk_index: number;
  offset_seconds: number;
  duration_seconds: number;
  status: ChunkStatus;
  r2_key: string;
  segments_r2_key: string | null;
  error: string | null;
};

export const WHISPER_MODEL = "@cf/openai/whisper-large-v3-turbo" as const;

/**
 * Bump on every worker deploy that clients must pick up.
 * Surfaced on GET /health and the X-Youtube-Srt-Version response header.
 */
export const WORKER_VERSION = "2026.12.30.3";

/** Capability flags clients can require before uploading. */
export const WORKER_FEATURES = [
  "opus-chunks",
  "batched-uploads",
  "expectedChunkCount",
] as const;

/** Default chunk length for local/ffmpeg splitting (seconds). */
export const DEFAULT_CHUNK_SECONDS = 60;
