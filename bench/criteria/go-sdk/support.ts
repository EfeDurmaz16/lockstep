// Helpers shared by the Go SDK criteria: where the subject's Go module and client package are, the real
// Go toolchain run offline (GOPROXY=off, GOTOOLCHAIN=local) against a bench-owned module cache that is
// filled once per module from its own go.sum, a cached source scanner over the package's exported API,
// and a cached consumer probe for what the wirekit Go host does not answer. Nothing here names an
// operation or a subject: callers pass manifest bindings and roles, and the client package is the one
// that declares the constructor, wherever the module keeps it.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { templatePattern } from "../../../src/match/route.js";
import type { OpBinding, Respond, Step } from "../../../src/wirekit/index.js";
import type { RunContext } from "../../core/criterion.js";
import { runProcess, tail, type ProcResult } from "../../core/proc.js";
import { readIr, synth } from "../../core/roles.js";
import type { Subject } from "../../core/types.js";
import { constructPlan } from "./construct.js";
import { goProbeSource, type GoProbeCall, type GoProbeResult, type GoProbeShape } from "./goprobe.js";
import { GO_SCAN_SOURCE } from "./goscan.js";

export type GoBinding = Extract<OpBinding, { kind: "go" }>;

/**
 * The Go toolchain env every bench Go run uses: offline, the local toolchain, no workspace. The module
 * cache is written read-write so a bench cache can be deleted with rm -rf.
 */
export const GO_ENV: Record<string, string> = { GOTOOLCHAIN: "local", GOPROXY: "off", GOWORK: "off", GOSUMDB: "off", GOFLAGS: "-mod=mod -modcacherw", CGO_ENABLED: "0" };

/** The bench-owned Go module cache under a bench cache dir. */
export function goModCache(cacheDir: string): string {
  return join(cacheDir, "go", "modcache");
}

/** GO_ENV with the bench-owned module cache of cacheDir (the user's own module cache is never read or written). */
export function goEnv(cacheDir?: string): Record<string, string> {
  return cacheDir ? { ...GO_ENV, GOMODCACHE: goModCache(cacheDir) } : { ...GO_ENV };
}

let cachedVersion: string | null | undefined;
/** "go1.26.4", or undefined when there is no Go toolchain on PATH. */
export function goVersion(): string | undefined {
  if (cachedVersion !== undefined) return cachedVersion ?? undefined;
  const probe = spawnSync("go", ["version"], { env: { ...process.env, ...GO_ENV }, encoding: "utf8" });
  cachedVersion = probe.status === 0 ? (/go\d+(?:\.\d+)*/.exec(probe.stdout)?.[0] ?? probe.stdout.trim()) : null;
  return cachedVersion ?? undefined;
}

export interface GoModule {
  /** Absolute module dir (holds go.mod). Module-wide commands (vet, list -m, tidy) run here. */
  dir: string;
  /** Module path from go.mod, or undefined when there is no go.mod. */
  module?: string;
  /** The go directive. */
  goDirective?: string;
  constructorName: string;
  /**
   * The dir of the package that declares the constructor: the module root, or the subdirectory the
   * module keeps its client package in (go-github keeps it in github/). Source rows read this package.
   */
  pkgDir: string;
  /** The import path of that package: the module path, plus the subdirectory when there is one. */
  importPath?: string;
}

/** Dirs that hold no client package (tests, tools, examples, internals, vendored code). */
const NOT_CLIENT_DIRS = new Set(["testdata", "internal", "vendor", "examples", "example", "cmd", "test", "tests", "script", "scripts", "tools", "node_modules"]);

function goFiles(dir: string): string[] {
  try {
    return readdirSync(dir).filter((name) => name.endsWith(".go") && !name.endsWith("_test.go"));
  } catch {
    return [];
  }
}

function declares(dir: string, constructorName: string): { found: boolean; pkg?: string } {
  const pattern = new RegExp(`^func ${constructorName.replace(/[^A-Za-z0-9_]/g, "")}\\(`, "m");
  for (const name of goFiles(dir)) {
    const text = readFileSync(join(dir, name), "utf8");
    if (pattern.test(text)) return { found: true, ...(/^package\s+(\w+)/m.exec(text)?.[1] ? { pkg: /^package\s+(\w+)/m.exec(text)![1]! } : {}) };
  }
  return { found: false };
}

const packageDirs = new Map<string, string>();

/**
 * The directory of the package that declares the constructor: the module root when it does, else the
 * shallowest subdirectory (inside this module, not a nested one) that does, preferring the package
 * named like the manifest's package. The module root when none does.
 */
export function clientPackageDir(moduleDir: string, constructorName: string, pkgHint?: string): string {
  const key = `${moduleDir}\0${constructorName}\0${pkgHint ?? ""}`;
  const hit = packageDirs.get(key);
  if (hit) return hit;
  let found = moduleDir;
  if (!declares(moduleDir, constructorName).found) {
    const candidates: Array<{ dir: string; depth: number; named: boolean }> = [];
    const walk = (dir: string, depth: number): void => {
      if (depth > 3) return;
      let names: string[];
      try {
        names = readdirSync(dir).sort();
      } catch {
        return;
      }
      for (const name of names) {
        if (name.startsWith(".") || name.startsWith("_") || NOT_CLIENT_DIRS.has(name)) continue;
        const path = join(dir, name);
        if (!statSync(path).isDirectory() || existsSync(join(path, "go.mod"))) continue;
        const declared = declares(path, constructorName);
        if (declared.found) candidates.push({ dir: path, depth, named: Boolean(pkgHint && declared.pkg === pkgHint) });
        walk(path, depth + 1);
      }
    };
    walk(moduleDir, 1);
    candidates.sort((a, b) => Number(b.named) - Number(a.named) || a.depth - b.depth || a.dir.localeCompare(b.dir));
    if (candidates[0]) found = candidates[0].dir;
  }
  packageDirs.set(key, found);
  return found;
}

/** The subject's Go module, from its host hints or the manifest; undefined when it has no Go SDK. */
export function goModule(subject: Subject): GoModule | undefined {
  const hint = subject.hosts?.go;
  const pkg = subject.manifest?.packages.go;
  const dir = hint?.entry ? resolve(hint.entry) : pkg ? join(subject.root, pkg.dir) : undefined;
  if (!dir || !existsSync(dir)) return undefined;
  const goMod = join(dir, "go.mod");
  const text = existsSync(goMod) ? readFileSync(goMod, "utf8") : "";
  const module = /^module\s+(\S+)/m.exec(text)?.[1];
  const goDirective = /^go\s+(\S+)/m.exec(text)?.[1];
  const constructorName = hint?.client?.export ?? pkg?.constructor ?? "NewClient";
  const pkgDir = clientPackageDir(dir, constructorName, pkg?.pkg);
  const sub = relative(dir, pkgDir).split(sep).join("/");
  const importPath = module ? (sub ? `${module}/${sub}` : module) : undefined;
  return { dir, ...(module ? { module } : {}), ...(goDirective ? { goDirective } : {}), constructorName, pkgDir, ...(importPath ? { importPath } : {}) };
}

/** go <args> in cwd with the offline env, through bench's process runner; cacheDir picks the bench module cache. */
export function runGo(args: readonly string[], cwd: string, options: { timeoutMs?: number; env?: Record<string, string | undefined>; cacheDir?: string } = {}): Promise<ProcResult> {
  return runProcess("go", args, { cwd, timeoutMs: options.timeoutMs ?? 240_000, env: { ...goEnv(options.cacheDir), ...(options.env ?? {}) } });
}

const provisioned = new Map<string, Promise<{ error?: string }>>();

/**
 * Fill the bench module cache with the modules a Go module requires, once per go.mod and go.sum: `go mod
 * download all` from the public module proxy, run on a scratch copy of the two files (the subject is
 * never written), with every download checked against the module's own go.sum and the public checksum
 * database. Every other bench Go run stays offline (GOPROXY=off) against that cache. A module with no
 * requirements needs nothing. The result says why when the fetch fails; callers return unknown.
 */
export function provisionGoDeps(cacheDir: string, moduleDir: string): Promise<{ error?: string }> {
  const goMod = join(moduleDir, "go.mod");
  if (!existsSync(goMod)) return Promise.resolve({});
  const modText = readFileSync(goMod, "utf8");
  if (!/^require\b/m.test(modText)) return Promise.resolve({});
  const sumPath = join(moduleDir, "go.sum");
  const sumText = existsSync(sumPath) ? readFileSync(sumPath, "utf8") : "";
  const key = hashOf(goVersion() ?? "", modText, sumText);
  const marker = join(goModCache(cacheDir), ".bench-provisioned", key);
  if (existsSync(marker)) return Promise.resolve({});
  const running = provisioned.get(`${cacheDir}\0${key}`);
  if (running) return running;
  const work = async (): Promise<{ error?: string }> => {
    if (!sumText) return { error: "go.mod requires other modules but the module ships no go.sum, so bench cannot fetch them verified" };
    const dir = join(cacheDir, "go", "provision", `${key}-${process.pid}-${Math.random().toString(16).slice(2, 8)}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "go.mod"), modText);
    writeFileSync(join(dir, "go.sum"), sumText);
    const env = { ...goEnv(cacheDir), GOPROXY: "https://proxy.golang.org", GOSUMDB: "sum.golang.org", GOFLAGS: "-mod=mod -modcacherw" };
    const run = await runProcess("go", ["mod", "download", "all"], { cwd: dir, env, timeoutMs: 300_000 });
    rmSync(dir, { recursive: true, force: true });
    if (run.exit !== 0) return { error: `fetching the module's pinned dependencies failed: ${tail(run.stderr, 3).replace(/\n/g, "; ")}` };
    mkdirSync(join(marker, ".."), { recursive: true });
    writeFileSync(marker, `${modText.split("\n")[0]}\n`);
    return {};
  };
  const promise = work();
  provisioned.set(`${cacheDir}\0${key}`, promise);
  return promise;
}

/**
 * When Go output says a build needed a module the offline cache does not hold (a dependency outside the
 * module's go.sum, such as a package a README example imports), the reason as one line; else undefined.
 * Such a build cannot be judged offline, so callers return unknown, never fail.
 */
export function offlineGap(output: string): string | undefined {
  const pkg = /no required module provides package ([^\s;:]+)|cannot find module providing package ([^\s;:]+)|missing go\.sum entry for module providing package ([^\s;:(]+)/.exec(output);
  if (pkg) return `the build needs ${pkg[1] ?? pkg[2] ?? pkg[3]}, which is outside the module's pinned dependencies, and bench builds offline`;
  if (/module lookup disabled by GOPROXY=off|missing go\.sum entry/.test(output)) return "the build needs a module outside the module's pinned dependencies, and bench builds offline";
  return undefined;
}

function hashOf(...parts: Array<string | Buffer>): string {
  const hash = createHash("sha256");
  for (const part of parts) hash.update(part).update("\0");
  return hash.digest("hex").slice(0, 16);
}

function moduleFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (name !== "testdata" && !name.startsWith(".") && name !== "node_modules") moduleFiles(path, out);
    } else if (name.endsWith(".go") || name === "go.mod" || name === "go.sum") out.push(path);
  }
  return out;
}

const moduleHashes = new Map<string, Promise<string>>();

/**
 * The content hash of a module's Go files, read asynchronously and once per process for a dir whose
 * files have not changed (by size and mtime). Reading a large module (stripe-go is 1800 files) with
 * readFileSync on every probe call blocked the event loop the recording servers of parallel criteria
 * share, so requests were stamped seconds late and retry gaps looked seconds long.
 */
function moduleHash(dir: string): Promise<string> {
  const files = moduleFiles(dir);
  const signature = files.map((file) => {
    const stat = statSync(file);
    return `${file}:${stat.size}:${stat.mtimeMs}`;
  });
  const key = `${dir}\0${hashOf(signature.join("\n"))}`;
  let hit = moduleHashes.get(key);
  if (!hit) {
    hit = (async () => {
      const hash = createHash("sha256");
      for (const file of files) hash.update(file).update("\0").update(await readFile(file)).update("\0");
      return hash.digest("hex");
    })();
    moduleHashes.set(key, hit);
  }
  return hit;
}

/** The require version a consumer go.mod needs for a module replaced by a directory (a /vN path needs vN). */
export function requireVersion(module: string): string {
  const major = /\/v(\d+)$/.exec(module)?.[1];
  return major && Number(major) >= 2 ? `v${major}.0.0` : "v0.0.0";
}

/** A consumer go.mod that requires `module` from `dir`. */
export function consumerGoMod(name: string, module: string, dir: string, floor = "1.23"): string {
  return `module ${name}\n\ngo ${floor}\n\nrequire ${module} ${requireVersion(module)}\n\nreplace ${module} => ${dir}\n`;
}

/**
 * Build a Go program once into the bench cache, keyed by its files, the toolchain and (for consumer
 * programs) the module it imports. A consumer of a module that is not a stable cache entry (a red-fixture
 * copy) is built into `scratch` instead, so throwaway copies never grow the cache. Returns the binary
 * path, or an error line.
 */
export async function buildGoProgram(cacheDir: string, name: string, files: Record<string, string>, moduleDir?: string, scratch?: string, options: { race?: boolean } = {}): Promise<{ binary?: string; error?: string }> {
  const version = goVersion();
  if (!version) return { error: "toolchain-missing: go" };
  const parts: Array<string | Buffer> = [version, name, options.race ? "race" : "", ...Object.entries(files).flat()];
  if (moduleDir) parts.push(await moduleHash(moduleDir));
  const key = hashOf(...parts);
  const under = (dir: string) => resolve(moduleDir ?? "").startsWith(resolve(dir));
  // Kits and exemplars in the cache are stable; selftest and run copies are not.
  const throwaway = Boolean(moduleDir && scratch && (!under(cacheDir) || under(join(cacheDir, "selftest")) || under(join(cacheDir, "runs"))));
  const dir = throwaway ? join(scratch!, "go-programs", `${name}-${key}`) : join(cacheDir, "go-programs", `${name}-${key}`);
  const binary = join(dir, name);
  if (existsSync(binary)) return { binary };
  const work = `${dir}.tmp-${process.pid}-${Math.random().toString(16).slice(2, 8)}`;
  mkdirSync(work, { recursive: true });
  for (const [file, content] of Object.entries(files)) writeFileSync(join(work, file), content);
  const build = await runGo(["build", ...(options.race ? ["-race"] : []), "-o", join(work, name), "."], work, { cacheDir });
  if (build.exit !== 0) {
    rmSync(work, { recursive: true, force: true });
    return { error: `go build ${name} failed: ${tail(`${build.stdout}\n${build.stderr}`, 6).replace(/\n/g, "; ")}` };
  }
  mkdirSync(join(dir, ".."), { recursive: true });
  try {
    renameSync(work, dir);
  } catch {
    rmSync(work, { recursive: true, force: true });
  }
  return existsSync(binary) ? { binary } : { error: `go build ${name}: no binary` };
}

export interface ScanParam {
  name: string;
  type: string;
}
export interface ScanField {
  name: string;
  type: string;
  tag?: string;
  doc?: string;
  exported: boolean;
  embedded?: boolean;
}
export interface ScanDecl {
  kind: "func" | "method" | "type" | "const" | "var";
  name: string;
  recv?: string;
  exported: boolean;
  doc: string;
  file: string;
  line: number;
  params?: ScanParam[];
  results?: string[];
  variadic?: boolean;
  typeKind?: "struct" | "interface" | "func" | "alias" | "other";
  typeExpr?: string;
  fields?: ScanField[];
  value?: string;
  /** Func and method bodies: go statements, make(chan ...) calls, and the names they call. */
  goStmts?: number;
  chans?: number;
  calls?: string[];
  /** Directive comments above a func ("meta:operation GET /repos/{owner}/{repo}"); doc drops them. */
  directives?: string[];
}
export interface GoScan {
  package: string;
  files: Array<{ name: string; package: string; generated: boolean; test: boolean; imports: string[]; pkgDoc: boolean }>;
  decls: ScanDecl[];
  errors: string[];
}

const scans = new Map<string, Promise<{ scan?: GoScan; error?: string }>>();

/**
 * Scan the package in dir (its .go files, not subpackages). Test files too with tests: true. One scan
 * per dir and file state in this process: a large exemplar package is read once, not once per row.
 */
export function goScan(cacheDir: string, dir: string, options: { tests?: boolean } = {}): Promise<{ scan?: GoScan; error?: string }> {
  let state = "";
  try {
    for (const name of readdirSync(dir).sort()) if (name.endsWith(".go")) state += `${name}:${statSync(join(dir, name)).mtimeMs};`;
  } catch {
    state = "unreadable";
  }
  const key = `${cacheDir}\0${dir}\0${options.tests ? "tests" : ""}\0${hashOf(state)}`;
  const hit = scans.get(key);
  if (hit) return hit;
  const promise = scanOnce(cacheDir, dir, options);
  scans.set(key, promise);
  return promise;
}

async function scanOnce(cacheDir: string, dir: string, options: { tests?: boolean }): Promise<{ scan?: GoScan; error?: string }> {
  const built = await buildGoProgram(cacheDir, "goscan", { "go.mod": "module benchgoscan\n\ngo 1.22\n", "main.go": GO_SCAN_SOURCE });
  if (!built.binary) return { error: built.error ?? "goscan did not build" };
  const run = await runProcess(built.binary, [dir, ...(options.tests ? ["--tests"] : [])], { timeoutMs: 120_000 });
  if (run.exit !== 0) return { error: `goscan failed: ${tail(run.stderr, 4)}` };
  try {
    return { scan: JSON.parse(run.stdout) as GoScan };
  } catch {
    return { error: "goscan printed no JSON" };
  }
}

/** Exported methods by receiver type name. */
export function methodsOf(scan: GoScan, recv: string): ScanDecl[] {
  return scan.decls.filter((decl) => decl.kind === "method" && decl.recv === recv && decl.exported);
}

export function typeDecl(scan: GoScan, name: string): ScanDecl | undefined {
  return scan.decls.find((decl) => decl.kind === "type" && decl.name === name);
}

/** The bare type name of a Go type expression: "*OrderService" gives OrderService, "[]Order" gives Order. */
export function bareType(expr: string): string {
  return expr.replace(/^[*[\]]+/, "").replace(/^\.\.\./, "").replace(/\[.*$/, "");
}

/** The client struct's exported fields whose type is a service type (pointer to a struct with exported methods). */
export function serviceFields(scan: GoScan, clientType = "Client"): Array<{ field: string; type: string }> {
  const client = typeDecl(scan, clientType);
  const out: Array<{ field: string; type: string }> = [];
  for (const field of client?.fields ?? []) {
    if (!field.exported) continue;
    const type = bareType(field.type);
    if (methodsOf(scan, type).length > 0) out.push({ field: field.name, type });
  }
  return out;
}

/** The client type a constructor returns: "func NewClient(...) *Client" gives Client. */
export function clientTypeOf(scan: GoScan, constructorName: string): string | undefined {
  const ctor = scan.decls.find((decl) => decl.kind === "func" && decl.name === constructorName);
  const result = ctor?.results?.[0];
  return result ? bareType(result) : undefined;
}

/** Go bindings from the manifest, keyed by operation key. */
export function goBindings(subject: Subject): Array<{ key: string; binding: GoBinding }> {
  const out: Array<{ key: string; binding: GoBinding }> = [];
  for (const row of subject.manifest?.operations ?? []) if (row.go) out.push({ key: row.key, binding: row.go });
  return out;
}

export function goBindingFor(subject: Subject, opKey: string): GoBinding | undefined {
  return subject.manifest?.operations.find((row) => row.key === opKey)?.go;
}

/** The method decl a binding names, by the client field's type. */
export function bindingMethod(scan: GoScan, clientType: string, binding: GoBinding): ScanDecl | undefined {
  const client = typeDecl(scan, clientType);
  const field = client?.fields?.find((candidate) => candidate.name === binding.service);
  if (!field) return undefined;
  return methodsOf(scan, bareType(field.type)).find((decl) => decl.name === binding.method);
}

/** Exported struct types with an Error() string method, pointer or value receiver: what errors.As can find. */
export function errorTypesOf(scan: GoScan): string[] {
  const withError = new Set(scan.decls.filter((method) => method.kind === "method" && method.name === "Error" && (method.params ?? []).length === 0 && (method.results ?? []).join() === "string").map((method) => method.recv));
  return scan.decls.filter((decl) => decl.kind === "type" && decl.exported && decl.typeKind === "struct" && withError.has(decl.name)).map((decl) => decl.name);
}

const shapes = new WeakMap<GoScan, Map<string, GoProbeShape>>();

/**
 * The shape the consumer probe needs, read from a scan, once per scan: reading it walks every declaration
 * of the package (26000 in stripe-go), synchronous work that must not repeat on every probe call while
 * other criteria's recording servers wait on the same event loop.
 */
export function probeShape(scan: GoScan, importPath: string, constructorName: string): GoProbeShape {
  let byKey = shapes.get(scan);
  if (!byKey) {
    byKey = new Map();
    shapes.set(scan, byKey);
  }
  const key = `${importPath}\0${constructorName}`;
  const hit = byKey.get(key);
  if (hit) return hit;
  const shape = readShape(scan, importPath, constructorName);
  byKey.set(key, shape);
  return shape;
}

function readShape(scan: GoScan, importPath: string, constructorName: string): GoProbeShape {
  const funcs = scan.decls.filter((decl) => decl.kind === "func" && decl.exported);
  const predicates = funcs.filter((decl) => /^Is[A-Z]/.test(decl.name) && decl.params?.length === 1 && decl.params[0]!.type === "error" && decl.results?.length === 1 && decl.results[0] === "bool").map((decl) => decl.name);
  return { module: importPath, constructorName, construct: constructPlan(scan, constructorName), predicates, errorTypes: errorTypesOf(scan), perCall: perCallSource(scan) };
}

const INT_TYPES = new Set(["int", "int64", "int32", "uint", "uint64", "uint32"]);

/** Per-call option funcs by what they carry, for one variadic option type of the package's methods. */
export function perCallOptions(scan: GoScan, optType: string): { retries?: ScanDecl; header?: ScanDecl; idempotencyKey?: ScanDecl; response?: ScanDecl } {
  const options = scan.decls.filter((decl) => decl.kind === "func" && decl.exported && (decl.results ?? []).length === 1 && decl.results![0] === optType);
  const one = (decl: ScanDecl) => (decl.params?.length === 1 ? decl.params[0]!.type.replace(/\s+/g, "") : undefined);
  const pick = (test: (decl: ScanDecl) => boolean, preferred: string) => options.find((decl) => decl.name === preferred && test(decl)) ?? options.find(test);
  const retries = pick((decl) => INT_TYPES.has(one(decl) ?? "") && /Retr/i.test(decl.name), "WithMaxRetries");
  const header = pick((decl) => decl.params?.length === 2 && decl.params.every((param) => param.type === "string") && /Header/.test(decl.name), "WithHeader");
  const idempotencyKey = pick((decl) => one(decl) === "string" && /Idempot/i.test(decl.name), "WithIdempotencyKey");
  const response = pick((decl) => one(decl) === "**http.Response", "WithResponseInto");
  return { ...(retries ? { retries } : {}), ...(header ? { header } : {}), ...(idempotencyKey ? { idempotencyKey } : {}), ...(response ? { response } : {}) };
}

/**
 * The probe's perCallOpts: for each variadic option type the package's methods take (a local named
 * type), the option funcs that set max retries, a header, an idempotency key and a raw-response
 * destination. A setting with no func is left to the params-struct fields (applyPerCallFields).
 */
export function perCallSource(scan: GoScan): string {
  const types = new Set<string>();
  for (const decl of scan.decls) {
    if (decl.kind !== "method" || !decl.exported || !decl.variadic || !decl.params?.length) continue;
    const last = decl.params[decl.params.length - 1]!.type.replace(/^\.\.\./, "");
    if (/^\*?[A-Z]\w*$/.test(last)) types.add(last);
  }
  const cases: string[] = [];
  for (const type of [...types].sort()) {
    const found = perCallOptions(scan, type);
    if (Object.keys(found).length === 0) continue;
    const lines: string[] = [];
    if (found.retries) lines.push(`\t\tif p != nil && p.MaxRetries != nil {\n\t\t\tout = append(out, reflect.ValueOf(sdk.${found.retries.name}(${found.retries.params![0]!.type}(*p.MaxRetries))))\n\t\t\tvia["maxRetries"] = "option ${found.retries.name}"\n\t\t}`);
    if (found.header) lines.push(`\t\tif p != nil && len(p.Headers) > 0 {\n\t\t\tfor _, key := range sortedKeys(p.Headers) {\n\t\t\t\tout = append(out, reflect.ValueOf(sdk.${found.header.name}(key, p.Headers[key])))\n\t\t\t}\n\t\t\tvia["headers"] = "option ${found.header.name}"\n\t\t}`);
    if (found.idempotencyKey) lines.push(`\t\tif p != nil && p.IdempotencyKey != nil {\n\t\t\tout = append(out, reflect.ValueOf(sdk.${found.idempotencyKey.name}(*p.IdempotencyKey)))\n\t\t\tvia["idempotencyKey"] = "option ${found.idempotencyKey.name}"\n\t\t}`);
    if (found.response) lines.push(`\t\tif resp != nil {\n\t\t\tout = append(out, reflect.ValueOf(sdk.${found.response.name}(resp)))\n\t\t\tvia["response"] = "option ${found.response.name}"\n\t\t}`);
    const elem = type.startsWith("*") ? `*${scan.package}.${type.slice(1)}` : `${scan.package}.${type}`;
    cases.push(`\tcase ${JSON.stringify(elem)}:\n${lines.join("\n")}`);
  }
  const body = cases.length ? `\tswitch elem {\n${cases.join("\n")}\n\t}\n` : "\t_, _, _ = elem, p, resp\n";
  return `func perCallOpts(elem string, p *perCallSpec, resp **http.Response) (out []reflect.Value, via map[string]string) {\n\tvia = map[string]string{}\n${body}\treturn out, via\n}\n`;
}

/**
 * Build (cached) and run the consumer probe on a module; one result per call, in order. race builds it
 * with the race detector; stderr then carries any DATA RACE report and exit is 66.
 */
export async function goProbe(ctx: RunContext, mod: GoModule, scan: GoScan, calls: GoProbeCall[], options: { race?: boolean } = {}): Promise<{ results?: GoProbeResult[]; error?: string; unknown?: boolean; stderr?: string; exit?: number | null }> {
  if (!mod.module || !mod.importPath) return { error: "the Go SDK has no go.mod" };
  const deps = await provisionGoDeps(ctx.cacheDir, mod.dir);
  if (deps.error) return { error: deps.error, unknown: true };
  const shape = probeShape(scan, mod.importPath, mod.constructorName);
  const floor = mod.goDirective && /^1\.(\d+)/.test(mod.goDirective) && Number(/^1\.(\d+)/.exec(mod.goDirective)![1]) >= 22 ? mod.goDirective : "1.22";
  const built = await buildGoProgram(ctx.cacheDir, options.race ? "goprobe-race" : "goprobe", { "go.mod": consumerGoMod("benchgoprobe", mod.module, mod.dir, floor), "main.go": goProbeSource(shape) }, mod.dir, ctx.scratch, options);
  if (!built.binary) return { error: built.error ?? "the probe did not build", ...(offlineGap(built.error ?? "") ? { unknown: true } : {}) };
  const run = await runProcess(built.binary, [], { cwd: ctx.scratch, stdin: JSON.stringify({ probes: calls }), timeoutMs: 120_000 });
  if (run.exit !== 0 && !run.stdout.trim()) return { error: `the probe exited ${run.exit}: ${tail(run.stderr, 4)}`, stderr: run.stderr, exit: run.exit };
  const results = run.stdout
    .split("\n")
    .filter((line) => line.trim().startsWith("{"))
    .map((line) => JSON.parse(line) as GoProbeResult);
  return { results, stderr: run.stderr, exit: run.exit };
}

/** Arguments for the probe: the binding's path args in order, taken from role args. */
export function probeArgs(binding: GoBinding, path: Record<string, unknown>): Array<string | number> {
  return binding.pathArgs.map((arg) => {
    const value = path[arg.wire];
    return typeof value === "number" ? value : String(value ?? "id_1");
  });
}

/** Unknown verdict text when the Go toolchain is missing, else undefined. */
export function goMissing(): string | undefined {
  return goVersion() ? undefined : "toolchain-missing: go (no go toolchain on PATH)";
}

/** The product word an SDK should be named after: the API name's first word, lower case. */
export function productWord(subject: Subject): string | undefined {
  const name = subject.manifest?.api.name ?? subject.manifest?.packages.ts?.name ?? subject.manifest?.packages.go?.pkg;
  return name?.replace(/^@[^/]+\//, "").split(/[^A-Za-z0-9]+/).find(Boolean)?.toLowerCase();
}

/** A User-Agent without the Go runtime token ("go1.26.4") and the platform it names, so a version in it is the SDK's. */
export function withoutRuntime(ua: string): string {
  return ua.replace(/\bgo\d+\.\d+(\.\d+)?\b/gi, "").replace(/\b(darwin|linux|windows|freebsd)\/(amd64|arm64|386|arm)\b/gi, "");
}

/** Generator names a shipped SDK must not carry as its own identity. */
export const GENERATOR_NAMES = ["lockstep", "stainless", "speakeasy", "fern", "openapi-generator", "openapigenerator", "swagger", "autorest", "kiota", "oapi-codegen", "oapicodegen", "ogen"];

export interface GoReady {
  mod: GoModule & { module: string };
  scan: GoScan;
  /** The type the constructor returns ("Client"). */
  clientType: string;
}

/** The module, its scan and the client type, or the reason a criterion cannot run (unknown). */
export async function goReady(ctx: RunContext): Promise<GoReady | { unknown: string }> {
  const missing = goMissing();
  if (missing) return { unknown: missing };
  const mod = goModule(ctx.subject);
  if (!mod) return { unknown: "the subject's Go module directory is not on disk" };
  if (!mod.module) return { unknown: "the Go SDK has no go.mod naming a module" };
  const deps = await provisionGoDeps(ctx.cacheDir, mod.dir);
  if (deps.error) return { unknown: deps.error };
  const scanned = await goScan(ctx.cacheDir, mod.pkgDir);
  if (!scanned.scan) return { unknown: scanned.error ?? "the Go source did not scan" };
  const clientType = clientTypeOf(scanned.scan, mod.constructorName) ?? "Client";
  return { mod: mod as GoModule & { module: string }, scan: scanned.scan, clientType };
}

/** Steps that answer every operation of the kit's model with a synthesized success body. */
export function opsScript(subject: Subject): Step[] {
  const ir = readIr(subject.root);
  if (!ir) return [];
  const steps: Step[] = [];
  for (const op of ir.resources.flatMap((resource) => resource.operations)) {
    const pattern = templatePattern(op.path).source.replace(/^\^/, "^(?:/[^?]*?)?");
    const status = op.successStatus ?? 200;
    const body = op.success ? synth(op.success, ir.schemas) : undefined;
    const respond: Respond = body === undefined || status === 204 ? { status } : { status, headers: { "content-type": "application/json", "x-request-id": "req_ops" }, body: { json: body } };
    steps.push({ id: `op-${op.id}`, match: { method: op.method.toUpperCase(), pathPattern: pattern }, respond: [respond] });
  }
  // Longer literal templates first, so /v1/orders/{id}/items wins over /v1/orders/{id}.
  return steps.sort((a, b) => (b.match.pathPattern?.length ?? 0) - (a.match.pathPattern?.length ?? 0));
}

/** A func's doc comment plus its directive comments: where an SDK names an operation's route in code. */
export function docWithDirectives(decl: ScanDecl): string {
  return [decl.doc, ...(decl.directives ?? [])].join("\n");
}

/** True when an index text maps the binding's Go symbol: Service.Method, or a JSON {service, method} pair. */
export function indexesSymbol(text: string, binding: GoBinding): boolean {
  if (text.includes(`${binding.service}.${binding.method}`)) return true;
  const quote = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`"service"\\s*:\\s*"${quote(binding.service)}"[^{}]*"method"\\s*:\\s*"${quote(binding.method)}"`).test(text);
}

/** True when text names the route: the HTTP method and the path template together on one line. */
export function namesRoute(text: string, method: string, path: string): boolean {
  return text.split("\n").some((line) => line.includes(path) && new RegExp(`\\b${method}\\b`, "i").test(line));
}

/**
 * The machine-readable index files an SDK ships beside its code (a surface manifest, an operations
 * list, an api.md), from the module root and the subject root, read as text.
 */
export function shippedIndexes(subject: Subject, mod: GoModule): Array<{ path: string; text: string }> {
  const out: Array<{ path: string; text: string }> = [];
  for (const dir of [...new Set([mod.dir, subject.root])]) {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of names.sort()) {
      if (!/\.(json|ya?ml)$|^api\.md$/i.test(name) || /^(go\.sum|package(-lock)?\.json|tsconfig.*|\.?golangci.*|lockstep\.ya?ml|openapi\.(json|ya?ml)|artifact-manifest\.json|release-manifest\.json|surface-manifest\.v2\.json|ir\.json|\.bench-.*)$/i.test(name)) continue;
      const path = join(dir, name);
      try {
        if (statSync(path).isFile() && statSync(path).size < 20_000_000) out.push({ path, text: readFileSync(path, "utf8") });
      } catch {
        // unreadable: skip
      }
    }
  }
  return out;
}

/**
 * The SDK's own version constant: Version, PackageVersion, SDKVersion or ClientVersion, with its value
 * followed through a constant it names (ClientVersion = clientversion), accepting a leading v.
 */
export function sdkVersionConst(scan: GoScan): { name: string; value: string } | undefined {
  const consts = scan.decls.filter((decl) => decl.kind === "const");
  const literal = (value: string | undefined, depth = 0): string | undefined => {
    if (!value || depth > 3) return undefined;
    if (/^"/.test(value)) return value;
    return literal(consts.find((decl) => decl.name === value.trim())?.value, depth + 1);
  };
  for (const decl of consts) {
    if (!/^(Version|PackageVersion|SDKVersion|ClientVersion)$/.test(decl.name)) continue;
    const value = literal(decl.value);
    if (value && /^"v?\d+\.\d+\.\d+/.test(value)) return { name: decl.name, value };
  }
  return undefined;
}
