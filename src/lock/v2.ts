/**
 * Lock format 2 (design-pr3 3.11 and 4.17): what a kit pins so a regeneration
 * never renames an established symbol. One unit per operation, type and
 * namespace of the ClientModel, with one pinned spelling per target, the
 * contract digest that decides whether polished docs are reused, and the docs.
 *
 * The unit key is decided in src/client/units.ts (planClient reads the lock by
 * it, and this module imports planClient to migrate a v1 lock, so the key
 * cannot live here without a value cycle); it is re-exported here.
 *
 * A v1 lock is never parsed as format 2: parseLock throws LockFormatError with
 * `found: 1`, readLockFile hands the v1 file back, and migrateLockV1 turns it
 * into format 2 with notes the caller prints before anything is written.
 *
 * Pure except readLockFile, which reads the kit's lockstep.lock.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ClientModel, ResourceNode } from "../client/model.js";
import { words } from "../client/names/words.js";
import { planClient, type ClientConfig } from "../client/plan.js";
import { resourceNodes } from "../client/resources.js";
import { TARGETS, type TargetId } from "../client/targets/registry.js";
import { namespaceUnitKey, operationRouteUnitKey, operationUnitKeys, pinnedOperationUnit, typeUnitKeyFor, type UnitKey } from "../client/units.js";
import { CanonicalHasher, contractDigest } from "../graph/hash.js";
import { indexGraph } from "../graph/index.js";
import type { ApiGraph, GraphIndex, OperationNode, TypeId } from "../graph/types.js";
import type { OperationKey } from "../match/key.js";
import type { Digest } from "../source/document.js";
import { isRecord } from "../source/json.js";
import { parseLockDocs, parseLockfileV1, type LockfileV1, type LockUnitV1 } from "./v1-types.js";

export type { UnitKey } from "../client/units.js";
export { unitKeyFor } from "../client/units.js";

export const LOCKFILE_NAME = "lockstep.lock";
export const LOCK_FORMAT = 2 as const;

/** Unchanged from lock format 1. */
export interface LockDocs { summary?: string; description?: string; params?: Record<string, string>; returns?: string; example?: string }

export interface LockUnitV2 {
  kind: "operation" | "type" | "namespace";
  key: UnitKey;
  /** contractDigest of the node when the unit was written. Decides polish reuse. */
  contract: Digest;
  /** Canonical resource chain and verb, so a pin survives a target profile change. */
  canonical?: { resourcePath: string[]; verb: string[] };
  /** One pinned spelling per target. All six for an operation that every target emits. */
  symbols: Partial<Record<TargetId, { name: string; path: string[] }>>;
  pager?: Partial<Record<TargetId, string>>;
  /**
   * Other spellings a target keeps answering to, each a symbol path like `symbols[target].path`: the name a
   * published SDK used before the kit adopted it (design-pr8 2.11, the migration report's alias patch).
   * Read and written here; nothing plans them yet.
   */
  aliases?: Partial<Record<TargetId, string[][]>>;
  /** Operation units: where it was when it was pinned, so a path rename with the same operationId is recognized. */
  route?: OperationKey;
  docs?: LockDocs;
  polishVersion: string;
  modelId: string;
  promptHash: string;
}

export interface LockV2 {
  format: typeof LOCK_FORMAT;
  graph: Digest;
  polishVersion: string;
  modelId: string;
  promptHash: string;
  units: Record<UnitKey, LockUnitV2>;
}

/** A lock file in a format this reader does not parse. `found: 1` means: migrate it with migrateLockV1. */
export class LockFormatError extends Error {
  readonly found: unknown;
  constructor(found: unknown) {
    super(
      found === 1
        ? `${LOCKFILE_NAME} is lock format 1; lockstep generate migrates it to format 2 and prints what changed`
        : `${LOCKFILE_NAME} has lock format ${JSON.stringify(found)}; this Lockstep reads format ${LOCK_FORMAT}`,
    );
    this.name = "LockFormatError";
    this.found = found;
  }
}

/** The digest an empty lock records: no graph was planned yet. sha256 of no bytes. */
const NO_GRAPH: Digest = "sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
const DIGEST = /^sha256:[0-9a-f]{64}$/;
const UNIT_KINDS: ReadonlySet<string> = new Set(["operation", "type", "namespace"]);
const TARGET_SET: ReadonlySet<string> = new Set(TARGETS);

/** A lock with no unit, written before the first generation. */
export function emptyLock(): LockV2 {
  return { format: LOCK_FORMAT, graph: NO_GRAPH, polishVersion: "", modelId: "", promptHash: "", units: {} };
}

/* ------------------------------------------------------------------------
 * Reading and writing.
 * --------------------------------------------------------------------- */

type Polish = Pick<LockUnitV2, "docs" | "polishVersion" | "modelId" | "promptHash">;

function polishFieldsOf(rec: Record<string, unknown>, where: string): Omit<Polish, "docs"> {
  if (typeof rec.polishVersion !== "string" || typeof rec.modelId !== "string" || typeof rec.promptHash !== "string") {
    throw new Error(`${where} missing polishVersion, modelId, or promptHash`);
  }
  return { polishVersion: rec.polishVersion, modelId: rec.modelId, promptHash: rec.promptHash };
}

function stringsAt(raw: unknown, where: string): string[] {
  if (!Array.isArray(raw) || !raw.every((item) => typeof item === "string")) throw new Error(`${where} must be a list of strings`);
  return [...(raw as string[])];
}

/** Per-target entries of a unit. An unknown target is an error, not a silent drop. */
function perTarget<T>(raw: unknown, where: string, read: (value: unknown, at: string) => T): Partial<Record<TargetId, T>> {
  if (!isRecord(raw)) throw new Error(`${where} must be an object`);
  const out: Partial<Record<TargetId, T>> = {};
  for (const [target, value] of Object.entries(raw)) {
    if (!TARGET_SET.has(target)) throw new Error(`${where} names unknown target ${target}`);
    out[target as TargetId] = read(value, `${where}.${target}`);
  }
  return out;
}

function canonicalAt(raw: unknown, where: string): LockUnitV2["canonical"] {
  if (raw === undefined) return undefined;
  if (!isRecord(raw)) throw new Error(`${where} must be an object`);
  return { resourcePath: stringsAt(raw.resourcePath, `${where}.resourcePath`), verb: stringsAt(raw.verb, `${where}.verb`) };
}

function readUnitV2(key: string, raw: unknown): LockUnitV2 {
  const where = `lock unit ${key}`;
  if (!isRecord(raw)) throw new Error(`${where} must be an object`);
  if (typeof raw.kind !== "string" || !UNIT_KINDS.has(raw.kind)) throw new Error(`${where} has invalid kind`);
  if (typeof raw.contract !== "string" || !DIGEST.test(raw.contract)) throw new Error(`${where} has no contract digest`);
  if (raw.route !== undefined && typeof raw.route !== "string") throw new Error(`${where}.route must be a string`);
  const canonical = canonicalAt(raw.canonical, `${where}.canonical`);
  const symbols = perTarget(raw.symbols ?? {}, `${where}.symbols`, (value, at) => {
    if (!isRecord(value) || typeof value.name !== "string" || !value.name) throw new Error(`${at} needs a name`);
    return { name: value.name, path: stringsAt(value.path, `${at}.path`) };
  });
  const pager = raw.pager === undefined
    ? undefined
    : perTarget(raw.pager, `${where}.pager`, (value, at) => {
      if (typeof value !== "string" || !value) throw new Error(`${at} must be a name`);
      return value;
    });
  const aliases = raw.aliases === undefined
    ? undefined
    : perTarget(raw.aliases, `${where}.aliases`, (value, at) => {
      if (!Array.isArray(value)) throw new Error(`${at} must be a list of symbol paths`);
      return value.map((path, position) => {
        const read = stringsAt(path, `${at}[${position}]`);
        if (!read.length || read.some((part) => !part)) throw new Error(`${at}[${position}] must be a non-empty path of names`);
        return read;
      });
    });
  const docs = parseLockDocs(raw.docs);
  return {
    kind: raw.kind as LockUnitV2["kind"],
    key: typeof raw.key === "string" ? raw.key : key,
    contract: raw.contract as Digest,
    ...(canonical ? { canonical } : {}),
    symbols,
    ...(pager ? { pager } : {}),
    ...(aliases ? { aliases } : {}),
    ...(typeof raw.route === "string" ? { route: raw.route as OperationKey } : {}),
    ...(docs ? { docs } : {}),
    ...polishFieldsOf(raw, where),
  };
}

/** Accepts format 2. Throws LockFormatError (with `found: 1`) on a v1 file so the caller can migrate. */
export function parseLock(raw: unknown): LockV2 {
  if (!isRecord(raw)) throw new Error("lockfile must be an object");
  if (raw.format !== LOCK_FORMAT) throw new LockFormatError(raw.format);
  if (typeof raw.graph !== "string" || !DIGEST.test(raw.graph)) throw new Error("lockfile has no graph digest");
  if (!isRecord(raw.units)) throw new Error("lockfile units must be an object");
  const units: Record<UnitKey, LockUnitV2> = {};
  for (const [key, value] of Object.entries(raw.units)) units[key] = readUnitV2(key, value);
  return { format: LOCK_FORMAT, graph: raw.graph as Digest, ...polishFieldsOf(raw, "lockfile"), units };
}

function inTargetOrder<T>(record: Partial<Record<TargetId, T>> | undefined, copy: (value: T) => T): Partial<Record<TargetId, T>> {
  const out: Partial<Record<TargetId, T>> = {};
  for (const target of TARGETS) {
    const value = record?.[target];
    if (value !== undefined) out[target] = copy(value);
  }
  return out;
}

function docsInOrder(docs: LockDocs): LockDocs {
  return {
    ...(docs.summary !== undefined ? { summary: docs.summary } : {}),
    ...(docs.description !== undefined ? { description: docs.description } : {}),
    ...(docs.params !== undefined ? { params: { ...docs.params } } : {}),
    ...(docs.returns !== undefined ? { returns: docs.returns } : {}),
    ...(docs.example !== undefined ? { example: docs.example } : {}),
  };
}

/** Fixed field order, so the file is byte-deterministic whichever path assembled a unit. */
function unitInOrder(unit: LockUnitV2): LockUnitV2 {
  const pager = inTargetOrder(unit.pager, (name) => name);
  return {
    kind: unit.kind,
    key: unit.key,
    contract: unit.contract,
    ...(unit.canonical ? { canonical: { resourcePath: [...unit.canonical.resourcePath], verb: [...unit.canonical.verb] } } : {}),
    symbols: inTargetOrder(unit.symbols, (symbol) => ({ name: symbol.name, path: [...symbol.path] })),
    ...(Object.keys(pager).length ? { pager } : {}),
    ...(unit.aliases !== undefined ? { aliases: inTargetOrder(unit.aliases, (paths) => paths.map((path) => [...path])) } : {}),
    ...(unit.route !== undefined ? { route: unit.route } : {}),
    ...(unit.docs !== undefined ? { docs: docsInOrder(unit.docs) } : {}),
    polishVersion: unit.polishVersion,
    modelId: unit.modelId,
    promptHash: unit.promptHash,
  };
}

/** Units sorted by key, 2-space JSON, trailing newline. */
export function formatLock(lock: LockV2): string {
  const keys = Object.keys(lock.units).sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
  const ordered: LockV2 = {
    format: LOCK_FORMAT,
    graph: lock.graph,
    polishVersion: lock.polishVersion,
    modelId: lock.modelId,
    promptHash: lock.promptHash,
    units: Object.fromEntries(keys.map((key) => [key, unitInOrder(lock.units[key]!)])),
  };
  return `${JSON.stringify(ordered, null, 2)}\n`;
}

/** A lock file's text: format 2 as is, format 1 handed back for migrateLockV1. Throws on anything else. */
export function lockOfText(text: string): { lock: LockV2; v1?: undefined } | { lock?: undefined; v1: LockfileV1 } {
  const raw = JSON.parse(text) as unknown;
  if (isRecord(raw) && raw.format === 1) return { v1: parseLockfileV1(raw) };
  return { lock: parseLock(raw) };
}

/** The kit's lockstep.lock: format 2 as is, format 1 handed back for migrateLockV1, nothing when there is no file. */
export function readLockFile(kitDir: string): { lock?: LockV2; v1?: LockfileV1 } {
  const path = join(kitDir, LOCKFILE_NAME);
  if (!existsSync(path)) return {};
  return lockOfText(readFileSync(path, "utf8"));
}

/**
 * The resource style a lock implies (design-pr3 decision 4: a kit with a lock keeps its style): nested when
 * an operation unit pins a resource chain longer than one, else flat. A new operation in a flat kit is then
 * named flat like its siblings. Undefined for a lock with no operation unit.
 */
export function lockStyleOf(lock: LockV2 | LockfileV1): "flat" | "nested" | undefined {
  let operations = 0;
  for (const unit of Object.values<LockUnitV2 | LockUnitV1>(lock.units)) {
    if (unit.kind !== "operation") continue;
    operations += 1;
    const chain = lock.format === LOCK_FORMAT ? (unit as LockUnitV2).canonical?.resourcePath : (unit as LockUnitV1).resourcePath;
    if ((chain?.length ?? 0) > 1) return "nested";
  }
  return operations ? "flat" : undefined;
}

/**
 * A kit with a lock keeps its style (design-pr3 decision 4): nested when the lock pins a nested name, else
 * flat, so a new operation in an existing flat kit is named flat like its siblings. A `names.nesting` the
 * project sets explicitly wins.
 */
export function lockedClientConfig(config: ClientConfig, lock: LockV2 | LockfileV1 | undefined): ClientConfig {
  const style = lock && !config.names?.nesting ? lockStyleOf(lock) : undefined;
  return style ? { ...config, defaultNesting: style } : config;
}

/* ------------------------------------------------------------------------
 * The lock a generation writes.
 * --------------------------------------------------------------------- */

/** Docs and polish fields travel together, and only while the contract they were written for is unchanged. */
function polishCarried(before: LockUnitV2 | undefined, contract: Digest): Polish {
  if (!before || before.contract !== contract) return { polishVersion: "", modelId: "", promptHash: "" };
  return {
    ...(before.docs ? { docs: before.docs } : {}),
    polishVersion: before.polishVersion,
    modelId: before.modelId,
    promptHash: before.promptHash,
  };
}

function unitOfKind(previous: LockV2 | undefined, key: UnitKey, kind: LockUnitV2["kind"]): LockUnitV2 | undefined {
  const unit = previous?.units[key];
  return unit?.kind === kind ? unit : undefined;
}

/** A namespace's contract: its chain and the operations under it. Its docs are reused while both stay. */
function namespaceContract(node: ResourceNode): Digest {
  return new CanonicalHasher().update(["namespace", node.path, [...node.operations].sort()]).digest();
}

/** A unit's symbols: the model's spelling per target, else the earlier pin of a target the model names nothing for. */
function symbolsOf(names: Partial<Record<TargetId, { name: string; path: readonly string[] }>>, before: LockUnitV2 | undefined): LockUnitV2["symbols"] {
  const out: LockUnitV2["symbols"] = {};
  for (const target of TARGETS) {
    const named = names[target];
    const symbol = named ? { name: named.name, path: [...named.path] } : before?.symbols[target];
    if (symbol) out[target] = symbol;
  }
  return out;
}

/**
 * The lock a generation writes: every operation, type and namespace unit of
 * the model. Symbols are the model's names, which already honor the pins in
 * `previous`; a target the model names nothing for keeps its earlier pin.
 * Docs and polish fields are carried when the contract digest is unchanged.
 */
export function lockFrom(model: ClientModel, index: GraphIndex, previous?: LockV2): LockV2 {
  const keys = operationUnitKeys(index.graph);
  const units: Record<UnitKey, LockUnitV2> = {};
  for (const contract of model.operations.values()) {
    const key = keys.get(contract.key)!;
    const before = pinnedOperationUnit(previous, key, contract.key);
    const digest = contractDigest(index, { operation: contract.key });
    const pager: NonNullable<LockUnitV2["pager"]> = {};
    for (const target of TARGETS) {
      const paged = contract.page?.symbols[target]?.name ?? before?.pager?.[target];
      if (paged) pager[target] = paged;
    }
    units[key] = {
      kind: "operation",
      key,
      contract: digest,
      canonical: { resourcePath: [...contract.resource], verb: [...contract.canonical.verb] },
      symbols: symbolsOf(contract.names, before),
      ...(Object.keys(pager).length ? { pager } : {}),
      route: contract.key,
      ...polishCarried(before, digest),
    };
  }
  for (const type of model.types.values()) {
    const key = typeUnitKeyFor(type.id);
    const before = unitOfKind(previous, key, "type");
    const digest = contractDigest(index, { type: type.id });
    units[key] = { kind: "type", key, contract: digest, symbols: symbolsOf(type.names, before), ...polishCarried(before, digest) };
  }
  for (const node of resourceNodes(model.resources).filter((node) => node.path.length > 0)) {
    const key = namespaceUnitKey(node.path);
    const before = unitOfKind(previous, key, "namespace");
    const digest = namespaceContract(node);
    units[key] = { kind: "namespace", key, contract: digest, symbols: symbolsOf(node.symbols, before), ...polishCarried(before, digest) };
  }
  return {
    format: LOCK_FORMAT,
    graph: model.graph,
    polishVersion: previous?.polishVersion ?? "",
    modelId: previous?.modelId ?? "",
    promptHash: previous?.promptHash ?? "",
    units,
  };
}

/* ------------------------------------------------------------------------
 * Migration from format 1.
 * --------------------------------------------------------------------- */

interface V1Route { method: string; path: string; id: string }

/** Method, wire path and v1 operation id of a v1 operation unit (`op:METHOD path id`). */
function v1RouteOf(key: string, unit: LockUnitV1): V1Route | undefined {
  const method = unit.httpMethod?.toUpperCase();
  if (method && unit.path !== undefined) {
    const prefix = `op:${method} ${unit.path} `;
    return { method, path: unit.path, id: key.startsWith(prefix) ? key.slice(prefix.length) : "" };
  }
  const match = /^op:([A-Z]+) (\S+) (.*)$/.exec(key);
  return match ? { method: match[1]!, path: match[2]!, id: match[3]! } : undefined;
}

/** The graph operation a v1 unit was written for: by its id when exactly one operation has it, then by its route. */
function operationOfV1(nodes: readonly OperationNode[], route: V1Route): OperationNode | undefined {
  const byId = route.id ? nodes.filter((node) => node.operationId?.value === route.id) : [];
  if (byId.length === 1) return byId[0];
  const onRoute = nodes.filter((node) => node.route.method.toUpperCase() === route.method && node.route.path === route.path);
  if (onRoute.length === 1) return onRoute[0];
  return onRoute.find((node) => node.operationId?.value === route.id);
}

/** A v1 sourceHash as the contract of a unit the graph no longer has; no graph node's contract digest equals it. */
function v1Contract(unit: LockUnitV1): Digest {
  return /^[0-9a-f]{64}$/.test(unit.sourceHash) ? `sha256:${unit.sourceHash}` : new CanonicalHasher().update(["lockfile-v1", unit.sourceHash]).digest();
}

function polishOfV1(unit: LockUnitV1): Polish {
  return { ...(unit.docs ? { docs: unit.docs } : {}), polishVersion: unit.polishVersion, modelId: unit.modelId, promptHash: unit.promptHash };
}

function byKeyText<T>(entries: Array<[string, T]>): Array<[string, T]> {
  return entries.sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
}

/**
 * Lossless: every v1 unit becomes a v2 unit with the same docs and polish
 * fields; `alias.js` and `alias.py` become the ts and python symbols; go, cli,
 * mcp and docs symbols are filled by running planClient once with the migrated
 * ts and python pins, owner hints off, and the flat or nested style the v1
 * lock implies (nested when any unit's resource chain is longer than one).
 * `graph` must be the graph of the spec the v1 lock was written from (the
 * kit's stored spec copy). Units for operations and types the graph no longer
 * has are kept as they are, an operation under its old route, so a later
 * re-add finds its name.
 */
export function migrateLockV1(v1: LockfileV1, graph: ApiGraph, config: ClientConfig): { lock: LockV2; notes: string[] } {
  const index = indexGraph(graph);
  const keys = operationUnitKeys(graph);
  const nodes = [...graph.operations.values()];
  const entries = byKeyText(Object.entries(v1.units));
  const notes: string[] = [];

  // Which graph operation each v1 operation unit belongs to. A second unit that lands on a claimed operation is a removed one.
  const owners = new Map<OperationKey, string>();
  const located = new Map<string, OperationNode>();
  const unclaimedRoutes = new Map<string, number>();
  for (const [v1Key, unit] of entries) {
    if (unit.kind !== "operation") continue;
    const route = v1RouteOf(v1Key, unit);
    const node = route ? operationOfV1(nodes, route) : undefined;
    if (node && !owners.has(node.key)) {
      owners.set(node.key, v1Key);
      located.set(v1Key, node);
    } else if (route) {
      const wire = `${route.method} ${route.path}`;
      unclaimedRoutes.set(wire, (unclaimedRoutes.get(wire) ?? 0) + 1);
    }
  }

  const seedUnits: Record<UnitKey, LockUnitV2> = {};
  const removed: LockUnitV2[] = [];
  const pins: Array<{ node: OperationNode; ts?: string; python?: string }> = [];
  let nested = false;
  let operations = 0;
  let types = 0;
  for (const [v1Key, unit] of entries) {
    if (unit.kind === "field") {
      notes.push(`${v1Key}: a field unit has no format 2 counterpart and is not carried (lock format 1 never wrote one)`);
      continue;
    }
    if (unit.kind === "type") {
      types += 1;
      const id = `c:${v1Key.slice("type:".length)}` as TypeId;
      const key = typeUnitKeyFor(id);
      if (graph.types.has(id)) {
        seedUnits[key] = { kind: "type", key, contract: contractDigest(index, { type: id }), symbols: {}, ...polishOfV1(unit) };
      } else {
        removed.push({ kind: "type", key, contract: v1Contract(unit), symbols: {}, ...polishOfV1(unit) });
        notes.push(`${v1Key}: the spec has no schema ${id.slice(2)} any more; its unit is kept as ${key}`);
      }
      continue;
    }
    operations += 1;
    if (unit.resourcePath && unit.resourcePath.length > 1) nested = true;
    const chain = unit.resourcePath ?? (unit.resource ? [unit.resource] : undefined);
    const tsName = unit.alias?.js ?? unit.method;
    const pyName = unit.alias?.py;
    const symbols: LockUnitV2["symbols"] = {};
    if (chain && tsName) symbols.ts = { name: tsName, path: [...chain, tsName] };
    if (chain && pyName) symbols.python = { name: pyName, path: [...chain, pyName] };
    const canonical = chain && unit.method ? { canonical: { resourcePath: [...chain], verb: words(unit.method) } } : {};
    const node = located.get(v1Key);
    if (node) {
      const key = keys.get(node.key)!;
      seedUnits[key] = { kind: "operation", key, contract: contractDigest(index, { operation: node.key }), ...canonical, symbols, route: node.key, ...polishOfV1(unit) };
      pins.push({ node, ...(symbols.ts ? { ts: symbols.ts.name } : {}), ...(symbols.python ? { python: symbols.python.name } : {}) });
      continue;
    }
    const route = v1RouteOf(v1Key, unit);
    const wire = route ? `${route.method} ${route.path}` : v1Key.slice("op:".length);
    const operation = `${wire}${route && (unclaimedRoutes.get(wire) ?? 0) > 1 ? `#${route.id}` : ""}` as OperationKey;
    const key = operationRouteUnitKey(operation);
    removed.push({ kind: "operation", key, contract: v1Contract(unit), ...canonical, symbols, route: operation, ...polishOfV1(unit) });
    notes.push(`${v1Key}: the spec has no such operation any more; its names stay pinned under ${key}`);
  }

  const style = nested ? "nested" : "flat";
  const seed: LockV2 = { format: LOCK_FORMAT, graph: NO_GRAPH, polishVersion: v1.polishVersion, modelId: v1.modelId, promptHash: v1.promptHash, units: seedUnits };
  const model = planClient(graph, { ...config, defaultNesting: style, readOwnerHints: false }, seed);
  const lock = lockFrom(model, index, seed);
  for (const unit of removed) {
    if (lock.units[unit.key]) notes.push(`${unit.key}: a current unit holds this key, so the v1 unit kept for it is dropped`);
    else lock.units[unit.key] = unit;
  }

  for (const pin of pins) {
    const names = model.operations.get(pin.node.key)?.names;
    const label = `${pin.node.route.method.toUpperCase()} ${pin.node.route.path}`;
    if (pin.ts && names?.ts?.name !== pin.ts) notes.push(`${label}: the TypeScript name ${pin.ts} could not be kept; it is ${names?.ts?.name ?? "not emitted"} now`);
    if (pin.python && names?.python?.name !== pin.python) notes.push(`${label}: the Python name ${pin.python} could not be kept; it is ${names?.python?.name ?? "not emitted"} now`);
  }
  const fresh = nodes.filter((node) => !owners.has(node.key)).length;
  notes.unshift(
    `${LOCKFILE_NAME}: lock format 1 migrated to format 2. ${operations} operation and ${types} type units keep their docs and polish fields; TypeScript and Python names are pinned from the v1 aliases; Go, CLI, MCP and docs names are pinned to the ${style} names this kit was generated with.`,
    ...(fresh ? [`${fresh} operation${fresh === 1 ? " has" : "s have"} no unit in the v1 lock and ${fresh === 1 ? "is" : "are"} named fresh.`] : []),
  );
  return { lock, notes };
}
