/** Cloudflare Workers AI / network failures that are worth retrying. */
export function isTransientError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  const lower = message.toLowerCase();
  return (
    lower.includes("internal error") ||
    lower.includes("timeout") ||
    lower.includes("temporar") ||
    lower.includes("rate limit") ||
    lower.includes("429") ||
    lower.includes("502") ||
    lower.includes("503") ||
    lower.includes("504") ||
    lower.includes("network") ||
    lower.includes("fetch failed") ||
    lower.includes("overloaded")
  );
}

export class TransientTranscriptionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TransientTranscriptionError";
  }
}
