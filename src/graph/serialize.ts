import { createHash } from "node:crypto";
import type { ApiIR } from "../ir.js";
import type { OperationKey } from "../match/key.js";
import type { Digest } from "../source/document.js";
import { isRecord, type JsonObject } from "../source/json.js";
import type { Diagnostic } from "./diagnostics.js";
import { graphFromLegacyIr, legacyFileMeta } from "./from-legacy.js";
import { CanonicalHasher, digestOfTriples, graphDigest, graphRecordTriples, nodeDigest } from "./hash.js";
import {
  GRAPH_FORMAT,
  type ApiGraph,
  type AuthModel,
  type ErrorTypeDecl,
  type ErrorTypeId,
  type EventCatalog,
  type OperationNode,
  type ResponseDecl,
  type ResponseId,
  type TypeDecl,
  type TypeId,
} from "./types.js";

/**
 * The graph file: one JSON record per line, so no step holds a string larger
 * than one record.
 *
 *   line 1   {"format":"lockstep.graph/2","api":...,"source":...}
 *   records  {"k":"type","v":TypeDecl}       in the graph's type order
 *            {"k":"response","v":ResponseDecl}
 *            {"k":"errorType","v":ErrorTypeDecl}
 *            {"k":"op","v":OperationNode}     in document order
 *            {"k":"auth","v":AuthModel}       one
 *            {"k":"events","v":EventCatalog}  one
 *            {"k":"diag","v":Diagnostic}      in the graph's order
 *   last     {"k":"end","digest":"sha256:...","records":n,"lines":"sha256:..."}
 *
 * `digest` is graphDigest, the semantic digest. `lines` is sha256 over every
 * byte before the end line, so a file whose header or diagnostics were edited
 * is refused too, though neither is in graphDigest. Values are written by
 * JSON.stringify in their own key order; a Map is written as an object of its
 * entries sorted by key and a Set as an array sorted by each value's canonical
 * digest, so a graph is written the same way every time.
 */

export const GRAPH_FILE = "graph.ndjson";

/** Receives the file a line at a time. Each line ends with "\n". */
export interface GraphSink {
  write(line: string): void;
}

type RecordKind = "type" | "response" | "errorType" | "op" | "auth" | "events" | "diag";

/** Maps and Sets in a fixed order; everything else as JSON.stringify writes it. */
function replacer(_key: string, value: unknown): unknown {
  if (value instanceof Map) {
    return Object.fromEntries([...value].map(([key, item]) => [String(key), item] as const).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)));
  }
  if (value instanceof Set) {
    return [...value]
      .map((item) => ({ item, key: new CanonicalHasher().update(item).digest() }))
      .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
      .map((entry) => entry.item);
  }
  return value;
}

function lineJson(value: unknown): string {
  return JSON.stringify(value, replacer);
}

function recordLine(kind: RecordKind, value: unknown): string {
  return `{"k":${JSON.stringify(kind)},"v":${lineJson(value)}}`;
}

/** The lines of the file, end line included, and the digest the end line carries. */
function* fileLines(graph: ApiGraph, out: { digest?: Digest }): Generator<string> {
  const bytes = createHash("sha256");
  const triples: Array<[string, string, Digest]> = [];
  let records = 0;
  const emit = (line: string): string => {
    bytes.update(`${line}\n`, "utf8");
    return line;
  };
  yield emit(`{"format":${JSON.stringify(GRAPH_FORMAT)},"api":${lineJson(graph.api)},"source":${lineJson(graph.source)}}`);
  // graphDigest's node triples, collected as the records go by so no node is hashed twice.
  for (const decl of graph.types.values()) {
    triples.push(["type", decl.id, nodeDigest(decl)]);
    records += 1;
    yield emit(recordLine("type", decl));
  }
  for (const decl of graph.responses.byId.values()) {
    triples.push(["response", decl.id, nodeDigest(decl)]);
    records += 1;
    yield emit(recordLine("response", decl));
  }
  for (const decl of graph.errorTypes.values()) {
    triples.push(["errorType", decl.id, nodeDigest(decl)]);
    records += 1;
    yield emit(recordLine("errorType", decl));
  }
  for (const op of graph.operations.values()) {
    triples.push(["op", op.key, nodeDigest(op)]);
    records += 1;
    yield emit(recordLine("op", op));
  }
  records += 2;
  yield emit(recordLine("auth", graph.auth));
  yield emit(recordLine("events", graph.events));
  for (const row of graph.diagnostics) {
    records += 1;
    yield emit(recordLine("diag", row));
  }
  const digest = digestOfTriples([...graphRecordTriples(graph), ...triples]);
  out.digest = digest;
  yield `{"k":"end","digest":${JSON.stringify(digest)},"records":${records},"lines":${JSON.stringify(`sha256:${bytes.digest("hex")}`)}}`;
}

/** The file's lines without line breaks, end line last. */
export function graphLines(graph: ApiGraph): Iterable<string> {
  return { [Symbol.iterator]: () => fileLines(graph, {}) };
}

/** Writes the file one line at a time ("\n" after each) and returns graphDigest. */
export function writeGraph(graph: ApiGraph, sink: GraphSink): Digest {
  const out: { digest?: Digest } = {};
  for (const line of fileLines(graph, out)) sink.write(`${line}\n`);
  return out.digest!;
}

function describeFormat(value: JsonObject): string {
  if (typeof value.format === "string") return `format ${JSON.stringify(value.format)}`;
  const keys = Object.keys(value).slice(0, 6);
  return keys.length ? `a JSON object with keys ${keys.join(", ")}` : "an empty JSON object";
}

function refuse(found: string): never {
  throw new Error(`not a Lockstep graph file: found ${found}; this version reads ${GRAPH_FORMAT} (${GRAPH_FILE}) and a v1 ir.json`);
}

function parseLine(line: string, number: number): JsonObject {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    throw new Error(`${GRAPH_FILE} line ${number} is not JSON`);
  }
  if (!isRecord(value)) throw new Error(`${GRAPH_FILE} line ${number} is not a JSON object`);
  return value;
}

function readNdjson(text: string): ApiGraph {
  const all = text.split("\n");
  if (all.at(-1) === "") all.pop();
  const head = parseLine(all[0] ?? "", 1);
  const bytes = createHash("sha256");
  bytes.update(`${all[0]}\n`, "utf8");
  const types = new Map<TypeId, TypeDecl>();
  const responses = new Map<ResponseId, ResponseDecl>();
  const errorTypes = new Map<ErrorTypeId, ErrorTypeDecl>();
  const operations = new Map<OperationKey, OperationNode>();
  const diagnostics: Diagnostic[] = [];
  let auth: AuthModel | undefined;
  let events: EventCatalog | undefined;
  let records = 0;
  let end: JsonObject | undefined;
  for (let index = 1; index < all.length; index += 1) {
    const line = all[index]!;
    if (end) throw new Error(`${GRAPH_FILE} has data after its end record (line ${index + 1})`);
    const row = parseLine(line, index + 1);
    if (row.k === "end") {
      end = row;
      continue;
    }
    bytes.update(`${line}\n`, "utf8");
    records += 1;
    const value = row.v;
    if (!isRecord(value)) throw new Error(`${GRAPH_FILE} line ${index + 1} has no record value`);
    switch (row.k) {
      case "type":
        types.set(value.id as TypeId, value as unknown as TypeDecl);
        break;
      case "response":
        responses.set(value.id as ResponseId, value as unknown as ResponseDecl);
        break;
      case "errorType":
        errorTypes.set(value.id as ErrorTypeId, value as unknown as ErrorTypeDecl);
        break;
      case "op":
        operations.set(value.key as OperationKey, value as unknown as OperationNode);
        break;
      case "auth": {
        const schemes = isRecord(value.schemes) ? value.schemes : {};
        auth = { ...(value as unknown as AuthModel), schemes: new Map(Object.entries(schemes)) as AuthModel["schemes"] };
        break;
      }
      case "events":
        events = value as unknown as EventCatalog;
        break;
      case "diag":
        diagnostics.push(value as unknown as Diagnostic);
        break;
      default:
        throw new Error(`${GRAPH_FILE} line ${index + 1} has an unknown record kind ${JSON.stringify(row.k)}`);
    }
  }
  if (!end) throw new Error(`${GRAPH_FILE} is truncated: it has no end record`);
  if (end.records !== records) throw new Error(`${GRAPH_FILE} is truncated or padded: it holds ${records} records and its end record says ${String(end.records)}`);
  if (end.lines !== `sha256:${bytes.digest("hex")}`) {
    throw new Error(`${GRAPH_FILE} was changed after it was written: its bytes do not match the end record`);
  }
  if (!auth || !events) throw new Error(`${GRAPH_FILE} has no ${auth ? "events" : "auth"} record`);
  const graph: ApiGraph = {
    format: GRAPH_FORMAT,
    api: head.api as ApiGraph["api"],
    source: head.source as ApiGraph["source"],
    types,
    operations,
    responses: { byId: responses },
    errorTypes,
    auth,
    events,
    diagnostics,
  };
  const digest = graphDigest(graph);
  if (end.digest !== digest) throw new Error(`${GRAPH_FILE} digest mismatch: the end record says ${String(end.digest)} and the records hash to ${digest}`);
  return graph;
}

/**
 * Accepts graph.ndjson and a v1 ir.json (a JSON object with `resources` and `schemas`), which it migrates through graphFromLegacyIr.
 * Refuses an unknown format with a message that names the format it found. Verifies the end record.
 */
export function readGraph(text: string): ApiGraph {
  const body = text.trimStart();
  const newline = body.indexOf("\n");
  const first = (newline === -1 ? body : body.slice(0, newline)).trim();
  let head: unknown;
  try {
    head = JSON.parse(first);
  } catch {
    head = undefined;
  }
  if (isRecord(head) && "format" in head) {
    if (head.format === GRAPH_FORMAT) return readNdjson(body);
    refuse(describeFormat(head));
  }
  let whole: unknown;
  try {
    whole = JSON.parse(body);
  } catch {
    refuse("text that is neither JSON lines nor one JSON document");
  }
  if (!isRecord(whole)) refuse(Array.isArray(whole) ? "a JSON array" : `a JSON ${typeof whole}`);
  if (Array.isArray(whole.resources) && isRecord(whole.schemas)) {
    const api = whole as unknown as ApiIR;
    return graphFromLegacyIr(api, legacyFileMeta(api, text));
  }
  return refuse(describeFormat(whole));
}
