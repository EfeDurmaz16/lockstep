// Readers of the files a PR 7 kit holds (design-pr7.md 4.1, 4.8, 4.9, 6): the table under agent/table,
// cli-surface.json, mcp/tools.snapshot.json, the example catalog and its tagged programs. Each reader
// is tolerant of the wrapper (a bare array or a { commands } object) and strict about the fields a row
// counts. The snippet rule (design 4.9) and the shell word split are reimplemented here, so the stick
// never runs the product's own parser.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { pathShape } from "../../../src/match/route.js";
import { readJson } from "../../core/paths.js";
import { CannotScore } from "../../truth/tools/org.js";
import type { KitHandle } from "./context.js";

export type SafetyClass = "read" | "write" | "destructive" | "money";
export const GATED: ReadonlySet<string> = new Set(["money", "destructive"]);

export interface IdentityView {
  slug?: string;
  envPrefix?: string;
  credentialEnv?: string;
  baseUrlEnv?: string;
  extraCredentialEnv?: Record<string, string>;
  cliEnv?: Record<string, string>;
  bins?: { cli?: string; mcp?: string };
  auth?: { fallback?: { env?: string } };
  packages?: { npm?: string; pypi?: string; goModule?: string };
}
export interface InputView {
  id: string;
  in: string;
  wire: string;
  required?: boolean;
  arg?: string;
  flag?: string;
  position?: number;
  bodyPath?: string[];
}
export interface OperationView {
  key: string;
  method?: string;
  path?: string;
  kind?: string;
  inputs?: InputView[];
  safety?: { class?: string; confirm?: string };
  cli?: { path?: string[]; aliases?: string[][] };
  mcp?: { tool?: string; aliases?: string[] };
  response?: { kind?: string; itemsPath?: Array<string | number> };
  page?: { kind?: string };
  examples?: string[];
}
export interface TableView {
  identity: IdentityView;
  context: Array<{ name?: string; env?: string }>;
  operations: OperationView[];
}
export interface CliCommandView {
  key: string;
  path: string[];
  aliases?: string[][];
  positionals?: Array<{ field?: string; name?: string }>;
  flags?: Array<{ field?: string; flag: string; type?: string; required?: boolean }>;
  safety?: string;
  confirm?: string;
  paged?: boolean;
  deprecated?: boolean;
}
export interface ToolView {
  name: string;
  title?: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
  aliases?: string[];
  access?: string;
  safety?: string;
  key?: string;
  operation?: string;
  _meta?: Record<string, unknown>;
}
export type ExampleLang = "curl" | "ts" | "python" | "python-async" | "go" | "cli" | "mcp";
export const EXAMPLE_LANGS: readonly ExampleLang[] = ["ts", "python", "python-async", "go", "cli", "curl", "mcp"];
export interface CatalogEntry {
  id: string;
  operation: string;
  purpose?: string;
  files: Partial<Record<ExampleLang, { path: string; tag: string }>>;
  skip?: Partial<Record<ExampleLang, string>>;
}

/** A JSON object (not an array, not null): the one guard the PR 7 readers share. */
export const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** Cannot-run when a kit lacks a file PR 7 adds: the product is not there yet. */
export function requireKitFile(kit: KitHandle, relative: string, what: string): string {
  const path = join(kit.dir, relative);
  if (!existsSync(path)) throw new CannotScore(`not measured: the ${kit.specId} kit has no ${relative} (${what}; it arrives with PR 7)`);
  return path;
}

/** The table a kit ships: agent/table/index.json and every group file beside it. */
export function readTable(dir: string): TableView | undefined {
  const root = join(dir, "agent", "table");
  const indexPath = join(root, "index.json");
  if (!existsSync(indexPath)) return undefined;
  const index = readJson(indexPath) as { identity?: IdentityView; context?: TableView["context"]; operations?: OperationView[] };
  const operations: OperationView[] = [...(index.operations ?? [])];
  for (const name of readdirSync(root).sort()) {
    if (name === "index.json" || !name.endsWith(".json")) continue;
    const file = readJson(join(root, name)) as { operations?: OperationView[] };
    if (Array.isArray(file.operations)) operations.push(...file.operations);
  }
  return { identity: index.identity ?? {}, context: index.context ?? [], operations };
}

/** The identity of a kit: the table's, else surface-contract.json's, else package.json's bins. */
export function identityOf(dir: string): IdentityView {
  const table = readTable(dir);
  if (table && Object.keys(table.identity).length) return table.identity;
  const contractPath = join(dir, "surface-contract.json");
  if (existsSync(contractPath)) {
    const contract = readJson(contractPath) as { identity?: IdentityView };
    if (contract.identity) return contract.identity;
  }
  const pkgPath = join(dir, "package.json");
  if (!existsSync(pkgPath)) return {};
  const pkg = readJson(pkgPath) as { name?: string; bin?: Record<string, string> };
  const bins = Object.keys(pkg.bin ?? {});
  return { bins: { cli: bins.find((bin) => !bin.endsWith("-mcp")), mcp: bins.find((bin) => bin.endsWith("-mcp")) }, packages: { npm: pkg.name } };
}

/** Every env name a kit's identity owns (design 5.11, static env and mcp-config fences). */
export function identityEnvNames(identity: IdentityView, table?: TableView): Set<string> {
  const names = new Set<string>();
  const add = (value: unknown): void => {
    if (typeof value === "string" && value) names.add(value);
  };
  add(identity.credentialEnv);
  add(identity.baseUrlEnv);
  for (const value of Object.values(identity.extraCredentialEnv ?? {})) add(value);
  for (const value of Object.values(identity.cliEnv ?? {})) add(value);
  add(identity.auth?.fallback?.env);
  for (const context of table?.context ?? []) add(context.env);
  return names;
}

/** The launcher of a kit's CLI or MCP server: bin/<name>.mjs, or the package.json bin entry. */
export function binOf(dir: string, which: "cli" | "mcp"): { name: string; path: string } | undefined {
  const name = identityOf(dir).bins?.[which];
  const pkgPath = join(dir, "package.json");
  const pkgBins = existsSync(pkgPath) ? ((readJson(pkgPath) as { bin?: Record<string, string> }).bin ?? {}) : {};
  if (name) {
    for (const path of [pkgBins[name] ? join(dir, pkgBins[name]) : undefined, join(dir, "bin", `${name}.mjs`), join(dir, "bin", `${name}.js`)]) {
      if (path && existsSync(path)) return { name, path };
    }
  }
  return undefined;
}

export function readCliSurface(dir: string): CliCommandView[] | undefined {
  const path = join(dir, "cli-surface.json");
  if (!existsSync(path)) return undefined;
  const json = readJson(path);
  const commands = Array.isArray(json) ? json : isRecord(json) ? (json.commands ?? (isRecord(json.cli) ? json.cli.commands : undefined)) : undefined;
  if (!Array.isArray(commands)) throw new CannotScore(`${path} holds no commands list`);
  return (commands as CliCommandView[]).filter((command) => typeof command.key === "string" && Array.isArray(command.path));
}

export function readSnapshot(dir: string): ToolView[] | undefined {
  const path = join(dir, "mcp", "tools.snapshot.json");
  if (!existsSync(path)) return undefined;
  const json = readJson(path);
  const tools = Array.isArray(json) ? json : isRecord(json) ? json.tools : undefined;
  if (!Array.isArray(tools)) throw new CannotScore(`${path} holds no tools list`);
  return (tools as ToolView[]).filter((tool) => typeof tool.name === "string");
}

export function readCatalog(dir: string): CatalogEntry[] | undefined {
  const path = join(dir, "examples", "catalog.yaml");
  if (!existsSync(path)) return undefined;
  const parsed = parseYaml(readFileSync(path, "utf8")) as { entries?: CatalogEntry[] } | CatalogEntry[] | null;
  const entries = Array.isArray(parsed) ? parsed : parsed?.entries;
  if (!Array.isArray(entries)) throw new CannotScore(`${path} holds no entries`);
  return entries.filter((entry) => typeof entry?.id === "string" && typeof entry.operation === "string").map((entry) => ({ ...entry, files: entry.files ?? {} }));
}

/** The operation key of a tool, from the snapshot's own fields or the table. */
export function toolOperation(tool: ToolView, table?: TableView): string | undefined {
  const meta = tool._meta?.["io.lockstep/operation"];
  if (typeof meta === "string") return meta;
  if (typeof tool.key === "string") return tool.key;
  if (typeof tool.operation === "string") return tool.operation;
  return table?.operations.find((op) => op.mcp?.tool === tool.name)?.key;
}

/** "GET /repos/{}/{}" for "GET /repos/{owner}/{repo}": two keys of one route compare equal. */
export function routeOf(key: string): string {
  const space = key.indexOf(" ");
  return space < 0 ? key : `${key.slice(0, space).toUpperCase()} ${pathShape(key.slice(space + 1))}`;
}

// ------------------------------------------------------------------------------------------------
// Tagged snippets (design 4.9): the lines between snippet-start:[id] and snippet-end:[id], dedented.

export function snippetOf(text: string, tag: string): string | undefined {
  const lines = text.split("\n");
  const start = lines.findIndex((line) => line.includes(`snippet-start:[${tag}]`));
  if (start < 0) return undefined;
  const end = lines.findIndex((line, index) => index > start && line.includes(`snippet-end:[${tag}]`));
  if (end < 0) return undefined;
  const body = lines.slice(start + 1, end);
  const indents = body.filter((line) => line.trim()).map((line) => /^[ \t]*/.exec(line)![0].length);
  const cut = indents.length ? Math.min(...indents) : 0;
  return body.map((line) => line.slice(Math.min(cut, /^[ \t]*/.exec(line)![0].length))).join("\n");
}

/** Example programs hold many examples each (one file per page and language): read each once per run. */
const programCache = new Map<string, string | undefined>();
function readProgram(path: string): string | undefined {
  if (!programCache.has(path)) {
    if (programCache.size > 256) programCache.clear();
    programCache.set(path, existsSync(path) ? readFileSync(path, "utf8") : undefined);
  }
  return programCache.get(path);
}

/** The tested text of one example in one language, or undefined when the kit has none. */
export function exampleText(dir: string, entry: CatalogEntry, lang: ExampleLang): string | undefined {
  const file = entry.files[lang];
  if (!file) return undefined;
  const text = readProgram(join(dir, file.path));
  if (text === undefined) return undefined;
  if (lang === "mcp") {
    const json = JSON.parse(text) as Record<string, unknown>;
    const value = json[file.tag] ?? json[entry.id];
    return value === undefined ? undefined : JSON.stringify(value);
  }
  return snippetOf(text, file.tag);
}

/** The MCP example of an entry: the tool and its arguments. */
export function mcpExample(dir: string, entry: CatalogEntry): { tool: string; arguments: Record<string, unknown> } | undefined {
  const text = exampleText(dir, entry, "mcp");
  if (!text) return undefined;
  const value = JSON.parse(text) as { tool?: string; arguments?: Record<string, unknown> };
  return typeof value.tool === "string" ? { tool: value.tool, arguments: isRecord(value.arguments) ? value.arguments : {} } : undefined;
}

/**
 * POSIX shell words of one command line: quotes, backslashes, line continuations. A $NAME is kept as
 * written (never expanded). Undefined for a command substitution, a pipe, a list or a redirect.
 */
export function shellWords(line: string): string[] | undefined {
  const text = line.replace(/\\\n/g, " ").trim();
  const words: string[] = [];
  let word = "";
  let started = false;
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at]!;
    if (char === "'") {
      const end = text.indexOf("'", at + 1);
      if (end < 0) return undefined;
      word += text.slice(at + 1, end);
      started = true;
      at = end;
    } else if (char === '"') {
      let at2 = at + 1;
      for (; at2 < text.length && text[at2] !== '"'; at2 += 1) {
        if (text[at2] === "\\" && at2 + 1 < text.length && '"\\$`'.includes(text[at2 + 1]!)) at2 += 1;
        else if ((text[at2] === "$" && text[at2 + 1] === "(") || text[at2] === "`") return undefined;
        word += text[at2];
      }
      if (at2 >= text.length) return undefined;
      started = true;
      at = at2;
    } else if (char === "\\" && at + 1 < text.length) {
      word += text[at + 1];
      started = true;
      at += 1;
    } else if (/\s/.test(char)) {
      if (started) words.push(word);
      word = "";
      started = false;
    } else if ((char === "$" && text[at + 1] === "(") || "|&;<>`()".includes(char)) {
      return undefined;
    } else {
      word += char;
      started = true;
    }
  }
  if (started) words.push(word);
  return words;
}

/** The argv of an entry's CLI example: the shell words after the bin name. Undefined when it has none or it is not one plain command. */
export function cliExampleArgv(dir: string, entry: CatalogEntry, bin: string): string[] | undefined {
  const text = exampleText(dir, entry, "cli");
  if (!text) return undefined;
  const command = text
    .split(/(?<!\\)\n/)
    .map((line) => line.trim())
    .find((line) => line && !line.startsWith("#"));
  const words = command ? shellWords(command.replace(/^\$\s+/, "")) : undefined;
  if (!words?.length || words[0] !== bin) return undefined;
  return words.slice(1);
}

/** The catalog entries of an operation, the minimal one first. */
export function entriesFor(catalog: readonly CatalogEntry[], key: string): CatalogEntry[] {
  const route = routeOf(key);
  return catalog.filter((entry) => entry.operation === key || routeOf(entry.operation) === route).sort((a, b) => Number(b.purpose === "minimal") - Number(a.purpose === "minimal"));
}
