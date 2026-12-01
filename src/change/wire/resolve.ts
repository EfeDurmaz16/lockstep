/**
 * oasdiff rows to WireChange (design-pr8 3.3). The operation is joined by route shape (a renamed path
 * hole still joins), the location comes from the rule's area and the recovered arguments' roles, the
 * owner is found by walking the property path through the graph, and `at` is resolved through the
 * SourceDocument, never taken from the engine.
 */
import { createHash } from "node:crypto";
import type { GraphIndex, MediaBody, OperationNode, ResponseDecl, TypeDecl, TypeId, Use } from "../../graph/types.js";
import type { OperationKey } from "../../match/key.js";
import { routeShape, type HttpVerb } from "../../match/route.js";
import type { SourceDocument } from "../../source/document.js";
import { isJsonSpecText } from "../../source/document.js";
import { specLines, type SpecLines } from "../../source/lines.js";
import { pointerChild, pointerParts, type JsonPointer } from "../../source/pointers.js";
import type { Direction, WireChange, WireLevel, WireLocation } from "../model.js";
import { MODEL_RULES, type ArgRole, type ModelRule } from "./model-table.js";
import type { OasdiffRow } from "./oasdiff.js";
import { recoverArgs } from "./recover-args.js";

export interface ResolveContext {
  base: GraphIndex;
  head: GraphIndex;
  baseDoc: SourceDocument;
  headDoc: SourceDocument;
  /**
   * false: leave `at` with its side and pointer, no file or line. Finding the line parses the spec text a
   * second time (about 200 ms on Intercom), so a caller that prints no line (diff on a terminal) skips it.
   */
  lines?: boolean;
}

const ROW_LEVEL: Record<1 | 2 | 3, WireLevel> = { 1: "info", 2: "warning", 3: "error" };
const PARAM_WHERE = new Set(["path", "query", "header", "cookie"]);

/** oasdiff's own fingerprint formula: sha256("{id}:{operation}:{path}:{args joined by ;}"), first 12 hex. */
export function oasdiffFingerprint(rule: string, method: string | undefined, path: string | undefined, args: readonly string[]): string {
  return createHash("sha256").update(`${rule}:${method ?? ""}:${path ?? ""}:${args.join(";")}`).digest("hex").slice(0, 12);
}

/** "GET /a/{}" for an operation's route: the one join key between the engine and the graph. */
export function shapeOf(method: string, path: string): string {
  return routeShape(method.toUpperCase() as HttpVerb, path);
}

/** Route shape to the operations that have it, in document order. Built once per graph. */
const shapeMaps = new WeakMap<GraphIndex, Map<string, OperationNode[]>>();
export function operationsByShape(index: GraphIndex): Map<string, OperationNode[]> {
  let map = shapeMaps.get(index);
  if (!map) {
    map = new Map();
    for (const op of index.graph.operations.values()) {
      const shape = shapeOf(op.route.method, op.route.path);
      const list = map.get(shape);
      if (list) list.push(op);
      else map.set(shape, [op]);
    }
    shapeMaps.set(index, map);
  }
  return map;
}

function pick(list: readonly OperationNode[] | undefined, operationId: string | undefined): OperationNode | undefined {
  if (!list?.length) return undefined;
  if (list.length === 1 || !operationId) return list[0];
  return list.find((op) => op.operationId?.value === operationId) ?? list[0];
}

/** The argument with that role (the first one, or the n-th). */
export function argOf(rule: ModelRule | undefined, args: readonly string[], role: ArgRole, nth = 0): string | undefined {
  if (!rule) return undefined;
  let seen = 0;
  for (let i = 0; i < rule.argRoles.length; i += 1) {
    if (rule.argRoles[i] !== role) continue;
    if (seen === nth) return args[i];
    seen += 1;
  }
  return undefined;
}

/** oasdiff writes property paths with "/" between names and "items" for array items. */
export function propertyPath(value: string | undefined): string[] {
  if (!value) return [];
  return value.split("/").filter((part) => part !== "");
}

function locationOf(rule: ModelRule | undefined, args: readonly string[], row: OasdiffRow): WireLocation {
  if (!row.operation || !row.path) return { in: "document" };
  if (!rule) return { in: "operation" };
  const where = argOf(rule, args, "param-location");
  const name = argOf(rule, args, "param-name");
  if (where && name && PARAM_WHERE.has(where)) return { in: "param", where: where as "path" | "query" | "header" | "cookie", name };
  const status = argOf(rule, args, "status");
  const header = argOf(rule, args, "header");
  if (header && status && rule.direction === "response") return { in: "response-header", status, name: header };
  if (rule.area === "security") {
    const scheme = argOf(rule, args, "scheme");
    return scheme ? { in: "security", scheme } : { in: "security" };
  }
  const event = argOf(rule, args, "event");
  if (event) return { in: "event", name: event };
  const media = argOf(rule, args, "media");
  const path = propertyPath(argOf(rule, args, "property"));
  if (rule.direction === "response" && status) return { in: "response", status, path, ...(media ? { media } : {}) };
  if (rule.direction === "request" && (rule.area === "schema" || rule.area === "requestBody" || rule.area === "components")) return { in: "body", path, ...(media ? { media } : {}) };
  return { in: "operation" };
}

/** Removals and narrowings name what the base had: walk the base first for them, the head otherwise. */
function baseFirst(ruleId: string): boolean {
  return /(?:removed|deleted)/.test(ruleId);
}

function chosenMedia(media: readonly MediaBody[], name: string | undefined, chosen?: number): MediaBody | undefined {
  if (name) {
    const exact = media.find((row) => row.mediaType === name);
    if (exact) return exact;
  }
  if (chosen !== undefined && media[chosen]) return media[chosen];
  return media.find((row) => row.kind === "json") ?? media[0];
}

function statusMatches(status: string | number, arg: string): boolean {
  return String(status).toUpperCase() === arg.toUpperCase();
}

function responseFor(index: GraphIndex, op: OperationNode, status: string): ResponseDecl | undefined {
  const use = op.responses.find((row) => statusMatches(row.status, status));
  if (!use) return undefined;
  try {
    return index.response(use.response);
  } catch {
    return undefined;
  }
}

interface Walked {
  owner?: { type: TypeId; path: readonly string[] };
  pointer: JsonPointer;
}

/** The fields a decl offers by wire name: an object's own, or (for a union) the first variant that has the name. */
function step(index: GraphIndex, decl: TypeDecl, segment: string): { use: Use; pointer: JsonPointer } | undefined {
  const shape = decl.shape;
  switch (shape.kind) {
    case "object": {
      const field = shape.fields.find((row) => row.wire === segment);
      if (field) return { use: field.type, pointer: field.pointer };
      if (segment === "additionalProperties" && typeof shape.extra === "object") return { use: shape.extra.values, pointer: decl.pointer };
      return undefined;
    }
    case "array":
      return segment === "items" ? { use: shape.items, pointer: decl.pointer } : undefined;
    case "map":
      return segment === "additionalProperties" || segment === "values" ? { use: shape.values, pointer: decl.pointer } : undefined;
    case "union":
      for (const variant of shape.variants) {
        const inner = index.resolve(variant).decl;
        if (!inner) continue;
        const found = step(index, inner, segment);
        if (found) return found;
      }
      return undefined;
    default:
      return undefined;
  }
}

/**
 * Walks `path` from `start` through GraphIndex.resolve. The owner is the last decl a segment was read
 * from, with the segments read since. Undefined owner when a segment cannot be followed.
 */
export function walkOwner(index: GraphIndex, start: Use | undefined, path: readonly string[], startPointer: JsonPointer): Walked {
  if (!start) return { pointer: startPointer };
  let current: Use = start;
  let pointer = startPointer;
  let ownerDecl: TypeDecl | undefined = index.resolve(current).decl;
  let rest: string[] = [];
  if (ownerDecl) pointer = ownerDecl.pointer;
  for (const segment of path) {
    const decl = index.resolve(current).decl;
    if (!decl) return { pointer };
    if (decl !== ownerDecl) {
      ownerDecl = decl;
      rest = [];
    }
    const next = step(index, decl, segment);
    if (!next) return { pointer };
    rest.push(segment);
    current = next.use;
    pointer = next.pointer;
  }
  return ownerDecl ? { owner: { type: ownerDecl.id, path: rest }, pointer } : { pointer };
}

function walkSide(index: GraphIndex, op: OperationNode, location: WireLocation): Walked | undefined {
  switch (location.in) {
    case "body": {
      if (!op.body) return undefined;
      const media = chosenMedia(op.body.media, location.media, op.body.chosen);
      if (!media) return { pointer: op.pointer };
      return walkOwner(index, media.type, location.path, media.pointer);
    }
    case "response": {
      const response = responseFor(index, op, location.status);
      if (!response) return undefined;
      const media = chosenMedia(response.content, location.media);
      if (!media) return { pointer: response.pointer };
      return walkOwner(index, media.type, location.path, media.pointer);
    }
    case "param": {
      const param = op.params.find((row) => row.in === location.where && row.wire.toLowerCase() === location.name.toLowerCase());
      return param ? { pointer: param.pointer } : undefined;
    }
    case "response-header": {
      const response = responseFor(index, op, location.status);
      const header = response?.headers.find((row) => row.wire.toLowerCase() === location.name.toLowerCase());
      return header ? { pointer: header.pointer } : response ? { pointer: response.pointer } : undefined;
    }
    default:
      return { pointer: op.pointer };
  }
}

const linesOf = new WeakMap<SourceDocument, SpecLines>();
function linesFor(doc: SourceDocument): SpecLines {
  let lines = linesOf.get(doc);
  if (!lines) {
    lines = specLines(doc.text);
    linesOf.set(doc, lines);
  }
  return lines;
}

/**
 * A YAML spec's line table and parsed tree from one parse: the ChangeSet builder hands `root` to the loader
 * (LoadOptions.parsed) and records the table here for the document it loads, so locating rows never parses
 * the text a second time. Undefined for JSON text (JSON.parse is the cheaper read) or a text with YAML errors.
 */
export function parseWithLines(text: string): SpecLines | undefined {
  if (isJsonSpecText(text)) return undefined;
  const lines = specLines(text);
  return lines.clean ? lines : undefined;
}

/** Record the table parseWithLines made for the document loaded from its root. */
export function primeLines(doc: SourceDocument, lines: SpecLines): void {
  if (doc.text !== undefined && !linesOf.has(doc)) linesOf.set(doc, lines);
}

/**
 * Parse a document's line table now. The parse is the costly part of locating rows on a large spec, so the
 * ChangeSet builder calls this while the oasdiff child runs, and resolveRows then reads the cached table.
 */
export function warmLines(doc: SourceDocument): void {
  if (doc.dialect !== "graphql") linesFor(doc);
}

/** The file and, for a pointer in the entry file, the 1-based line it was written on. */
export function lineOf(doc: SourceDocument, pointer: JsonPointer): { file?: string; line?: number } {
  const origin = doc.origin(pointer);
  const entry = doc.files[0]?.uri;
  const uri = origin?.uri ?? entry;
  if (!uri) return {};
  if (uri !== entry || doc.dialect === "graphql") return { file: uri };
  const lines = linesFor(doc);
  const found = lines.locate(pointerParts(origin?.pointer ?? pointer));
  return found ? { file: uri, line: found.line } : { file: uri };
}

export function resolveRows(rows: readonly OasdiffRow[], context: ResolveContext): { changes: WireChange[]; unparsed: number; unjoined: number } {
  const headShapes = operationsByShape(context.head);
  const baseShapes = operationsByShape(context.base);
  const changes: WireChange[] = [];
  const withLines = context.lines !== false;
  let unparsed = 0;
  let unjoined = 0;
  for (const row of rows) {
    const rule = MODEL_RULES.get(row.id);
    const recovered = recoverArgs(row, rule);
    if (!recovered.recovered) unparsed += 1;
    const level: WireLevel = rule?.level ?? ROW_LEVEL[row.level];
    const direction: Direction = rule?.direction ?? "none";
    const location = locationOf(rule, recovered.args, row);

    let operationKey: OperationKey | undefined;
    let operationId: WireChange["operationId"];
    let headOp: OperationNode | undefined;
    let baseOp: OperationNode | undefined;
    if (row.operation && row.path) {
      const shape = shapeOf(row.operation, row.path);
      headOp = pick(headShapes.get(shape), row.operationId);
      baseOp = pick(baseShapes.get(shape), row.operationId);
      operationKey = (headOp ?? baseOp)?.key;
      if (!operationKey) unjoined += 1;
      const before = baseOp?.operationId?.value;
      const after = headOp?.operationId?.value;
      if (before !== undefined || after !== undefined) operationId = { ...(before !== undefined ? { before } : {}), ...(after !== undefined ? { after } : {}) };
    }

    let owner: WireChange["owner"];
    let at: WireChange["at"];
    const sides: Array<["base" | "head", GraphIndex, SourceDocument, OperationNode | undefined]> = [
      ["head", context.head, context.headDoc, headOp],
      ["base", context.base, context.baseDoc, baseOp],
    ];
    if (baseFirst(row.id)) sides.reverse();
    for (const [side, index, doc, op] of sides) {
      if (!op) continue;
      const walked = walkSide(index, op, location);
      if (!walked) continue;
      owner = walked.owner;
      at = { side, pointer: walked.pointer, ...(withLines ? lineOf(doc, walked.pointer) : {}) };
      if (owner || (location.in !== "body" && location.in !== "response")) break;
    }
    if (!at && !row.operation && row.section === "components") {
      const schema = rule && argOf(rule, recovered.args, "schema");
      if (schema) {
        const pointer = pointerChild("#/components/schemas", schema);
        const doc = context.baseDoc.get(pointer) !== undefined ? context.baseDoc : context.headDoc;
        at = { side: doc === context.baseDoc ? "base" : "head", pointer, ...(withLines ? lineOf(doc, pointer) : {}) };
      }
    }

    changes.push({
      rule: row.id,
      level,
      direction,
      effect: rule?.effect ?? "unknown",
      ...(operationKey ? { operationKey } : {}),
      ...(operationId ? { operationId } : {}),
      location,
      args: recovered.args,
      argsRecovered: recovered.recovered,
      text: row.text,
      ...(owner ? { owner } : {}),
      ...(at ? { at } : {}),
      fingerprint: row.fingerprint ?? oasdiffFingerprint(row.id, row.operation, row.path, recovered.args),
      source: "oasdiff",
    });
  }
  return { changes, unparsed, unjoined };
}
