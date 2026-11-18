// What a source says about itself before any code is read: which generator wrote it, and the
// answer keys it ships (an embedded spec, an endpoint table, a method reference, a stats file).
// The one adapter over PR 2's generator detector and manifest readers: no other file in src/read
// imports them. Until PR 2's manifest stage is merged they come from ./pr2-seam.js, whose stubs find
// nothing, so every source is read as hand-written and no answer key is used. Neither function
// throws: a detector or reader failure reads the source as hand-written, with no key.
import { basename, resolve } from "node:path";
import { asVerb, type HttpVerb } from "../match/route.js";
import type { AnswerKeyResult, SourceRef } from "./model.js";
// After PR 2's O2 stage merges, these three lines replace the pr2-seam import:
//   import { detectGenerator, type GeneratorFingerprint } from "./dialects/fingerprint.js";
//   import { readManifests, type Manifest, type ManifestKind } from "./manifests/index.js";
//   import { checkoutRepoView } from "../org/repo-view.js";
import { checkoutRepoView, detectGenerator, readManifests, type GeneratorFingerprint, type Manifest, type ManifestKind } from "./pr2-seam.js";

export type GeneratorId =
  | "speakeasy"
  | "fern"
  | "stainless"
  | "castiron"
  | "openapi-generator"
  | "swagger-codegen"
  | "kiota"
  | "autorest"
  | "apimatic"
  | "go-swagger"
  | "oapi-codegen"
  | "ogen"
  | "hey-api"
  | "stone";

export interface GeneratorInfo {
  name: GeneratorId | "unknown";
  version?: string;
  evidence: SourceRef[];
}

export interface AnswerKey {
  kind: AnswerKeyResult["kind"];
  source: string;
  operations: Array<{ verb: HttpVerb; path: string; operationId?: string }>;
  /** The number of operations the key states when it lists no verb and path rows (a stats file's endpoint count, a method list). */
  count?: number;
}

const KNOWN: ReadonlySet<string> = new Set<GeneratorId>(["speakeasy", "fern", "stainless", "castiron", "openapi-generator", "swagger-codegen", "kiota", "autorest", "apimatic", "go-swagger", "oapi-codegen", "ogen", "hey-api", "stone"]);

/** PR 2's manifest kinds as answer-key kinds. */
const KEY_KIND: Readonly<Record<ManifestKind, AnswerKeyResult["kind"]>> = {
  stats: "stats-file",
  apimd: "endpoint-table",
  "gen-lock": "stats-file",
  "embedded-spec": "embedded-spec",
  "readme-table": "endpoint-table",
  "fern-reference": "method-reference",
  "version-header": "spec-url",
};

/** The fingerprint each GeneratorInfo came from, so answerKeysOf does not detect twice. Keyed by object: nothing goes stale. */
const FINGERPRINTS = new WeakMap<GeneratorInfo, GeneratorFingerprint>();

/** A read-only view of a local folder in PR 2's RepoView shape. */
function localView(root: string): ReturnType<typeof checkoutRepoView> {
  const dir = resolve(root);
  const name = basename(dir);
  return checkoutRepoView({ repo: `local/${name}`, sha: "", dir, cached: false, bytes: 0 }, { host: "github.com", owner: "local", name, sha: "", defaultBranch: "" });
}

/** PR 4's view of a fingerprint: undefined when nothing was found, "unknown" for a generator without a pack id. */
export function generatorFromFingerprint(fingerprint: GeneratorFingerprint): GeneratorInfo | undefined {
  if (fingerprint.generator === "none" || fingerprint.confidence === "none") return undefined;
  const info: GeneratorInfo = {
    name: KNOWN.has(fingerprint.generator) ? (fingerprint.generator as GeneratorId) : "unknown",
    ...(fingerprint.version ? { version: fingerprint.version } : {}),
    evidence: fingerprint.markers.map((marker) => ({ file: marker.path, line: marker.line ?? 1 })),
  };
  FINGERPRINTS.set(info, fingerprint);
  return info;
}

/** One manifest as an answer key: its verb and path rows, else the count it states; undefined when it states neither. */
export function answerKeyFromManifest(manifest: Manifest): AnswerKey | undefined {
  const seen = new Set<string>();
  const operations: AnswerKey["operations"] = [];
  for (const row of manifest.operations ?? []) {
    const verb = asVerb(row.verb);
    const path = row.path.trim();
    if (!verb || !path) continue;
    const key = `${verb} ${path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    operations.push({ verb, path, ...(row.operationId ? { operationId: row.operationId } : {}) });
  }
  if (operations.length) return { kind: KEY_KIND[manifest.kind], source: manifest.file, operations };
  if (manifest.endpointCount !== undefined && manifest.endpointCount > 0) return { kind: "stats-file", source: manifest.file, operations: [], count: manifest.endpointCount };
  const listed = manifest.operations?.length ?? 0;
  if (listed > 0) return { kind: KEY_KIND[manifest.kind], source: manifest.file, operations: [], count: listed };
  return undefined;
}

/** The generator that wrote the source, from PR 2's detector. Undefined for a hand-written source or a detector failure. */
export async function generatorOf(root: string): Promise<GeneratorInfo | undefined> {
  try {
    return generatorFromFingerprint(await detectGenerator(localView(root)));
  } catch {
    return undefined;
  }
}

/** The answer keys the source ships, from PR 2's manifest readers. A reader failure gives no key, never a throw. */
export async function answerKeysOf(root: string, generator: GeneratorInfo | undefined): Promise<AnswerKey[]> {
  try {
    const view = localView(root);
    const detected = (generator && FINGERPRINTS.get(generator)) ?? (await detectGenerator(view));
    const { manifests } = await readManifests(view, detected);
    return manifests.map(answerKeyFromManifest).filter((key): key is AnswerKey => key !== undefined);
  } catch {
    return [];
  }
}
