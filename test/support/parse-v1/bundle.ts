// Frozen copy of src/bundle.ts at 6f9db3e6. Test only; deleted by PR 10 with toLegacyIr.
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, extname, normalize, relative, resolve, sep } from "node:path";
import { parse as parseYaml } from "yaml";
import { rewriteRef } from "./overlay.js";

/**
 * Bundles a multi-file or remote-ref spec into one document the parser can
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
 */

type Json = Record<string, unknown>;

function isRecord(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isHttpUrl(value: string): boolean {
  return /^https?:\/\//i.test(value);
}

function decodePointer(part: string): string {
  return part.replace(/~1/g, "/").replace(/~0/g, "~");
}

function escapePointer(part: string): string {
  return part.replace(/~/g, "~0").replace(/\//g, "~1");
}

function pointerGet(doc: unknown, pointer: string): unknown {
  const path = pointer.replace(/^#\/?/, "");
  if (!path) return doc;
  let cur = doc;
  for (const part of path.split("/").map(decodePointer)) {
    if (Array.isArray(cur)) cur = cur[Number(part)];
    else if (isRecord(cur) && part in cur) cur = cur[part];
    else return undefined;
  }
  return cur;
}

function parseDoc(text: string): unknown {
  return text.trimStart().startsWith("{") ? JSON.parse(text) : parseYaml(text);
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

/** Inline relative `$ref` files next to the entry spec, and remote ones the caller fetched. `#/` refs of the entry stay for later deref. */
export function bundleExternalRefs(doc: Json, entryFile: string, options: BundleOptions = {}): Json {
  const { refs, remoteDocs, remoteRedirects } = options;
  let budget = options.nodeBudget ?? BUNDLE_NODE_BUDGET;
  const entryAbs = resolve(entryFile);
  const rootDir = dirname(entryAbs);
  const files = new Map<string, unknown>([[entryAbs, doc]]);
  const swagger2 = typeof doc.swagger === "string";
  const containerPointer = swagger2 ? "#/definitions" : "#/components/schemas";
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
    if (remote) return remoteDocs?.[abs];
    if (files.has(abs)) return files.get(abs);
    const parsed = existsSync(abs) ? parseDoc(readFileSync(abs, "utf8")) : undefined;
    files.set(abs, parsed);
    return parsed;
  }

  function locate(ref: string, fromFile: string): Target | undefined {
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
    const tail = target.pointer.replace(/^#\/?/, "").split("/").filter(Boolean).map(decodePointer).at(-1);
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

  /** The local ref for a schema target, hoisting it on first use. `undefined` when the target does not exist or the budget is spent. */
  function hoist(target: Target, name?: string): string | undefined {
    const key = `${target.abs}${target.pointer}`;
    const known = hoisted.get(key);
    if (known) return known;
    if (budget <= 0) return undefined;
    const loaded = load(target.abs, target.remote);
    if (loaded === undefined) return undefined;
    const value = pointerGet(loaded, target.pointer);
    if (value === undefined) return undefined;
    const chosen = name ?? nameFor(target);
    taken.add(chosen.toLowerCase());
    const local = `${containerPointer}/${escapePointer(chosen)}`;
    hoisted.set(key, local);
    jobs.push({ name: chosen, target, value });
    return local;
  }

  function inline(target: Target, slot: Slot, stack: Set<string>): unknown {
    const key = `${target.abs}${target.pointer}`;
    if (inlined.has(key)) return structuredClone(inlined.get(key));
    if (stack.has(key) || budget <= 0) return undefined;
    const loaded = load(target.abs, target.remote);
    if (loaded === undefined) return undefined;
    const value = pointerGet(loaded, target.pointer);
    if (value === undefined) return undefined;
    stack.add(key);
    const walked = walk(value, target.abs, stack, slot);
    stack.delete(key);
    inlined.set(key, walked);
    return structuredClone(walked);
  }

  function walkEntries(node: Json, fromFile: string, stack: Set<string>, slot: Slot, skip?: string): Json {
    const out: Json = {};
    for (const [key, value] of Object.entries(node)) {
      if (key === skip) continue;
      out[key] = walk(value, fromFile, stack, childSlot(slot, key));
    }
    return out;
  }

  function walk(node: unknown, fromFile: string, stack: Set<string>, slot: Slot): unknown {
    if (fromFile !== entryAbs) budget--;
    if (Array.isArray(node)) {
      const itemSlot: Slot = slot === "schemaList" ? "schema" : "other";
      return node.map((item) => walk(item, fromFile, stack, itemSlot));
    }
    if (!isRecord(node)) return node;
    if (typeof node.$ref !== "string") return walkEntries(node, fromFile, stack, slot);
    const ref = node.$ref;
    // A `#/...` ref in the entry document is the parser's to follow.
    if (ref.startsWith("#") && fromFile === entryAbs && !(refs && rewriteRef(ref, refs) !== ref)) {
      return walkEntries(node, fromFile, stack, slot);
    }
    const target = locate(ref, fromFile);
    // Outside the spec folder, or not a URL: left as written, and named by the scan.
    if (!target) return walkEntries(node, fromFile, stack, slot);
    const extras = walkEntries(node, fromFile, stack, slot, "$ref");
    // Back into the entry document (`./openapi.yaml#/components/schemas/X`, or `#/X` inside a file the entry inlined from itself).
    if (!target.remote && target.abs === entryAbs) return { ...extras, $ref: target.pointer || "#" };
    if (slot === "schema") {
      const local = hoist(target);
      // Siblings stay beside the local ref, where the parser reads them for any `$ref`.
      return { ...extras, $ref: local ?? externalForm(target) };
    }
    const resolved = inline(target, slot, stack);
    if (resolved === undefined) return { ...extras, $ref: externalForm(target) };
    return isRecord(resolved) && Object.keys(extras).length ? { ...resolved, ...extras } : resolved;
  }

  // A container entry that is only an external ref is that schema's home: the
  // hoisted target takes the entry's own name instead of a second one.
  for (const [name, value] of Object.entries(existing)) {
    if (!isRecord(value) || typeof value.$ref !== "string" || Object.keys(value).length !== 1) continue;
    if (value.$ref.startsWith("#")) continue;
    const target = locate(value.$ref, entryAbs);
    if (target && !(target.abs === entryAbs && !target.remote)) hoist(target, name);
  }

  const out = walk(doc, entryAbs, new Set(), "root") as Json;
  while (jobs.length) {
    const job = jobs.shift()!;
    homes.set(job.name, walk(job.value, job.target.abs, new Set(), "schema"));
  }
  if (!homes.size) return out;
  if (swagger2) {
    out.definitions = { ...(isRecord(out.definitions) ? out.definitions : {}), ...Object.fromEntries(homes) };
  } else {
    const components = isRecord(out.components) ? out.components : {};
    components.schemas = { ...(isRecord(components.schemas) ? components.schemas : {}), ...Object.fromEntries(homes) };
    out.components = components;
  }
  return out;
}
