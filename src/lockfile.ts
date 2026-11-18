import { createHash } from "node:crypto";
import type { ApiIR, Operation, Resource } from "./ir.js";
import { nameSurfaceOperation, type NamingOverlay } from "./client/names/overlay.js";
import { operationKey, planNames, type FrozenName } from "./client/names/solve.js";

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

/** Serialized field order is fixed so the lock is byte-deterministic no matter
 *  which path (fresh build, parse, post-hoc alias stamp) assembled a unit. */
function canonicalUnit(unit: LockUnit): LockUnit {
  return {
    kind: unit.kind,
    key: unit.key,
    sourceHash: unit.sourceHash,
    ...(unit.resource !== undefined ? { resource: unit.resource } : {}),
    ...(unit.resourcePath !== undefined ? { resourcePath: unit.resourcePath } : {}),
    ...(unit.method !== undefined ? { method: unit.method } : {}),
    ...(unit.alias !== undefined ? { alias: unit.alias } : {}),
    ...(unit.httpMethod !== undefined ? { httpMethod: unit.httpMethod } : {}),
    ...(unit.path !== undefined ? { path: unit.path } : {}),
    ...(unit.docs !== undefined ? { docs: unit.docs } : {}),
    polishVersion: unit.polishVersion,
    modelId: unit.modelId,
    promptHash: unit.promptHash,
  };
}

export function formatLockfile(lock: Lockfile): string {
  const canonical: Lockfile = {
    format: lock.format,
    polishVersion: lock.polishVersion,
    modelId: lock.modelId,
    promptHash: lock.promptHash,
    units: Object.fromEntries(Object.entries(lock.units).map(([key, unit]) => [key, canonicalUnit(unit)])),
  };
  return `${JSON.stringify(canonical, null, 2)}\n`;
}

export function lookupUnit(lock: Lockfile | undefined, key: string, sourceHash: string): LockUnit | undefined {
  if (!lock) return undefined;
  const unit = lock.units[key];
  if (!unit) return undefined;
  return shouldReuse(unit, sourceHash) ? unit : undefined;
}

/**
 * The unit that pins an operation's shipped name, whatever its source hash.
 * The hash gates prose (docs, polish), which goes stale when the spec text
 * moves. A name does not: a new parameter description must not rename a
 * method callers already wrote. The key is method, path and operationId, so a
 * unit found here is the same operation. Only `lockstep upgrade` moves it.
 */
export function namingUnit(lock: Lockfile | undefined, op: Pick<Operation, "method" | "path" | "id">): LockUnit | undefined {
  return lock?.units[operationUnitKey(op.method, op.path, op.id)];
}

export function operationSourceHash(op: Operation): string {
  return hashSource({
    method: op.method,
    path: op.path,
    id: op.id,
    params: [
      ...op.pathParams.map((param) => ({ n: param.name, r: param.required, d: param.description ?? "" })),
      ...op.queryParams.map((param) => ({ n: param.name, r: param.required, d: param.description ?? "" })),
    ],
    body: Boolean(op.body),
    // Only an optional body changes the hash: bodyless and required-body
    // operations keep their pre-bodyRequired hash, so existing lock units
    // (pinned names, aliases, polished docs) survive the upgrade.
    ...(op.body && !op.bodyRequired ? { bodyOptional: true } : {}),
    // Auth is part of an operation's source contract. In particular, an
    // inherited requirement, an operation override, and explicit `security: []`
    // must not reuse one another's frozen docs or naming unit.
    authRequirements: op.authRequirements,
    successStatus: op.successStatus,
    description: op.description ?? "",
    successDescription: op.successDescription ?? "",
  });
}

export function namingFromLock(api: ApiIR, lock?: Lockfile, policy?: NamingOverlay): NamingOverlay {
  const methods = { ...policy?.methods };
  const resources = { ...policy?.resources };
  // A name a kit already shipped is frozen: the engine reads it back verbatim
  // and plans every other operation around it. Only `lockstep upgrade`, which
  // builds without the old lock, lets a frozen name move. A changed source
  // hash does not: see namingUnit.
  const frozen = new Map<string, FrozenName>();
  if (lock) {
    for (const resource of api.resources) {
      for (const op of resource.operations) {
        const unit = namingUnit(lock, op);
        if (!unit?.method || !unit.resource) continue;
        frozen.set(operationKey(op), {
          resource: unit.resource,
          method: unit.method,
          ...(unit.resourcePath ? { resourcePath: unit.resourcePath } : {}),
        });
      }
    }
  }
  const plan = planNames(api, {
    config: policy?.names,
    legacy: { resources: policy?.resources, methods: policy?.methods },
    frozen,
  });
  if (lock) {
    for (const resource of api.resources) {
      for (const op of resource.operations) {
        const unit = namingUnit(lock, op);
        if (!unit) continue;
        if (unit.method) {
          methods[`${op.method.toUpperCase()} ${op.path}`] = unit.method;
          methods[op.id] = unit.method;
        }
        if (unit.resource) {
          const current = nameSurfaceOperation(op, policy).resource;
          resources[current] = unit.resource;
          resources[op.id] = unit.resource;
        }
      }
    }
  }
  return { resources, methods, errors: policy?.errors, names: policy?.names, plan };
}


/** Stamp the surfaces' final aliases onto the lock. Called by generateSurfaces
 *  after the alias maps exist; a reused unit keeps its pinned alias. */
export function recordAliases(
  lock: Lockfile,
  api: ApiIR,
  aliasOf: (resource: Resource, op: Operation, lang: "js" | "py") => string | undefined,
): void {
  for (const resource of api.resources) {
    for (const op of resource.operations) {
      const unit = lock.units[operationUnitKey(op.method, op.path, op.id)];
      if (!unit) continue;
      const js = aliasOf(resource, op, "js");
      const py = aliasOf(resource, op, "py");
      // A fresh copy: reused units are the caller's own objects and must not
      // be rewritten under them.
      if (js || py) {
        lock.units[operationUnitKey(op.method, op.path, op.id)] = {
          ...unit,
          alias: { js: js ?? unit.alias?.js, py: py ?? unit.alias?.py },
        };
      }
    }
  }
}

/** The chain is recorded only when it nests; a flat resource is its own chain. */
function resourcePathOf(naming: NamingOverlay, op: Operation): string[] | undefined {
  const path = naming.plan?.byKey.get(operationKey(op))?.resourcePath;
  return path && path.length > 1 ? [...path] : undefined;
}

export function buildLockfile(api: ApiIR, options?: { naming?: NamingOverlay; lockfile?: Lockfile }): Lockfile {
  const naming = namingFromLock(api, options?.lockfile, options?.naming);
  const next = emptyLockfile();
  if (options?.lockfile) {
    next.polishVersion = options.lockfile.polishVersion;
    next.modelId = options.lockfile.modelId;
    next.promptHash = options.lockfile.promptHash;
  }
  for (const resource of api.resources) {
    for (const op of resource.operations) {
      const key = operationUnitKey(op.method, op.path, op.id);
      const hash = operationSourceHash(op);
      const reused = lookupUnit(options?.lockfile, key, hash);
      if (reused) {
        next.units[key] = reused;
        continue;
      }
      const named = nameSurfaceOperation(op, naming);
      next.units[key] = {
        kind: "operation",
        key,
        sourceHash: hash,
        resource: named.resource,
        ...(resourcePathOf(naming, op) ? { resourcePath: resourcePathOf(naming, op) } : {}),
        method: named.method,
        httpMethod: op.method.toUpperCase(),
        path: op.path,
        docs: {
          summary: op.summary ?? op.name,
          description: op.description,
          params: Object.fromEntries(
            [...op.pathParams, ...op.queryParams]
              .filter((param) => param.description)
              .map((param) => [param.name, param.description!]),
          ),
          returns: op.successDescription ?? "The operation response.",
        },
        ...emptyPolishFields(),
      };
    }
  }
  for (const name of Object.keys(api.schemas).sort()) {
    const key = typeUnitKey(name);
    const hash = hashSource(api.schemas[name]);
    const reused = lookupUnit(options?.lockfile, key, hash);
    next.units[key] = reused ?? { kind: "type", key, sourceHash: hash, ...emptyPolishFields() };
  }
  return next;
}

export function methodSurvival(before: Lockfile, after: Lockfile): { survived: number; total: number; rate: number } {
  const ops = Object.values(before.units).filter((unit) => unit.kind === "operation" && unit.method);
  let survived = 0;
  for (const unit of ops) {
    const next = after.units[unit.key];
    if (next && next.method === unit.method && next.resource === unit.resource) survived += 1;
  }
  return { survived, total: ops.length, rate: ops.length === 0 ? 1 : survived / ops.length };
}
