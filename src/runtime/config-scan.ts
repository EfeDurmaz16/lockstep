/**
 * A light read of the files that may hold a credential: the project file (lockstep.yaml), the file
 * given with --config, and the scenario files either one names. It runs at the CLI entry, before any
 * command, so it never loads the compiler and never throws on a file it cannot parse: the command
 * that reads the file reports that itself.
 *
 * Two answers come out of one read: the token env names the files declare (so the env allowlist can
 * let them through), and every key that holds a secret written into the file itself. A written
 * secret is refused at bootstrap: it ends up in git, in CI logs and in screenshots.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { isMap, isScalar, isSeq, LineCounter, parseDocument } from "yaml";

export interface InlineToken {
  file: string;
  line: number;
  key: string;
}

export interface ProjectScan {
  /** Files read, absolute. */
  files: string[];
  /** Token env names declared: tokenEnv and api.tokenEnv, and tokenEnv on each client. Sorted. */
  tokenEnvNames: string[];
  /** Secrets written into a file, in file then line order. Never the value. */
  inline: InlineToken[];
}

export interface ProjectScanOptions {
  /** The --config value, relative to cwd (or to one of `dirs`). */
  config?: string;
  /** More folders to look for a project file in, after cwd (INIT_CWD under pnpm). */
  dirs?: readonly string[];
}

const PROJECT_FILES = ["lockstep.yaml", "lockstep.yml", "lockstep.json"] as const;
/** Keys whose value is a credential when it is written out. Compared lower case. */
const SECRET_KEYS = new Set(["token", "apikey", "api_key", "password", "secret"]);
/** Subtrees that carry API data (request bodies, examples, overlays), where those key names are payload, not config. */
const DATA_KEYS = new Set(["args", "body", "query", "cookies", "capture", "expect", "overlay", "example", "examples", "schema", "schemas", "properties"]);
const REFERENCE = /^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SCENARIO_FILE = /\.(ya?ml|json)$/i;
/** A config file larger than this is not a config file; the scan skips it. */
const MAX_SCAN_BYTES = 4 * 1024 * 1024;

type Plain = Record<string, unknown>;

function isPlain(value: unknown): value is Plain {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readSmall(path: string): string | undefined {
  try {
    const stat = statSync(path);
    if (!stat.isFile() || stat.size > MAX_SCAN_BYTES) return undefined;
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

/** Every secret key with a written value under `node`, with its 1-based line. */
function secretKeys(node: unknown, lines: LineCounter, out: Array<{ line: number; key: string }>): void {
  if (isSeq(node)) {
    for (const item of node.items) secretKeys(item, lines, out);
    return;
  }
  if (!isMap(node)) return;
  for (const pair of node.items) {
    const keyNode = pair.key;
    const key = isScalar(keyNode) ? String(keyNode.value) : undefined;
    if (key === undefined) continue;
    if (DATA_KEYS.has(key)) continue;
    const value = pair.value;
    if (SECRET_KEYS.has(key.toLowerCase()) && isScalar(value)) {
      const raw = value.value;
      const written = (typeof raw === "string" && raw.trim() !== "" && !REFERENCE.test(raw.trim())) || typeof raw === "number";
      if (written) out.push({ line: lines.linePos(isScalar(keyNode) && keyNode.range ? keyNode.range[0] : 0).line, key });
      continue;
    }
    secretKeys(value, lines, out);
  }
}

function tokenEnvOf(value: unknown, out: Set<string>): void {
  if (typeof value === "string" && ENV_NAME.test(value)) out.add(value);
}

/** The scenario paths a project or audit file names, absolute. */
function scenarioPaths(doc: Plain, root: string): string[] {
  const out: string[] = [];
  const evolve = isPlain(doc.evolve) ? doc.evolve : {};
  for (const value of [doc.scenarios, evolve.scenarios]) if (typeof value === "string" && value.trim()) out.push(resolve(root, value));
  return out;
}

/** A scenario target: one file, or a folder of .yaml, .yml and .json files (as loadScenarios reads it). */
function scenarioTargetFiles(target: string): string[] {
  try {
    const stat = statSync(target);
    if (stat.isFile()) return [target];
    if (stat.isDirectory()) return readdirSync(target).filter((name) => SCENARIO_FILE.test(name)).sort().map((name) => join(target, name));
  } catch {
    // missing: the command says so
  }
  return [];
}

function findProjectFile(dir: string): string | undefined {
  for (const name of PROJECT_FILES) {
    const path = join(dir, name);
    if (existsSync(path)) return path;
  }
  return undefined;
}

/** Reads the project file found from cwd (and `dirs`), the --config file, and the scenario files they name. */
export function scanProject(cwd: string, options: ProjectScanOptions = {}): ProjectScan {
  const configs: string[] = [];
  const dirs = [cwd, ...(options.dirs ?? [])].map((dir) => resolve(dir));
  for (const dir of dirs) {
    const found = findProjectFile(dir);
    if (found) configs.push(found);
  }
  if (options.config) {
    const candidates = isAbsolute(options.config) ? [options.config] : dirs.map((dir) => resolve(dir, options.config!));
    const hit = candidates.find((path) => existsSync(path));
    if (hit) configs.push(hit);
  }
  const seen = new Set<string>();
  const files: string[] = [];
  const names = new Set<string>();
  const inline: InlineToken[] = [];
  const readConfigFile = (path: string, kind: "config" | "scenario"): void => {
    if (seen.has(path)) return;
    seen.add(path);
    const text = readSmall(path);
    if (text === undefined) return;
    files.push(path);
    const lines = new LineCounter();
    let doc;
    try {
      doc = parseDocument(text, { lineCounter: lines, uniqueKeys: false });
    } catch {
      return;
    }
    const found: Array<{ line: number; key: string }> = [];
    secretKeys(doc.contents, lines, found);
    for (const item of found) inline.push({ file: path, ...item });
    if (kind !== "config") return;
    let plain: unknown;
    try {
      plain = doc.toJS();
    } catch {
      return;
    }
    if (!isPlain(plain)) return;
    tokenEnvOf(plain.tokenEnv, names);
    if (isPlain(plain.api)) tokenEnvOf(plain.api.tokenEnv, names);
    if (Array.isArray(plain.clients)) for (const client of plain.clients) if (isPlain(client)) tokenEnvOf(client.tokenEnv, names);
    for (const target of scenarioPaths(plain, dirname(path))) for (const file of scenarioTargetFiles(target)) readConfigFile(file, "scenario");
  };
  for (const config of configs) readConfigFile(config, "config");
  return { files, tokenEnvNames: [...names].sort(), inline };
}

export function scanProjectForInlineTokens(cwd: string, options: ProjectScanOptions = {}): InlineToken[] {
  return scanProject(cwd, options).inline;
}

/** "<file>:<line>: ..." with the file relative to cwd when it is inside it. Never the value. */
export function inlineTokenMessage(item: InlineToken, cwd: string): string {
  const rel = relative(cwd, item.file);
  const shown = rel && !rel.startsWith("..") && !isAbsolute(rel) ? rel : item.file;
  return `${shown}:${item.line}: a token is written in the file (key ${item.key}); name an environment variable instead: tokenEnv: <NAME> in the project file, or --token-env <NAME> or --token-stdin on the command line`;
}
