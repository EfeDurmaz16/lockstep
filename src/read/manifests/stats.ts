/**
 * .stats.yml (Stainless) and .castiron.stats.yml (OpenAI's Castiron): the endpoint count the generator was
 * configured with, the hash and URL of the spec it read. Read on 2026-11-18: together-py `.stats.yml` holds
 * `configured_endpoints: 179`; openai-go `.castiron.stats.yml` holds `openapi_spec_hash`,
 * `openapi_transformed_spec_hash`, `config_hash`, `codegen_sha`.
 */
import type { RepoView } from "../../org/repo-view.js";
import { baseName, inForeignDir, readCapped, yamlKeyLines, type Manifest, type ManifestReader } from "./types.js";

const STATS_FILES = new Set([".stats.yml", ".castiron.stats.yml"]);
const MAX_BYTES = 256 * 1024;

export const statsReader: ManifestReader = {
  kind: "stats",
  applies(_generator, entries) {
    return entries.filter((entry) => entry.type === "blob" && STATS_FILES.has(baseName(entry.path)) && !inForeignDir(entry.path)).map((entry) => entry.path);
  },
  async read(view: RepoView, path: string): Promise<Manifest | undefined> {
    const text = await readCapped(view, path, MAX_BYTES);
    if (text === undefined) return undefined;
    const keys = yamlKeyLines(text);
    const at: Record<string, number> = {};
    const manifest: Manifest = { kind: "stats", file: path, link: view.link(path), at };
    const count = keys.get("configured_endpoints");
    if (count && /^\d+$/.test(count.value)) {
      manifest.endpointCount = Number(count.value);
      at.endpointCount = count.line;
    }
    const hash = keys.get("openapi_spec_hash");
    if (hash) {
      manifest.specHash = hash.value;
      at.specHash = hash.line;
    }
    const url = keys.get("openapi_spec_url");
    if (url) {
      manifest.specUrl = url.value;
      at.specUrl = url.line;
    }
    if (manifest.endpointCount === undefined && !manifest.specHash && !manifest.specUrl) return undefined;
    return manifest;
  },
};
