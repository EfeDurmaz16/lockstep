import { createHash } from "node:crypto";

export const LOCKFILE_NAME = "lockstep.lock";
export const LOCKFILE_FORMAT = 1 as const;

export type LockUnitKind = "operation" | "type" | "field";

export interface LockDocs {
  summary?: string;
  description?: string;
  params?: Record<string, string>;
  returns?: string;
  example?: string;
}

export interface LockUnit {
  kind: LockUnitKind;
  key: string;
  sourceHash: string;
  resource?: string;
  method?: string;
  httpMethod?: string;
  path?: string;
  docs?: LockDocs;
  polishVersion: string;
  modelId: string;
  promptHash: string;
}

export interface Lockfile {
  format: typeof LOCKFILE_FORMAT;
  polishVersion: string;
  modelId: string;
  promptHash: string;
  units: Record<string, LockUnit>;
}

export function emptyPolishFields(): { polishVersion: ""; modelId: ""; promptHash: "" } {
  return { polishVersion: "", modelId: "", promptHash: "" };
}

export function hashSource(value: unknown): string {
  const payload = typeof value === "string" ? value : JSON.stringify(value);
  return createHash("sha256").update(payload).digest("hex");
}

export function operationUnitKey(method: string, path: string, id: string): string {
  return `op:${method.toUpperCase()} ${path} ${id}`;
}

export function typeUnitKey(name: string): string {
  return `type:${name}`;
}

export function fieldUnitKey(typeName: string, field: string): string {
  return `field:${typeName}.${field}`;
}

export function shouldReuse(unit: LockUnit, sourceHash: string): boolean {
  return unit.sourceHash === sourceHash;
}

export function emptyLockfile(): Lockfile {
  return {
    format: LOCKFILE_FORMAT,
    ...emptyPolishFields(),
    units: {},
  };
}

export function parseLockfile(raw: unknown): Lockfile {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("lockfile must be an object");
  }
  const rec = raw as Record<string, unknown>;
  if (rec.format !== LOCKFILE_FORMAT) {
    throw new Error(`unsupported lockfile format ${String(rec.format)}`);
  }
  if (typeof rec.polishVersion !== "string" || typeof rec.modelId !== "string" || typeof rec.promptHash !== "string") {
    throw new Error("lockfile missing polishVersion, modelId, or promptHash");
  }
  if (!rec.units || typeof rec.units !== "object" || Array.isArray(rec.units)) {
    throw new Error("lockfile units must be an object");
  }
  const units: Record<string, LockUnit> = {};
  for (const [key, value] of Object.entries(rec.units as Record<string, unknown>)) {
    units[key] = parseUnit(key, value);
  }
  return {
    format: LOCKFILE_FORMAT,
    polishVersion: rec.polishVersion,
    modelId: rec.modelId,
    promptHash: rec.promptHash,
    units,
  };
}

function parseUnit(key: string, raw: unknown): LockUnit {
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
    method: typeof rec.method === "string" ? rec.method : undefined,
    httpMethod: typeof rec.httpMethod === "string" ? rec.httpMethod : undefined,
    path: typeof rec.path === "string" ? rec.path : undefined,
    docs: parseDocs(rec.docs),
    polishVersion: rec.polishVersion,
    modelId: rec.modelId,
    promptHash: rec.promptHash,
  };
}

function parseDocs(raw: unknown): LockDocs | undefined {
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

export function formatLockfile(lock: Lockfile): string {
  return `${JSON.stringify(lock, null, 2)}\n`;
}

export function lookupUnit(lock: Lockfile | undefined, key: string, sourceHash: string): LockUnit | undefined {
  if (!lock) return undefined;
  const unit = lock.units[key];
  if (!unit) return undefined;
  return shouldReuse(unit, sourceHash) ? unit : undefined;
}
