import { existsSync, readFileSync } from "node:fs";
import { basename, relative, resolve, sep } from "node:path";
import type { SpecOverlay } from "../overlay.js";
import { applyOverlay, applyOverlayOperationIds, bundleWithTrace, type BundleTrace } from "./bundle.js";
import {
  dialectOf,
  contentDigest,
  filesDigest,
  isJsonSpecText,
  parseSpecText,
  sniffDialect,
  type Dialect,
  type Digest,
  type SourceDocument,
  type SourceFile,
} from "./document.js";
import { isRecord, type JsonObject } from "./json.js";
import { pointerGet, pointerParent, pointerReader, type JsonPointer } from "./pointers.js";

export interface LoadOptions {
  overlay?: SpecOverlay;
  /** Prefetched by fetchRemoteRefs. Loading is synchronous and never touches the network. */
  remoteDocs?: Record<string, unknown>;
  remoteRedirects?: Record<string, string>;
  /** Text already in hand (tests, `--previous`, a kit's stored copy). When absent the loader reads `input` from disk. */
  text?: string;
  /**
   * What parseSpecText gives for the text, when the caller has read it already (the format sniff reads JSON
   * whole to name it). The loader takes the value over and may change it in place; the caller must not read it again.
   */
  parsed?: unknown;
}

/**
 * The only spec reader. Reads the text once (or takes it), parses JSON or YAML,
 * applies the overlay, bundles sibling files and prefetched remote documents,
 * and refuses a document that is not OpenAPI with the messages the v1
 * parser threw. Synchronous, `node:fs` only, no network, no environment.
 *
 * GraphQL SDL is recognized and handed back as text (`sdl`); its root is `{}`.
 */
export function loadApi(input: string, options: LoadOptions = {}): SourceDocument {
  const text = options.text ?? readFileSync(input, "utf8");
  const entry = lazyFile(entryUri(input), "entry", text);
  const sniffed = sniffDialect(input, text);
  if (sniffed === "graphql") return sourceDocument({ input, dialect: "graphql", root: {}, sdl: text, text, files: [entry] });

  const { overlay } = options;
  let doc = options.parsed !== undefined ? options.parsed : (parseSpecText(text) as unknown);
  if (overlay) doc = applyOverlay(isRecord(doc) ? doc : {}, overlay);
  // Bundling runs when the entry is a file on disk (siblings resolve against
  // it) or when remote documents were prefetched, exactly as the v1 parser did.
  const entryAbs = existsSync(input) ? resolve(input) : "";
  let trace: BundleTrace | undefined;
  if (entryAbs || options.remoteDocs) {
    trace = bundleWithTrace(isRecord(doc) ? doc : {}, entryAbs || resolve(input), {
      refs: overlay?.refs,
      remoteDocs: options.remoteDocs,
      remoteRedirects: options.remoteRedirects,
      // JSON text read here (or by the sniff, for this call) is a tree nothing else holds; an overlay may have put one value in two places.
      tree: !overlay && isJsonSpecText(text),
    });
    doc = trace.document;
  }
  if (overlay) doc = applyOverlayOperationIds(isRecord(doc) ? doc : {}, overlay);
  if (isRecord(doc) && PERCENT_REF.test(text)) decodeFragmentRefs(doc);
  // A YAML file that is not an OpenAPI document must refuse loudly; silently
  // generating an empty kit from it once overwrote a real output directory.
  if (!isRecord(doc) || (typeof doc.openapi !== "string" && typeof doc.swagger !== "string" && !isRecord(doc.paths) && !isRecord(doc.webhooks))) {
    throw new Error(`${input} is not an OpenAPI document: no openapi or swagger version and no paths.`);
  }
  if (doc.paths !== undefined && !isRecord(doc.paths)) {
    throw new Error(`${input} is not an OpenAPI document: paths must be an object.`);
  }

  const files: SourceFile[] = [entry];
  if (trace) {
    for (const file of trace.files) {
      files.push({ uri: fileUri(trace.rootDir, file.abs, file.remote), digest: file.digest, bytes: file.bytes, role: file.remote ? "remote" : "sibling" });
    }
  }
  if (overlay && Object.keys(overlay).length) files.push(lazyFile("overlay", "overlay", JSON.stringify(overlay)));
  const origins = trace ? originsOf(trace) : new Map<string, { uri: string; pointer: string }>();
  return sourceDocument({ input, dialect: dialectOf(doc), root: doc, text, files, origins });
}

/** A `$ref` whose fragment carries a percent escape, in JSON or YAML text: the cheap test before the walk. */
const PERCENT_REF = /\$ref["']?\s*:\s*["']?#[^"'\s]*%[0-9A-Fa-f]{2}/;

/**
 * RFC 6901 section 6: a JSON pointer in a URI fragment is percent-encoded. A local `$ref` that spells a key
 * through escapes (DigitalOcean's bundled spec writes `#/paths/~1v2~1uptime~1checks~1%7Bcheck_id%7D~1alerts/...`)
 * is rewritten to the decoded pointer when that one resolves and the written one does not, so every reader
 * resolves it the same way. A written pointer that already resolves is left alone (a key may hold a `%`).
 */
function decodeFragmentRefs(root: JsonObject): void {
  const decodeIn = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) decodeIn(item);
      return;
    }
    if (!isRecord(node)) return;
    const ref = node.$ref;
    if (typeof ref === "string" && ref.startsWith("#") && ref.includes("%") && pointerGet(root, ref) === undefined) {
      let decoded: string | undefined;
      try {
        decoded = `#${decodeURIComponent(ref.slice(1))}`;
      } catch {
        decoded = undefined;
      }
      if (decoded !== undefined && pointerGet(root, decoded) !== undefined) node.$ref = decoded;
    }
    for (const [key, value] of Object.entries(node)) if (key !== "$ref") decodeIn(value);
  };
  decodeIn(root);
}

/**
 * A file whose digest and byte count are computed on first read. Parsing never
 * asks for them, and hashing a 30 MB spec on every parse is time nobody spends
 * on purpose. The bytes are the UTF-8 encoding of the text as read.
 */
function lazyFile(uri: string, role: SourceFile["role"], text: string): SourceFile {
  let digest: Digest | undefined;
  let bytes: number | undefined;
  return {
    uri,
    role,
    get digest(): Digest {
      return (digest ??= contentDigest(text));
    },
    get bytes(): number {
      return (bytes ??= Buffer.byteLength(text));
    },
  };
}

/** The entry's stable name: its base name, or the URL it was read from. */
function entryUri(input: string): string {
  return /^https?:\/\//i.test(input) ? input : basename(input) || input;
}

function fileUri(rootDir: string, abs: string, remote: boolean): string {
  return remote ? abs : relative(rootDir, abs).split(sep).join("/");
}

function originsOf(trace: BundleTrace): Map<string, { uri: string; pointer: string }> {
  const out = new Map<string, { uri: string; pointer: string }>();
  for (const [at, origin] of trace.origins) out.set(at, { uri: fileUri(trace.rootDir, origin.abs, origin.remote), pointer: origin.pointer });
  return out;
}

function sourceDocument(parts: {
  input: string;
  dialect: Dialect;
  root: JsonObject;
  sdl?: string;
  text: string;
  files: SourceFile[];
  origins?: Map<string, { uri: string; pointer: string }>;
}): SourceDocument {
  const { input, dialect, root, sdl, text, files } = parts;
  const origins = parts.origins ?? new Map<string, { uri: string; pointer: string }>();
  const entry = files[0]!.uri;
  let digest: Digest | undefined;
  return {
    input,
    dialect,
    root,
    ...(sdl !== undefined ? { sdl } : {}),
    text,
    files,
    get inputBytes(): number {
      return files.reduce((sum, file) => sum + file.bytes, 0);
    },
    get digest(): Digest {
      return (digest ??= filesDigest(files));
    },
    get: pointerReader(root),
    origin(pointer: string) {
      if (pointerGet(root, pointer) === undefined) return undefined;
      const at = (pointer.startsWith("#") ? pointer : `#${pointer}`) as JsonPointer;
      // The longest recorded prefix wins: a subtree hoisted or inlined from a sibling.
      for (let cur = at; ; cur = pointerParent(cur)) {
        const found = origins.get(cur);
        if (found) {
          const rest = at.slice(cur.length);
          const base = found.pointer === "" || found.pointer === "#/" ? "#" : found.pointer;
          return { uri: found.uri, pointer: `${base}${rest}` as JsonPointer };
        }
        if (cur === "#") break;
      }
      return { uri: entry, pointer: at };
    },
  };
}
