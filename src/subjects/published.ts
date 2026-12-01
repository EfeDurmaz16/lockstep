/**
 * A published SDK as a subject of `check --published <ref>` (design-pr5 4.12): the package is
 * fetched (npm:, pypi:) through the runtime's workspace with no install script, or copied (a local
 * folder) into scratch, read with src/read against the spec, bound operation by operation to the
 * methods that send them (published-bind.ts), and driven through the TypeScript or Python wirekit
 * host by a generated adapter module (published-adapters.ts).
 *
 * The package is configured with the run's placeholder, never a real secret (design 4.7). A package
 * the reader does not judge (it abstains) is a subject whose every operation is not-provable with the
 * reader's reason. A package that cannot be prepared (no toolchain, its dependencies do not install,
 * no entry to import) is a subject that did not load, with the reason; the run names it in a note.
 */
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { claimsFor } from "../read/claims/claim.js";
import { readSdkIsolated } from "../read/index.js";
import type { SdkModel } from "../read/model.js";
import { referenceFromSpec } from "../read/reference.js";
import { specView } from "../read/spec-view.js";
import { resolveSource } from "../routes/source.js";
import { readTomlTables } from "../org/packages.js";
import { typescript } from "../typescript-lazy.js";
import type { ExtraSubjects } from "../engine/types.js";
import type { OpBinding } from "../wirekit/protocol.js";
import { PYTHON_CEILING } from "../python-floor.js";
import { adapterSubject, type AdapterRef } from "./adapter.js";
import { bindPublished, type PublishedBindings } from "./published-bind.js";
import { PUBLISHED_PROBE, pyAdapterSource, tsAdapterSource } from "./published-adapters.js";
import { words } from "./text.js";
import type { KitLoadFailure, KitSubject, PublishedRef, SubjectCapabilities, SubjectDeps, SubjectId, Unbound } from "./types.js";

/** What a published package is compared as: its pager is walked, its returned value is read as the SDK's own (unknown map). */
const CAPABILITIES: Partial<SubjectCapabilities> = { pager: "walks", responseMap: "unknown", bodyComplete: false };
/** Children that install or build a package. Generous: a cold uv or npm cache downloads. */
const INSTALL_TIMEOUT_MS = 180_000;
/** Never copied from a local package: its VCS, installed dependencies and caches. A built dist/ or build/ is the package and is kept. */
const SKIP_COPY = new Set([".git", "node_modules", "__pycache__", ".venv", "venv", ".mypy_cache", ".pytest_cache", ".ruff_cache"]);

/** `npm:<name>[@version]`, `pypi:<name>[@version]` (or `==version`), or a folder with package.json or pyproject.toml. */
export function parsePublishedRef(text: string, cwd: string): PublishedRef | { bad: string } {
  const scheme = /^(npm|pypi):(.+)$/.exec(text.trim());
  if (scheme) {
    const system = scheme[1] as "npm" | "pypi";
    const rest = scheme[2]!;
    const at = system === "pypi" && rest.includes("==") ? rest.indexOf("==") : rest.lastIndexOf("@");
    const name = at > 0 ? rest.slice(0, at) : rest;
    const version = at > 0 ? rest.slice(at + (rest.startsWith("==", at) ? 2 : 1)) : undefined;
    if (!name) return { bad: `--published ${text}: no package name` };
    return { system, name, ...(version ? { version } : {}) };
  }
  const path = resolve(cwd, text);
  if (!existsSync(path) || !statSync(path).isDirectory()) return { bad: `--published ${text}: not npm:<name>, pypi:<name>, or a folder` };
  if (!existsSync(join(path, "package.json")) && !existsSync(join(path, "pyproject.toml")) && !existsSync(join(path, "setup.py")) && pkgInfo(path).size === 0) {
    return { bad: `--published ${text}: the folder holds no package.json, pyproject.toml, setup.py, PKG-INFO or wheel metadata` };
  }
  return { system: "path", name: path };
}

/** The subject id of a ref: "npm:<name>" or "pypi:<name>"; a folder is named by its manifest. */
export function publishedId(ref: PublishedRef): SubjectId {
  if (ref.system !== "path") return `${ref.system}:${ref.name}`;
  const manifest = manifestOf(ref.name);
  return `${manifest.language === "ts" ? "npm" : "pypi"}:${manifest.name ?? basename(ref.name)}`;
}

interface Manifest {
  language: "ts" | "python";
  name?: string;
  version?: string;
}

function readJson(path: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(readFileSync(path, "utf8"));
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Core metadata: PKG-INFO of a source distribution, else METADATA of an unpacked wheel's .dist-info. */
function pkgInfo(root: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  let file = join(root, "PKG-INFO");
  if (!existsSync(file)) {
    const info = existsSync(root) ? readdirSync(root).find((name) => name.endsWith(".dist-info") && existsSync(join(root, name, "METADATA"))) : undefined;
    if (!info) return out;
    file = join(root, info, "METADATA");
  }
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    if (line === "") break;
    const pair = /^([A-Za-z-]+):\s*(.*)$/.exec(line);
    if (pair) out.set(pair[1]!.toLowerCase(), [...(out.get(pair[1]!.toLowerCase()) ?? []), pair[2]!.trim()]);
  }
  return out;
}

function manifestOf(root: string): Manifest {
  if (existsSync(join(root, "package.json"))) {
    const body = readJson(join(root, "package.json"));
    return { language: "ts", ...(typeof body.name === "string" ? { name: body.name } : {}), ...(typeof body.version === "string" ? { version: body.version } : {}) };
  }
  const info = pkgInfo(root);
  const tables = existsSync(join(root, "pyproject.toml")) ? readTomlTables(readFileSync(join(root, "pyproject.toml"), "utf8")) : new Map();
  const text = (value: unknown): string | undefined => (typeof value === "string" && value ? value : undefined);
  const name = text(tables.get("project")?.name) ?? text(tables.get("tool.poetry")?.name) ?? info.get("name")?.[0];
  const version = text(tables.get("tool.poetry")?.version) ?? text(tables.get("project")?.version) ?? info.get("version")?.[0];
  return { language: "python", ...(name ? { name } : {}), ...(version ? { version } : {}) };
}

/* ------------------------------------------------------------------ prepare */

interface Prepared {
  language: "ts" | "python";
  /** The copy the reader reads. */
  root: string;
  name: string;
  version?: string;
  /** The folder build and install outputs go to. */
  work: string;
}

class PrepareError extends Error {
  constructor(
    readonly reason: KitLoadFailure["reason"],
    message: string,
  ) {
    super(message);
  }
}

async function fetchOrCopy(ref: PublishedRef, deps: SubjectDeps, work: string): Promise<Prepared> {
  const root = join(work, "pkg");
  if (ref.system === "path") {
    cpSync(ref.name, root, { recursive: true, filter: (from) => !SKIP_COPY.has(basename(from)) || from === ref.name });
  } else {
    const source = `${ref.system}:${ref.name}${ref.version ? (ref.system === "pypi" ? `==${ref.version}` : `@${ref.version}`) : ""}`;
    const resolved = await resolveSource(source, { runtime: deps.runtime });
    try {
      cpSync(resolved.root, root, { recursive: true });
    } finally {
      resolved.cleanup();
    }
  }
  const manifest = manifestOf(root);
  const fallback = ref.system === "path" ? basename(ref.name) : ref.name;
  return { language: manifest.language, root, name: manifest.name ?? fallback, ...((manifest.version ?? ref.version) ? { version: (manifest.version ?? ref.version)! } : {}), work };
}

/** Env names an install child may inherit: its cache and certificates, never a credential. */
const INSTALL_ENV = ["UV_CACHE_DIR", "UV_PYTHON_INSTALL_DIR", "SSL_CERT_FILE"];

/** One install child, offline first: the cache answers when it can, the registry only when it cannot. */
async function installOfflineFirst(deps: SubjectDeps, command: string, args: string[], offline: string, online: string[], cwd: string): Promise<{ ok: true } | { ok: false; words: string }> {
  const first = await deps.runtime.spawn.run(command, [...args, offline], { cwd, timeoutMs: INSTALL_TIMEOUT_MS, envAllow: INSTALL_ENV });
  if (first.exit === 0) return { ok: true };
  const second = await deps.runtime.spawn.run(command, [...args, ...online], { cwd, timeoutMs: INSTALL_TIMEOUT_MS, envAllow: INSTALL_ENV });
  return second.exit === 0 ? { ok: true } : { ok: false, words: lastWords(second.stderr || second.stdout) };
}

function lastWords(text: string): string {
  return text.trim().split("\n").slice(-6).join("\n").slice(0, 800);
}

/** A TypeScript package: its declared runtime dependencies installed offline first, and the file the host imports. */
async function prepareTs(prepared: Prepared, deps: SubjectDeps): Promise<{ entry: string }> {
  const body = readJson(join(prepared.root, "package.json"));
  const dependencies = typeof body.dependencies === "object" && body.dependencies !== null ? Object.keys(body.dependencies) : [];
  if (dependencies.length > 0) {
    const npm = deps.runtime.spawn.which("npm");
    if (!npm) throw new PrepareError("toolchain-missing", "npm is not on the PATH Lockstep gives child processes; the package's dependencies cannot be installed");
    const args = ["install", "--ignore-scripts", "--omit=dev", "--omit=peer", "--no-audit", "--no-fund", "--no-package-lock", "--loglevel=error"];
    const done = await installOfflineFirst(deps, npm, args, "--offline", ["--prefer-offline"], prepared.root);
    if (!done.ok) throw new PrepareError("load-failed", `npm install --ignore-scripts failed: ${done.words}`);
  }
  const built = builtEntry(prepared.root, body);
  if (built) return { entry: built };
  // A source checkout with no build: each module transpiled on its own (no type check, no package script runs).
  const src = join(prepared.root, "src");
  if (!existsSync(join(src, "index.ts"))) throw new PrepareError("load-failed", "the package names no built entry (main, exports) that exists, and has no src/index.ts to build");
  const out = join(prepared.root, ".lockstep-build");
  transpileTree(src, out);
  writeFileSync(join(out, "package.json"), '{"type":"commonjs"}\n');
  return { entry: join(out, "index.js") };
}

/** The entry file a require of the package resolves to, when it exists. */
function builtEntry(root: string, body: Record<string, unknown>): string | undefined {
  const candidates: string[] = [];
  const exportsField = body.exports;
  const dot = typeof exportsField === "object" && exportsField !== null ? ((exportsField as Record<string, unknown>)["."] ?? exportsField) : exportsField;
  const walk = (value: unknown): void => {
    if (typeof value === "string") candidates.push(value);
    else if (typeof value === "object" && value !== null) for (const key of ["require", "node", "import", "default"]) walk((value as Record<string, unknown>)[key]);
  };
  walk(dot);
  for (const field of ["main", "module"]) if (typeof body[field] === "string") candidates.push(body[field] as string);
  candidates.push("index.js");
  for (const candidate of candidates) {
    const file = resolve(root, candidate);
    if (/\.(c|m)?js$/.test(file) && existsSync(file)) return file;
  }
  return undefined;
}

function transpileTree(src: string, out: string): void {
  const ts = typescript();
  const stack = [src];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const from = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_COPY.has(entry.name)) stack.push(from);
        continue;
      }
      if (!/\.(ts|mts|cts)$/.test(entry.name) || /\.d\.[cm]?ts$/.test(entry.name)) continue;
      const to = join(out, relative(src, from)).replace(/\.[cm]?ts$/, ".js");
      mkdirSync(dirname(to), { recursive: true });
      const js = ts.transpileModule(readFileSync(from, "utf8"), { fileName: from, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText;
      writeFileSync(to, js);
    }
  }
}

/** "3.10" from `^3.10`, `>=3.10`, `~=3.10.1`; clamped to the floors Lockstep runs. */
function pythonFloorOf(prepared: Prepared): string | undefined {
  const tables = existsSync(join(prepared.root, "pyproject.toml")) ? readTomlTables(readFileSync(join(prepared.root, "pyproject.toml"), "utf8")) : new Map();
  const raw = [tables.get("project")?.["requires-python"], tables.get("tool.poetry.dependencies")?.python, pkgInfo(prepared.root).get("requires-python")?.[0]].find((value) => typeof value === "string");
  const minor = typeof raw === "string" ? /(?:>=|\^|~=|==)\s*3\.(\d+)/.exec(raw)?.[1] : undefined;
  if (minor === undefined) return undefined;
  const ceiling = Number(PYTHON_CEILING.split(".")[1]);
  return `3.${Math.min(Math.max(Number(minor), 9), ceiling)}`;
}

/** Runtime requirements of a Python package, as pip reads them. Optional and extra-only ones are left out. */
export function pythonRequirements(root: string): string[] {
  const out: string[] = [];
  const info = pkgInfo(root);
  for (const line of info.get("requires-dist") ?? []) if (!/extra\s*==/.test(line)) out.push(line);
  if (out.length > 0) return out;
  if (!existsSync(join(root, "pyproject.toml"))) return out;
  const tables = readTomlTables(readFileSync(join(root, "pyproject.toml"), "utf8"));
  const listed = tables.get("project")?.dependencies;
  if (Array.isArray(listed)) out.push(...listed.filter((one: unknown): one is string => typeof one === "string"));
  for (const [name, value] of Object.entries(tables.get("tool.poetry.dependencies") ?? {})) {
    if (name.toLowerCase() === "python" || typeof value !== "string") continue;
    if (/optional\s*=\s*true/.test(value)) continue;
    const range = /^\{/.test(value) ? (/version\s*=\s*"([^"]*)"/.exec(value)?.[1] ?? "") : value;
    out.push(`${name}${poetryRange(range)}`);
  }
  return out;
}

/** Poetry's `^1.2`, `~1.2` and `*` as pip ranges. */
function poetryRange(range: string): string {
  const text = range.trim();
  if (!text || text === "*") return "";
  return text
    .split(",")
    .map((part) => {
      const one = part.trim();
      const caret = /^\^(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(one);
      if (caret) {
        const [major, minor] = [Number(caret[1]), Number(caret[2] ?? 0)];
        const upper = major > 0 ? `${major + 1}` : `0.${minor + 1}`;
        return `>=${one.slice(1)},<${upper}`;
      }
      const tilde = /^~(\d+)\.(\d+)(?:\.\d+)?$/.exec(one);
      if (tilde) return `>=${one.slice(1)},<${tilde[1]}.${Number(tilde[2]) + 1}`;
      return /^[0-9]/.test(one) ? `==${one}` : one.replace(/\s+/g, "");
    })
    .join(",");
}

/** The import package of a Python distribution: a folder with __init__.py at the root or under src/. */
function importPackage(root: string, name: string): string | undefined {
  const normal = name.toLowerCase().replace(/[-.]+/g, "_");
  const found: string[] = [];
  for (const base of [root, join(root, "src")]) {
    if (!existsSync(base)) continue;
    for (const entry of readdirSync(base, { withFileTypes: true })) {
      if (entry.isDirectory() && !/^(tests?|docs|examples|scripts)$/.test(entry.name) && existsSync(join(base, entry.name, "__init__.py"))) found.push(join(base, entry.name));
    }
  }
  return found.find((dir) => basename(dir).toLowerCase() === normal) ?? (found.length === 1 ? found[0] : undefined);
}

/** A Python package: its import folder and its requirements in one target folder the host puts first on sys.path. */
async function preparePython(prepared: Prepared, deps: SubjectDeps): Promise<{ site: string; module: string; floor?: string }> {
  const uv = deps.runtime.spawn.which("uv");
  if (!uv) throw new PrepareError("toolchain-missing", "uv is not on the PATH Lockstep gives child processes");
  const dir = importPackage(prepared.root, prepared.name);
  if (!dir) throw new PrepareError("load-failed", `no import package for ${prepared.name} (a folder with __init__.py at the root or under src/)`);
  const floor = pythonFloorOf(prepared);
  const site = join(prepared.work, "site");
  mkdirSync(site, { recursive: true });
  const requirements = pythonRequirements(prepared.root);
  if (requirements.length > 0) {
    // Wheels only: a source distribution would run its build backend, which is the package's code.
    const args = ["pip", "install", "--quiet", "--target", site, "--only-binary", ":all:", "--python", floor ?? "3.9", ...requirements];
    const done = await installOfflineFirst(deps, uv, args, "--offline", [], prepared.work);
    if (!done.ok) throw new PrepareError("load-failed", `uv pip install of ${requirements.join(" ")} failed: ${done.words}`);
  }
  cpSync(dir, join(site, basename(dir)), { recursive: true, filter: (from) => basename(from) !== "__pycache__" });
  return { site, module: basename(dir), ...(floor ? { floor } : {}) };
}

/** The option names the reader read off the client constructor for the base URL and the credential (`baseURL`, `apiKey`). */
export function constructorKeys(entry: SdkModel["entry"]): { baseUrl: string[]; token: string[] } {
  const out = { baseUrl: [] as string[], token: [] as string[] };
  const add = (list: string[], name: unknown): void => {
    if (typeof name === "string" && name && !list.includes(name)) list.push(name);
  };
  add(out.baseUrl, entry?.keywords?.baseUrl);
  add(out.token, entry?.keywords?.token);
  for (const arg of entry?.ctor ?? []) {
    if (arg.kind !== "options") continue;
    const keys = (arg as { keys?: Record<string, unknown> }).keys ?? {};
    add(out.baseUrl, keys.baseUrl);
    add(out.token, keys.token);
  }
  return out;
}

/* --------------------------------------------------- TypeScript request types */

/** Interface and type names to the files that declare them, from one text pass over the package's TypeScript. */
function typeIndex(root: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const stack = [root];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const from = join(dir, entry.name);
      if (entry.isDirectory()) {
        // Declarations of a published build live under dist/: only dependencies and Lockstep's own build are skipped.
        if (entry.name !== "node_modules" && entry.name !== ".git" && entry.name !== ".lockstep-build") stack.push(from);
        continue;
      }
      if (!/\.(d\.)?[cm]?ts$/.test(entry.name)) continue;
      for (const match of readFileSync(from, "utf8").matchAll(/\b(?:interface|type)\s+([A-Za-z_$][\w$]*)/g)) out.set(match[1]!, [...(out.get(match[1]!) ?? []), from]);
    }
  }
  return out;
}

/**
 * The top-level property names of the interface or object type `name` declares, read with the TypeScript
 * parser; "alias" when `name` is a type alias of something else (a union of bodies: the request is the body).
 */
function declaredProperties(index: ReadonlyMap<string, string[]>, typeName: string): string[] | "alias" | undefined {
  const name = typeName.replace(/<.*$/s, "").split(".").pop()!.trim();
  const ts = typescript();
  for (const file of index.get(name) ?? []) {
    const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, false);
    let found: string[] | "alias" | undefined;
    const visit = (node: import("typescript").Node): void => {
      if (found) return;
      if (ts.isTypeAliasDeclaration(node) && node.name.text === name && !ts.isTypeLiteralNode(node.type)) {
        found = "alias";
        return;
      }
      const members = ts.isInterfaceDeclaration(node) && node.name.text === name ? node.members : ts.isTypeAliasDeclaration(node) && node.name.text === name && ts.isTypeLiteralNode(node.type) ? node.type.members : undefined;
      if (members) {
        found = members.flatMap((member) => (ts.isPropertySignature(member) && (ts.isIdentifier(member.name) || ts.isStringLiteral(member.name)) ? [member.name.text] : []));
        return;
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    if (found) return found;
  }
  return undefined;
}

const flatName = (name: string): string => name.replace(/[^A-Za-z0-9]/g, "").toLowerCase();

/**
 * A TypeScript request object as its declared type writes it: a wire name the type spells another way
 * (`accountId` for `account_id`) is renamed, and a body is put whole under `body` when the type holds a
 * `body` property and none of the body's own fields. Without a declaration the spec's shape decides.
 */
export function fitRequestTypes(calls: PublishedBindings["calls"], root: string, contract: SubjectDeps["contract"]): void {
  const objects = Object.entries(calls).filter(([, call]) => call.style === "object" && call.requestType !== undefined);
  if (objects.length === 0) return;
  const index = typeIndex(root);
  for (const [key, call] of objects) {
    const declared = declaredProperties(index, call.requestType!);
    if (!declared) continue;
    if (declared === "alias") {
      // The request object is the body itself (Fern's union bodies): its fields go in as they are.
      delete call.bodyKey;
      continue;
    }
    const props = declared;
    const operation = contract.operation(key as Parameters<typeof contract.operation>[0]);
    const node = operation?.body?.media.find((media) => /json/i.test(media.mediaType))?.schema?.node();
    const fields = node && typeof node.properties === "object" && node.properties !== null ? Object.keys(node.properties) : [];
    if (props.includes("body") && !fields.some((field) => props.includes(field))) call.bodyKey = "body";
    else delete call.bodyKey;
    const byFlat = new Map<string, string>();
    for (const prop of props) byFlat.set(flatName(prop), byFlat.has(flatName(prop)) ? "" : prop);
    const rename = (location: keyof typeof call.names, wire: string): void => {
      if (call.names[location][wire] !== undefined || props.includes(wire)) return;
      const prop = byFlat.get(flatName(wire));
      if (prop) call.names[location][wire] = prop;
    };
    for (const param of operation?.params ?? []) if (param.decl.in === "path" || param.decl.in === "query" || param.decl.in === "header") rename(param.decl.in, param.decl.wire);
    if (call.bodyKey === undefined) for (const field of fields) rename("body", field);
  }
}

/* ------------------------------------------------------------------ subject */

/** A subject that did not load: every operation not-provable with the reason, and the reason as its load failure. */
function failedSubject(id: SubjectId, deps: SubjectDeps, failure: Omit<KitLoadFailure, "subject">, version?: string): KitSubject {
  const why: Unbound = { reason: failure.reason, detail: failure.detail };
  return {
    spec: { id, target: "ts", source: "published", root: "", findingSubject: `sdk:${id}`, blame: "sdk", ...(version ? { version } : {}), capabilities: { pager: "unknown", responseMap: "unknown", bodyComplete: false, modes: [] }, idempotency: "never" },
    bound: () => new Set(),
    unbound: () => new Map(deps.contract.keys().map((key) => [key, why])),
    loadFailure: () => ({ subject: id, ...failure }),
    invoke: async () => ({ kind: "not-provable", ...why }),
    close: async () => undefined,
  };
}

/** What a published subject adds to a KitSubject: what the reader said and how each operation was bound. */
export interface PublishedSubject extends KitSubject {
  readonly model?: Pick<SdkModel, "label" | "generator" | "graphShare" | "abstain" | "languages">;
  readonly bindings?: PublishedBindings;
}

/**
 * One published package as a subject. Never throws for the package's sake: what fails to prepare,
 * read or load is a subject that did not load, with the reason.
 */
export async function publishedSubject(ref: PublishedRef, deps: SubjectDeps, id: SubjectId = publishedId(ref)): Promise<PublishedSubject> {
  const work = join(deps.scratch, `published-${id.replace(/[^A-Za-z0-9_.-]+/g, "_")}`);
  mkdirSync(work, { recursive: true });
  let prepared: Prepared;
  try {
    prepared = await fetchOrCopy(ref, deps, work);
  } catch (error) {
    return failedSubject(id, deps, { reason: "load-failed", detail: `the package could not be fetched: ${words(error)}` }, ref.version);
  }
  // Read before anything is built or installed in the copy, so the reader sees the package as published.
  const reference = referenceFromSpec(specView(deps.contract.graph));
  let read;
  try {
    read = await readSdkIsolated(prepared.root, { reference, label: prepared.name });
  } catch (error) {
    return failedSubject(id, deps, { reason: "load-failed", detail: `the reader failed on the package: ${words(error)}` }, prepared.version);
  }
  const model = read.model;
  const summary = { label: model.label, ...(model.generator ? { generator: model.generator } : {}), graphShare: model.graphShare, ...(model.abstain ? { abstain: model.abstain } : {}), languages: model.languages };
  if (model.abstain) {
    const detail = `not judged by the reader (${model.abstain.code}): ${model.abstain.detail}`;
    const subject = failedSubject(id, deps, { reason: "load-failed", detail }, prepared.version);
    return { ...subject, unbound: () => new Map(deps.contract.keys().map((key) => [key, { reason: "no-binding" as const, detail }])), model: summary };
  }
  const bindings = bindPublished(model, claimsFor(read, reference), deps.contract);
  const opBindings: Record<string, OpBinding> = { [PUBLISHED_PROBE]: { kind: "adapter" } };
  for (const key of Object.keys(bindings.calls)) opBindings[key] = { kind: "adapter" };
  let adapterRef: AdapterRef;
  try {
    if (prepared.language === "ts") {
      fitRequestTypes(bindings.calls, prepared.root, deps.contract);
      const { entry } = await prepareTs(prepared, deps);
      const adapter = join(work, "adapter.mjs");
      writeFileSync(adapter, tsAdapterSource(model.entry?.exportName, bindings.calls, constructorKeys(model.entry)));
      adapterRef = { id, target: "ts", root: prepared.root, entry, adapter, bindings: opBindings };
    } else {
      const { site, module, floor } = await preparePython(prepared, deps);
      const adapter = join(work, "lockstep_published_adapter.py");
      writeFileSync(adapter, pyAdapterSource(model.entry?.exportName, bindings.calls));
      adapterRef = { id, target: "python", root: prepared.root, entry: site, adapter, client: { module, ...(floor ? { options: { pythonFloor: floor } } : {}) }, bindings: opBindings };
    }
  } catch (error) {
    const reason = error instanceof PrepareError ? error.reason : "load-failed";
    return { ...failedSubject(id, deps, { reason, detail: words(error) }, prepared.version), model: summary, bindings };
  }
  const subject = await adapterSubject({ ...adapterRef, source: "published", findingSubject: `sdk:${id}`, ...(prepared.version ? { version: prepared.version } : {}), capabilities: CAPABILITIES }, deps);
  return {
    ...subject,
    spec: subject.spec,
    bound: () => subject.bound(),
    unbound() {
      const out = new Map(subject.unbound());
      for (const [key, detail] of bindings.unbound) if (out.has(key)) out.set(key, { reason: "no-binding", detail });
      return out;
    },
    loadFailure: () => subject.loadFailure(),
    invoke: (call) => subject.invoke(call),
    close: () => subject.close(),
    model: summary,
    bindings,
  };
}

/** `check --published`: the packages as the run's own subjects (CheckOptions.extra). Ids are unique: a second ref of one id gets "#2". */
export function publishedExtra(refs: readonly PublishedRef[]): ExtraSubjects & { refs: ReadonlyMap<SubjectId, PublishedRef> } {
  const byId = new Map<SubjectId, PublishedRef>();
  for (const ref of refs) {
    const base = publishedId(ref);
    let id = base;
    for (let n = 2; byId.has(id); n += 1) id = `${base}#${n}`;
    byId.set(id, ref);
  }
  return {
    ids: [...byId.keys()],
    refs: byId,
    start: (depsOf) => Promise.all([...byId].map(([id, ref]) => publishedSubject(ref, depsOf(id), id))),
  };
}
