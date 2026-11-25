import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, extname, normalize, relative, resolve, sep } from "node:path";
import { HTTP_METHODS } from "../ir.js";
import type { OverlayAuth, SpecOverlay } from "../overlay.js";
import { contentDigest, parseSpecText, type Digest } from "./document.js";
import { isRecord, type JsonObject } from "./json.js";
import { decodePointerPart, escapePointerPart, pointerGet, pointerOf } from "./pointers.js";

/**
 * Everything the loader does to a parsed document before anything reads it:
 * the project overlay (`applyOverlay`, `applyOverlayOperationIds`), the
 * remote-ref walk `fetchRemoteRefs` uses to know what to fetch
 * (`remoteTargets`), and bundling (`bundleExternalRefs`).
 *
 * Bundling turns a multi-file or remote-ref spec into one document the parser can
 * read with local `#/` pointers only.
 *
 * The hard part is sharing. A schema file whose entries reference each other
 * (`a0.x -> a1`, `a0.y -> a1`, `a1.x -> a2`, ...) is a DAG; copying the target
 * at every use turns it into a tree that doubles per level. Twenty-two levels
 * in a 1.7 KB file took 147 s and produced a 524 MB IR. So a ref in a schema
 * position is never copied: its target is hoisted once into the entry
 * document's schema container under a name, and every use becomes a local
 * `#/components/schemas/<name>` ref (`#/definitions/<name>` for Swagger 2).
 * The parser already expands each local ref once per schema, so the work is
 * linear in the size of the files, and the schemas keep their names.
 *
 * A ref anywhere else (a path item, a parameter, a response) is inlined, as
 * before, from a memoized walk: the target is read once and cloned per use.
 * Those objects are shallow once their schema refs are local, and the parser
 * and overlays treat them as owned by the place they sit in.
 *
 * Nothing here throws on a ref it cannot follow. A ref outside the spec
 * folder, to a missing file or pointer, to a URL nobody fetched, or past the
 * node budget stays a `$ref` in file or URL form, and the omission scan names
 * it (`ref.file`, `ref.remote`).
 *
 * The bundler also records what it read (`BundleTrace.files`) and where each
 * hoisted or inlined subtree came from (`BundleTrace.origins`), so a pointer in
 * the bundled document can be traced back to its file.
 */

type Json = JsonObject;

/* ---------------------------------------------------------------- overlay */

export function rewriteRef(ref: string, refs: Record<string, string>): string {
  const prefixes = Object.keys(refs).sort((a, b) => b.length - a.length);
  for (const prefix of prefixes) {
    if (!ref.startsWith(prefix)) continue;
    const rest = ref.slice(prefix.length).replace(/^\/+/, "");
    const base = refs[prefix] ?? "";
    return `${base.replace(/\/+$/, "")}/${rest}`;
  }
  return ref;
}

function rewriteRefs(node: unknown, refs: Record<string, string>): unknown {
  if (Array.isArray(node)) return node.map((item) => rewriteRefs(item, refs));
  if (!isRecord(node)) return node;
  const out: Json = {};
  for (const [key, value] of Object.entries(node)) {
    if (key === "$ref" && typeof value === "string") {
      out[key] = rewriteRef(value, refs);
    } else {
      out[key] = rewriteRefs(value, refs);
    }
  }
  return out;
}

function applyServers(doc: Json, servers: string[]): void {
  doc.servers = servers.map((url) => ({ url }));
  if (servers[0]) {
    try {
      const parsed = new URL(servers[0]);
      doc.host = parsed.host;
      doc.schemes = [parsed.protocol.replace(":", "")];
      doc.basePath = parsed.pathname === "/" ? "" : parsed.pathname;
    } catch {
      /* keep relative server URLs as OpenAPI 3 servers only */
    }
  }
}

function applyAuth(doc: Json, auth: OverlayAuth): void {
  if (auth.kind === "none") {
    doc.security = [];
    if (isRecord(doc.components)) delete doc.components.securitySchemes;
    delete doc.securityDefinitions;
    return;
  }
  const schemes: Json = {};
  if (auth.kind === "bearer") {
    schemes.OverlayAuth = { type: "http", scheme: auth.scheme ?? "bearer" };
  } else if (auth.kind === "basic") {
    schemes.OverlayAuth = { type: "http", scheme: "basic" };
  } else {
    schemes.OverlayAuth = {
      type: "apiKey",
      in: auth.in ?? "header",
      name: auth.name ?? "X-API-Key",
    };
  }
  const components = isRecord(doc.components) ? doc.components : {};
  components.securitySchemes = schemes;
  doc.components = components;
  doc.security = [{ OverlayAuth: [] }];
  doc.securityDefinitions = schemes;
}

function applyOperationIds(doc: Json, ids: Record<string, string>): void {
  const paths = isRecord(doc.paths) ? doc.paths : {};
  for (const [path, raw] of Object.entries(paths)) {
    if (!isRecord(raw)) continue;
    for (const method of HTTP_METHODS) {
      const op = raw[method];
      if (!isRecord(op)) continue;
      const key = `${method.toUpperCase()} ${path}`;
      if (ids[key]) op.operationId = ids[key];
    }
  }
}

export function applyOverlay(doc: Json, overlay: SpecOverlay): Json {
  let next = overlay.refs && Object.keys(overlay.refs).length ? (rewriteRefs(doc, overlay.refs) as Json) : { ...doc };
  if (!isRecord(next)) next = { ...doc };
  if (overlay.servers?.length) applyServers(next, overlay.servers);
  if (overlay.auth) applyAuth(next, overlay.auth);
  if (overlay.operationIds) applyOperationIds(next, overlay.operationIds);
  return next;
}

export function applyOverlayOperationIds(doc: Json, overlay: SpecOverlay): Json {
  if (overlay.operationIds) applyOperationIds(doc, overlay.operationIds);
  return doc;
}

/* ------------------------------------------------------------ remote refs */

/** The URL as a document key: no fragment. */
export function withoutFragment(url: URL): string {
  const copy = new URL(url.href);
  copy.hash = "";
  return copy.href;
}

/** Every `$ref` in `node` that resolves to an http(s) URL, given the URL of the document it sits in. */
export function remoteTargets(node: unknown, baseUrl: string | undefined, refs: Record<string, string> | undefined, out: Set<string>): void {
  if (Array.isArray(node)) {
    for (const item of node) remoteTargets(item, baseUrl, refs, out);
    return;
  }
  if (!isRecord(node)) return;
  if (typeof node.$ref === "string" && !node.$ref.startsWith("#")) {
    const ref = node.$ref;
    const mapped = refs && Object.keys(refs).length ? rewriteRef(ref, refs) : ref;
    // A prefix the overlay maps to a local folder is the customer saying "do not fetch this".
    if (mapped === ref) {
      try {
        const url = /^https?:\/\//i.test(ref) ? new URL(ref) : baseUrl ? new URL(ref, baseUrl) : undefined;
        if (url) out.add(withoutFragment(url));
      } catch {
        // Not a URL: parse names it as an unresolved file ref.
      }
    }
  }
  for (const value of Object.values(node)) remoteTargets(value, baseUrl, refs, out);
}

/* --------------------------------------------------------------- bundling */

function isHttpUrl(value: string): boolean {
  return /^https?:\/\//i.test(value);
}

function withinRoot(rootDir: string, file: string): boolean {
  const root = normalize(rootDir);
  const abs = normalize(file);
  return abs === root || abs.startsWith(root.endsWith(sep) ? root : `${root}${sep}`);
}

/**
 * JSON nodes the bundler copies out of other documents before it stops
 * following refs. With hoisting the copy is linear in the files, so only a
 * pathological input reaches it; past it a ref stays a `ref.file` row instead
 * of the process running out of memory.
 */
export const BUNDLE_NODE_BUDGET = 5_000_000;

export interface BundleOptions {
  /** `overlay.refs` prefix map: a ref it rewrites resolves against the entry file. */
  refs?: Record<string, string>;
  /** Remote documents keyed by absolute URL without fragment (`fetchRemoteRefs`). */
  remoteDocs?: Record<string, unknown>;
  /** Requested URL -> served URL (`fetchRemoteRefs().redirects`): a redirected document's own refs resolve against where it was served from. */
  remoteRedirects?: Record<string, string>;
  /** Override of `BUNDLE_NODE_BUDGET`, for tests. */
  nodeBudget?: number;
  /**
   * The caller owns `doc` and no node of it sits in two places (JSON.parse gives such a tree; a YAML alias does
   * not). A tree with nothing to bundle is then returned as it is, where the walk would hand back an equal copy:
   * on a 3 MB spec that copy cost as much as reading the text.
   */
  tree?: boolean;
}

/** A file or remote document the bundler read, besides the entry. */
export interface BundledFile {
  /** Absolute file path, or absolute URL without fragment. */
  abs: string;
  remote: boolean;
  /** File bytes; a remote document (handed over parsed) counts its JSON text. */
  bytes: number;
  digest: Digest;
}

/** Where a subtree of the bundled document was read from. */
export interface BundleOrigin {
  abs: string;
  remote: boolean;
  /** `#/a/b`, or `""` for the whole document. */
  pointer: string;
}

export interface BundleTrace {
  document: Json;
  /** Absolute path of the entry and its folder, as the bundler resolved them. */
  entryAbs: string;
  rootDir: string;
  /** Every other document read, in the order it was first read. */
  files: BundledFile[];
  /** Pointer in `document` -> the file and pointer that subtree came from. Only hoisted and inlined subtrees are listed; the rest is the entry's own. */
  origins: Map<string, BundleOrigin>;
}

/** Where a ref points, once the file part is resolved against the document it sits in. */
interface Target {
  /** Absolute file path, or absolute URL without fragment. */
  abs: string;
  /** `#/a/b`, or `""` for the whole document. */
  pointer: string;
  remote: boolean;
}

/**
 * Where the parser looks for a value, judged by the key that holds it. A ref
 * in a `schema` slot is hoisted; a ref in any other slot is inlined.
 */
type Slot = "root" | "components" | "schema" | "schemaMap" | "schemaList" | "other";

/** Keys whose value is one schema. */
const SCHEMA_KEYS = new Set([
  "items",
  "additionalProperties",
  "additionalItems",
  "not",
  "contains",
  "if",
  "then",
  "else",
  "propertyNames",
  "unevaluatedItems",
  "unevaluatedProperties",
  "contentSchema",
]);
/** Keys whose value maps names to schemas. */
const SCHEMA_MAP_KEYS = new Set(["properties", "patternProperties", "$defs", "definitions", "dependentSchemas"]);
/** Keys whose value is a list of schemas. */
const SCHEMA_LIST_KEYS = new Set(["allOf", "oneOf", "anyOf", "prefixItems"]);

function childSlot(slot: Slot, key: string): Slot {
  switch (slot) {
    case "root":
      if (key === "components") return "components";
      if (key === "definitions") return "schemaMap";
      return "other";
    case "components":
      return key === "schemas" ? "schemaMap" : "other";
    case "schemaMap":
      return "schema";
    case "schema":
      if (SCHEMA_KEYS.has(key)) return "schema";
      if (SCHEMA_MAP_KEYS.has(key)) return "schemaMap";
      if (SCHEMA_LIST_KEYS.has(key)) return "schemaList";
      return "other";
    default:
      // A parameter, header, media type or Swagger 2 response carries its schema under `schema`; a 3.2 stream under `itemSchema`.
      return key === "schema" || key === "itemSchema" ? "schema" : "other";
  }
}

/** A position in the bundled document, as a parent chain: built per node, turned into a pointer only when recorded. */
type At = { readonly up: At; readonly key: string } | undefined;

function atKeys(at: At): string[] {
  const keys: string[] = [];
  for (let cur = at; cur; cur = cur.up) keys.push(cur.key);
  return keys.reverse();
}

/**
 * Whether the walk below would change `doc`: a `$ref` that does not start with "#" (a file or a URL, which the
 * walk resolves), or an own key "__proto__" (which the walk's copy does not keep as a key). Reads every node
 * once and builds nothing.
 */
function leavesDocument(doc: unknown): boolean {
  const stack: unknown[] = [doc];
  while (stack.length) {
    const node = stack.pop();
    if (Array.isArray(node)) {
      for (const item of node) if (item !== null && typeof item === "object") stack.push(item);
      continue;
    }
    if (!isRecord(node)) continue;
    if (typeof node.$ref === "string" && !node.$ref.startsWith("#")) return true;
    for (const key in node) {
      if (!Object.hasOwn(node, key)) continue;
      if (key === "__proto__") return true;
      const value = node[key];
      if (value !== null && typeof value === "object") stack.push(value);
    }
  }
  return false;
}

/** Inline relative `$ref` files next to the entry spec, and remote ones the caller fetched. `#/` refs of the entry stay for later deref. */
export function bundleExternalRefs(doc: Json, entryFile: string, options: BundleOptions = {}): Json {
  return bundleWithTrace(doc, entryFile, options).document;
}

/** `bundleExternalRefs`, plus the files it read and where each copied subtree came from. */
export function bundleWithTrace(doc: Json, entryFile: string, options: BundleOptions = {}): BundleTrace {
  const { refs, remoteDocs, remoteRedirects } = options;
  let budget = options.nodeBudget ?? BUNDLE_NODE_BUDGET;
  const entryAbs = resolve(entryFile);
  const rootDir = dirname(entryAbs);
  // A document with no ref out of itself bundles to a copy of itself: nothing is read, hoisted or inlined.
  // The caller of a tree (`tree`) is handed the document it gave instead of that copy.
  if (options.tree && !refs && !leavesDocument(doc)) return { document: doc, entryAbs, rootDir, files: [], origins: new Map() };
  const files = new Map<string, unknown>([[entryAbs, doc]]);
  const read: BundledFile[] = [];
  const remoteRead = new Set<string>();
  /** Every origin recorded, in order: `keys` is the position in the output. */
  const log: Array<{ keys: string[]; origin: BundleOrigin }> = [];
  /** `abs + pointer` of an inlined target -> its own origin records, relative to where it was placed. */
  const inlineLogs = new Map<string, Array<{ rel: string[]; origin: BundleOrigin }>>();
  const swagger2 = typeof doc.swagger === "string";
  const containerPointer = swagger2 ? "#/definitions" : "#/components/schemas";
  const containerKeys = swagger2 ? ["definitions"] : ["components", "schemas"];
  const existing = swagger2
    ? (isRecord(doc.definitions) ? doc.definitions : {})
    : isRecord(doc.components) && isRecord(doc.components.schemas)
      ? doc.components.schemas
      : {};
  /** Lower-cased names in the container: emitters case-fold type names, so `widget` and `Widget` collide. */
  const taken = new Set(Object.keys(existing).map((name) => name.toLowerCase()));
  /** `abs + pointer` of a hoisted target -> its local ref. Set before the target is walked, so a cycle lands on the name. */
  const hoisted = new Map<string, string>();
  /** Targets hoisted and not yet walked, in discovery order. A worklist, so a 10,000-deep chain does not recurse 10,000 frames. */
  const jobs: Array<{ name: string; target: Target; value: unknown }> = [];
  const homes = new Map<string, unknown>();
  /** `abs + pointer` of an inlined target -> its walked value, cloned per use. */
  const inlined = new Map<string, unknown>();

  function load(abs: string, remote: boolean): unknown {
    if (remote) {
      const found = remoteDocs?.[abs];
      if (found !== undefined && !remoteRead.has(abs)) {
        remoteRead.add(abs);
        const json = JSON.stringify(found) ?? "";
        read.push({ abs, remote: true, bytes: Buffer.byteLength(json), digest: contentDigest(json) });
      }
      return found;
    }
    if (files.has(abs)) return files.get(abs);
    let parsed: unknown;
    if (existsSync(abs)) {
      const bytes = readFileSync(abs);
      parsed = parseSpecText(bytes.toString("utf8"));
      read.push({ abs, remote: false, bytes: bytes.length, digest: contentDigest(bytes) });
    }
    files.set(abs, parsed);
    return parsed;
  }

  function targetOrigin(target: Target): BundleOrigin {
    return { abs: target.abs, remote: target.remote, pointer: target.pointer };
  }

  function locateRef(ref: string, fromFile: string): Target | undefined {
    const mapped = refs && Object.keys(refs).length ? rewriteRef(ref, refs) : ref;
    const from = mapped !== ref ? entryAbs : fromFile;
    const hash = mapped.indexOf("#");
    const filePart = (hash === -1 ? mapped : mapped.slice(0, hash)).trim();
    const pointer = hash === -1 ? "" : mapped.slice(hash);
    // A URL ref, or any ref written inside a remote document, resolves against
    // URLs and is answered only from documents the caller fetched ahead of time.
    if (isHttpUrl(filePart) || isHttpUrl(from)) {
      try {
        const url = new URL(filePart || from, isHttpUrl(from) ? from : undefined);
        url.hash = "";
        return { abs: remoteRedirects?.[url.href] ?? url.href, pointer, remote: true };
      } catch {
        return undefined;
      }
    }
    const abs = filePart ? resolve(dirname(from), filePart) : from;
    if (!withinRoot(rootDir, abs)) return undefined;
    return { abs, pointer, remote: false };
  }

  /** The ref as the entry document would write it: a path relative to the entry, or the URL. */
  function externalForm(target: Target): string {
    if (target.remote) return `${target.abs}${target.pointer}`;
    const rel = relative(rootDir, target.abs).split(sep).join("/");
    return `./${rel}${target.pointer}`;
  }

  function nameFor(target: Target): string {
    const tail = target.pointer.replace(/^#\/?/, "").split("/").filter(Boolean).map(decodePointerPart).at(-1);
    const file = target.remote ? new URL(target.abs).pathname.split("/").filter(Boolean).at(-1) ?? "remote" : basename(target.abs);
    const stem = (file.slice(0, file.length - extname(file).length) || file).replace(/[^A-Za-z0-9._-]+/g, "_") || "Schema";
    const clean = tail ? tail.replace(/[^A-Za-z0-9._-]+/g, "_") : "";
    const base = !clean ? stem : /^\d+$/.test(clean) || clean === "schema" ? `${stem}_${clean}` : clean;
    const candidates = base === stem ? [base] : [base, `${stem}_${base}`];
    for (const candidate of candidates) {
      if (!taken.has(candidate.toLowerCase())) return candidate;
    }
    for (let n = 2; ; n++) {
      const candidate = `${base}_${n}`;
      if (!taken.has(candidate.toLowerCase())) return candidate;
    }
  }

  /** The value a target names: the whole document for `""`, else the pointer inside it. */
  function targetValue(target: Target): unknown {
    const loaded = load(target.abs, target.remote);
    if (loaded === undefined) return undefined;
    // `#/` and `""` are the whole document here, as the bundler always read them.
    return target.pointer === "" || target.pointer === "#/" ? loaded : pointerGet(loaded, target.pointer);
  }

  /** The local ref for a schema target, hoisting it on first use. `undefined` when the target does not exist or the budget is spent. */
  function hoist(target: Target, name?: string): string | undefined {
    const key = `${target.abs}${target.pointer}`;
    const known = hoisted.get(key);
    if (known) return known;
    if (budget <= 0) return undefined;
    const value = targetValue(target);
    if (value === undefined) return undefined;
    const chosen = name ?? nameFor(target);
    taken.add(chosen.toLowerCase());
    const local = `${containerPointer}/${escapePointerPart(chosen)}`;
    hoisted.set(key, local);
    jobs.push({ name: chosen, target, value });
    return local;
  }

  function inline(target: Target, slot: Slot, stack: Set<string>, at: At): unknown {
    const key = `${target.abs}${target.pointer}`;
    if (inlined.has(key)) {
      const base = atKeys(at);
      for (const entry of inlineLogs.get(key) ?? []) log.push({ keys: [...base, ...entry.rel], origin: entry.origin });
      return structuredClone(inlined.get(key));
    }
    if (stack.has(key) || budget <= 0) return undefined;
    const value = targetValue(target);
    if (value === undefined) return undefined;
    const base = atKeys(at);
    const mark = log.length;
    log.push({ keys: base, origin: targetOrigin(target) });
    stack.add(key);
    const walked = walk(value, target.abs, stack, slot, at);
    stack.delete(key);
    inlined.set(key, walked);
    inlineLogs.set(key, log.slice(mark).map((entry) => ({ rel: entry.keys.slice(base.length), origin: entry.origin })));
    return structuredClone(walked);
  }

  function walkEntries(node: Json, fromFile: string, stack: Set<string>, slot: Slot, at: At, skip?: string): Json {
    const out: Json = {};
    for (const [key, value] of Object.entries(node)) {
      if (key === skip) continue;
      out[key] = walk(value, fromFile, stack, childSlot(slot, key), { up: at, key });
    }
    return out;
  }

  function walk(node: unknown, fromFile: string, stack: Set<string>, slot: Slot, at: At): unknown {
    if (fromFile !== entryAbs) budget--;
    if (Array.isArray(node)) {
      const itemSlot: Slot = slot === "schemaList" ? "schema" : "other";
      return node.map((item, index) => walk(item, fromFile, stack, itemSlot, { up: at, key: String(index) }));
    }
    if (!isRecord(node)) return node;
    if (typeof node.$ref !== "string") return walkEntries(node, fromFile, stack, slot, at);
    const ref = node.$ref;
    // A `#/...` ref in the entry document is the parser's to follow.
    if (ref.startsWith("#") && fromFile === entryAbs && !(refs && rewriteRef(ref, refs) !== ref)) {
      return walkEntries(node, fromFile, stack, slot, at);
    }
    const target = locateRef(ref, fromFile);
    // Outside the spec folder, or not a URL: left as written, and named by the scan.
    if (!target) return walkEntries(node, fromFile, stack, slot, at);
    const extras = walkEntries(node, fromFile, stack, slot, at, "$ref");
    // Back into the entry document (`./openapi.yaml#/components/schemas/X`, or `#/X` inside a file the entry inlined from itself).
    if (!target.remote && target.abs === entryAbs) return { ...extras, $ref: target.pointer || "#" };
    if (slot === "schema") {
      const local = hoist(target);
      // Siblings stay beside the local ref, where the parser reads them for any `$ref`.
      return { ...extras, $ref: local ?? externalForm(target) };
    }
    const resolved = inline(target, slot, stack, at);
    if (resolved === undefined) return { ...extras, $ref: externalForm(target) };
    return isRecord(resolved) && Object.keys(extras).length ? { ...resolved, ...extras } : resolved;
  }

  // A container entry that is only an external ref is that schema's home: the
  // hoisted target takes the entry's own name instead of a second one.
  for (const [name, value] of Object.entries(existing)) {
    if (!isRecord(value) || typeof value.$ref !== "string" || Object.keys(value).length !== 1) continue;
    if (value.$ref.startsWith("#")) continue;
    const target = locateRef(value.$ref, entryAbs);
    if (target && !(target.abs === entryAbs && !target.remote)) hoist(target, name);
  }

  const out = walk(doc, entryAbs, new Set(), "root", undefined) as Json;
  while (jobs.length) {
    const job = jobs.shift()!;
    const at: At = [...containerKeys, job.name].reduce<At>((up, key) => ({ up, key }), undefined);
    log.push({ keys: atKeys(at), origin: targetOrigin(job.target) });
    homes.set(job.name, walk(job.value, job.target.abs, new Set(), "schema", at));
  }
  const origins = new Map<string, BundleOrigin>();
  for (const entry of log) origins.set(pointerOf(...entry.keys), entry.origin);
  const trace = { entryAbs, rootDir, files: read, origins };
  if (!homes.size) return { document: out, ...trace };
  if (swagger2) {
    out.definitions = { ...(isRecord(out.definitions) ? out.definitions : {}), ...Object.fromEntries(homes) };
  } else {
    const components = isRecord(out.components) ? out.components : {};
    components.schemas = { ...(isRecord(components.schemas) ? components.schemas : {}), ...Object.fromEntries(homes) };
    out.components = components;
  }
  return { document: out, ...trace };
}
