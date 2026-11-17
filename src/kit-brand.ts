/**
 * The customer's names in shipped docs. A kit documents the API's product, never
 * the generator: env vars are `<PRODUCT>_API_KEY` and `<PRODUCT>_BASE_URL`, the
 * product is the spec's own title.
 */
import type { ApiIR, AuthScheme } from "./ir.js";

export interface KitBrand {
  /** The product name: the spec title without trailing "API", "REST API", "Documentation". */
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

const TRAILING_NOISE = new Set(["api", "apis", "rest", "http", "documentation", "docs", "reference", "specification", "spec", "openapi"]);

/** "Vercel" for "Vercel API", "ElevenLabs" for "ElevenLabs API Documentation", so docs can say "the Vercel API". */
export function productNameFor(title: string): string {
  const words = title.trim().split(/\s+/).filter(Boolean);
  while (words.length > 1 && TRAILING_NOISE.has(words.at(-1)!.toLowerCase())) words.pop();
  return words.join(" ") || "API";
}

export function kitBrand(api: ApiIR): KitBrand {
  const envPrefix = envPrefixFor(api.name);
  return {
    product: productNameFor(api.name),
    envPrefix,
    apiKeyEnv: `${envPrefix}_API_KEY`,
    baseUrlEnv: `${envPrefix}_BASE_URL`,
  };
}

/**
 * The credential the docs teach. The global scheme when the spec declares one.
 * Otherwise the scheme most operations require on their own (Vercel declares
 * security per operation only), so a README never says "no authentication" for
 * an API that wants a key on every call.
 */
export function docsAuthScheme(api: ApiIR): AuthScheme {
  const global = api.authScheme ?? { kind: api.auth };
  if (global.kind !== "none") return global;
  const counts = new Map<string, number>();
  for (const resource of api.resources) {
    for (const op of resource.operations) {
      const single = (op.authRequirements ?? []).find((alternative) =>
        alternative.schemes.length === 1 && api.authSchemes?.[alternative.schemes[0]!.name]?.kind !== undefined
          && api.authSchemes[alternative.schemes[0]!.name]!.kind !== "none");
      if (single) counts.set(single.schemes[0]!.name, (counts.get(single.schemes[0]!.name) ?? 0) + 1);
    }
  }
  let best: string | undefined;
  for (const [name, count] of counts) if (best === undefined || count > counts.get(best)!) best = name;
  return (best && api.authSchemes?.[best]) || global;
}
