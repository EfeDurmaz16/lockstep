// What a criterion reads besides the running server: the package that ships the server, its docs, its
// CI and tests, and the brand words of the API. Nothing here names a generator. The package is found
// from the server entry (the nearest package.json, pyproject.toml or go.mod above it), because a
// published artifact unpacks under its own folder (`package/` for npm) while a kit is the folder.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { templatePattern } from "../../../src/match/route.js";
import type { CallArgs, StepMatch } from "../../../src/wirekit/index.js";
import type { RunContext } from "../../core/criterion.js";
import { listFiles } from "../../core/paths.js";
import { readIr, synth, type IrOperation } from "../../core/roles.js";
import { launchInfo } from "./support.js";

const MANIFESTS = ["package.json", "pyproject.toml", "go.mod"];

/** "listItems" -> ["list", "items"]; "harbor-mcp" -> ["harbor", "mcp"]. */
function words(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[^A-Za-z0-9]+/g, " ")
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
}

/** The folder of the package that ships the MCP server; the subject root when none is found under it. */
export function packageRoot(ctx: RunContext): string {
  const info = launchInfo(ctx);
  const root = ctx.subject.root;
  if (!info) return root;
  let dir = dirname(info.entry);
  for (let depth = 0; depth < 8; depth += 1) {
    if (MANIFESTS.some((name) => existsSync(join(dir, name)))) return dir;
    if (dir === root || !dir.startsWith(root)) break;
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return root;
}

export interface PackageInfo {
  name?: string;
  version?: string;
  /** The MCP Registry name an npm package claims (package.json `mcpName`). */
  mcpName?: string;
  bins: string[];
  scripts: Record<string, string>;
}

/** The package manifest of the server's package (package.json, else pyproject.toml's name and version). */
export function packageInfo(ctx: RunContext): PackageInfo | undefined {
  const dir = packageRoot(ctx);
  const pkg = join(dir, "package.json");
  if (existsSync(pkg)) {
    const json = JSON.parse(readFileSync(pkg, "utf8")) as Record<string, unknown>;
    const bin = json.bin;
    const bins = typeof bin === "string" ? [String(json.name ?? "").replace(/^@[^/]+\//, "")] : bin && typeof bin === "object" ? Object.keys(bin) : [];
    return {
      ...(typeof json.name === "string" ? { name: json.name } : {}),
      ...(typeof json.version === "string" ? { version: json.version } : {}),
      ...(typeof json.mcpName === "string" ? { mcpName: json.mcpName } : {}),
      bins,
      scripts: (json.scripts as Record<string, string> | undefined) ?? {},
    };
  }
  const py = join(dir, "pyproject.toml");
  if (existsSync(py)) {
    const text = readFileSync(py, "utf8");
    const name = /^name\s*=\s*"([^"]+)"/m.exec(text)?.[1];
    const version = /^version\s*=\s*"([^"]+)"/m.exec(text)?.[1];
    return { ...(name ? { name } : {}), ...(version ? { version } : {}), bins: [], scripts: {} };
  }
  return undefined;
}

/** The folders a reader looks in: the server's package, then the subject root (once each). */
export function readRoots(ctx: RunContext): string[] {
  return [...new Set([packageRoot(ctx), ctx.subject.root])];
}

/** Top-level markdown docs of every read root: README*, then the ones about MCP, then CHANGELOG-like files. */
export function rootDocs(ctx: RunContext, pattern = /\.md$/i): Array<{ file: string; text: string }> {
  const out: Array<{ file: string; text: string }> = [];
  for (const root of readRoots(ctx)) {
    for (const file of listFiles(root, (rel) => rel.includes("/"))) {
      if (!pattern.test(file)) continue;
      out.push({ file: relative(ctx.subject.root, join(root, file)) || file, text: readFileSync(join(root, file), "utf8") });
    }
  }
  return out;
}

/** The docs an operator reads to run the server: README* and any top-level doc about MCP. */
export function serverDocs(ctx: RunContext): Array<{ file: string; text: string }> {
  return rootDocs(ctx).filter((doc) => /(^|\/)readme[^/]*$/i.test(doc.file) || /mcp[^/]*$/i.test(doc.file));
}

export interface RepoTree {
  /** CI workflow files with their text. */
  ci: Array<{ file: string; text: string }>;
  /** Test files (paths under a test dir, or *.test.* / *_test.* / test_*.py). */
  tests: string[];
  /** Package scripts (name to command). */
  scripts: Record<string, string>;
}

const CI_FILE = /(^|\/)(\.github\/workflows\/[^/]+\.ya?ml|ci\/[^/]+\.ya?ml|\.gitlab-ci\.ya?ml|\.circleci\/config\.ya?ml|azure-pipelines\.ya?ml)$/;
const TEST_FILE = /(^|\/)(tests?|__tests__|spec)\/|\.(test|spec)\.[cm]?[jt]s$|_test\.(go|py)$|(^|\/)test_[^/]+\.py$/;

/** CI workflows, tests and scripts the subject carries (generated output and dependencies left out). */
export function repoTree(ctx: RunContext): RepoTree {
  const ci: RepoTree["ci"] = [];
  const tests: string[] = [];
  for (const root of readRoots(ctx)) {
    for (const file of listFiles(root, (rel) => /^(dist|build|vendor|\.venv)\//.test(rel))) {
      const path = relative(ctx.subject.root, join(root, file)) || file;
      if (CI_FILE.test(file)) ci.push({ file: path, text: readFileSync(join(root, file), "utf8") });
      else if (TEST_FILE.test(file)) tests.push(path);
    }
  }
  return { ci, tests: [...new Set(tests)], scripts: { ...rootScripts(ctx), ...(packageInfo(ctx)?.scripts ?? {}) } };
}

/**
 * Scripts of a package.json at a read root other than the server's package: a composite exemplar's
 * repository root (a workspace) holds the scripts its CI runs (`pnpm run check:generated`), while the
 * published package under it carries only its own.
 */
function rootScripts(ctx: RunContext): Record<string, string> {
  const out: Record<string, string> = {};
  const own = packageRoot(ctx);
  for (const root of readRoots(ctx)) {
    if (root === own) continue;
    try {
      const json = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { scripts?: Record<string, string> };
      for (const [name, text] of Object.entries(json.scripts ?? {})) if (typeof text === "string") out[name] = text;
    } catch {
      /* no package.json at this root */
    }
  }
  return out;
}

const CHANGELOG = /(^|\/)(changelog|changes|history)[^/]*\.md$/i;

/**
 * The changelogs a reader finds: the top-level ones of the read roots, else any in the tree. A
 * monorepo keeps the changelog next to the package its release tool versions (packages/<x>/CHANGELOG.md),
 * not at the root.
 */
export function changelogDocs(ctx: RunContext): Array<{ file: string; text: string }> {
  const top = rootDocs(ctx, /^(changelog|changes|history)[^/]*\.md$/i);
  if (top.length) return top;
  const out: Array<{ file: string; text: string }> = [];
  const seen = new Set<string>();
  for (const root of readRoots(ctx)) {
    for (const file of listFiles(root, (rel) => /^(dist|build|vendor|\.venv)\//.test(rel) || /(^|\/)\.[^/]+\//.test(`${rel}/`))) {
      if (!CHANGELOG.test(file)) continue;
      const path = relative(ctx.subject.root, join(root, file)) || file;
      if (seen.has(path)) continue;
      seen.add(path);
      out.push({ file: path, text: readFileSync(join(root, file), "utf8") });
    }
  }
  return out;
}

/**
 * A row about the repository (its CI, its tests, its changelog) cannot be read on a published
 * artifact that carries none of them: the exemplar lock pins the package, not its source tree. A
 * kit is the whole tree its generator writes, so a missing piece there is a finding, not a gap.
 */
export function repoScopeGap(ctx: RunContext, tree: RepoTree, what: string): string | undefined {
  if (ctx.subject.kind !== "exemplar") return undefined;
  if (tree.ci.length || tree.tests.length) return undefined;
  return `the published package carries no CI and no tests, so ${what} cannot be read on it (repo scope: the exemplar lock pins the package, not its source tree)`;
}

/** Lower-case brand words of the API: its name, package names and server bin, minus filler words. */
export function brandWords(ctx: RunContext): string[] {
  const manifest = ctx.subject.manifest;
  const pkg = packageInfo(ctx);
  const names = [manifest?.api.name, manifest?.packages.ts?.name?.replace(/^@[^/]+\//, ""), manifest?.packages.mcp?.bin, pkg?.name?.replace(/^@[^/]+\//, "")].filter((name): name is string => Boolean(name));
  const found = names.flatMap((name) => words(name)).filter((word) => word.length > 1 && !["api", "mcp", "sdk", "the", "rest", "v1", "v2", "v3", "server", "client", "cli"].includes(word));
  return [...new Set(found)];
}

/** Valid arguments and a request match for any operation of a kit, built from its IR (path params, required query, body). */
export function synthCall(ctx: RunContext, opKey: string): { args: CallArgs; match: StepMatch; op: IrOperation } | undefined {
  const ir = readIr(ctx.subject.root);
  if (!ir) return undefined;
  const [method, path] = opKey.split("#")[0]!.split(" ");
  const op = ir.resources.flatMap((resource) => resource.operations).find((candidate) => candidate.method.toUpperCase() === method && candidate.path === path);
  if (!op) return undefined;
  const args: CallArgs = { path: {}, query: {}, headers: {}, cookies: {} };
  for (const param of op.pathParams) args.path[param.name] = `${param.name.replace(/[^a-z0-9]/gi, "").toLowerCase()}_1`;
  for (const param of op.queryParams) if (param.required) args.query[param.name] = synth(param.schema, ir.schemas, 0, param.name);
  if (op.body) args.body = synth(op.body, ir.schemas);
  // The kernel's template pattern, with one server prefix let through (as roles.ts does).
  const pattern = templatePattern(path!).source.replace(/^\^/, "^(?:/[^?]*?)?");
  return { args, match: { method: method!, pathPattern: pattern }, op };
}

const SEMVER = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
export function isSemver(value: unknown): value is string {
  return typeof value === "string" && SEMVER.test(value);
}

/** Every [key, leaf value] pair of a JSON value (strings, numbers and booleans). */
export function leaves(value: unknown, key = "", out: Array<[string, string | number | boolean]> = []): Array<[string, string | number | boolean]> {
  if (Array.isArray(value)) for (const item of value) leaves(item, key, out);
  else if (value && typeof value === "object") for (const [name, child] of Object.entries(value as Record<string, unknown>)) leaves(child, name, out);
  else if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") out.push([key, value]);
  return out;
}
