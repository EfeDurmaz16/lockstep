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
import { parseYaml } from "./source/yaml.js";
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
  /** Entries under the OpenAPI 3.1 root `webhooks` map. */
  webhooks: number;
  /** Set when the file looks like OpenAPI or Swagger but does not parse. */
  parseError?: string;
  authRequired: boolean;
}

export interface SpecDiscovery {
  chosen?: SpecCandidate;
  /** Readable candidates that lost to `chosen`. */
  others: SpecCandidate[];
  /**
   * Readable documents with no operations and no webhooks (shared components,
   * schema bundles) that were not chosen. One is chosen only when its name is
   * openapi.* or swagger.*, which says it is the API's own spec, still empty.
   */
  empty: SpecCandidate[];
  /** Files that look like OpenAPI or Swagger but do not parse, best first. */
  broken: SpecCandidate[];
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

function countWebhooks(doc: Record<string, unknown>): number {
  return isRecord(doc.webhooks) ? Object.keys(doc.webhooks).length : 0;
}

/** A byte order mark makes JSON.parse throw. Editors on Windows write one. */
function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/** First line of a parser message: yaml errors carry a multi-line code excerpt. */
function firstLine(message: string): string {
  return message.split("\n")[0]!.trim().replace(/:$/, "");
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
    text = stripBom(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
  if (specTextIsStub(text)) return undefined;
  const sniff: SpecSniff = sniffSpecFormat(text, { path });
  const base = { path, format: sniff.format, label: sniff.label, readable: sniff.readable, tier, operations: 0, webhooks: 0, authRequired: false };
  if (sniff.format === "unknown" || sniff.format === "empty" || sniff.format === "binary" || sniff.format === "json-schema") {
    // openapi.yaml that reads as nothing known is still the file a user named as
    // their spec. Dropping it made init call it the placeholder it never wrote.
    if (nameRank(path) <= 1 && sniff.format !== "empty") {
      return { ...base, format: "unknown", readable: false, parseError: `Lockstep cannot tell what format it is (${sniff.evidence})` };
    }
    return undefined;
  }
  if (!sniff.readable) return base;
  if (sniff.format === "graphql-sdl") {
    return { ...base, operations: (text.match(/^\s+\w+\s*(?:\([^)]*\))?\s*:/gm) ?? []).length };
  }
  let doc: unknown;
  try {
    doc = text.trimStart().startsWith("{") ? JSON.parse(text) : parseYaml(text);
  } catch (error) {
    return { ...base, readable: false, parseError: firstLine(error instanceof Error ? error.message : String(error)) };
  }
  if (!isRecord(doc)) return { ...base, readable: false, parseError: "the document is not a mapping" };
  const info = isRecord(doc.info) ? doc.info : {};
  const title = typeof info.title === "string" && info.title.trim() ? info.title.trim() : undefined;
  const { baseUrl, note } = baseUrlOf(doc);
  return {
    ...base,
    title,
    ...(baseUrl ? { baseUrl } : {}),
    ...(note ? { serverNote: note } : {}),
    operations: countOperations(doc),
    webhooks: countWebhooks(doc),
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

/** A sample, example, test or fixture file sits next to the real spec in many repos. */
function isSampleName(path: string): boolean {
  const stem = basename(path).toLowerCase().replace(/\.[^.]+$/, "");
  return /(?:^|[-_.\s])(?:samples?|examples?|tests?|fixtures?|mocks?|demo|dummy)(?:[-_.\s]|$)/.test(stem);
}

/** No operations and no webhooks: shared components, a schema bundle, a new empty spec. */
export function isEmptySpec(candidate: SpecCandidate): boolean {
  return candidate.format !== "graphql-sdl" && candidate.operations === 0 && candidate.webhooks === 0;
}

/**
 * Best first. A file with operations beats one without; a sample or fixture comes
 * last; openapi.* or swagger.* in the folder or its spec folders beats any other name
 * there (api/openapi.yaml over petstore.yaml in the root); then nearer, then by name,
 * then more operations.
 */
function compareCandidates(a: SpecCandidate, b: SpecCandidate): number {
  const nearCanonical = (c: SpecCandidate) => (c.tier <= 1 && nameRank(c.path) <= 1 ? 0 : 1);
  return Number(isEmptySpec(a)) - Number(isEmptySpec(b)) ||
    Number(isSampleName(a.path)) - Number(isSampleName(b.path)) ||
    nearCanonical(a) - nearCanonical(b) ||
    a.tier - b.tier ||
    nameRank(a.path) - nameRank(b.path) ||
    b.operations - a.operations ||
    a.path.localeCompare(b.path);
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
  const broken = found.filter((item) => item.parseError !== undefined).sort(compareCandidates);
  const unsupported = found.filter((item) => !item.readable && item.parseError === undefined).sort(compareCandidates);
  // An empty document is the spec only when its name says so (openapi.json with
  // paths: {} in a new project). A components-only file is never the API.
  const chosen = readable.find((item) => !isEmptySpec(item) || nameRank(item.path) <= 1);
  const rest = readable.filter((item) => item !== chosen);
  return {
    chosen,
    others: rest.filter((item) => !isEmptySpec(item)),
    empty: rest.filter(isEmptySpec),
    broken,
    unsupported,
    searched,
  };
}

export function relativeSpecPath(root: string, path: string): string {
  const rel = relative(root, path);
  return rel.startsWith("..") ? rel : `./${rel}`;
}
