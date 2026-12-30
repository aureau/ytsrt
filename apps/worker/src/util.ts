export function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function newJobId(): string {
  return crypto.randomUUID();
}

export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function chunkAudioKey(jobId: string, chunkIndex: number): string {
  return `jobs/${jobId}/chunks/${chunkIndex}`;
}

export function chunkSegmentsKey(jobId: string, chunkIndex: number): string {
  return `jobs/${jobId}/chunks/${chunkIndex}.segments.json`;
}

export function jobSrtKey(jobId: string): string {
  return `jobs/${jobId}/result.srt`;
}
