// The differential harness of design-pr3 4.9: the frozen v1 parser against the graph's legacy view,
// both in ref-normal form, diffed field by field. Fields the graph does not fill yet (auth, pagination,
// retry, streams, webhooks, the omission scan) are masked; every other difference must be an intended
// delta in test/support/parse-v1/deltas.ts.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import type { ApiIR, Operation, Param, Schema } from "../../src/ir.js";
import type { ApiGraph } from "../../src/graph/types.js";
import { lowerApi } from "../../src/graph/lower.js";
import { legacyOperationKey, resolveForCompare, toLegacyIr } from "../../src/graph/legacy.js";
import { loadApi } from "../../src/source/load.js";
import type { SourceDocument } from "../../src/source/document.js";
import { parseV1 } from "./parse-v1/index.js";

export type DiffPath = readonly (string | number)[];

/** One place where the two sides differ. `a` is v1, `b` the graph's legacy view; a side that lacks the value holds undefined. */
export interface DiffEntry {
  readonly path: DiffPath;
  readonly a: unknown;
  readonly b: unknown;
}

function isPlain(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The kinds of a legacy Schema node: two nodes of different kinds are one difference. */
const SCHEMA_KINDS = new Set(["string", "number", "integer", "boolean", "array", "object", "union", "ref", "any"]);

/**
 * Structural difference. Objects recurse key by key (a key whose value is undefined is absent); two
 * schema-like objects of different `kind` are one entry; arrays recurse index by index and report a
 * missing tail element as one entry each.
 */
export function deepDiff(a: unknown, b: unknown, path: DiffPath = [], out: DiffEntry[] = []): DiffEntry[] {
  if (a === b) return out;
  if (path.at(-1) === "required" && Array.isArray(a) && Array.isArray(b)) {
    // Required names are a set: one entry per name only one side requires.
    for (const name of new Set([...a, ...b] as string[])) {
      const inA = a.includes(name);
      const inB = b.includes(name);
      if (inA !== inB) out.push({ path: [...path, name], a: inA ? name : undefined, b: inB ? name : undefined });
    }
    return out;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    const length = Math.max(a.length, b.length);
    for (let index = 0; index < length; index += 1) deepDiff(a[index], b[index], [...path, index], out);
    return out;
  }
  if (isPlain(a) && isPlain(b)) {
    if (SCHEMA_KINDS.has(a.kind as string) && SCHEMA_KINDS.has(b.kind as string) && a.kind !== b.kind) {
      out.push({ path, a, b });
      return out;
    }
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const key of keys) {
      if (a[key] === undefined && b[key] === undefined) continue;
      deepDiff(a[key], b[key], [...path, key], out);
    }
    return out;
  }
  if (typeof a === "number" && typeof b === "number" && Number.isNaN(a) && Number.isNaN(b)) return out;
  out.push({ path, a, b });
  return out;
}

/** Each side in the form the diff walks: operations keyed so a moved or missing operation is one entry. */
export interface Comparable {
  api: Record<string, unknown>;
  resources: Array<{ name: string; singular: string; operations: string[] }>;
  operations: Record<string, Operation>;
  schemas: Record<string, Schema>;
  named: Record<string, Schema>;
  omitted: Array<Record<string, unknown>>;
  /** Refs to non-object components the normal form inlined, and unions whose `any` arms it dropped (resolveForCompare). */
  inlined: number;
  collapsed: number;
}

export function operationId(op: Pick<Operation, "method" | "path" | "id">): string {
  return `${op.method.toUpperCase()} ${op.path} ${op.id}`;
}

export function comparable(api: ApiIR): Comparable {
  const { api: normal, named, inlined, collapsed } = resolveForCompare(api);
  const operations: Record<string, Operation> = {};
  for (const resource of normal.resources) for (const op of resource.operations) operations[operationId(op)] = op;
  const { resources: _resources, schemas, omitted, degraded: _degraded, ...rest } = normal;
  return {
    api: rest,
    resources: normal.resources.map((resource) => ({ name: resource.name, singular: resource.singular, operations: resource.operations.map(operationId) })),
    operations,
    schemas,
    named,
    inlined,
    collapsed,
    omitted: (omitted ?? [])
      .map((row) => ({ construct: row.construct, path: row.path, method: row.method, pointer: row.pointer, severity: row.severity, reason: row.reason }))
      .sort((x, y) => `${x.pointer} ${x.construct} ${x.method ?? ""}`.localeCompare(`${y.pointer} ${y.construct} ${y.method ?? ""}`)),
  };
}

/** API fields the graph leaves to the semantics stage: auth, webhooks, and the omission scan's degraded rows. */
const MASKED_API = new Set(["auth", "authScheme", "authSchemes", "authRequirements", "webhooks"]);
/** Operation fields the graph leaves to the semantics stage. */
const MASKED_OPERATION = new Set(["pagination", "idempotent", "destructive", "stream", "streamEvent", "streamJson", "authRequirements", "authDegraded"]);

export type MaskReason = "auth" | "pagination" | "retry" | "stream" | "webhooks";

export interface CompareContext {
  readonly spec: string;
  readonly doc: SourceDocument;
  readonly graph: ApiGraph;
  readonly v1: ApiIR;
  readonly legacy: ApiIR;
  readonly sides: { a: Omit<Comparable, "inlined" | "collapsed">; b: Omit<Comparable, "inlined" | "collapsed"> };
  /** Refs to non-object components each side's normal form inlined: v1's sibling cuts, the graph's cycle cuts. */
  readonly inlined: { a: number; b: number };
  /** Unions whose `any` arms each side's normal form dropped: v1's allOf of a shape and annotations. */
  readonly collapsed: { a: number; b: number };
  /** Raw v1 and legacy operations by comparison id. */
  readonly v1Ops: Map<string, Operation>;
  readonly legacyOps: Map<string, Operation>;
}

/** Why an entry is not compared yet, or undefined when it is. */
export function maskOf(entry: DiffEntry, context: CompareContext): MaskReason | undefined {
  const [area, key, field] = entry.path;
  if (area === "api" && typeof key === "string" && MASKED_API.has(key)) return key === "webhooks" ? "webhooks" : "auth";
  if (area !== "operations" || typeof key !== "string") return undefined;
  if (typeof field === "string" && MASKED_OPERATION.has(field)) {
    return field === "pagination" ? "pagination" : field === "idempotent" || field === "destructive" ? "retry" : field.startsWith("stream") ? "stream" : "auth";
  }
  // v1 keeps a list-shaped GET a list when it pages; the graph has no pagination until the semantics stage.
  if ((field === "kind" || field === "name") && context.v1Ops.get(key)?.pagination) return "pagination";
  return undefined;
}

export interface SpecComparison {
  readonly context: CompareContext;
  /** Entries that are neither masked nor intended: each one fails the test. */
  readonly entries: DiffEntry[];
  readonly masked: Partial<Record<MaskReason, number>>;
  /** Credential header parameters v1 left out and the graph keeps until auth is wired. */
  readonly credentialHeaders: number;
  readonly operations: { v1: number; graph: number };
  readonly timing: { v1Ms: number; lowerMs: number };
}

/** A spec file as both sides read it, compared. Classification into intended deltas is the caller's. */
export function compareSpec(file: string): SpecComparison {
  const text = readFileSync(file, "utf8");
  let start = performance.now();
  const v1 = parseV1(file, text);
  const v1Ms = performance.now() - start;
  start = performance.now();
  const doc = loadApi(file, { text });
  const graph = lowerApi(doc);
  const lowerMs = performance.now() - start;
  const legacy = stripCredentialHeaders(v1, toLegacyIr(graph));
  const { inlined: inlinedA, collapsed: collapsedA, ...a } = comparable(v1);
  const { inlined: inlinedB, collapsed: collapsedB, ...b } = comparable(legacy.api);
  const v1Ops = new Map(v1.resources.flatMap((resource) => resource.operations.map((op) => [operationId(op), op] as const)));
  const legacyOps = new Map(legacy.api.resources.flatMap((resource) => resource.operations.map((op) => [operationId(op), op] as const)));
  const context: CompareContext = { spec: file, doc, graph, v1, legacy: legacy.api, sides: { a, b }, inlined: { a: inlinedA, b: inlinedB }, collapsed: { a: collapsedA, b: collapsedB }, v1Ops, legacyOps };
  const masked: Partial<Record<MaskReason, number>> = {};
  const entries: DiffEntry[] = [];
  for (const entry of deepDiff(a, b)) {
    const reason = maskOf(entry, context);
    if (reason) masked[reason] = (masked[reason] ?? 0) + 1;
    else entries.push(entry);
  }
  return {
    context,
    entries,
    masked,
    credentialHeaders: legacy.count,
    operations: { v1: v1Ops.size, graph: legacyOps.size },
    timing: { v1Ms, lowerMs },
  };
}

/**
 * v1 leaves a header parameter out of the inputs when it is the operation's API-key credential; the
 * graph keeps it until auth is wired (the legacy view then drops it the same way). Removes those
 * parameters from the legacy side, on a copy, and counts them.
 */
function stripCredentialHeaders(v1: ApiIR, legacyApi: ApiIR): { api: ApiIR; count: number } {
  const schemes = v1.authSchemes ?? {};
  const v1ById = new Map(v1.resources.flatMap((resource) => resource.operations.map((op) => [operationId(op), op] as const)));
  let count = 0;
  const resources = legacyApi.resources.map((resource) => ({
    ...resource,
    operations: resource.operations.map((op) => {
      const twin = v1ById.get(operationId(op));
      const names = new Set((twin?.authRequirements ?? v1.authRequirements ?? []).flatMap((requirement) => requirement.schemes.flatMap((scheme) => {
        const declared = schemes[scheme.name];
        return declared?.kind === "apiKey" && declared.in === "header" && declared.name ? [declared.name.toLowerCase()] : [];
      })));
      if (!names.size) return op;
      const kept = op.headerParams.filter((param: Param) => !names.has(param.name.toLowerCase()) || twin?.headerParams.some((own) => own.name === param.name));
      count += op.headerParams.length - kept.length;
      if (kept.length === op.headerParams.length) return op;
      const copy = { ...op, headerParams: kept };
      const key = legacyOperationKey(op);
      if (key) Object.defineProperty(copy, Symbol.for("lockstep.legacy.operation"), { value: key, enumerable: false });
      return copy;
    }),
  }));
  return { api: { ...legacyApi, resources }, count };
}

/** A diff path as text: "/operations/GET~1a x/success". */
export function pathText(path: DiffPath): string {
  return path.map((part) => `/${String(part).replace(/~/g, "~0").replace(/\//g, "~1")}`).join("");
}

/* ------------------------------------------------------------------------
 * Spec discovery and the committed expected counts
 * --------------------------------------------------------------------- */

/** Fixture folders that hold copies or snapshots, not specs of their own. */
const NOT_SPECS = /(^|\/)(lock-v1|name-parity|graph-deltas|node_modules)(\/|$)/;

/** Every OpenAPI or Swagger document under test/fixtures and examples, with a stable id ("docs-review__openai-pagers"). */
export function fixtureSpecs(roots: readonly string[] = ["test/fixtures", "examples"]): Array<{ id: string; file: string }> {
  const out: Array<{ id: string; file: string }> = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) {
        if (!NOT_SPECS.test(full)) walk(full);
        continue;
      }
      if (!/\.(ya?ml|json)$/.test(name) || statSync(full).size > 8_000_000) continue;
      const head = readFileSync(full, "utf8").slice(0, 4000);
      if (!/^(openapi|swagger)\s*:|"(openapi|swagger)"\s*:/m.test(head)) continue;
      out.push({ id: full.replace(/^test\/fixtures\//, "").replace(/\.(ya?ml|json)$/, "").replace(/\//g, "__"), file: full });
    }
  };
  for (const root of roots) walk(root);
  return out;
}

/** What the committed JSON for one spec holds. */
export interface ExpectedDeltas {
  spec: string;
  /** Intended deltas by code (test/support/parse-v1/deltas.ts). */
  counts: Record<string, number>;
  /** What the ref-normal form absorbed: refs to non-object components inlined and `any` arms dropped, per side. */
  normalized: { inlinedV1: number; inlinedGraph: number; collapsedV1: number; collapsedGraph: number };
  /** Operations each side keeps. */
  operations: { v1: number; graph: number };
}

export const DELTAS_DIR = "test/fixtures/graph-deltas";

export function expectedDeltasPath(id: string): string {
  return join(DELTAS_DIR, `${id}.json`);
}

/** The committed counts for a spec; a spec with no file has no deltas and equal operation counts. */
export function readExpectedDeltas(id: string): ExpectedDeltas | undefined {
  const path = expectedDeltasPath(id);
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as ExpectedDeltas) : undefined;
}

export function measuredDeltas(spec: string, comparison: SpecComparison, counts: Record<string, number>): ExpectedDeltas {
  const { inlined, collapsed } = comparison.context;
  return {
    spec,
    counts: Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b))),
    normalized: { inlinedV1: inlined.a, inlinedGraph: inlined.b, collapsedV1: collapsed.a, collapsedGraph: collapsed.b },
    operations: comparison.operations,
  };
}

/** True when nothing differs: no delta, nothing normalized, the same operations. Such a spec needs no file. */
export function isQuiet(expected: ExpectedDeltas): boolean {
  const { normalized } = expected;
  return Object.keys(expected.counts).length === 0
    && normalized.inlinedV1 + normalized.inlinedGraph + normalized.collapsedV1 + normalized.collapsedGraph === 0
    && expected.operations.v1 === expected.operations.graph;
}

/** Writes the measured counts (the update path a reviewer runs on purpose, with the reason in the commit). */
export function writeExpectedDeltas(id: string, measured: ExpectedDeltas): void {
  mkdirSync(DELTAS_DIR, { recursive: true });
  const path = expectedDeltasPath(id);
  if (isQuiet(measured)) {
    if (existsSync(path)) rmSync(path);
    return;
  }
  writeFileSync(path, `${JSON.stringify(measured, null, 2)}\n`);
}
