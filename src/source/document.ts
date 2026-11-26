import { createHash } from "node:crypto";
import { isGraphqlSource } from "../graphql.js";
import { sniffSpecFormat } from "../spec-format.js";
import { asString, isRecord, type JsonObject } from "./json.js";
import type { JsonPointer } from "./pointers.js";
import { parseYaml } from "./yaml.js";

/**
 * What the loader hands everything after it: one document, already parsed,
 * overlaid and bundled, with the files it was built from. Nothing downstream
 * reads the spec text again.
 */

export type Dialect = "swagger2" | "openapi3.0" | "openapi3.1" | "openapi3.2" | "graphql";
export type Digest = `sha256:${string}`;

export interface SourceFile {
  /**
   * Stable across machines: the entry file's base name (or the URL it was read
   * from), a sibling's path relative to the entry's folder in `/` form, a remote
   * document's URL, "overlay" for the project overlay.
   */
  uri: string;
  digest: Digest;
  bytes: number;
  role: "entry" | "sibling" | "remote" | "overlay";
}

export interface SourceDocument {
  /** The entry path or URL as the user gave it. Never used for identity. */
  readonly input: string;
  readonly dialect: Dialect;
  /** OpenAPI and Swagger: the bundled document, overlay applied. GraphQL: an empty object; `sdl` holds the text. */
  readonly root: JsonObject;
  readonly sdl?: string;
  /** Exactly the text the kit stores as openapi.yaml or schema.graphql. */
  readonly text: string;
  readonly files: readonly SourceFile[];
  /** Sum of `files[].bytes`. The denominator of the graph size gate. */
  readonly inputBytes: number;
  /** sha256 over the sorted (uri role, digest) pairs. */
  readonly digest: Digest;
  get(pointer: string): unknown;
  /** Which file a pointer came from after bundling, and the pointer inside that file. */
  origin(pointer: string): { uri: string; pointer: JsonPointer } | undefined;
}

/** sha256 of the bytes (a string is read as UTF-8). */
export function contentDigest(bytes: string | Uint8Array): Digest {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

/**
 * The identity of a set of files: sha256 over one line per file, sorted. The
 * entry's line leaves out its uri, so renaming the entry file does not change the
 * document; a sibling keeps its relative path, because the refs name it.
 */
export function filesDigest(files: readonly SourceFile[]): Digest {
  const lines = files
    .map((file) => `${file.role} ${file.role === "entry" ? "" : file.uri} ${file.digest}\n`)
    .sort();
  const hash = createHash("sha256");
  for (const line of lines) hash.update(line);
  return `sha256:${hash.digest("hex")}`;
}

/** The one JSON-or-YAML read of spec text: JSON when the text opens with "{", YAML otherwise. */
export function parseSpecText(text: string): unknown {
  return isJsonSpecText(text) ? JSON.parse(text) : parseYaml(text);
}

/** Whether parseSpecText reads `text` with JSON.parse, whose value is a tree: no node of it sits in two places. */
export function isJsonSpecText(text: string): boolean {
  return text.trimStart().startsWith("{");
}

/**
 * Spec text read for a pin: the YAML reader for JSON text too (JSON is YAML), so a key written twice is
 * refused instead of the last one winning as JSON.parse lets it. The corpus lock records the digest of bytes
 * it reads, and must not accept a document two readers would read differently.
 */
export function parseSpecTextStrict(text: string): unknown {
  return parseYaml(text);
}

/**
 * The dialect a parsed document declares. Any string `swagger` is Swagger 2 (the
 * v1 reader keyed every Swagger branch on `typeof swagger === "string"`). An
 * `openapi` version picks its minor line; a later 3.x minor reads as 3.2, and a
 * document with no version (paths only) reads as 3.0.
 */
export function dialectOf(root: { openapi?: unknown; swagger?: unknown }): Exclude<Dialect, "graphql"> {
  if (typeof root.swagger === "string") return "swagger2";
  const version = typeof root.openapi === "string" ? root.openapi.trim() : "";
  const minor = /^3\.(\d+)/.exec(version)?.[1];
  if (minor === undefined || minor === "0") return "openapi3.0";
  if (minor === "1") return "openapi3.1";
  return "openapi3.2";
}

const JSON_VERSION = /"(openapi|swagger)"\s*:\s*"([^"]*)"/;
const YAML_VERSION = /^(openapi|swagger)\s*:\s*["']?([^"'\s#]*)/m;

/**
 * The dialect named by the input before it is parsed. GraphQL is recognized
 * the way `parseApiSource` routes it: a `.graphql`, `.gql`, `.graphqls` or `.sdl`
 * path, or text the format sniffer reads as SDL. Otherwise the first version key
 * in the text decides; `loadApi` confirms it on the parsed root with `dialectOf`.
 */
export function sniffDialect(input: string, text: string): Dialect {
  if (isGraphqlSource(input)) return "graphql";
  const trimmed = text.trimStart();
  const json = trimmed.startsWith("{") || trimmed.startsWith("[");
  if (!json && sniffSpecFormat(text, { path: input }).format === "graphql-sdl") return "graphql";
  const found = (json ? JSON_VERSION : YAML_VERSION).exec(json ? trimmed.slice(0, 65_536) : text);
  if (!found) return "openapi3.0";
  return found[1] === "swagger" ? "swagger2" : dialectOf({ openapi: found[2] });
}

/**
 * `info.version` as the graph reads it (a string, else 0.0.0), without parsing
 * a large YAML document twice: resolveInputs reads it before anything loads the
 * spec, so the top-level `info:` block is parsed alone when it is written in
 * block style. GraphQL SDL has no version (0.0.0, as parseGraphql gives it).
 */
export function specInfoVersion(input: string, text: string): string {
  if (sniffDialect(input, text) === "graphql") return "0.0.0";
  const trimmed = text.trimStart();
  if (!trimmed.startsWith("{")) {
    const head = /^info:[ \t]*(?:#.*)?$/m.exec(text);
    if (head) {
      const rest = text.slice(head.index + head[0].length).split("\n").slice(1);
      const end = rest.findIndex((line) => line.trim() !== "" && !/^[ \t]/.test(line) && !line.trimStart().startsWith("#"));
      const block = parseYaml(`info:\n${(end < 0 ? rest : rest.slice(0, end)).join("\n")}`) as unknown;
      if (isRecord(block) && isRecord(block.info)) return asString(block.info.version, "0.0.0");
    }
  }
  const root = parseSpecText(text);
  return isRecord(root) && isRecord(root.info) ? asString(root.info.version, "0.0.0") : "0.0.0";
}
