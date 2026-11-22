import { createHash } from "node:crypto";
import type { ApiIR, Operation, Resource } from "./ir.js";
import { nameSurfaceOperation, type NamingOverlay } from "./client/names/overlay.js";
import { operationKey, planNames, type FrozenName } from "./client/names/solve.js";
import { LOCK_FORMAT_V1, parseLockfileV1, type LockfileV1, type LockUnitKindV1, type LockUnitV1 } from "./lock/v1-types.js";
import type { LockDocs } from "./lock/v2.js";

export const LOCKFILE_NAME = "lockstep.lock";
export const LOCKFILE_FORMAT = LOCK_FORMAT_V1;

// The format 1 types and reader live in src/lock/v1-types.ts; they are re-exported here so importers do not change.
export type LockUnitKind = LockUnitKindV1;
export type LockUnit = LockUnitV1;
export type Lockfile = LockfileV1;
export type { LockDocs };
export { parseLockfileV1 as parseLockfile };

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
