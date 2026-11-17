import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import { webhookSignatureFrom, type WebhookSignature } from "./ir.js";
import { overlayFromUnknown, type SpecOverlay } from "./overlay.js";
import type { NamingOverlay } from "./semantic-name.js";
import { parseNamesConfig } from "./naming/config.js";
import type { NamesConfig } from "./naming/engine.js";
import { DEFAULT_PYTHON_FLOOR, parsePythonFloor } from "./python-floor.js";
import type { GenerateStyle, McpMode } from "./generate.js";
import { parseMcpServerConfig, type McpServerConfig } from "./mcp-server.js";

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
}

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
};

const CONFIG_NAMES = ["lockstep.yaml", "lockstep.yml", "lockstep.json"] as const;

export function packageRoot(from = import.meta.url): string {
  let dir = dirname(fileURLToPath(from));
  for (let i = 0; i < 6; i += 1) {
    if (existsSync(join(dir, "package.json"))) return dir;
    dir = dirname(dir);
  }
  return process.cwd();
}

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
