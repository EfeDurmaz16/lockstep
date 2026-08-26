import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import { webhookSignatureFrom, type WebhookSignature } from "./ir.js";
import { overlayFromUnknown, type SpecOverlay } from "./overlay.js";
import type { NamingOverlay } from "./semantic-name.js";
import { DEFAULT_PYTHON_FLOOR, parsePythonFloor } from "./python-floor.js";
import type { GenerateStyle, McpMode } from "./generate.js";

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
  publish?: { version?: string; license?: string };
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
  webhooks?: { signature?: unknown };
  publish?: { version?: string; license?: string };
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
    spec: specRel ? resolve(root, specRel) : undefined,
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
    naming: isNamingOverlay(raw.naming) ? raw.naming : undefined,
    publish: raw.publish && (raw.publish.version || raw.publish.license)
      ? { version: raw.publish.version, license: raw.publish.license }
      : undefined,
    style: {
      fullDocs: raw.generate?.fullDocs,
      conventionalOrder: raw.generate?.conventionalOrder,
      blankLineRhythm: raw.generate?.blankLineRhythm,
    },
  };
}

/** Opt in to one tool per operation. Anything else is a typo, and a typo must not silently ship code mode. */
export function parseMcpMode(value: unknown): McpMode {
  if (value === undefined || value === null) return "code";
  if (value === "code" || value === "classic") return value;
  throw new Error(`generate.mcp must be code or classic, got ${JSON.stringify(value)}`);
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
