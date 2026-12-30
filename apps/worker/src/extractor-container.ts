import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env";

const EXTRACTOR_PORT = 8790;
const IDLE_MS = 2 * 60_000;

export class MediaExtractorContainer extends DurableObject<Env> {
  private starting?: Promise<void>;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const container = ctx.container;
    if (container?.running) {
      void ctx.blockConcurrencyWhile(() => container.setInactivityTimeout(IDLE_MS));
    }
  }

  async fetch(request: Request): Promise<Response> {
    if (request.method !== "POST" || new URL(request.url).pathname !== "/extract-for-job") {
      return new Response("Not found", { status: 404 });
    }

    const container = this.ctx.container;
    if (!container) return new Response("Extractor container is not bound", { status: 503 });
    this.starting ??= this.startExtractor(container).finally(() => { this.starting = undefined; });
    await this.starting;
    const forwarded = new Request("http://container/extract-for-job?wait=true", request);
    forwarded.headers.delete("host");
    return container.getTcpPort(EXTRACTOR_PORT).fetch(forwarded);
  }

  private async startExtractor(container: NonNullable<DurableObjectState["container"]>): Promise<void> {
    if (!container.running) {
      container.start({
        image: container.images.base,
        instance: "standard-1",
        enableInternet: true,
      });
    }
    await container.setInactivityTimeout(IDLE_MS);
    const port = container.getTcpPort(EXTRACTOR_PORT);
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      try {
        const response = await port.fetch("http://container/health", { signal: AbortSignal.timeout(1000) });
        await response.body?.cancel();
        if (response.ok) return;
      } catch {
        // The image may be running before Uvicorn starts listening.
      }
      await scheduler.wait(250);
    }
    throw new Error("The audio extractor container did not start.");
  }
}
