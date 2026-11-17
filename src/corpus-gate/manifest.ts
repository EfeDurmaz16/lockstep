import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { GateCandidate, GateManifest, GateSpec, Selection, SizeBand } from "./types.js";

const ID = /^[a-z0-9][a-z0-9-]*$/;
const SHA256 = /^[0-9a-f]{64}$/;
const COMMIT = /^[0-9a-f]{40}$/;
/** Same rule as ARCHIVE_URL in pin.ts: a fixed 14-digit capture, raw (`id_`), so it never moves. */
const ARCHIVE = /^https:\/\/web\.archive\.org\/web\/\d{14}id_\/https?:\/\/.+$/;
const BANDS = new Set<SizeBand>(["small", "medium", "large", "huge"]);

/** Size bands by fetched bytes. Large and huge specs get longer timeouts and more pool slots. */
export function sizeBand(bytes: number): SizeBand {
  if (bytes < 100_000) return "small";
  if (bytes < 1_000_000) return "medium";
  if (bytes < 5_000_000) return "large";
  return "huge";
}

function fail(path: string, message: string): never {
  throw new Error(`${path}: ${message}`);
}

function text(value: unknown, field: string, where: string): string {
  if (typeof value !== "string" || value.trim() === "") fail(where, `${field} must be a non-empty string`);
  return value;
}

/** Parse and validate a manifest. Every rule here is one the runner relies on. */
export function parseManifest(raw: unknown, where = "manifest"): GateManifest {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) fail(where, "must be an object");
  const value = raw as Record<string, unknown>;
  if (value.format !== 1) fail(where, "format must be 1");
  const version = text(value.version, "version", where);
  const pinnedAt = text(value.pinnedAt, "pinnedAt", where);
  if (!Array.isArray(value.specs) || value.specs.length === 0) fail(where, "specs must be a non-empty array");
  const seen = new Set<string>();
  const specs = value.specs.map((entry, index): GateSpec => {
    const at = `${where} specs[${index}]`;
    if (!entry || typeof entry !== "object") fail(at, "must be an object");
    const spec = entry as Record<string, unknown>;
    const id = text(spec.id, "id", at);
    if (!ID.test(id)) fail(at, `id ${JSON.stringify(id)} must be kebab-case`);
    if (seen.has(id)) fail(at, `duplicate id ${id}`);
    seen.add(id);
    const url = text(spec.url, "url", at);
    if (!/^https:\/\//.test(url)) fail(at, "url must be https");
    const pin = spec.pin;
    if (pin !== "commit" && pin !== "archive" && pin !== "content") fail(at, "pin must be commit, archive or content");
    if (pin === "commit") {
      if (typeof spec.commit !== "string" || !COMMIT.test(spec.commit)) fail(at, "a commit pin needs a 40-hex commit");
      if (!url.includes(spec.commit)) fail(at, "a commit pin must embed the commit in its url");
    } else if (spec.commit !== undefined) {
      fail(at, `a ${pin} pin must not carry a commit`);
    }
    if (pin === "archive") {
      if (!ARCHIVE.test(url)) fail(at, "an archive pin must be a web.archive.org/web/<14-digit timestamp>id_/ capture url");
      if (typeof spec.source !== "string" || !/^https:\/\//.test(spec.source)) fail(at, "an archive pin needs the https source url it captured");
    } else if (spec.source !== undefined) {
      fail(at, `a ${pin} pin must not carry a source`);
    }
    const sha256 = text(spec.sha256, "sha256", at);
    if (!SHA256.test(sha256)) fail(at, "sha256 must be 64 lowercase hex characters");
    if (typeof spec.bytes !== "number" || !Number.isSafeInteger(spec.bytes) || spec.bytes <= 0) fail(at, "bytes must be a positive integer");
    const band = spec.band as SizeBand;
    if (!BANDS.has(band)) fail(at, "band must be small, medium, large or huge");
    if (band !== sizeBand(spec.bytes)) fail(at, `band ${band} disagrees with ${spec.bytes} bytes`);
    if (spec.format !== "json" && spec.format !== "yaml") fail(at, "format must be json or yaml");
    if (spec.smoke !== undefined && spec.smoke !== true) fail(at, "smoke must be true when present");
    return {
      id,
      name: text(spec.name, "name", at),
      url,
      pin,
      ...(pin === "commit" ? { commit: spec.commit as string } : {}),
      ...(pin === "archive" ? { source: spec.source as string } : {}),
      sha256,
      bytes: spec.bytes,
      band,
      format: spec.format,
      openapi: text(spec.openapi, "openapi", at),
      category: text(spec.category, "category", at),
      license: text(spec.license, "license", at),
      ...(spec.smoke ? { smoke: true as const } : {}),
      ...(typeof spec.why === "string" ? { why: spec.why } : {}),
    };
  });
  return { format: 1, version, pinnedAt, specs };
}

export function loadManifest(path: string): { manifest: GateManifest; sha256: string } {
  const bytes = readFileSync(path);
  return { manifest: parseManifest(JSON.parse(bytes.toString("utf8")), path), sha256: createHash("sha256").update(bytes).digest("hex") };
}

export function parseCandidates(raw: unknown, where = "candidates"): GateCandidate[] {
  if (!raw || typeof raw !== "object" || !Array.isArray((raw as { candidates?: unknown }).candidates)) {
    fail(where, "must be an object with a candidates array");
  }
  const seen = new Set<string>();
  return (raw as { candidates: unknown[] }).candidates.map((entry, index) => {
    const at = `${where} candidates[${index}]`;
    const value = entry as Record<string, unknown>;
    const id = text(value.id, "id", at);
    if (!ID.test(id)) fail(at, `id ${JSON.stringify(id)} must be kebab-case`);
    if (seen.has(id)) fail(at, `duplicate id ${id}`);
    seen.add(id);
    return {
      id,
      name: text(value.name, "name", at),
      url: text(value.url, "url", at),
      category: text(value.category, "category", at),
      ...(typeof value.why === "string" ? { why: value.why } : {}),
      ...(value.smoke === true ? { smoke: true as const } : {}),
    };
  });
}

/**
 * Split specs into `total` shards with balanced bytes. Greedy largest-first onto the
 * lightest shard, ties broken by id, so every shard of every runner agrees.
 */
export function shardOf(specs: GateSpec[], index: number, total: number): GateSpec[] {
  if (!Number.isSafeInteger(total) || total < 1 || !Number.isSafeInteger(index) || index < 0 || index >= total) {
    throw new Error(`shard ${index + 1}/${total} is out of range`);
  }
  const loads = Array.from({ length: total }, () => 0);
  const owner = new Map<string, number>();
  const order = [...specs].sort((a, b) => b.bytes - a.bytes || a.id.localeCompare(b.id));
  for (const spec of order) {
    let best = 0;
    for (let i = 1; i < total; i += 1) if ((loads[i] ?? 0) < (loads[best] ?? 0)) best = i;
    loads[best] = (loads[best] ?? 0) + spec.bytes;
    owner.set(spec.id, best);
  }
  return specs.filter((spec) => owner.get(spec.id) === index);
}

/** Resolve `--smoke`, `--only a,b` or `--shard i/n` into the specs to run and the recorded selection. */
export function select(
  manifest: GateManifest,
  options: { smoke?: boolean; only?: string[]; shard?: { index: number; total: number } },
): { specs: GateSpec[]; selection: Selection } {
  const chosen = [options.smoke, options.only !== undefined, options.shard !== undefined].filter(Boolean).length;
  if (chosen > 1) throw new Error("choose at most one of --smoke, --only and --shard");
  if (options.smoke) {
    const specs = manifest.specs.filter((spec) => spec.smoke);
    if (specs.length === 0) throw new Error("the manifest marks no smoke specs");
    return { specs, selection: { mode: "smoke", ids: specs.map((spec) => spec.id) } };
  }
  if (options.only) {
    if (options.only.length === 0) throw new Error("--only names no corpus ids");
    const known = new Map(manifest.specs.map((spec) => [spec.id, spec]));
    const unknown = options.only.filter((id) => !known.has(id));
    if (unknown.length) throw new Error(`unknown corpus ids: ${unknown.join(", ")}`);
    const specs = manifest.specs.filter((spec) => options.only?.includes(spec.id));
    return { specs, selection: { mode: "only", ids: specs.map((spec) => spec.id) } };
  }
  if (options.shard) {
    const specs = shardOf(manifest.specs, options.shard.index, options.shard.total);
    return { specs, selection: { mode: "shard", ids: specs.map((spec) => spec.id), shard: options.shard } };
  }
  return { specs: manifest.specs, selection: { mode: "full", ids: manifest.specs.map((spec) => spec.id) } };
}

export function parseShard(raw: string): { index: number; total: number } {
  const match = /^(\d+)\/(\d+)$/.exec(raw);
  const ordinal = Number(match?.[1]);
  const total = Number(match?.[2]);
  if (!match || total < 1 || ordinal < 1 || ordinal > total) throw new Error(`--shard expects i/n with 1 <= i <= n, got ${raw}`);
  return { index: ordinal - 1, total };
}
