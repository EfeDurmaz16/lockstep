/**
 * Lock format 1, as `lockstep generate` wrote it before format 2 (design-pr3
 * 3.11): the types and the reader, moved out of src/lockfile.ts unchanged.
 * Format 2 (src/lock/v2.ts) reads a format 1 file through parseLockfileV1 and
 * migrates it with migrateLockV1. Nothing here writes a lock.
 *
 * Unit key `op:METHOD path id`; `alias: { js?, py? }` is the member name the
 * TypeScript and Python collision ladders settled on.
 */
import type { LockDocs } from "./v2.js";

export const LOCK_FORMAT_V1 = 1 as const;

export type LockUnitKindV1 = "operation" | "type" | "field";

export interface LockUnitV1 {
  kind: LockUnitKindV1;
  key: string;
  sourceHash: string;
  resource?: string;
  /** The resource chain the unit was emitted under, `["inboxes", "threads"]`. Absent on locks written before resources nested. */
  resourcePath?: string[];
  method?: string;
  /** The final surface alias per language: what the collision ladder settled
   *  on. Pinned so a regenerate never renames an established member. */
  alias?: { js?: string; py?: string };
  httpMethod?: string;
  path?: string;
  docs?: LockDocs;
  polishVersion: string;
  modelId: string;
  promptHash: string;
}

export interface LockfileV1 {
  format: typeof LOCK_FORMAT_V1;
  polishVersion: string;
  modelId: string;
  promptHash: string;
  units: Record<string, LockUnitV1>;
}

export function parseLockfileV1(raw: unknown): LockfileV1 {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("lockfile must be an object");
  }
  const rec = raw as Record<string, unknown>;
  if (rec.format !== LOCK_FORMAT_V1) {
    throw new Error(`unsupported lockfile format ${String(rec.format)}`);
  }
  if (typeof rec.polishVersion !== "string" || typeof rec.modelId !== "string" || typeof rec.promptHash !== "string") {
    throw new Error("lockfile missing polishVersion, modelId, or promptHash");
  }
  if (!rec.units || typeof rec.units !== "object" || Array.isArray(rec.units)) {
    throw new Error("lockfile units must be an object");
  }
  const units: Record<string, LockUnitV1> = {};
  for (const [key, value] of Object.entries(rec.units as Record<string, unknown>)) {
    units[key] = parseUnit(key, value);
  }
  return {
    format: LOCK_FORMAT_V1,
    polishVersion: rec.polishVersion,
    modelId: rec.modelId,
    promptHash: rec.promptHash,
    units,
  };
}

function parseUnit(key: string, raw: unknown): LockUnitV1 {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`lockfile unit ${key} must be an object`);
  }
  const rec = raw as Record<string, unknown>;
  if (rec.kind !== "operation" && rec.kind !== "type" && rec.kind !== "field") {
    throw new Error(`lockfile unit ${key} has invalid kind`);
  }
  if (typeof rec.sourceHash !== "string" || !rec.sourceHash) {
    throw new Error(`lockfile unit ${key} missing sourceHash`);
  }
  if (typeof rec.polishVersion !== "string" || typeof rec.modelId !== "string" || typeof rec.promptHash !== "string") {
    throw new Error(`lockfile unit ${key} missing polishVersion, modelId, or promptHash`);
  }
  return {
    kind: rec.kind,
    key: typeof rec.key === "string" ? rec.key : key,
    sourceHash: rec.sourceHash,
    resource: typeof rec.resource === "string" ? rec.resource : undefined,
    resourcePath:
      Array.isArray(rec.resourcePath) && rec.resourcePath.length > 0 && rec.resourcePath.every((part) => typeof part === "string" && part)
        ? (rec.resourcePath as string[])
        : undefined,
    method: typeof rec.method === "string" ? rec.method : undefined,
    alias:
      rec.alias && typeof rec.alias === "object" && !Array.isArray(rec.alias)
        ? {
            js: typeof (rec.alias as Record<string, unknown>).js === "string" ? ((rec.alias as Record<string, unknown>).js as string) : undefined,
            py: typeof (rec.alias as Record<string, unknown>).py === "string" ? ((rec.alias as Record<string, unknown>).py as string) : undefined,
          }
        : undefined,
    httpMethod: typeof rec.httpMethod === "string" ? rec.httpMethod : undefined,
    path: typeof rec.path === "string" ? rec.path : undefined,
    docs: parseLockDocs(rec.docs),
    polishVersion: rec.polishVersion,
    modelId: rec.modelId,
    promptHash: rec.promptHash,
  };
}

/** Docs of a lock unit, shared by formats 1 and 2: string fields kept, anything else dropped. */
export function parseLockDocs(raw: unknown): LockDocs | undefined {
  if (raw === undefined) return undefined;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("lockfile docs must be an object");
  }
  const rec = raw as Record<string, unknown>;
  const params =
    rec.params && typeof rec.params === "object" && !Array.isArray(rec.params)
      ? Object.fromEntries(
          Object.entries(rec.params as Record<string, unknown>).filter(([, value]) => typeof value === "string") as Array<
            [string, string]
          >,
        )
      : undefined;
  return {
    summary: typeof rec.summary === "string" ? rec.summary : undefined,
    description: typeof rec.description === "string" ? rec.description : undefined,
    params,
    returns: typeof rec.returns === "string" ? rec.returns : undefined,
    example: typeof rec.example === "string" ? rec.example : undefined,
  };
}
