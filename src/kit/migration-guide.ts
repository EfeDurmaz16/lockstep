/**
 * MIGRATION.md text for one release, kept from the retired `generate --previous` path (src/kit-changelog.ts
 * renderMigrationGuide on main) until witness programs replace it (design-pr8 3.11, PR 6). `bump --write`
 * calls it for a breaking release and stores the text in the entry's `migration`; renderMigration in
 * src/kit/release.ts puts it under the entry's "## [version] - date" heading.
 *
 * Nothing here is invented: each section is a breaking change the legacy spec comparison finds between the two
 * views (the breaking half of main's diffIr in src/impact.ts), named the way the SDK calls it, with the
 * documented call on each side (src/doc-calls.ts) or a fixed note for a response field. Two changes from main's
 * text, both from where it now sits: main's "# Migrating from A to B" title is dropped (the entry heading names
 * the version, and the text must not depend on the version, so a rerun of `bump --write` on the same spec pair
 * writes the same entry), and each change is a ### heading instead of ##.
 *
 * Pure.
 */
import type { ClientModel } from "../client/model.js";
import { buildDocCall, type DocCall } from "../doc-calls.js";
import type { ExampleHints } from "../example-synth.js";
import { toLegacyIr, viewExampleHints } from "../graph/legacy.js";
import type { ApiGraph } from "../graph/types.js";
import { operationForRef, operationRef, operationsOf, type ApiIR, type Operation, type Schema } from "../ir.js";
import { legacyNamesOf } from "../legacy-emit/adapter.js";
import type { SurfacePlan } from "../legacy-emit/plan.js";
import type { SourceDocument } from "../source/document.js";
import type { GenerationInputs } from "./inputs.js";
import { omissionKey } from "../overlay.js";
import { pathForNaming } from "../shape.js";

type Category =
  | "removed-operation"
  | "path-change"
  | "method-change"
  | "auth-change"
  | "nullable"
  | "type-change"
  | "required-added"
  | "enum-removed"
  | "field-removed"
  | "omitted-removed";

/** One breaking change, in the shape main's diffIr gave it. */
export interface BreakingChange {
  category: Category;
  operationId?: string;
  path: string;
  before?: unknown;
  after?: unknown;
}

/** How one side names and calls an operation. */
export interface MigrationSide {
  readonly api: ApiIR;
  /** `orders.create` for an operation reference, when this side models it. */
  readonly nameOf: (ref: string) => string | undefined;
  /** The documented call for an operation reference on this side. */
  readonly callOf: (ref: string) => DocCall | undefined;
}

/** A side of the comparison from its legacy view and the surface plan generation made for it. */
export function migrationSide(api: ApiIR, plan: SurfacePlan, hints: ExampleHints | undefined): MigrationSide {
  const rowFor = (ref: string) => {
    let op: Operation | undefined;
    try {
      op = operationForRef(api, ref);
    } catch {
      return undefined;
    }
    const resource = api.resources.find((item) => item.operations.includes(op!));
    const row = plan.operations.find((item) => item.operationId === op!.id && item.method === op!.method.toUpperCase() && item.path === op!.path);
    return resource && row ? { op, resource, row } : undefined;
  };
  return {
    api,
    nameOf: (ref) => {
      const found = rowFor(ref);
      return found ? `${found.row.semantic.ts.resource}.${found.row.semantic.ts.method}` : undefined;
    },
    callOf: (ref) => {
      const found = rowFor(ref);
      return found ? buildDocCall(api, found.resource, found.op, { ts: found.row.semantic.ts, py: found.row.semantic.py, cli: found.row.cli }, { hints }) : undefined;
    },
  };
}

/** One side as the change engine loaded it (src/change/changeset.ts loadedSpec), with the inputs it came from. */
export interface LoadedSide {
  inputs: GenerationInputs;
  doc: SourceDocument;
  graph: ApiGraph;
  model: ClientModel;
}

/** The side generation would emit: the legacy view, the names planned for it, and the example values of its spec text. */
export function loadedMigrationSide(side: LoadedSide): MigrationSide {
  const view = toLegacyIr(side.graph, side.doc.dialect === "graphql" ? {} : { doc: side.doc });
  const planned = legacyNamesOf(view, side.graph, side.model, side.inputs.options.sanitizeIds);
  return migrationSide(view, planned.surface, viewExampleHints(view, side.inputs.spec.text));
}

/** The migration text of a release cut from `base` to `head`. Undefined when the comparison finds nothing breaking. */
export function releaseMigration(base: LoadedSide, head: LoadedSide): string | undefined {
  return renderMigrationGuide(loadedMigrationSide(base), loadedMigrationSide(head));
}

/* ------------------------------------------------------------------------
 * The breaking half of main's diffIr.
 * --------------------------------------------------------------------- */

function resolve(schema: Schema, schemas: Record<string, Schema>, seen = new Set<string>()): Schema {
  if (schema.kind !== "ref") return schema;
  if (seen.has(schema.name)) return { kind: "any" };
  const target = schemas[schema.name];
  if (!target) return schema;
  seen.add(schema.name);
  return resolve(target, schemas, seen);
}

function compareSchemas(path: string, left: Schema, right: Schema, leftSchemas: Record<string, Schema>, rightSchemas: Record<string, Schema>, operationId: string | undefined, out: BreakingChange[]): void {
  const a = resolve(left, leftSchemas);
  const b = resolve(right, rightSchemas);
  if (a.kind === "any" || b.kind === "any") return;
  if (a.kind !== b.kind) {
    out.push({ category: "type-change", operationId, path, before: a.kind, after: b.kind });
    return;
  }
  if ("nullable" in a && "nullable" in b && a.nullable === false && b.nullable === true) {
    out.push({ category: "nullable", operationId, path, before: a.nullable, after: b.nullable });
  }
  if (a.kind === "string" && b.kind === "string") {
    const afterEnum = b.enum ?? [];
    for (const value of a.enum ?? []) if (!afterEnum.includes(value)) out.push({ category: "enum-removed", operationId, path, before: value });
  }
  if (a.kind === "array" && b.kind === "array") compareSchemas(`${path}[]`, a.items, b.items, leftSchemas, rightSchemas, operationId, out);
  if (a.kind === "object" && b.kind === "object") {
    for (const key of Object.keys(a.properties)) {
      if (!(key in b.properties)) {
        out.push({ category: "field-removed", operationId, path: `${path}.${key}`, before: key });
        continue;
      }
      const child = b.properties[key];
      const prior = a.properties[key];
      if (child && prior) compareSchemas(`${path}.${key}`, prior, child, leftSchemas, rightSchemas, operationId, out);
    }
    for (const key of b.required) if (!a.required.includes(key)) out.push({ category: "required-added", operationId, path: `${path}.${key}`, after: key });
  }
}

function pairOps(before: ApiIR, after: ApiIR): { left?: Operation; right?: Operation }[] {
  const lefts = operationsOf(before);
  const rights = operationsOf(after);
  const leftIdCounts = new Map<string, number>();
  const rightIdCounts = new Map<string, number>();
  for (const op of lefts) leftIdCounts.set(op.id, (leftIdCounts.get(op.id) ?? 0) + 1);
  for (const op of rights) rightIdCounts.set(op.id, (rightIdCounts.get(op.id) ?? 0) + 1);
  const used = new Set<Operation>();
  const pairs: { left?: Operation; right?: Operation }[] = [];
  for (const left of lefts) {
    const uniqueId = leftIdCounts.get(left.id) === 1 && rightIdCounts.get(left.id) === 1 ? rights.find((item) => !used.has(item) && item.id === left.id) : undefined;
    const byPath = rights.find((item) => !used.has(item) && item.method === left.method && item.path === left.path);
    const idMatches = rights.filter((item) => !used.has(item) && item.id === left.id);
    const right = uniqueId ?? byPath ?? (idMatches.length === 1 ? idMatches[0] : undefined);
    if (right) used.add(right);
    pairs.push({ left, right });
  }
  for (const right of rights) if (!used.has(right)) pairs.push({ right });
  return pairs;
}

/** An operation the compiler could not model still names a spec promise: dropping it breaks callers. */
function omittedRemoved(before: ApiIR, after: ApiIR, out: BreakingChange[]): void {
  const afterOmitted = new Set((after.omitted ?? []).map(omissionKey));
  const afterOpKeys = new Set(operationsOf(after).map((op) => `${op.method.toUpperCase()} ${op.path}`));
  const afterOpPaths = new Set(operationsOf(after).map((op) => op.path));
  const wirePath = (path: string) => pathForNaming(path) || "/";
  for (const row of before.omitted ?? []) {
    const key = omissionKey(row);
    if (afterOmitted.has(key)) continue;
    const modeled = row.method ? afterOpKeys.has(`${row.method.toUpperCase()} ${wirePath(row.path)}`) : afterOpPaths.has(wirePath(row.path));
    if (!modeled) out.push({ category: "omitted-removed", path: key, before: row.reason });
  }
}

function findOp(api: ApiIR, id: string | undefined): Operation | undefined {
  if (!id) return undefined;
  try {
    return operationForRef(api, id);
  } catch {
    return undefined;
  }
}

/** Which operation a schema change shared by several is shown on: a create or update for a request change, a get for a response one. */
function probeScore(api: ApiIR, category: Category, id: string | undefined): number {
  const op = findOp(api, id);
  if (!op) return 0;
  if (category === "required-added" || category === "enum-removed") {
    if (op.kind === "create" || op.kind === "update") return 3;
    return op.body ? 2 : 0;
  }
  if (op.kind === "get") return 3;
  return op.kind === "list" ? 1 : 0;
}

/** The breaking changes main's diffIr found between two views, deduplicated and in its order. */
export function breakingChanges(before: ApiIR, after: ApiIR): BreakingChange[] {
  const changes: BreakingChange[] = [];
  omittedRemoved(before, after, changes);
  if (before.auth !== after.auth && (before.auth === "none" || after.auth !== "none")) {
    changes.push({ category: "auth-change", path: "auth", before: before.auth, after: after.auth });
  }
  for (const [name, schema] of Object.entries(before.schemas)) {
    const next = after.schemas[name];
    if (next) compareSchemas(`schema.${name}`, schema, next, before.schemas, after.schemas, undefined, changes);
  }
  for (const { left, right } of pairOps(before, after)) {
    if (left && !right) {
      changes.push({ category: "removed-operation", operationId: operationRef(before, left), path: `${left.method.toUpperCase()} ${left.path}`, before: left.id });
      continue;
    }
    if (!left || !right) continue;
    const ref = operationRef(after, right);
    if (left.path !== right.path) changes.push({ category: "path-change", operationId: ref, path: left.id, before: left.path, after: right.path });
    if (left.method !== right.method) changes.push({ category: "method-change", operationId: ref, path: left.id, before: left.method, after: right.method });
    if (left.body && right.body) compareSchemas(`op.${left.id}.body`, left.body, right.body, before.schemas, after.schemas, ref, changes);
    compareSchemas(`op.${left.id}.success`, left.success, right.success, before.schemas, after.schemas, ref, changes);
  }
  const unique: BreakingChange[] = [];
  const seen = new Map<string, BreakingChange>();
  for (const change of changes) {
    // Omitted changes are keyed by "METHOD /path"; a dotted path like /a.json must not collapse into /b.json.
    const pathKey = change.category === "omitted-removed" ? change.path : change.path.split(".").at(-1);
    const key = `${change.category}:${pathKey}:${JSON.stringify(change.before)}:${JSON.stringify(change.after)}`;
    const existing = seen.get(key);
    if (existing) {
      if (!existing.operationId) existing.operationId = change.operationId;
      else if (change.operationId && probeScore(after, change.category, change.operationId) > probeScore(after, change.category, existing.operationId)) existing.operationId = change.operationId;
      continue;
    }
    seen.set(key, change);
    unique.push(change);
  }
  return unique.sort((a, b) => a.path.localeCompare(b.path));
}

/* ------------------------------------------------------------------------
 * The guide (main's renderMigrationGuide).
 * --------------------------------------------------------------------- */

function code(text: string): string {
  return `\`${text}\``;
}

interface Located {
  readonly op?: string;
  readonly field?: string;
  readonly where: "request" | "response" | "schema" | "operation";
}

function locate(change: BreakingChange, before: MigrationSide, after: MigrationSide): Located {
  const name = change.operationId ? after.nameOf(change.operationId) ?? before.nameOf(change.operationId) : undefined;
  const opMatch = /^op\.([^.]+)\.(body|success)(?:\.(.+))?$/.exec(change.path);
  if (opMatch) return { ...(name ? { op: name } : {}), ...(opMatch[3] ? { field: opMatch[3] } : {}), where: opMatch[2] === "body" ? "request" : "response" };
  const schemaMatch = /^schema\.(.+)$/.exec(change.path);
  if (schemaMatch) return { ...(name ? { op: name } : {}), field: schemaMatch[1]!, where: "schema" };
  return { ...(name ? { op: name } : {}), where: "operation" };
}

function subject(located: Located): string {
  const field = located.field ? code(located.field.replace(/\[\]/g, "[]")) : "the payload";
  if (located.where === "request") return `request field ${field}${located.op ? ` of ${code(located.op)}` : ""}`;
  if (located.where === "response") return `response field ${field}${located.op ? ` of ${code(located.op)}` : ""}`;
  return `${field}${located.op ? ` (used by ${code(located.op)})` : ""}`;
}

/** The changelog line main wrote for a breaking change, in SDK terms, without its final period. */
function describe(change: BreakingChange, located: Located): string {
  const op = located.op ? code(located.op) : code(String(change.operationId ?? change.path));
  switch (change.category) {
    case "removed-operation":
      return `${op} (${code(change.path)}) was removed`;
    case "path-change":
      return `${op} moved from ${code(String(change.before))} to ${code(String(change.after))}`;
    case "method-change":
      return `${op} changed method from ${String(change.before).toUpperCase()} to ${String(change.after).toUpperCase()}`;
    case "auth-change":
      return `Authentication changed from ${String(change.before)} to ${String(change.after)}`;
    case "nullable":
      return `${subject(located)} can now be null`;
    case "type-change":
      return `${subject(located)} changed type from ${String(change.before)} to ${String(change.after)}`;
    case "required-added":
      return `${subject(located)} is now required`;
    case "enum-removed":
      return `${subject(located)} no longer allows ${code(JSON.stringify(change.before))}`;
    case "field-removed":
      return `${subject(located)} was removed`;
    case "omitted-removed":
      return `Unsupported operation ${code(change.path)} is gone from the spec`;
  }
}

function callPair(change: BreakingChange, before: MigrationSide, after: MigrationSide): string[] {
  const ref = change.operationId;
  if (!ref) return [];
  const old = before.callOf(ref);
  const now = after.callOf(ref);
  const out: string[] = [];
  if (old && now && old.ts !== now.ts) {
    out.push("Before:", "", "```ts", `await ${old.ts};`, "```", "", "After:", "", "```ts", `await ${now.ts};`, "```", "");
    if (old.py && now.py && old.py !== now.py) out.push("```python", "# before", old.py, "# after", now.py, "```", "");
  } else if (old && !now) {
    out.push("Remove calls like this one. The spec offers no replacement:", "", "```ts", `await ${old.ts};`, "```", "");
  }
  return out;
}

function responseGuidance(change: BreakingChange, located: Located): string[] {
  const field = located.field?.split(".").at(-1)?.replace(/\[\]$/, "");
  if (!field || !/^[A-Za-z_$][\w$]*$/.test(field)) return [];
  if (change.category === "nullable") {
    return ["Guard reads of the field before using its value:", "", "```ts", "// before", `const value = result.${field};`, "// after", `const value = result.${field} ?? undefined;`, `if (value === undefined) { /* handle a missing ${field} */ }`, "```", ""];
  }
  if (change.category === "field-removed") return [`Stop reading \`${field}\`. TypeScript now reports each read as an error, which lists every place to change.`, ""];
  if (change.category === "type-change") return [`Update code that reads or sends \`${field}\` as ${String(change.before)}; it is now ${String(change.after)}.`, ""];
  if (change.category === "enum-removed") return [`Stop sending or matching ${code(JSON.stringify(change.before))}. A \`switch\` over this field has a dead branch now.`, ""];
  return [];
}

/** The migration text for the breaking changes between two sides. Undefined when the comparison finds none. */
export function renderMigrationGuide(before: MigrationSide, after: MigrationSide): string | undefined {
  const breaking = breakingChanges(before.api, after.api);
  if (!breaking.length) return undefined;
  const lines = [
    `${breaking.length} change${breaking.length === 1 ? "" : "s"} in this release can break existing code. Each section names the change and shows the code to update. Examples assume a client from the README's Usage section.`,
    "",
  ];
  breaking.forEach((change, index) => {
    const located = locate(change, before, after);
    lines.push(`### ${index + 1}. ${describe(change, located)}`, "");
    const pair = callPair(change, before, after);
    const guidance = pair.length ? [] : responseGuidance(change, located);
    if (pair.length) lines.push(...pair);
    else if (guidance.length) lines.push(...guidance);
    else lines.push("No code pattern applies automatically. Search your code for the names above.", "");
  });
  return `${lines.join("\n").trimEnd()}\n`;
}
