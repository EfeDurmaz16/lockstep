import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { GateSpec } from "./types.js";

export function sha256Hex(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Where a spec lives in the cache. Named by content, so two runs never disagree about a file. */
export function cachePath(cacheDir: string, sha256: string, format: "json" | "yaml"): string {
  return join(cacheDir, `${sha256}.${format}`);
}

export interface FetchOptions {
  attempts?: number;
  timeoutMs?: number;
  fetcher?: typeof fetch;
}

/** GET a public URL with retries. No credentials, no cookies, no custom headers beyond a generic agent. */
export async function fetchBytes(url: string, options: FetchOptions = {}): Promise<Buffer> {
  const attempts = options.attempts ?? 3;
  const fetcher = options.fetcher ?? fetch;
  let last: unknown;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const response = await fetcher(url, {
        redirect: "follow",
        headers: { "user-agent": "lockstep-corpus-gate", accept: "application/json, application/yaml, text/yaml, */*" },
        signal: AbortSignal.timeout(options.timeoutMs ?? 120_000),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return Buffer.from(await response.arrayBuffer());
    } catch (error) {
      last = error;
      if (attempt < attempts) await new Promise((done) => setTimeout(done, 500 * 2 ** attempt));
    }
  }
  throw new Error(`fetch ${url} failed after ${attempts} attempts: ${last instanceof Error ? last.message : String(last)}`);
}

/** Write a cache entry atomically so a killed run never leaves a truncated spec under a valid name. */
export function writeCache(cacheDir: string, sha256: string, format: "json" | "yaml", bytes: Uint8Array): string {
  mkdirSync(cacheDir, { recursive: true });
  const path = cachePath(cacheDir, sha256, format);
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, bytes);
  renameSync(temporary, path);
  return path;
}

export type Materialized =
  | { ok: true; path: string; cached: boolean }
  | { ok: false; class: "input-fetch" | "input-hash"; detail: string };

/**
 * Put the exact pinned bytes on disk. A cache hit is re-hashed, because a cache that
 * drifted is the same lie as an upstream that drifted. A fetched body that disagrees
 * with the pin is never cached and never run.
 */
export async function materialize(spec: GateSpec, cacheDir: string, options: FetchOptions = {}): Promise<Materialized> {
  const path = cachePath(cacheDir, spec.sha256, spec.format);
  if (existsSync(path) && sha256Hex(readFileSync(path)) === spec.sha256) return { ok: true, path, cached: true };
  let bytes: Buffer;
  try {
    bytes = await fetchBytes(spec.url, options);
  } catch (error) {
    return { ok: false, class: "input-fetch", detail: error instanceof Error ? error.message : String(error) };
  }
  const actual = sha256Hex(bytes);
  if (actual !== spec.sha256) {
    return {
      ok: false,
      class: "input-hash",
      detail: `upstream bytes changed: expected sha256 ${spec.sha256.slice(0, 12)}, got ${actual.slice(0, 12)} (${bytes.byteLength} bytes); re-pin with corpus:gate pin`,
    };
  }
  return { ok: true, path: writeCache(cacheDir, spec.sha256, spec.format, bytes), cached: false };
}
