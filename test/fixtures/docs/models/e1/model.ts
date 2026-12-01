// Expands the compact hand-written DocsModel JSON of this folder into a full DocsModel (design PR 9 section 6.1:
// E1 works against hand-written models, not D1's builder). Defaults only: anchor, contract, legacyId, site.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { DocBlock, DocsModel, DocValue, EndpointRef, ExampleGroup, Lowered, ParamDoc, WireCall } from "../../../../../src/docs/types.js";

/**
 * Shorthand for a wire call: "POST /v2/orders?store_id=s1" with `json` (plain JSON) and `headers`. A string
 * "@hole:N" anywhere in it is hole N of the block. `via` defaults to "curl".
 */
export interface CompactWire {
  wire: string;
  json?: unknown;
  form?: Record<string, string>;
  headers?: Record<string, string>;
  host?: string;
  via?: string;
}
/** Shorthand for a response sample. */
export interface CompactResponse {
  response: unknown;
  status?: number;
  partial?: boolean;
}

export interface CompactBlock extends Partial<Omit<DocBlock, "anchor" | "lowered">> {
  id: string;
  code: string;
  lowered: Array<DocBlock["lowered"][number] | CompactWire | CompactResponse>;
  page?: string;
  tab?: { group: string; label: string; flavor?: string };
}
export interface CompactModel {
  blocks: CompactBlock[];
  groups?: Array<{ id: string; operation?: string; requests: string[]; responses?: string[]; canGate?: boolean }>;
  params?: ParamDoc[];
  endpoints?: EndpointRef[];
}

/** Plain JSON as a DocValue; "@hole:N" is hole N. */
export function docValue(value: unknown): DocValue {
  if (typeof value === "string") {
    const hole = /^@hole:(\d+)$/.exec(value);
    if (hole) return { t: "hole", hole: Number(hole[1]) };
    return { t: "lit", v: value };
  }
  if (value === null || typeof value === "number" || typeof value === "boolean") return { t: "lit", v: value };
  if (Array.isArray(value)) return { t: "arr", items: value.map(docValue) };
  return { t: "obj", fields: Object.entries(value as Record<string, unknown>).map(([key, child]) => [key, docValue(child)]) };
}

function expandLowered(item: CompactBlock["lowered"][number], code: string): Lowered {
  const span = { start: 0, end: code.length };
  if ("wire" in item) {
    const [method, target] = item.wire.split(" ") as [string, string];
    const at = target.indexOf("?");
    const path = at === -1 ? target : target.slice(0, at);
    const query = at === -1 ? [] : target.slice(at + 1).split("&").map((pair): [string, DocValue] => {
      const eq = pair.indexOf("=");
      return [eq === -1 ? pair : pair.slice(0, eq), docValue(eq === -1 ? "" : decodeURIComponent(pair.slice(eq + 1)))];
    });
    const body: WireCall["body"] = item.json !== undefined
      ? { encoding: "json", value: docValue(item.json), fields: item.json && typeof item.json === "object" && !Array.isArray(item.json) ? Object.keys(item.json) : [] }
      : item.form ? { encoding: "form", value: docValue(item.form), fields: Object.keys(item.form) } : undefined;
    return {
      kind: "wire", method, path, query,
      headers: Object.entries(item.headers ?? {}).map(([name, value]): [string, DocValue] => [name, docValue(value)]),
      ...(body ? { body } : {}), ...(item.host ? { host: item.host } : {}), via: item.via ?? "curl", span,
    };
  }
  if ("response" in item) return { kind: "response", value: docValue(item.response), partial: item.partial ?? false, ...(item.status ? { status: item.status } : {}), span };
  return item;
}

export function expandModel(compact: CompactModel): DocsModel {
  const blocks: DocBlock[] = compact.blocks.map((block, i) => ({
    legacyId: `${block.page ?? "page.md"}:${i + 1}`,
    lang: "bash",
    syntax: "curl",
    kind: "api",
    hostClass: "api",
    holes: [],
    contract: { check: "auto", unknownKeys: [], source: "default" },
    ...block,
    lowered: block.lowered.map((item) => expandLowered(item, block.code)),
    anchor: { page: block.page ?? "page.md", headingPath: ["Example"], ordinal: i, rendition: "local-file", line: i * 10 + 1, ...(block.tab ? { tab: block.tab } : {}) },
  }));
  const byId = new Map(blocks.map((block) => [block.id, block]));
  const groups: ExampleGroup[] = (compact.groups ?? []).map((group) => ({
    id: group.id,
    ...(group.operation ? { operation: group.operation as ExampleGroup["operation"] } : {}),
    binding: [{ by: "url", confidence: "high" }],
    requests: group.requests.map((id) => byId.get(id)!),
    responses: (group.responses ?? []).map((id) => byId.get(id)!),
    canGate: group.canGate ?? true,
  }));
  return {
    schema: "lockstep.docs-model/v1",
    site: {
      schema: "lockstep.site/v1", origin: "file://docs", scope: "/", platform: "generic", fingerprint: [], robots: { fetched: false, disallowed: 0 },
      llms: { nested: [] }, sitemaps: [], specs: [], pages: [], budget: { maxPages: 2000, maxBytes: 1, wallMs: 1, perHostConcurrency: 4, minIntervalMs: 0 }, skipped: [], complete: true,
    },
    groups,
    blocks,
    params: compact.params ?? [],
    endpoints: compact.endpoints ?? [],
    extraction: [],
    apiHosts: [],
    stats: { pages: 1, blocks: blocks.length, apiRelevant: blocks.length, lowered: blocks.length, outOfScopeLanguage: 0, ms: 0 },
  };
}

export function loadModel(name: string): DocsModel {
  return expandModel(JSON.parse(readFileSync(join(import.meta.dirname, name), "utf8")) as CompactModel);
}

export const E1_DIR = import.meta.dirname;
