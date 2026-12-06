import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseYaml } from "./source/yaml.js";
import { webhookSignatureFrom, type WebhookSignature } from "./ir.js";
import { overlayFromUnknown, type SpecOverlay } from "./overlay.js";
import type { NamingOverlay } from "./client/names/overlay.js";
import { parseNamesConfig } from "./client/names/config.js";
import type { NamesConfig } from "./client/names/solve.js";
import { packageRoot } from "./package-root.js";
import { DEFAULT_PYTHON_FLOOR, parsePythonFloor } from "./python-floor.js";
import type { GenerateStyle, McpMode } from "./kit/options.js";
import { parseMcpServerConfig, type McpServerConfig } from "./mcp-server-config.js";
import type { PaginationFact, PaginationScheme, ParamSlot, ValuePath } from "./graph/types.js";
import type { Severity } from "./findings/types.js";
import { parseSdkConfig, type SdkConfig } from "./emit/config.js";
import type { CliConfig } from "./client/plan.js";

export interface ProjectEvolve {
  before?: string;
  after?: string;
  scenarios?: string;
}

export interface ProjectConfig {
  path: string;
  name?: string;
  spec?: string;
  baseUrl?: string;
  tokenEnv: string;
  generateOut: string;
  pythonFloor: string;
  scenarios?: string;
  evolve?: ProjectEvolve;
  overlay?: SpecOverlay;
  naming?: NamingOverlay;
  style?: GenerateStyle;
  /** OpenAPI cannot describe how a delivery is signed, so the project file does. */
  webhookSignature?: WebhookSignature;
  mcpMode: McpMode;
  /** The `mcp:` block: settings for the runnable MCP server. */
  mcp?: McpServerConfig;
  publish?: PublishConfig;
  /** `hints: off` (design-pr3 decision 2): other vendors' x-fern-*, x-speakeasy-* and x-stainless-* keys are not read. Absent: read. */
  hints?: boolean;
  /** `safety:` the class of an operation, by operationId or `METHOD /path`, where the planner's word rule is wrong. */
  safety?: Record<string, SafetyClass>;
  /** `pagination:` how an operation pages, by operationId or `METHOD /path`. Outranks what the spec declares or implies. */
  pagination?: Record<string, PaginationFact>;
  /** `idempotency:` whether generated clients mint a key, and the header it goes in. Default: the caller's key, never minted. */
  idempotency?: IdempotencySettings;
  /** `auth:` what a client sends when the spec declares no security scheme. Default: `Authorization: Bearer` when the credential is set. */
  auth?: AuthSettings;
  /** `release:` how a spec change becomes a version (design-pr8 2.5). Absent fields take the change engine's defaults. */
  release?: ReleaseSettings;
  /** `ownership:` files in the kit folder that belong to the user, never to the generator (design-pr8 2.9). */
  ownership?: OwnershipSettings;
  /** `sdk:` transport and emitter settings of the generated SDKs (src/emit/config.ts). */
  sdk?: SdkConfig;
  /** `cli:` the generated CLI's context parameters, flag renames and verb style (design-pr7 4.2). */
  cli?: CliConfig;
}

/** A semver level. The change engine (src/change/model.ts) names this type `Level`. */
export type ReleaseLevel = "major" | "minor" | "patch" | "none";
/** One rule override: a surface rule id or an oasdiff rule id, the level or severity it gets instead, and why. */
export interface ReleaseRuleOverride { requires?: ReleaseLevel; severity?: Severity; reason: string }
/**
 * The `release:` block. Each field is the ReleasePolicy field of the same name; the change engine fills
 * what is absent from DEFAULT_POLICY. A rule override always carries a reason: the load cannot know the
 * level a rule has today, so an override that may lower it is refused without one.
 */
export interface ReleaseSettings {
  mode?: "compile" | "pragmatic";
  wireOnlyBreak?: "none" | "major";
  behavioral?: "minor" | "major";
  preOneShift?: boolean;
  rules?: Record<string, ReleaseRuleOverride>;
  failOn?: "breaking" | "observed" | "never";
}
/** The `ownership:` block. `user`: globs, relative to the kit folder, of files the generator never writes or deletes. */
export interface OwnershipSettings { user: string[] }

export type SafetyClass = "read" | "write" | "destructive" | "money";
export interface IdempotencySettings { mint?: "never" | "when-declared"; header?: string }
export interface AuthSettings { fallback?: "bearer" | "none" | { header: string } }

export interface NpmPublishIdentity {
  name?: string;
  access?: "public" | "restricted";
  bin?: string;
}

export interface PypiPublishIdentity {
  distribution?: string;
  import?: string;
}

/** Registry identity is deliberately separate from the API title. Derived
 * names are convenient for local kits, but they are not publish authority. */
export interface PublishConfig {
  version?: string;
  license?: string;
  repository?: string;
  /** Upper snake prefix for the SDK's env vars: `<PREFIX>_API_KEY`, `<PREFIX>_BASE_URL`. Derived from the API name when absent. */
  envPrefix?: string;
  npm?: NpmPublishIdentity;
  pypi?: PypiPublishIdentity;
}

type RawProject = {
  name?: string;
  spec?: string;
  baseUrl?: string;
  tokenEnv?: string;
  scenarios?: string;
  api?: { spec?: string; baseUrl?: string; tokenEnv?: string };
  generate?: { out?: string; mcp?: string; fullDocs?: boolean; conventionalOrder?: boolean; blankLineRhythm?: boolean };
  python?: { floor?: string };
  evolve?: { before?: string; after?: string; scenarios?: string };
  overlay?: unknown;
  naming?: NamingOverlay;
  /** The naming engine's policy and per-operation overrides. See docs/naming.md. */
  names?: unknown;
  webhooks?: { signature?: unknown };
  publish?: unknown;
  mcp?: unknown;
  hints?: unknown;
  safety?: unknown;
  pagination?: unknown;
  idempotency?: unknown;
  auth?: unknown;
  release?: unknown;
  ownership?: unknown;
  sdk?: unknown;
  cli?: unknown;
};

const CONFIG_NAMES = ["lockstep.yaml", "lockstep.yml", "lockstep.json"] as const;

export { packageRoot };

export function findProject(cwd: string, explicit?: string): ProjectConfig | undefined {
  if (explicit) {
    const path = resolve(cwd, explicit);
    if (!existsSync(path)) throw new Error(`config not found: ${path}`);
    return loadProjectFile(path);
  }
  for (const name of CONFIG_NAMES) {
    const path = join(cwd, name);
    if (existsSync(path)) return loadProjectFile(path);
  }
  return undefined;
}

export function invocationCwd(env: NodeJS.ProcessEnv = process.env, cwd = process.cwd()): string {
  const init = env.INIT_CWD;
  if (typeof init === "string" && init.length > 0 && existsSync(init)) return resolve(init);
  return cwd;
}

export function isCompilerTree(dir: string): boolean {
  return existsSync(join(dir, "src/cli.ts")) && existsSync(join(dir, "examples/harbor/openapi.yaml"));
}

export function resolveProject(cwd: string, invoked: string, explicit?: string): ProjectConfig | undefined {
  if (explicit) {
    const candidates = [resolve(invoked, explicit), resolve(cwd, explicit)];
    for (const path of new Set(candidates)) {
      if (existsSync(path)) return loadProjectFile(path);
    }
    throw new Error(`config not found: ${candidates[0]}`);
  }
  if (isCompilerTree(cwd) && resolve(invoked) !== resolve(cwd)) {
    return findProject(invoked);
  }
  return findProject(cwd) ?? (resolve(invoked) !== resolve(cwd) ? findProject(invoked) : undefined);
}

export function resolveUserPath(file: string, cwd: string, invoked: string): string {
  if (!file) return file;
  if (file.startsWith("/") || /^[A-Za-z]:[\\/]/.test(file)) return resolve(file);
  const fromInvoked = resolve(invoked, file);
  if (existsSync(fromInvoked)) return fromInvoked;
  return resolve(cwd, file);
}

export function resolveInvocationOut(file: string, cwd: string, invoked: string): string {
  if (!file) return file;
  if (file.startsWith("/") || /^[A-Za-z]:[\\/]/.test(file)) return resolve(file);
  if (isCompilerTree(cwd) && resolve(invoked) !== resolve(cwd)) return resolve(invoked, file);
  return resolve(cwd, file);
}

export function loadProjectFile(path: string): ProjectConfig {
  const resolved = resolve(path);
  const text = readFileSync(resolved, "utf8");
  const raw = (resolved.endsWith(".json") ? JSON.parse(text) : parseYaml(text)) as RawProject;
  const root = dirname(resolved);
  const specRel = raw.api?.spec ?? raw.spec;
  const scenariosRel = raw.evolve?.scenarios ?? raw.scenarios;
  return {
    path: resolved,
    name: raw.name,
    // An http(s) api.spec stays a URL; the CLI fetches it like a URL argument.
    spec: specRel ? (/^https?:\/\//i.test(specRel) ? specRel : resolve(root, specRel)) : undefined,
    baseUrl: raw.api?.baseUrl ?? raw.baseUrl,
    tokenEnv: raw.api?.tokenEnv ?? raw.tokenEnv ?? "LOCKSTEP_TOKEN",
    generateOut: resolve(root, raw.generate?.out ?? "generated"),
    pythonFloor: parsePythonFloor(raw.python?.floor ?? DEFAULT_PYTHON_FLOOR).text,
    scenarios: raw.scenarios ? resolve(root, raw.scenarios) : undefined,
    evolve: raw.evolve || scenariosRel
      ? {
          before: raw.evolve?.before ? resolve(root, raw.evolve.before) : undefined,
          after: raw.evolve?.after ? resolve(root, raw.evolve.after) : undefined,
          scenarios: scenariosRel ? resolve(root, scenariosRel) : undefined,
        }
      : undefined,
    overlay: overlayFromUnknown(raw.overlay),
    webhookSignature: webhookSignatureFrom(raw.webhooks?.signature),
    mcpMode: parseMcpMode(raw.generate?.mcp),
    mcp: parseMcpServerConfig(raw.mcp),
    naming: namingFrom(raw.naming, parseNamesConfig(raw.names)),
    publish: parsePublishConfig(raw.publish),
    ...clientSettingsFrom(raw),
    ...releaseSettingsFrom(raw),
    ...sdkSettingsFrom(raw),
    ...cliSettingsFrom(raw),
    style: {
      fullDocs: raw.generate?.fullDocs,
      conventionalOrder: raw.generate?.conventionalOrder,
      blankLineRhythm: raw.generate?.blankLineRhythm,
    },
  };
}

const EXACT_SEMVER = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const NPM_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const NPM_BIN = /^[a-z0-9][a-z0-9._-]*$/;
const PYPI_NAME = /^[A-Za-z0-9]+(?:[._-][A-Za-z0-9]+)*$/;
const PYTHON_IMPORT = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/;
const PYTHON_KEYWORDS = new Set(["false", "none", "true", "and", "as", "assert", "async", "await", "break", "class", "continue", "def", "del", "elif", "else", "except", "finally", "for", "from", "global", "if", "import", "in", "is", "lambda", "nonlocal", "not", "or", "pass", "raise", "return", "try", "while", "with", "yield"]);

function optionalString(rec: Record<string, unknown>, key: string, label: string): string | undefined {
  const value = rec[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || !value.trim()) throw new Error(`${label} must be a non-empty string`);
  return value.trim();
}

function objectField(rec: Record<string, unknown>, key: string, label: string): Record<string, unknown> | undefined {
  const value = rec[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} must be an object`);
  return value as Record<string, unknown>;
}

function rejectUnknown(rec: Record<string, unknown>, allowed: readonly string[], label: string): void {
  const unknown = Object.keys(rec).filter((key) => !allowed.includes(key));
  if (unknown.length) throw new Error(`${label} has unknown ${unknown.length === 1 ? "key" : "keys"}: ${unknown.join(", ")}`);
}

export function parsePublishConfig(value: unknown): PublishConfig | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object" || Array.isArray(value)) throw new Error("publish must be an object");
  const rec = value as Record<string, unknown>;
  rejectUnknown(rec, ["version", "license", "repository", "envPrefix", "npm", "pypi"], "publish");

  const version = optionalString(rec, "version", "publish.version");
  if (version && !EXACT_SEMVER.test(version)) throw new Error("publish.version must be an exact semantic version");
  const license = optionalString(rec, "license", "publish.license");
  const repository = optionalString(rec, "repository", "publish.repository");
  const envPrefix = optionalString(rec, "envPrefix", "publish.envPrefix");
  if (envPrefix !== undefined && !/^[A-Z][A-Z0-9_]*$/.test(envPrefix)) throw new Error("publish.envPrefix must be upper snake case, such as ACME");
  if (repository) {
    const normalized = repository.startsWith("git+") ? repository.slice(4) : repository;
    let parsed: URL;
    try {
      parsed = new URL(normalized);
    } catch {
      throw new Error("publish.repository must be an absolute HTTPS URL");
    }
    if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.search || parsed.hash) {
      throw new Error("publish.repository must be an absolute HTTPS URL without credentials, query, or fragment");
    }
  }

  const npmRaw = objectField(rec, "npm", "publish.npm");
  let npm: NpmPublishIdentity | undefined;
  if (npmRaw) {
    rejectUnknown(npmRaw, ["name", "access", "bin"], "publish.npm");
    const name = optionalString(npmRaw, "name", "publish.npm.name");
    if (name && !NPM_NAME.test(name)) throw new Error("publish.npm.name must be a valid lowercase npm package name");
    const accessValue = npmRaw.access;
    if (accessValue !== undefined && accessValue !== "public" && accessValue !== "restricted") {
      throw new Error("publish.npm.access must be public or restricted");
    }
    const bin = optionalString(npmRaw, "bin", "publish.npm.bin");
    if (bin && !NPM_BIN.test(bin)) throw new Error("publish.npm.bin must be a valid lowercase command name");
    npm = { ...(name ? { name } : {}), ...(accessValue ? { access: accessValue } : {}), ...(bin ? { bin } : {}) };
  }

  const pypiRaw = objectField(rec, "pypi", "publish.pypi");
  let pypi: PypiPublishIdentity | undefined;
  if (pypiRaw) {
    rejectUnknown(pypiRaw, ["distribution", "import"], "publish.pypi");
    const distribution = optionalString(pypiRaw, "distribution", "publish.pypi.distribution");
    if (distribution && !PYPI_NAME.test(distribution)) throw new Error("publish.pypi.distribution must be a valid PyPI distribution name");
    const importName = optionalString(pypiRaw, "import", "publish.pypi.import");
    if (importName && !PYTHON_IMPORT.test(importName)) throw new Error("publish.pypi.import must be a valid dotted Python import path");
    if (importName && importName.split(".").some((part) => PYTHON_KEYWORDS.has(part.toLowerCase()))) {
      throw new Error("publish.pypi.import cannot contain a Python keyword");
    }
    pypi = { ...(distribution ? { distribution } : {}), ...(importName ? { import: importName } : {}) };
  }

  const parsed = {
    ...(version ? { version } : {}),
    ...(license ? { license } : {}),
    ...(repository ? { repository } : {}),
    ...(envPrefix ? { envPrefix } : {}),
    ...(npm ? { npm } : {}),
    ...(pypi ? { pypi } : {}),
  };
  return Object.keys(parsed).length ? parsed : undefined;
}

/* ------------------------------------------------------------------------
 * The planner's settings: hints, safety, pagination, idempotency, auth.
 * --------------------------------------------------------------------- */

const SAFETY_CLASSES: readonly SafetyClass[] = ["read", "write", "destructive", "money"];
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

function clientSettingsFrom(raw: RawProject): Pick<ProjectConfig, "hints" | "safety" | "pagination" | "idempotency" | "auth"> {
  const hints = parseHintsSetting(raw.hints);
  const safety = parseSafetySettings(raw.safety);
  const pagination = parsePaginationSettings(raw.pagination);
  const idempotency = parseIdempotencySettings(raw.idempotency);
  const auth = parseAuthSettings(raw.auth);
  return {
    ...(hints !== undefined ? { hints } : {}),
    ...(safety ? { safety } : {}),
    ...(pagination ? { pagination } : {}),
    ...(idempotency ? { idempotency } : {}),
    ...(auth ? { auth } : {}),
  };
}

function sdkSettingsFrom(raw: RawProject): Pick<ProjectConfig, "sdk"> {
  const sdk = parseSdkConfig(raw.sdk);
  return sdk ? { sdk } : {};
}

function cliSettingsFrom(raw: RawProject): Pick<ProjectConfig, "cli"> {
  const cli = parseCliConfig(raw.cli);
  return cli ? { cli } : {};
}

const CLI_FLAG_NAME = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

/**
 * The `cli:` block. Unknown keys are errors at every level, as in the `mcp:` block: a typo must not silently
 * change what the CLI takes.
 *
 *   cli:
 *     context: { add: [merchant-account], remove: [org], minShare: 0.3 }
 *     flags: { "createPayment#body:merchantAccount": merchant }
 *     verbs: standard
 */
export function parseCliConfig(value: unknown): CliConfig | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object" || Array.isArray(value)) throw new Error("cli must be a mapping");
  const rec = value as Record<string, unknown>;
  rejectUnknown(rec, ["context", "flags", "verbs"], "cli");
  const names = (list: unknown, label: string): string[] | undefined => {
    if (list === undefined || list === null) return undefined;
    if (!Array.isArray(list) || list.some((item) => typeof item !== "string" || !item.trim())) throw new Error(`${label} must be a list of non-empty strings`);
    return (list as string[]).map((item) => item.trim());
  };
  const contextRec = objectField(rec, "context", "cli.context");
  let context: NonNullable<CliConfig["context"]> | undefined;
  if (contextRec) {
    rejectUnknown(contextRec, ["add", "remove", "minShare"], "cli.context");
    const add = names(contextRec.add, "cli.context.add");
    const remove = names(contextRec.remove, "cli.context.remove");
    const minShare = contextRec.minShare;
    if (minShare !== undefined && (typeof minShare !== "number" || !(minShare > 0 && minShare <= 1))) {
      throw new Error("cli.context.minShare must be a number above 0 and at most 1");
    }
    context = { ...(add ? { add } : {}), ...(remove ? { remove } : {}), ...(typeof minShare === "number" ? { minShare } : {}) };
  }
  const flagsRec = objectField(rec, "flags", "cli.flags");
  let flags: Record<string, string> | undefined;
  if (flagsRec) {
    flags = {};
    for (const [key, flag] of Object.entries(flagsRec)) {
      if (!/^[^#]+#(?:body|(?:path|query|header|cookie|body):.+)$/.test(key)) {
        throw new Error(`cli.flags key ${JSON.stringify(key)} must be "<operationId or METHOD /path>#<field id>", such as "createPayment#body:merchantAccount"`);
      }
      if (typeof flag !== "string" || !CLI_FLAG_NAME.test(flag.replace(/^--/, ""))) throw new Error(`cli.flags.${key} must be a kebab-case flag name`);
      flags[key] = flag.replace(/^--/, "");
    }
  }
  const verbs = rec.verbs;
  if (verbs !== undefined && verbs !== null && verbs !== "pinned" && verbs !== "standard") {
    throw new Error(`cli.verbs must be pinned or standard, got ${JSON.stringify(verbs)}`);
  }
  return {
    ...(context ? { context } : {}),
    ...(flags ? { flags } : {}),
    ...(verbs === "pinned" || verbs === "standard" ? { verbs } : {}),
  };
}

/** `hints: off` or `hints: on`; YAML 1.1 readers also write the booleans. */
export function parseHintsSetting(value: unknown): boolean | undefined {
  if (value === undefined || value === null) return undefined;
  if (value === "off" || value === false) return false;
  if (value === "on" || value === true) return true;
  throw new Error(`hints must be on or off, got ${JSON.stringify(value)}`);
}

function operationMap(value: unknown, label: string): Record<string, unknown> | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} must map an operationId or "METHOD /path" to a setting`);
  const rec = value as Record<string, unknown>;
  for (const key of Object.keys(rec)) if (!key.trim()) throw new Error(`${label} has an empty operation name`);
  return Object.keys(rec).length ? rec : undefined;
}

export function parseSafetySettings(value: unknown): Record<string, SafetyClass> | undefined {
  const rec = operationMap(value, "safety");
  if (!rec) return undefined;
  const out: Record<string, SafetyClass> = {};
  for (const [operation, safety] of Object.entries(rec)) {
    if (typeof safety !== "string" || !SAFETY_CLASSES.includes(safety as SafetyClass)) {
      throw new Error(`safety.${operation} must be read, write, destructive or money, got ${JSON.stringify(safety)}`);
    }
    out[operation] = safety as SafetyClass;
  }
  return out;
}

/** A dotted path into a response body: `meta.next_cursor`. A segment of digits (or `-1`, the last row) is an index. */
function valuePathSetting(rec: Record<string, unknown>, key: string, label: string): ValuePath | undefined {
  const value = rec[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new Error(`${label}.${key} must be a dotted path such as meta.next_cursor`);
  const trimmed = value.trim();
  if (!trimmed) return [];
  const segments = trimmed.split(".");
  if (segments.some((segment) => !segment)) throw new Error(`${label}.${key} must be a dotted path such as meta.next_cursor`);
  return segments.map((segment) => (/^-?\d+$/.test(segment) ? Number(segment) : segment));
}

function requiredPathSetting(rec: Record<string, unknown>, key: string, label: string, scheme: string): ValuePath {
  const path = valuePathSetting(rec, key, label);
  if (!path || !path.length) throw new Error(`${label}.${key} is required for scheme ${scheme}`);
  return path;
}

/** A request slot: `cursor` (a query parameter) or `{ in: body, name: cursor }`. */
function slotSetting(value: unknown, label: string): ParamSlot | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "string" && value.trim()) return { in: "query", name: value.trim() };
  if (typeof value === "object" && !Array.isArray(value)) {
    const rec = value as Record<string, unknown>;
    rejectUnknown(rec, ["in", "name"], label);
    const name = optionalString(rec, "name", `${label}.name`);
    if (!name) throw new Error(`${label}.name is required`);
    const where = rec.in ?? "query";
    if (where !== "query" && where !== "body" && where !== "header") throw new Error(`${label}.in must be query, body or header`);
    return { in: where, name };
  }
  throw new Error(`${label} must be a parameter name or { in, name }`);
}

const PAGINATION_KEYS = ["scheme", "param", "next", "done", "id", "hasMore", "start", "current", "totalPages", "total", "items", "limit"] as const;

function paginationSetting(value: unknown, label: string): PaginationFact {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`${label} must be an object with a scheme`);
  const rec = value as Record<string, unknown>;
  rejectUnknown(rec, PAGINATION_KEYS, label);
  const kind = rec.scheme;
  const param = (): ParamSlot => {
    const slot = slotSetting(rec.param, `${label}.param`);
    if (!slot) throw new Error(`${label}.param is required for scheme ${String(kind)}`);
    return slot;
  };
  let scheme: PaginationScheme;
  switch (kind) {
    case "cursor": {
      const done = valuePathSetting(rec, "done", label);
      scheme = { kind, in: param(), nextPath: requiredPathSetting(rec, "next", label, kind), ...(done ? { donePath: done } : {}) };
      break;
    }
    case "afterId":
      scheme = { kind, in: param(), idPath: requiredPathSetting(rec, "id", label, kind), hasMorePath: requiredPathSetting(rec, "hasMore", label, kind) };
      break;
    case "page": {
      const start = rec.start ?? 1;
      if (start !== 0 && start !== 1) throw new Error(`${label}.start must be 0 or 1`);
      const totalPages = valuePathSetting(rec, "totalPages", label);
      const current = valuePathSetting(rec, "current", label);
      if (current && !totalPages) throw new Error(`${label}.current needs totalPages`);
      const terminal = totalPages?.length ? (current?.length ? { currentPath: current, totalPagesPath: totalPages } : { totalPagesPath: totalPages }) : ("emptyPage" as const);
      scheme = { kind, in: param(), start, terminal };
      break;
    }
    case "offset": {
      const total = valuePathSetting(rec, "total", label);
      scheme = { kind, in: param(), ...(total?.length ? { totalPath: total } : {}) };
      break;
    }
    case "linkHeader":
      scheme = { kind, rel: "next" };
      break;
    case "nextUrl":
      scheme = { kind, nextPath: requiredPathSetting(rec, "next", label, kind), sameOrigin: true };
      break;
    default:
      throw new Error(`${label}.scheme must be cursor, afterId, page, offset, linkHeader or nextUrl, got ${JSON.stringify(kind)}`);
  }
  const limit = slotSetting(rec.limit, `${label}.limit`);
  return { scheme, itemsPath: valuePathSetting(rec, "items", label) ?? [], ...(limit ? { limit } : {}) };
}

export function parsePaginationSettings(value: unknown): Record<string, PaginationFact> | undefined {
  const rec = operationMap(value, "pagination");
  if (!rec) return undefined;
  return Object.fromEntries(Object.entries(rec).map(([operation, setting]) => [operation, paginationSetting(setting, `pagination.${operation}`)] as const));
}

export function parseIdempotencySettings(value: unknown): IdempotencySettings | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object" || Array.isArray(value)) throw new Error("idempotency must be an object");
  const rec = value as Record<string, unknown>;
  rejectUnknown(rec, ["mint", "header"], "idempotency");
  const mint = rec.mint;
  if (mint !== undefined && mint !== "never" && mint !== "when-declared") throw new Error(`idempotency.mint must be never or when-declared, got ${JSON.stringify(mint)}`);
  const header = optionalString(rec, "header", "idempotency.header");
  if (header && !HEADER_NAME.test(header)) throw new Error("idempotency.header must be an HTTP header name");
  const out: IdempotencySettings = { ...(mint ? { mint } : {}), ...(header ? { header } : {}) };
  return Object.keys(out).length ? out : undefined;
}

export function parseAuthSettings(value: unknown): AuthSettings | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object" || Array.isArray(value)) throw new Error("auth must be an object");
  const rec = value as Record<string, unknown>;
  rejectUnknown(rec, ["fallback"], "auth");
  const fallback = rec.fallback;
  if (fallback === undefined || fallback === null) return undefined;
  if (fallback === "bearer" || fallback === "none") return { fallback };
  if (typeof fallback === "object" && !Array.isArray(fallback)) {
    const inner = fallback as Record<string, unknown>;
    rejectUnknown(inner, ["header"], "auth.fallback");
    const header = optionalString(inner, "header", "auth.fallback.header");
    if (!header) throw new Error("auth.fallback.header is required");
    if (!HEADER_NAME.test(header)) throw new Error("auth.fallback.header must be an HTTP header name");
    return { fallback: { header } };
  }
  throw new Error(`auth.fallback must be bearer, none or { header: <name> }, got ${JSON.stringify(fallback)}`);
}

/* ------------------------------------------------------------------------
 * The change engine's settings: release, ownership.
 * --------------------------------------------------------------------- */

const RELEASE_LEVELS: readonly ReleaseLevel[] = ["major", "minor", "patch", "none"];
const SEVERITIES: readonly Severity[] = ["critical", "high", "medium", "low", "info"];

function oneOf<T extends string>(rec: Record<string, unknown>, key: string, allowed: readonly T[], label: string): T | undefined {
  const value = rec[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || !(allowed as readonly string[]).includes(value)) {
    throw new Error(`${label}.${key} must be ${allowed.slice(0, -1).join(", ")} or ${allowed[allowed.length - 1]}, got ${JSON.stringify(value)}`);
  }
  return value as T;
}

function releaseRule(id: string, value: unknown): ReleaseRuleOverride {
  const label = `release.rules.${id}`;
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`${label} must be an object with requires or severity, and reason`);
  const rec = value as Record<string, unknown>;
  rejectUnknown(rec, ["requires", "severity", "reason"], label);
  const requires = oneOf(rec, "requires", RELEASE_LEVELS, label);
  const severity = oneOf(rec, "severity", SEVERITIES, label);
  if (requires === undefined && severity === undefined) throw new Error(`${label} sets neither requires nor severity`);
  const reason = typeof rec.reason === "string" ? rec.reason.trim() : "";
  if (!reason) throw new Error(`${label} has no reason: an override that can lower a level or a severity must say why`);
  return { ...(requires ? { requires } : {}), ...(severity ? { severity } : {}), reason };
}

export function parseReleaseSettings(value: unknown): ReleaseSettings | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object" || Array.isArray(value)) throw new Error("release must be an object");
  const rec = value as Record<string, unknown>;
  rejectUnknown(rec, ["mode", "wireOnlyBreak", "behavioral", "preOneShift", "rules", "failOn"], "release");
  const mode = oneOf(rec, "mode", ["compile", "pragmatic"] as const, "release");
  const wireOnlyBreak = oneOf(rec, "wireOnlyBreak", ["none", "major"] as const, "release");
  const behavioral = oneOf(rec, "behavioral", ["minor", "major"] as const, "release");
  const failOn = oneOf(rec, "failOn", ["breaking", "observed", "never"] as const, "release");
  const shift = rec.preOneShift;
  if (shift !== undefined && shift !== null && typeof shift !== "boolean") throw new Error(`release.preOneShift must be true or false, got ${JSON.stringify(shift)}`);
  const rulesRaw = objectField(rec, "rules", "release.rules");
  const rules = rulesRaw ? Object.fromEntries(Object.entries(rulesRaw).map(([id, rule]) => {
    if (!id.trim()) throw new Error("release.rules has an empty rule id");
    return [id, releaseRule(id, rule)] as const;
  })) : undefined;
  const out: ReleaseSettings = {
    ...(mode ? { mode } : {}),
    ...(wireOnlyBreak ? { wireOnlyBreak } : {}),
    ...(behavioral ? { behavioral } : {}),
    ...(typeof shift === "boolean" ? { preOneShift: shift } : {}),
    ...(rules && Object.keys(rules).length ? { rules } : {}),
    ...(failOn ? { failOn } : {}),
  };
  return Object.keys(out).length ? out : undefined;
}

export function parseOwnershipSettings(value: unknown): OwnershipSettings | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object" || Array.isArray(value)) throw new Error("ownership must be an object");
  const rec = value as Record<string, unknown>;
  rejectUnknown(rec, ["user"], "ownership");
  const user = rec.user;
  if (user === undefined || user === null) return undefined;
  if (!Array.isArray(user)) throw new Error("ownership.user must be a list of globs");
  const globs = user.map((glob, position) => {
    if (typeof glob !== "string" || !glob.trim()) throw new Error(`ownership.user[${position}] must be a non-empty glob`);
    const trimmed = glob.trim();
    // A glob is relative to the kit folder: an absolute one or one that climbs out names files the kit does not hold.
    if (trimmed.startsWith("/") || /^[A-Za-z]:/.test(trimmed) || trimmed.split(/[\\/]/).includes("..")) {
      throw new Error(`ownership.user[${position}] must be relative to the kit folder, got ${JSON.stringify(glob)}`);
    }
    return trimmed;
  });
  return globs.length ? { user: globs } : undefined;
}

function releaseSettingsFrom(raw: RawProject): Pick<ProjectConfig, "release" | "ownership"> {
  const release = parseReleaseSettings(raw.release);
  const ownership = parseOwnershipSettings(raw.ownership);
  return { ...(release ? { release } : {}), ...(ownership ? { ownership } : {}) };
}

/** Live publication cannot rely on a name or version derived from the spec.
 * It must name the repository and every selected registry identity explicitly. */
export function requireLivePublishIdentity(
  publish: PublishConfig | undefined,
  selected: { npm: boolean; pypi: boolean },
): string[] {
  const problems: string[] = [];
  if (!publish?.version) problems.push("live publish requires explicit publish.version");
  if (!publish?.repository) problems.push("live publish requires explicit publish.repository");
  if (selected.npm && !publish?.npm?.name) problems.push("live npm publish requires explicit publish.npm.name");
  if (selected.pypi && !publish?.pypi?.distribution) problems.push("live PyPI publish requires explicit publish.pypi.distribution");
  if (selected.pypi && !publish?.pypi?.import) problems.push("live PyPI publish requires explicit publish.pypi.import");
  return problems;
}

/** Opt in to one tool per operation. Anything else is a typo, and a typo must not silently ship code mode. */
export function parseMcpMode(value: unknown): McpMode {
  if (value === undefined || value === null) return "code";
  if (value === "code" || value === "classic") return value;
  throw new Error(`generate.mcp must be code or classic, got ${JSON.stringify(value)}`);
}

/** One overlay for the emitters: the older `naming:` maps plus the `names:` policy. */
function namingFrom(legacy: unknown, names: NamesConfig | undefined): NamingOverlay | undefined {
  const base = isNamingOverlay(legacy) ? legacy : undefined;
  if (!base && !names) return undefined;
  return { ...base, ...(names ? { names } : {}) };
}

function isNamingOverlay(value: unknown): value is NamingOverlay {
  if (typeof value !== "object" || value === null) return false;
  const raw = value as NamingOverlay;
  const ok = (field: unknown) => field === undefined || (typeof field === "object" && field !== null && !Array.isArray(field));
  return ok(raw.resources) && ok(raw.methods) && ok(raw.errors);
}

export function customerTemplateDir(): string {
  return join(packageRoot(), "examples/customer");
}

export function customerTemplatePath(): string {
  return join(customerTemplateDir(), "lockstep.yaml");
}

/**
 * What a product path loads the project's spec with: its overlay, its webhook signature and its `hints:`
 * setting (design-pr3 decision 2). Every loader that builds the graph a kit is generated, verified or proved
 * from passes these, so `hints: off` reaches the lowerer (no owner-hint fact in graph.ndjson) and not only the
 * name solver, and the graph a v1 lock is migrated against is the graph generation reads.
 */
export function projectLoadOptions(project: ProjectConfig | null | undefined): { overlay?: SpecOverlay; webhookSignature?: WebhookSignature; readOwnerHints?: boolean } {
  return {
    ...(project?.overlay ? { overlay: project.overlay } : {}),
    ...(project?.webhookSignature ? { webhookSignature: project.webhookSignature } : {}),
    ...(project?.hints !== undefined ? { readOwnerHints: project.hints } : {}),
  };
}
