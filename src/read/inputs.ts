// What a source says about itself before any code is read: which generator wrote it, and the
// answer keys it ships (an embedded spec, an endpoint table, a method reference, a stats file).
// The one adapter over PR 2's generator detector (./dialects/fingerprint.ts) and manifest readers
// (./manifests/): no other file in src/read imports them. No function here throws: a detector or
// reader failure reads the source as hand-written, with no key.
import { asVerb, type HttpVerb } from "../match/route.js";
import { localRepoView, type RepoView } from "../org/repo-view.js";
import { detectGenerator, type GeneratorFingerprint } from "./dialects/fingerprint.js";
import { readManifests, type Manifest, type ManifestKind } from "./manifests/index.js";
import type { AnswerKeyResult, SourceRef } from "./model.js";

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

/**
 * PR 2's manifest kinds as answer-key kinds. Stainless's api.md lists each method with its verb and path
 * (`<code title="get /files">client.files.list()</code>`): a method reference, as Fern's reference.md is.
 */
const KEY_KIND: Readonly<Record<ManifestKind, AnswerKeyResult["kind"]>> = {
  stats: "stats-file",
  apimd: "method-reference",
  "gen-lock": "stats-file",
  "embedded-spec": "embedded-spec",
  "readme-table": "endpoint-table",
  "fern-reference": "method-reference",
  "version-header": "spec-url",
};

/**
 * The fingerprint each GeneratorInfo came from and the view it was read through, so answerKeysOf neither
 * detects nor lists the folder twice. Keyed by object: nothing goes stale.
 */
const DETECTED = new WeakMap<GeneratorInfo, { fingerprint: GeneratorFingerprint; view: RepoView }>();

/**
 * PR 4's view of a fingerprint: undefined when nothing was found ("none", or "unknown" on a truncated tree, both
 * with confidence "none"), "unknown" for a generator without a pack id (liblab, smithy, in-house). Only the
 * primary generator is kept; `also` (a second generator in a subfolder) is not read by any pack yet.
 */
export function generatorFromFingerprint(fingerprint: GeneratorFingerprint): GeneratorInfo | undefined {
  if (fingerprint.generator === "none" || fingerprint.confidence === "none") return undefined;
  return {
    name: KNOWN.has(fingerprint.generator) ? (fingerprint.generator as GeneratorId) : "unknown",
    ...(fingerprint.version ? { version: fingerprint.version } : {}),
    evidence: fingerprint.markers.map((marker) => ({ file: marker.path, line: marker.line ?? 1 })),
  };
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

/** The keys of every manifest that states rows or a count. */
async function keysOf(view: RepoView, fingerprint: GeneratorFingerprint): Promise<AnswerKey[]> {
  const { manifests } = await readManifests(view, fingerprint);
  return manifests.map(answerKeyFromManifest).filter((key): key is AnswerKey => key !== undefined);
}

/**
 * The listing PR 2's detector gets a second time when it found no generator: only source files of 1 KiB or more,
 * declarations and maps left out. The detector samples the smallest source files for a generator header, and a
 * published npm build's smallest files are re-export stubs and .d.ts files with none: openai 7.57.0, every .js
 * file headed "File generated from our OpenAPI spec by Castiron", was read as hand-written, so its runtime rows
 * stayed off and the read took 95 s for 1 request. A core change request asks the detector to sample past them.
 */
function substantialSources(view: RepoView): RepoView {
  return {
    repo: view.repo,
    mode: view.mode,
    truncated: view.truncated,
    read: (path, options) => view.read(path, options),
    link: (path, line) => view.link(path, line),
    list: async () => (await view.list()).filter((entry) => entry.type === "blob" && SAMPLED_SOURCE.test(entry.path) && !/\.d\.[cm]?ts$/.test(entry.path) && (entry.size ?? 0) >= 1024),
  };
}

const SAMPLED_SOURCE = /\.(?:[cm]?[jt]sx?|py|go|rb|php|java|kt|cs)$/;

/** PR 2's fingerprint of the folder, looked at again over its substantial source files when the first finds nothing. */
async function fingerprintOf(view: RepoView): Promise<GeneratorFingerprint> {
  const first = await detectGenerator(view);
  if (generatorFromFingerprint(first)) return first;
  const second = await detectGenerator(substantialSources(view));
  return generatorFromFingerprint(second) ? second : first;
}

/** The generator that wrote the source, from PR 2's detector. Undefined for a hand-written source or a detector failure. */
export async function generatorOf(root: string): Promise<GeneratorInfo | undefined> {
  try {
    const view = localRepoView(root);
    const fingerprint = await fingerprintOf(view);
    const info = generatorFromFingerprint(fingerprint);
    if (info) DETECTED.set(info, { fingerprint, view });
    return info;
  } catch {
    return undefined;
  }
}

/** The answer keys the source ships, from PR 2's manifest readers. A reader failure gives no key, never a throw. */
export async function answerKeysOf(root: string, generator: GeneratorInfo | undefined): Promise<AnswerKey[]> {
  try {
    const known = generator ? DETECTED.get(generator) : undefined;
    const view = known?.view ?? localRepoView(root);
    return await keysOf(view, known?.fingerprint ?? (await fingerprintOf(view)));
  } catch {
    return [];
  }
}

/** Both at once over one listing of the folder: the generator and the answer keys. Never throws. */
export async function inputsOf(root: string): Promise<{ generator: GeneratorInfo | undefined; answerKeys: AnswerKey[] }> {
  let view: RepoView;
  let fingerprint: GeneratorFingerprint;
  try {
    view = localRepoView(root);
    fingerprint = await fingerprintOf(view);
  } catch {
    return { generator: undefined, answerKeys: [] };
  }
  const generator = generatorFromFingerprint(fingerprint);
  try {
    return { generator, answerKeys: await keysOf(view, fingerprint) };
  } catch {
    return { generator, answerKeys: [] };
  }
}
