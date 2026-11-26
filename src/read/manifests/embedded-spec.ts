/**
 * An OpenAPI or Swagger file shipped inside an SDK repository (openapi.yaml, api_reference/openapi.transformed.yml,
 * .speakeasy/out.openapi.yaml, spec/*.json): its paths, methods and info.version, and nothing else.
 *
 * Never parseOpenApi (design X8: it takes 1,100 MB on Stripe). JSON goes through JSON.parse. YAML in block style is
 * read line by line (a 5 MiB spec through yaml.parse took 1.9 s and 460 MB on 2026-11-18; the line reader keeps
 * only the keys it needs); a YAML file with no block-style `paths:` falls back to the yaml package when it is
 * small. 20 MiB cap.
 */
import { parse as parseYaml } from "yaml";
import { HTTP_VERBS } from "../../match/route.js";
import type { RepoView } from "../../org/repo-view.js";
import { recordOf, stringOf } from "../../org/types.js";
import { baseName, inForeignDir, lineAt, readCapped, yamlScalar, type Manifest, type ManifestOperation, type ManifestReader } from "./types.js";

export const EMBEDDED_SPEC_MAX_BYTES = 20 * 1024 * 1024;
const YAML_FALLBACK_BYTES = 2 * 1024 * 1024;
const OPENAPI_METHODS = new Set([...HTTP_VERBS.map((verb) => verb.toLowerCase()), "options", "trace", "query"]);
const SPEC_NAME = /(openapi|swagger)[^/]*\.(ya?ml|json)$/i;
const SPEC_DIR = /(^|\/)(spec|specs|openapi|api_reference)\/[^/]+\.(ya?ml|json)$/i;
const NOT_A_SPEC = /(^|\/)(package(-lock)?|tsconfig|composer|openapitools|\.?eslintrc|renovate)\.json$/i;

interface SpecShape {
  operations: ManifestOperation[];
  version?: { value: string; line?: number };
  title?: string;
}

/** Block-style YAML, read by indentation: `info.version`, `info.title`, and `paths.<path>.<method>`. */
function scanYaml(text: string): SpecShape | undefined {
  const lines = text.split(/\r?\n/);
  const isSpec = lines.some((line) => /^["']?(openapi|swagger)["']?\s*:/.test(line));
  if (!isSpec) return undefined;
  const operations: ManifestOperation[] = [];
  let section: string | undefined;
  let childIndent: number | undefined;
  let methodIndent: number | undefined;
  let currentPath: string | undefined;
  let version: SpecShape["version"];
  let title: string | undefined;
  let sawPaths = false;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (!line.trim() || /^\s*#/.test(line)) continue;
    const indent = line.length - line.trimStart().length;
    if (indent === 0) {
      const top = /^["']?([A-Za-z_][\w-]*)["']?\s*:\s*(.*)$/.exec(line);
      section = top?.[1];
      childIndent = undefined;
      methodIndent = undefined;
      currentPath = undefined;
      if (section === "paths") {
        if (top![2]!.trim() && !top![2]!.trim().startsWith("#")) return { operations, ...(version ? { version } : {}), ...(title ? { title } : {}) };
        sawPaths = true;
      }
      continue;
    }
    if (section === "info") {
      childIndent ??= indent;
      if (indent !== childIndent) continue;
      const pair = /^\s*["']?(version|title)["']?\s*:\s*(.*)$/.exec(line);
      if (!pair) continue;
      const value = yamlScalar(pair[2]!);
      if (value === undefined) continue;
      if (pair[1] === "version") version = { value, line: i + 1 };
      else title = value;
      continue;
    }
    if (section !== "paths") continue;
    childIndent ??= indent;
    if (indent === childIndent) {
      // A YAML explicit key: "? /a/very/long/path" on one line and ": get:" on the next (openai-go writes its
      // longest paths so). The value's first key sits on the ":" line, two columns in.
      const explicit = /^\s*\?\s+(?:"((?:[^"\\]|\\.)*)"|'((?:[^']|'')*)'|(\/\S*))\s*(#.*)?$/.exec(line);
      if (explicit) {
        currentPath = (explicit[1] ?? explicit[2]?.replace(/''/g, "'") ?? explicit[3])?.trim();
        if (currentPath && !currentPath.startsWith("/")) currentPath = undefined;
        methodIndent = undefined;
        continue;
      }
      const value = /^(\s*):\s+["']?([A-Za-z]+)["']?\s*:/.exec(line);
      if (value) {
        methodIndent = value[1]!.length + 2;
        const method = value[2]!.toLowerCase();
        if (currentPath && OPENAPI_METHODS.has(method)) operations.push({ verb: method.toUpperCase(), path: currentPath, line: i + 1 });
        continue;
      }
      if (/^\s*:\s*(#.*)?$/.test(line)) continue;
      const key = /^\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^']|'')*)'|(\/[^:#]*?))\s*:\s*(#.*)?$/.exec(line);
      currentPath = key ? (key[1] ?? key[2]?.replace(/''/g, "'") ?? key[3])?.trim() : undefined;
      if (currentPath && !currentPath.startsWith("/")) currentPath = undefined;
      methodIndent = undefined;
      continue;
    }
    if (!currentPath || indent < childIndent) continue;
    methodIndent ??= indent;
    if (indent !== methodIndent) continue;
    const method = /^\s*["']?([A-Za-z]+)["']?\s*:/.exec(line)?.[1]?.toLowerCase();
    if (method && OPENAPI_METHODS.has(method)) operations.push({ verb: method.toUpperCase(), path: currentPath, line: i + 1 });
  }
  if (!sawPaths) return undefined;
  return { operations, ...(version ? { version } : {}), ...(title ? { title } : {}) };
}

/** A parsed document (JSON, or small YAML through the yaml package); lines come from one pass over the text. */
function fromDocument(document: unknown, text: string): SpecShape | undefined {
  const root = recordOf(document);
  if (!stringOf(root.openapi) && !stringOf(root.swagger) && typeof root.swagger !== "number") return undefined;
  const paths = recordOf(root.paths);
  const info = recordOf(root.info);
  const pathLines = new Map<string, number>();
  for (const match of text.matchAll(/["']?(\/[^"'\s:]*(?::[^"'\s]+)?)["']?\s*:/g)) {
    if (!pathLines.has(match[1]!)) pathLines.set(match[1]!, lineAt(text, match.index));
  }
  const operations: ManifestOperation[] = [];
  for (const [path, item] of Object.entries(paths)) {
    if (!path.startsWith("/")) continue;
    const line = pathLines.get(path);
    for (const method of Object.keys(recordOf(item))) {
      if (OPENAPI_METHODS.has(method.toLowerCase())) operations.push({ verb: method.toUpperCase(), path, ...(line !== undefined ? { line } : {}) });
    }
  }
  const versionValue = typeof info.version === "number" ? String(info.version) : stringOf(info.version);
  const infoStart = Math.max(0, text.search(/["']?info["']?\s*:/));
  const versionAt = versionValue ? /["']?version["']?\s*:/.exec(text.slice(infoStart)) : null;
  const title = stringOf(info.title);
  return {
    operations,
    ...(versionValue ? { version: { value: versionValue, ...(versionAt ? { line: lineAt(text, infoStart + versionAt.index) } : {}) } } : {}),
    ...(title ? { title } : {}),
  };
}

/** The operations, version and title of a spec text; undefined when the text is not an OpenAPI or Swagger document. */
export function readSpecShape(path: string, text: string): SpecShape | undefined {
  if (/\.json$/i.test(path)) {
    try {
      return fromDocument(JSON.parse(text), text);
    } catch {
      throw new Error(`${path} is not valid JSON`);
    }
  }
  const scanned = scanYaml(text);
  if (scanned) return scanned;
  if (text.length > YAML_FALLBACK_BYTES || !/^["']?(openapi|swagger)["']?\s*:/m.test(text)) return undefined;
  return fromDocument(parseYaml(text), text);
}

export const embeddedSpecReader: ManifestReader = {
  kind: "embedded-spec",
  applies(_generator, entries) {
    return entries
      .filter((entry) => entry.type === "blob" && (SPEC_NAME.test(baseName(entry.path)) || SPEC_DIR.test(entry.path)) && !NOT_A_SPEC.test(entry.path))
      .filter((entry) => entry.path.split("/").length <= 4 && !inForeignDir(entry.path))
      .sort((a, b) => Number(SPEC_NAME.test(baseName(b.path))) - Number(SPEC_NAME.test(baseName(a.path))) || a.path.split("/").length - b.path.split("/").length || (a.path < b.path ? -1 : 1))
      .map((entry) => entry.path);
  },
  async read(view: RepoView, path: string): Promise<Manifest | undefined> {
    const text = await readCapped(view, path, EMBEDDED_SPEC_MAX_BYTES);
    if (text === undefined) return undefined;
    const shape = readSpecShape(path, text);
    if (!shape || !shape.operations.length) return undefined;
    const at: Record<string, number> = { operations: shape.operations[0]!.line ?? 1 };
    if (shape.version?.line) at.specVersion = shape.version.line;
    return {
      kind: "embedded-spec",
      file: path,
      link: view.link(path),
      operations: shape.operations,
      ...(shape.version ? { specVersion: shape.version.value } : {}),
      ...(shape.title ? { scope: shape.title } : {}),
      at,
    };
  },
};
