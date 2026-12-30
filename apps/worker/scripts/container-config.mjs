import { readFile, writeFile } from "node:fs/promises";

const base = new URL("../wrangler.jsonc", import.meta.url);
const destination = new URL("../wrangler.containers.generated.json", import.meta.url);
const config = JSON.parse(await readFile(base, "utf8"));
const extractor = "MediaExtractorContainer";

config.containers = [{
  class_name: extractor,
  scheduling_policy: "durable_object",
  images: { base: { dockerfile: "../../services/media-extractor/Dockerfile" } },
}];
config.durable_objects = { bindings: [{ name: "MEDIA_EXTRACTOR", class_name: extractor }] };
config.exports = { [extractor]: { type: "durable-object", storage: "sqlite" } };

await writeFile(destination, JSON.stringify(config, null, 2) + "\n");
