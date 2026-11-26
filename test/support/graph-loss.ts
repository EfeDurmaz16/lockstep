// The undiagnosed-loss rule of design-pr3 4.3 (the AR-17 rule): wherever an operation carries less type than
// a kit needs, the graph must say why. For every operation, a JSON media on the success response with no type,
// or a request body or parameter Use that is a ScalarUse of kind unknown, needs a diagnostic whose operation
// is that key or whose pointer is under that operation (or under the success response's own pointer, when the
// operation uses a component response, which is lowered once for every operation that uses it).
import type { ApiGraph, OperationNode, Use } from "../../src/graph/types.js";
import { isRecord } from "../../src/source/json.js";
import { pointerGet, type JsonPointer } from "../../src/source/pointers.js";

export interface UntypedSite {
  readonly site: "success" | "body" | "param";
  /** Where the untyped Use or media sits. */
  readonly pointer: JsonPointer;
  /** The media type, or "<in> <name>" for a parameter. */
  readonly detail: string;
}

export interface UndiagnosedLoss {
  readonly operation: string;
  readonly sites: readonly UntypedSite[];
}

function unknownScalar(use: Use | undefined): boolean {
  return use !== undefined && !("id" in use) && use.scalar.kind === "unknown";
}

function under(pointer: string, root: string): boolean {
  return pointer === root || pointer.startsWith(`${root}/`);
}

/** The sites of one operation where the graph carries no type a kit could use. */
export function untypedSites(graph: ApiGraph, node: OperationNode): UntypedSite[] {
  const out: UntypedSite[] = [];
  const success = node.success ? graph.responses.byId.get(node.success.response) : undefined;
  for (const media of success?.content ?? []) {
    if (media.kind === "json" && media.type === undefined) out.push({ site: "success", pointer: media.pointer, detail: media.mediaType });
  }
  for (const media of node.body?.media ?? []) {
    if (unknownScalar(media.type)) out.push({ site: "body", pointer: media.pointer, detail: media.mediaType });
  }
  for (const param of node.params) {
    if (unknownScalar(param.type)) out.push({ site: "param", pointer: param.pointer, detail: `${param.in} ${param.wire}` });
  }
  return out;
}

/** Operations with an untyped site and no diagnostic that names the operation or sits under it. */
export function undiagnosedLoss(graph: ApiGraph): UndiagnosedLoss[] {
  const byOperation = new Set<string>();
  const pointers: string[] = [];
  for (const row of graph.diagnostics) {
    if (row.operation) byOperation.add(row.operation);
    pointers.push(row.pointer);
  }
  const out: UndiagnosedLoss[] = [];
  for (const node of graph.operations.values()) {
    const sites = untypedSites(graph, node);
    if (!sites.length || byOperation.has(node.key)) continue;
    const roots = [node.pointer, ...(node.success ? [graph.responses.byId.get(node.success.response)?.pointer] : [])].filter((root): root is JsonPointer => root !== undefined);
    if (pointers.some((pointer) => roots.some((root) => under(pointer, root)))) continue;
    out.push({ operation: node.key, sites });
  }
  return out;
}

/** Keywords that make a schema say something about its type: a schema with one of these is not "any". */
const TYPING_KEYWORDS = ["type", "$ref", "properties", "items", "allOf", "oneOf", "anyOf", "enum", "const", "additionalProperties", "prefixItems"];

/**
 * Untyped success and body sites whose source media declares a schema that types it. A media.untyped row
 * excuses a media the author left untyped; it cannot excuse one the lowerer dropped. This is the half of the
 * rule the lowerer cannot satisfy by writing a row: planting `type = undefined` where responses.ts lowers a
 * media turns every typed fixture red here, while undiagnosedLoss stays green because the same line writes
 * the row. A `$ref` counts only when it resolves inside the document.
 */
export function typeDroppedSites(graph: ApiGraph, root: unknown): UntypedSite[] {
  const out: UntypedSite[] = [];
  for (const node of graph.operations.values()) {
    for (const site of untypedSites(graph, node)) {
      if (site.site === "param") continue;
      const media = pointerGet(root, site.pointer);
      const schema = isRecord(media) ? media.schema : undefined;
      if (!isRecord(schema)) continue;
      if (typeof schema.$ref === "string") {
        if (schema.$ref.startsWith("#") && pointerGet(root, schema.$ref) !== undefined) out.push(site);
        continue;
      }
      if (TYPING_KEYWORDS.some((keyword) => schema[keyword] !== undefined)) out.push(site);
    }
  }
  return out;
}
