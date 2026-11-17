/**
 * The customer's names in shipped docs. A kit documents the API's product, never
 * the generator: env vars are `<PRODUCT>_API_KEY` and `<PRODUCT>_BASE_URL`, the
 * product is the spec's own title.
 */
import type { ApiIR } from "./ir.js";

export interface KitBrand {
  /** The API's own name, as the spec titles it. */
  readonly product: string;
  /** `HARBOR` for `Harbor`, `ELEVENLABS` for `ElevenLabs API Documentation`. */
  readonly envPrefix: string;
  readonly apiKeyEnv: string;
  readonly baseUrlEnv: string;
}

const TITLE_NOISE = new Set(["api", "apis", "rest", "http", "documentation", "docs", "reference", "specification", "spec", "openapi", "platform", "service", "web", "the", "v1", "v2", "v3"]);

export function envPrefixFor(name: string): string {
  const words = name
    .normalize("NFKD")
    .replace(/[^\x20-\x7e]/g, "")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean);
  const kept = words.filter((word) => !TITLE_NOISE.has(word.toLowerCase()));
  const chosen = (kept.length ? kept : words).slice(0, 3).join("_").toUpperCase();
  if (!chosen) return "API";
  return /^[0-9]/.test(chosen) ? `API_${chosen}` : chosen;
}

export function kitBrand(api: ApiIR): KitBrand {
  const envPrefix = envPrefixFor(api.name);
  return {
    product: api.name.trim() || "API",
    envPrefix,
    apiKeyEnv: `${envPrefix}_API_KEY`,
    baseUrlEnv: `${envPrefix}_BASE_URL`,
  };
}
