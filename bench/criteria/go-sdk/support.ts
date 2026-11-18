// Helpers shared by the Go SDK criteria: where the subject's Go module is, the real Go toolchain run
// offline (GOPROXY=off, GOTOOLCHAIN=local), a cached source scanner over the package's exported API,
// and a cached consumer probe for what the wirekit Go host does not answer. Nothing here names an
// operation: callers pass manifest bindings and roles.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { templatePattern } from "../../../src/match/route.js";
import type { OpBinding, Respond, Step } from "../../../src/wirekit/index.js";
import type { RunContext } from "../../core/criterion.js";
import { runProcess, tail, type ProcResult } from "../../core/proc.js";
import { readIr, synth } from "../../core/roles.js";
import type { Subject } from "../../core/types.js";
import { goProbeSource, type GoProbeCall, type GoProbeResult, type GoProbeShape } from "./goprobe.js";
import { GO_SCAN_SOURCE } from "./goscan.js";

export type GoBinding = Extract<OpBinding, { kind: "go" }>;

/** The Go toolchain env every bench Go run uses: offline, the local toolchain, no workspace. */
export const GO_ENV: Record<string, string> = { GOTOOLCHAIN: "local", GOPROXY: "off", GOWORK: "off", GOSUMDB: "off", GOFLAGS: "-mod=mod", CGO_ENABLED: "0" };

let cachedVersion: string | null | undefined;
/** "go1.26.4", or undefined when there is no Go toolchain on PATH. */
export function goVersion(): string | undefined {
  if (cachedVersion !== undefined) return cachedVersion ?? undefined;
  const probe = spawnSync("go", ["version"], { env: { ...process.env, ...GO_ENV }, encoding: "utf8" });
  cachedVersion = probe.status === 0 ? (/go\d+(?:\.\d+)*/.exec(probe.stdout)?.[0] ?? probe.stdout.trim()) : null;
  return cachedVersion ?? undefined;
}

export interface GoModule {
  /** Absolute module dir (holds go.mod). */
  dir: string;
  /** Module path from go.mod, or undefined when there is no go.mod. */
  module?: string;
  /** The go directive. */
  goDirective?: string;
  constructorName: string;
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
  return { dir, ...(module ? { module } : {}), ...(goDirective ? { goDirective } : {}), constructorName: hint?.client?.export ?? pkg?.constructor ?? "NewClient" };
}

/** go <args> in cwd with the offline env, through bench's process runner. */
export function runGo(args: readonly string[], cwd: string, options: { timeoutMs?: number; env?: Record<string, string | undefined> } = {}): Promise<ProcResult> {
  return runProcess("go", args, { cwd, timeoutMs: options.timeoutMs ?? 240_000, env: { ...GO_ENV, ...(options.env ?? {}) } });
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
export async function buildGoProgram(cacheDir: string, name: string, files: Record<string, string>, moduleDir?: string, scratch?: string): Promise<{ binary?: string; error?: string }> {
  const version = goVersion();
  if (!version) return { error: "toolchain-missing: go" };
  const parts: Array<string | Buffer> = [version, name, ...Object.entries(files).flat()];
  if (moduleDir) for (const file of moduleFiles(moduleDir)) parts.push(file, readFileSync(file));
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
  const build = await runGo(["build", "-o", join(work, name), "."], work);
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
}
export interface GoScan {
  package: string;
  files: Array<{ name: string; package: string; generated: boolean; test: boolean; imports: string[]; pkgDoc: boolean }>;
  decls: ScanDecl[];
  errors: string[];
}

/** Scan the package in dir (its .go files, not subpackages). Test files too with tests: true. */
export async function goScan(cacheDir: string, dir: string, options: { tests?: boolean } = {}): Promise<{ scan?: GoScan; error?: string }> {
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

/** The shape the consumer probe needs, read from a scan. */
export function probeShape(scan: GoScan, module: string, constructorName: string): GoProbeShape {
  const funcs = scan.decls.filter((decl) => decl.kind === "func" && decl.exported);
  const options = funcs.filter((decl) => /^With[A-Z]/.test(decl.name)).map((decl) => decl.name);
  const predicates = funcs.filter((decl) => /^Is[A-Z]/.test(decl.name) && decl.params?.length === 1 && decl.params[0]!.type === "error" && decl.results?.length === 1 && decl.results[0] === "bool").map((decl) => decl.name);
  const errorTypes = scan.decls
    .filter((decl) => decl.kind === "type" && decl.exported && decl.typeKind === "struct" && decl.fields?.some((field) => field.name === "StatusCode"))
    .filter((decl) => scan.decls.some((method) => method.kind === "method" && method.recv === decl.name && method.name === "Error" && (method.results ?? []).join() === "string"))
    .map((decl) => decl.name);
  let keyFunc: GoProbeShape["keyFunc"];
  for (const decl of funcs) {
    if (!/^With[A-Z]/.test(decl.name) || decl.params?.length !== 1) continue;
    const type = decl.params[0]!.type.replace(/\s+/g, " ");
    if (/^func\((\w+ )?context\.Context\) \(string, error\)$/.test(type)) keyFunc = { name: decl.name, withContext: true };
    else if (!keyFunc && /^func\(\) \(string, error\)$/.test(type)) keyFunc = { name: decl.name, withContext: false };
  }
  const logger = funcs.find((decl) => /^With[A-Z]/.test(decl.name) && decl.params?.length === 1 && decl.params[0]!.type === "*slog.Logger")?.name;
  return { module, constructorName, options, predicates, errorTypes, ...(keyFunc ? { keyFunc } : {}), ...(logger ? { logger } : {}) };
}

/** Build (cached) and run the consumer probe on a module; one result per call, in order. */
export async function goProbe(ctx: RunContext, mod: GoModule, scan: GoScan, calls: GoProbeCall[]): Promise<{ results?: GoProbeResult[]; error?: string }> {
  if (!mod.module) return { error: "the Go SDK has no go.mod" };
  const shape = probeShape(scan, mod.module, mod.constructorName);
  const floor = mod.goDirective && /^1\.(\d+)/.test(mod.goDirective) && Number(/^1\.(\d+)/.exec(mod.goDirective)![1]) >= 22 ? mod.goDirective : "1.22";
  const built = await buildGoProgram(ctx.cacheDir, "goprobe", { "go.mod": consumerGoMod("benchgoprobe", mod.module, mod.dir, floor), "main.go": goProbeSource(shape) }, mod.dir, ctx.scratch);
  if (!built.binary) return { error: built.error ?? "the probe did not build" };
  const run = await runProcess(built.binary, [], { cwd: ctx.scratch, stdin: JSON.stringify({ probes: calls }), timeoutMs: 120_000 });
  if (run.exit !== 0 && !run.stdout.trim()) return { error: `the probe exited ${run.exit}: ${tail(run.stderr, 4)}` };
  const results = run.stdout
    .split("\n")
    .filter((line) => line.trim().startsWith("{"))
    .map((line) => JSON.parse(line) as GoProbeResult);
  return { results };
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
  const scanned = await goScan(ctx.cacheDir, mod.dir);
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
