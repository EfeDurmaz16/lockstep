/**
 * Find the customer's spec for `lockstep init`.
 *
 * init used to look for exactly openapi.yaml or openapi.json in the folder and its
 * parent. A repo with resend.yaml, spec/openapi.json, or api/swagger.yaml got a fake
 * stub instead, without a word. Discovery now reads every YAML, JSON and GraphQL file
 * in the folder and the usual spec folders, names its format with the sniffer, and
 * takes the best OpenAPI, Swagger, or SDL candidate. Inside a git repository it also
 * walks up to the repository root. Outside one it only checks the parent for an
 * openapi.* or swagger.* file, so it never adopts a spec from an unrelated project.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import { homedir } from "node:os";
import { parse as parseYaml } from "yaml";
import { sniffSpecFormat, type SpecFormatId, type SpecSniff } from "./spec-format.js";
import { specTextIsStub } from "./stub.js";

/** Folders where APIs usually keep their description. Searched one level deep. */
export const SPEC_DIRS = ["spec", "specs", "api", "apis", "openapi", "swagger", "schema", "schemas", "docs", "doc", "reference", "contract", "contracts", "definitions"] as const;

const SPEC_EXTENSIONS = new Set([".yaml", ".yml", ".json", ".graphql", ".gql", ".graphqls", ".proto", ".har", ".raml"]);
/** Files that are never a spec. Skipped without reading. */
const NEVER = new Set([
  "package.json", "package-lock.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "yarn.lock", "composer.json", "composer.lock",
  "lockstep.yaml", "lockstep.yml", "lockstep.json", "lockstep.lock", "tsconfig.json", "jsconfig.json", "deno.json", "bun.lock",
  ".eslintrc.json", ".prettierrc.json", "renovate.json", "vercel.json", "netlify.json", "turbo.json", "nx.json", "lerna.json",
  "docker-compose.yml", "docker-compose.yaml", "mkdocs.yml", "codecov.yml", ".gitlab-ci.yml", "pubspec.yaml", "app.json",
]);
const MAX_BYTES = 32 * 1024 * 1024;
const MAX_PARENTS = 4;

export interface SpecCandidate {
  path: string;
  format: SpecFormatId;
  label: string;
  readable: boolean;
  /** 0 is the folder itself, 1 its spec folders, 2 and up the parents. Lower wins. */
  tier: number;
  title?: string;
  baseUrl?: string;
  /** A relative or templated server URL that could not become api.baseUrl. */
  serverNote?: string;
  operations: number;
  authRequired: boolean;
}

export interface SpecDiscovery {
  chosen?: SpecCandidate;
  /** Readable candidates that lost to `chosen`. */
  others: SpecCandidate[];
  /** Files in a format Lockstep does not read (Postman, HAR, protobuf, ...). */
  unsupported: SpecCandidate[];
  /** Folders that were read, for the "looked in" line. */
  searched: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const HTTP_METHODS = ["get", "put", "post", "delete", "options", "head", "patch", "trace", "query"];

function countOperations(doc: Record<string, unknown>): number {
  if (!isRecord(doc.paths)) return 0;
  let count = 0;
  for (const item of Object.values(doc.paths)) {
    if (!isRecord(item)) continue;
    for (const method of HTTP_METHODS) if (isRecord(item[method])) count += 1;
  }
  return count;
}

function substituteServerVariables(url: string, server: Record<string, unknown>): string {
  const variables = isRecord(server.variables) ? server.variables : {};
  return url.replace(/\{([^}]+)\}/g, (whole, name: string) => {
    const variable = variables[name];
    return isRecord(variable) && typeof variable.default === "string" ? variable.default : whole;
  });
}

function baseUrlOf(doc: Record<string, unknown>): { baseUrl?: string; note?: string } {
  if (typeof doc.swagger === "string") {
    if (typeof doc.host !== "string" || !doc.host) return {};
    const schemes = Array.isArray(doc.schemes) ? doc.schemes.filter((s): s is string => typeof s === "string") : [];
    const scheme = schemes.includes("https") ? "https" : (schemes[0] ?? "https");
    const basePath = typeof doc.basePath === "string" && doc.basePath !== "/" ? doc.basePath : "";
    return { baseUrl: `${scheme}://${doc.host}${basePath}` };
  }
  const first = Array.isArray(doc.servers) && isRecord(doc.servers[0]) ? doc.servers[0] : undefined;
  if (!first || typeof first.url !== "string" || !first.url.trim()) return {};
  const url = substituteServerVariables(first.url.trim(), first);
  if (/^https?:\/\/[^{}\s]+$/i.test(url)) return { baseUrl: url.replace(/\/$/, "") };
  return { note: `servers[0].url ${JSON.stringify(first.url.trim())}` };
}

function hasSecurity(doc: Record<string, unknown>): boolean {
  const nonEmpty = (value: unknown) => Array.isArray(value) && value.some((entry) => isRecord(entry) && Object.keys(entry).length > 0);
  if (nonEmpty(doc.security)) return true;
  if (!isRecord(doc.paths)) return false;
  return Object.values(doc.paths).some((item) =>
    isRecord(item) && Object.values(item).some((op) => isRecord(op) && nonEmpty(op.security)),
  );
}

function readCandidate(path: string, tier: number): SpecCandidate | undefined {
  let size: number;
  try {
    const stat = statSync(path);
    if (!stat.isFile()) return undefined;
    size = stat.size;
  } catch {
    return undefined;
  }
  if (size === 0 || size > MAX_BYTES) return undefined;
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
  if (specTextIsStub(text)) return undefined;
  const sniff: SpecSniff = sniffSpecFormat(text, { path });
  if (sniff.format === "unknown" || sniff.format === "empty" || sniff.format === "binary" || sniff.format === "json-schema") return undefined;
  const base = { path, format: sniff.format, label: sniff.label, readable: sniff.readable, tier, operations: 0, authRequired: false };
  if (!sniff.readable) return base;
  if (sniff.format === "graphql-sdl") {
    return { ...base, operations: (text.match(/^\s+\w+\s*(?:\([^)]*\))?\s*:/gm) ?? []).length };
  }
  let doc: unknown;
  try {
    doc = text.trimStart().startsWith("{") ? JSON.parse(text) : parseYaml(text);
  } catch {
    return undefined;
  }
  if (!isRecord(doc)) return undefined;
  const info = isRecord(doc.info) ? doc.info : {};
  const title = typeof info.title === "string" && info.title.trim() ? info.title.trim() : undefined;
  const { baseUrl, note } = baseUrlOf(doc);
  return {
    ...base,
    title,
    ...(baseUrl ? { baseUrl } : {}),
    ...(note ? { serverNote: note } : {}),
    operations: countOperations(doc),
    authRequired: hasSecurity(doc),
  };
}

function filesIn(dir: string, onlyPreferred = false): string[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names
    .filter((name) => !name.startsWith(".") && !NEVER.has(name.toLowerCase()))
    .filter((name) => SPEC_EXTENSIONS.has(extname(name).toLowerCase()))
    .filter((name) => !onlyPreferred || /^(?:openapi|swagger)\.(?:ya?ml|json)$/i.test(name))
    .sort()
    .map((name) => join(dir, name));
}

function nameRank(path: string): number {
  const name = basename(path).toLowerCase();
  if (/^openapi\.(?:ya?ml|json)$/.test(name)) return 0;
  if (/^swagger\.(?:ya?ml|json)$/.test(name)) return 1;
  if (/openapi|swagger|api/.test(name)) return 2;
  return 3;
}

function compareCandidates(a: SpecCandidate, b: SpecCandidate): number {
  return a.tier - b.tier || nameRank(a.path) - nameRank(b.path) || b.operations - a.operations || a.path.localeCompare(b.path);
}

/** The nearest ancestor (within MAX_PARENTS) that holds a .git entry, below the home folder. */
function gitRoot(root: string): string | undefined {
  const home = resolve(homedir());
  let dir = root;
  for (let depth = 0; depth <= MAX_PARENTS; depth += 1) {
    if (existsSync(join(dir, ".git"))) return dir;
    const parent = dirname(dir);
    if (parent === dir || parent === home || dir === home) return undefined;
    dir = parent;
  }
  return undefined;
}

export function discoverSpec(rootDir: string): SpecDiscovery {
  const root = resolve(rootDir);
  const searched: string[] = [];
  const found: SpecCandidate[] = [];
  const seen = new Set<string>();
  const scan = (dir: string, tier: number, onlyPreferred = false) => {
    if (!existsSync(dir)) return;
    searched.push(dir);
    for (const file of filesIn(dir, onlyPreferred)) {
      if (seen.has(file)) continue;
      seen.add(file);
      const candidate = readCandidate(file, tier);
      if (candidate) found.push(candidate);
    }
  };
  const scanWithSpecDirs = (dir: string, tier: number) => {
    scan(dir, tier);
    for (const sub of SPEC_DIRS) scan(join(dir, sub), tier + 1);
  };

  scanWithSpecDirs(root, 0);
  const repo = gitRoot(root);
  if (repo && repo !== root) {
    let dir = dirname(root);
    let tier = 2;
    for (;;) {
      scanWithSpecDirs(dir, tier);
      if (dir === repo) break;
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
      tier += 2;
    }
  } else if (!repo) {
    const parent = dirname(root);
    if (parent !== root && parent !== resolve(homedir())) scan(parent, 2, true);
  }

  const readable = found.filter((item) => item.readable).sort(compareCandidates);
  const unsupported = found.filter((item) => !item.readable).sort(compareCandidates);
  const [chosen, ...others] = readable;
  return { chosen, others, unsupported, searched };
}

export function relativeSpecPath(root: string, path: string): string {
  const rel = relative(root, path);
  return rel.startsWith("..") ? rel : `./${rel}`;
}
