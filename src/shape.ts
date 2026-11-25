import type { ApiIR, HttpMethod, OperationKind, Resource } from "./ir.js";

const NOISE_SEGMENTS = new Set([
  "api",
  "rest",
  "openapi",
  "public",
  "internal",
  "graphql",
  "json",
]);

const NOISE_TAGS = new Set([
  ...NOISE_SEGMENTS,
  "core",
  "default",
  "general",
  "other",
  "misc",
  "common",
  "all",
  "root",
]);

const MEGA_TAG_SHARE = 0.4;
const MEGA_TAG_MIN_OPS = 30;
const DUMP_SHARE = 0.45;
const DUMP_MIN_OPS = 20;

export function slugify(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function isVersionSegment(seg: string): boolean {
  const value = seg.toLowerCase();
  return /^v\d+$/.test(value) || /^\d{4}-\d{2}-\d{2}/.test(value) || /^\d+$/.test(value);
}

export function isGroupPrefix(seg: string): boolean {
  return seg.startsWith("__");
}

export function isContainerSegment(seg: string): boolean {
  return slugify(seg) === "resources";
}

export function isNoiseSegment(seg: string): boolean {
  if (isGroupPrefix(seg)) return true;
  const value = slugify(seg);
  return !value || isVersionSegment(value) || NOISE_SEGMENTS.has(value);
}

export function pathForNaming(path: string): string {
  return path.split("#")[0]?.split("?")[0] ?? path;
}

export function compactName(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9]/g, "");
}

const GET_LIKE = new Set(["get", "retrieve", "fetch", "find", "show", "read", "info"]);
const LIST_LIKE = new Set(["list", "listall", "all"]);
const CREATE_LIKE = new Set(["create", "add", "insert", "new", "post"]);
const UPDATE_LIKE = new Set(["update", "modify", "replace", "upsert", "edit", "patch", "put"]);
const DELETE_LIKE = new Set(["delete", "remove", "destroy", "del"]);
const ACTION_LIKE = new Set(["search", "start", "addtocart"]);

export function isAddToCartStyle(seg: string): boolean {
  const value = compactName(seg);
  return value === "addtocart" || /^addto[a-z]+$/.test(value);
}

export function isVerbLeaf(seg: string): boolean {
  const value = compactName(seg);
  return (
    GET_LIKE.has(value) ||
    LIST_LIKE.has(value) ||
    CREATE_LIKE.has(value) ||
    UPDATE_LIKE.has(value) ||
    DELETE_LIKE.has(value) ||
    ACTION_LIKE.has(value) ||
    isAddToCartStyle(seg)
  );
}

export function roleFromVerbLeaf(seg: string): OperationKind {
  const value = compactName(seg);
  if (LIST_LIKE.has(value)) return "list";
  if (GET_LIKE.has(value)) return "get";
  if (isAddToCartStyle(seg)) return "action";
  if (CREATE_LIKE.has(value)) return "create";
  if (UPDATE_LIKE.has(value)) return "update";
  if (DELETE_LIKE.has(value)) return "delete";
  return "action";
}

export function staticPathSegments(path: string): string[] {
  const raw = pathForNaming(path).replace(/^\//, "").split("/").filter(Boolean);
  const out: string[] = [];
  for (const part of raw) {
    if (part.startsWith("{") && part.endsWith("}")) continue;
    for (const bit of part.split(".")) {
      if (!bit || isVersionSegment(bit) || isNoiseSegment(bit)) continue;
      out.push(bit);
    }
  }
  return out;
}

export function skipContainers(segments: string[]): string[] {
  return segments.filter((seg, index) => {
    if (!isContainerSegment(seg)) return true;
    return !segments.slice(index + 1).some((later) => !isVerbLeaf(later));
  });
}

export interface ShapedPath {
  entity: string;
  parents: string[];
  leaf?: string;
  peeled: boolean;
}

export function shapeSegments(path: string): ShapedPath {
  const usable = skipContainers(staticPathSegments(path));
  const last = usable.at(-1);
  if (last && isVerbLeaf(last) && usable.length >= 2) {
    const head = usable.slice(0, -1);
    return {
      entity: head.at(-1) ?? last,
      parents: head.slice(0, -1),
      leaf: last,
      peeled: true,
    };
  }
  return {
    entity: last ?? "root",
    parents: usable.length > 1 ? usable.slice(0, -1) : [],
    peeled: false,
  };
}

function lowerFirst(raw: string): string {
  return raw ? `${raw[0]?.toLowerCase() ?? ""}${raw.slice(1)}` : raw;
}

export function authoredOpParts(
  operationId: string | undefined,
  entity: string,
): { resource: string; verb: string } | undefined {
  if (!operationId) return undefined;
  for (const sep of [".", "_"] as const) {
    const index = operationId.lastIndexOf(sep);
    if (index <= 0) continue;
    const resource = operationId.slice(0, index);
    const verb = operationId.slice(index + 1);
    if (!resource || !verb) continue;
    if (compactName(resource) !== compactName(entity)) continue;
    return { resource, verb };
  }
  return undefined;
}

export function authoredResourceField(entity: string, operationId?: string): string | undefined {
  const parts = authoredOpParts(operationId, entity);
  return parts ? lowerFirst(parts.resource) : undefined;
}

export function authoredMethodField(entity: string, leaf: string, operationId?: string): string | undefined {
  const parts = authoredOpParts(operationId, entity);
  if (!parts) return undefined;
  if (compactName(parts.verb) !== compactName(leaf)) return undefined;
  return lowerFirst(parts.verb);
}

export function kindFromPath(method: HttpMethod, path: string): OperationKind {
  if (/health|ready|livez|readyz/i.test(path)) return "action";
  const clean = pathForNaming(path);
  const last = clean.split("/").filter(Boolean).at(-1) ?? "";
  const lastIsParam = last.startsWith("{");
  const hasId = /\{[^}]+\}/.test(clean);
  const segments = staticPathSegments(path);
  const lastStatic = segments.at(-1) ?? "";
  if (isVerbLeaf(lastStatic) && (segments.length >= 2 || method === "get")) {
    return roleFromVerbLeaf(lastStatic);
  }
  if (method === "get" && (!hasId || !lastIsParam)) return "list";
  if (method === "get") return "get";
  if (method === "post" && (!hasId || !lastIsParam)) return "create";
  if (method === "patch" || method === "put") return "update";
  if (method === "delete") return "delete";
  return "action";
}

export function isNoiseTag(tag: string): boolean {
  const value = slugify(tag);
  return !value || value.length > 48 || isVersionSegment(value) || NOISE_TAGS.has(value);
}

export function pathResourceName(path: string, operationId?: string): string {
  const shaped = shapeSegments(path);
  const authored = authoredResourceField(shaped.entity, operationId);
  if (authored) return authored;
  const slug = slugify(shaped.entity);
  if (slug) return slug;
  const parts = pathForNaming(path).split("/").filter(Boolean);
  const fallback = parts.filter((part) => !part.startsWith("{"));
  return slugify(fallback.at(-1) ?? "root") || "root";
}

export function firstUsableTag(tags: unknown): string | undefined {
  if (!Array.isArray(tags) || typeof tags[0] !== "string") return undefined;
  if (isNoiseTag(tags[0])) return undefined;
  const slug = slugify(tags[0]);
  return slug || undefined;
}

export function resourceName(
  path: string,
  tags: unknown,
  tagShare = 0,
  totalOps = 0,
  operationId?: string,
): string {
  const tagged = firstUsableTag(tags);
  const mega = totalOps > MEGA_TAG_MIN_OPS && tagShare > MEGA_TAG_SHARE;
  if (tagged && !mega) return tagged;
  return pathResourceName(path, operationId);
}

export function tagShares(ops: ReadonlyArray<{ tags: unknown }>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const op of ops) {
    const tag = firstUsableTag(op.tags);
    if (!tag) continue;
    counts.set(tag, (counts.get(tag) ?? 0) + 1);
  }
  const total = ops.length || 1;
  return new Map([...counts.entries()].map(([tag, count]) => [tag, count / total]));
}

/** One operation as the resource grouping reads it. */
export interface GroupingRow {
  readonly method: string;
  /** The path as the spec writes it, query and fragment included. */
  readonly path: string;
  /** `groupingTags` of the operation's `tags`. */
  readonly tags: readonly string[];
  readonly operationId?: string;
}

/** Which resource each operation belongs to. */
export interface ResourceGrouping {
  /** The resource name of each row, in row order. */
  readonly names: readonly string[];
  /** Every resource name once, in the order resources are listed. */
  readonly order: readonly string[];
}

/**
 * The operation's tags as grouping reads them: only the first tag is ever
 * used, and only when it is a string, so a list whose first entry is not a
 * string groups as untagged.
 */
export function groupingTags(raw: unknown): string[] {
  return Array.isArray(raw) && typeof raw[0] === "string" ? raw.filter((tag): tag is string => typeof tag === "string") : [];
}

/**
 * The resource grouping step: the one place an operation's resource name is
 * derived. A usable first tag names the resource unless that tag covers more
 * than 40 percent of an API above 30 operations; otherwise the path's shape
 * does (an authored `resource_verb` operationId can name it). Resources are
 * listed by name. Pure: the rows are all it reads.
 */
export function groupResources(rows: readonly GroupingRow[]): ResourceGrouping {
  const shares = tagShares(rows);
  const names = rows.map((row) => {
    const tag = firstUsableTag(row.tags);
    return resourceName(row.path, row.tags, tag ? shares.get(tag) ?? 0 : 0, rows.length, row.operationId);
  });
  const order = [...new Set(names)].sort((a, b) => a.localeCompare(b));
  return { names, order };
}

export function largestResource(ir: ApiIR): { name: string; ops: number; share: number } {
  const total = ir.resources.reduce((n, resource) => n + resource.operations.length, 0);
  let best = { name: "", ops: 0, share: 0 };
  for (const resource of ir.resources) {
    if (resource.operations.length > best.ops) {
      best = {
        name: resource.name,
        ops: resource.operations.length,
        share: total ? resource.operations.length / total : 0,
      };
    }
  }
  return best;
}

export function isDumpGrouping(ir: ApiIR): boolean {
  const total = ir.resources.reduce((n, resource) => n + resource.operations.length, 0);
  if (total < DUMP_MIN_OPS) return false;
  return largestResource(ir).share > DUMP_SHARE;
}

function versionNamed(name: string): boolean {
  return isNoiseSegment(name) || isVersionSegment(name);
}

export function hasVersionResource(ir: ApiIR): boolean {
  const total = ir.resources.reduce((n, resource) => n + resource.operations.length, 0);
  if (!total) return false;
  const versionOps = ir.resources
    .filter((resource) => versionNamed(resource.name))
    .reduce((n, resource) => n + resource.operations.length, 0);
  return versionNamed(largestResource(ir).name) || versionOps / total > DUMP_SHARE;
}

export function groupingKind(ir: ApiIR): "good" | "dump" | "version" {
  if (hasVersionResource(ir)) return "version";
  if (isDumpGrouping(ir)) return "dump";
  return "good";
}

export function sortResources(resources: Resource[]): Resource[] {
  return [...resources].sort((a, b) => a.name.localeCompare(b.name));
}
