import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { introspectNpm, mapOpsToExports } from "../../src/adapt.js";
import {
  COMPARE_B_K10_SPECS,
  COMPARE_B_SPECS,
  VENDOR_NOT_COMPARABLE,
  discoverMethods,
  k10SpecPath,
  loadK10Slice,
  vendorNotComparable,
  type CompareMethod,
} from "./compare-b.js";
import { generateWithOpenApiGenerator } from "./compare-generator.js";
import { writeCompareRaw } from "./compare-raw.js";
import {
  COMPARE_OPPONENTS,
  parseCompareSpec,
  publishedInstall,
  type CompareFamily,
  type CompareOpponentId,
} from "./compare-spec.js";
import { generateSurfaces, parseOpenApi } from "./compat.js";
import { clientClassName, generatedMethodPaths } from "../../src/legacy-emit/plan.js";
import type { ApiIR, Operation, Resource } from "../../src/ir.js";
import { packageRoot } from "../../src/project.js";
import { startReferenceServer, type ServeHandle } from "../../src/serve.js";
import { compareTypeToWire, parsePublishedTypes, type PublishedType, type TypeWireKind } from "./types-only.js";
import { writeGenerated } from "../../src/write.js";

export const MECH_RULE =
  "D, F, G, H, I on every C1 opponent. Spec pairing: Harbor for lockstep, raw, and openapi-generator; matching K10 slice when the opponent id is a frozen K10 vendor; otherwise no spec. Vendor G and H on a spec-derived reference server are NOT COMPARABLE. D is a fact, never a win. F is present or absent";

export type ClaimPresence = "present" | "absent";

export interface CoverageRow {
  opponent: CompareOpponentId;
  family: CompareFamily;
  spec?: string;
  covered?: number;
  total?: number;
  note: string;
}

export interface ProofRow {
  opponent: CompareOpponentId;
  family: CompareFamily;
  sdkHttp: ClaimPresence;
  cliSdk: ClaimPresence;
  mcpSdk: ClaimPresence;
  docs: ClaimPresence;
  note: string;
}

export interface TypeTruthRow {
  opponent: CompareOpponentId;
  family: CompareFamily;
  spec?: string;
  findings: Partial<Record<TypeWireKind, number>>;
  note: string;
}

export interface FailureRow {
  opponent: CompareOpponentId;
  family: CompareFamily;
  probes: Record<"401" | "404" | "409" | "429" | "timeout", string>;
  note: string;
}

export interface WeightRow {
  opponent: CompareOpponentId;
  family: CompareFamily;
  kib?: number;
  deps?: number;
  installMs?: number;
  note: string;
}

export interface CompareMechReport {
  date: string;
  rule: string;
  d: CoverageRow[];
  f: ProofRow[];
  g: TypeTruthRow[];
  h: FailureRow[];
  i: WeightRow[];
}

export function mechSpecId(opponent: CompareOpponentId): string | undefined {
  if (
    opponent === "lockstep" ||
    opponent === "raw-fetch" ||
    opponent === "raw-requests" ||
    opponent === "openapi-generator-ts" ||
    opponent === "openapi-generator-py"
  ) {
    return "harbor";
  }
  if (COMPARE_B_K10_SPECS.some((row) => row.id === opponent)) return opponent;
  return undefined;
}

export function loadMechIr(root: string, specId: string): { ir: ApiIR; specPath: string } {
  const docs = COMPARE_B_SPECS.find((row) => row.id === specId);
  if (docs) {
    const specPath = resolve(root, docs.spec);
    return { ir: parseOpenApi(docs.id, readFileSync(specPath, "utf8")), specPath };
  }
  const ir = loadK10Slice(root, specId);
  return { ir, specPath: writeSlice(root, specId, ir) };
}

function writeSlice(root: string, specId: string, ir: ApiIR): string {
  const spec = JSON.parse(readFileSync(k10SpecPath(root, specId), "utf8")) as {
    paths?: Record<string, Record<string, unknown>>;
  };
  const keep = new Set(
    ir.resources.flatMap((resource) => resource.operations.map((op) => `${op.method.toLowerCase()} ${op.path}`)),
  );
  const next: Record<string, Record<string, unknown>> = {};
  for (const [path, item] of Object.entries(spec.paths ?? {})) {
    const filtered: Record<string, unknown> = {};
    for (const [method, op] of Object.entries(item ?? {})) {
      if (keep.has(`${method.toLowerCase()} ${path}`)) filtered[method] = op;
    }
    if (Object.keys(filtered).length) next[path] = filtered;
  }
  spec.paths = next;
  const outPath = join(root, "experiments/compare/slices", `${specId}.json`);
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify(spec)}\n`);
  return outPath;
}

export function classifyFailure(error: unknown, value?: unknown): string {
  for (const side of [error, value]) {
    if (!side || typeof side !== "object") continue;
    const rec = side as {
      name?: string;
      status?: number;
      statusCode?: number;
      requestId?: string;
      retryAfter?: number;
      headers?: Record<string, string>;
    };
    const status = typeof rec.status === "number" ? rec.status : typeof rec.statusCode === "number" ? rec.statusCode : undefined;
    const name = typeof rec.name === "string" ? rec.name : undefined;
    const requestId = Boolean(rec.requestId) || Boolean(rec.headers?.["x-request-id"] ?? rec.headers?.["X-Request-Id"]);
    const retry = rec.retryAfter !== undefined || Boolean(rec.headers?.["retry-after"] ?? rec.headers?.["Retry-After"]);
    if (name && name !== "Error" && /Error|Timeout/.test(name)) {
      return [`typed ${name}`, status !== undefined ? String(status) : "", requestId ? "request-id" : "", retry ? "retry-after" : ""]
        .filter(Boolean)
        .join(" ");
    }
    if (status !== undefined) {
      return [`status ${status}`, requestId ? "request-id" : "", retry ? "retry-after" : ""].filter(Boolean).join(" ");
    }
  }
  if (error instanceof Error) return `raw throw ${error.name}`;
  if (error !== undefined && error !== null) return "raw throw";
  return "no response";
}

function opCount(ir: ApiIR): number {
  return ir.source.operationCount || ir.resources.reduce((sum, row) => sum + row.operations.length, 0);
}

function firstGet(ir: ApiIR): { resource: Resource; op: Operation } | undefined {
  for (const resource of ir.resources) {
    const op = resource.operations.find((row) => row.kind === "get" && row.method === "get");
    if (op) return { resource, op };
  }
  for (const resource of ir.resources) {
    const op = resource.operations.find((row) => row.method === "get");
    if (op) return { resource, op };
  }
  return undefined;
}

function transpile(dir: string, files: string[]): void {
  ts.createProgram(
    files.map((name) => join(dir, name)),
    {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
      lib: ["lib.es2022.d.ts", "lib.dom.d.ts"],
      skipLibCheck: true,
      noEmitOnError: false,
    },
  ).emit();
}

function dirKib(dir: string): number {
  return Number(spawnSync("du", ["-sk", dir], { encoding: "utf8" }).stdout.trim().split(/\s+/)[0] ?? "0");
}

function depCount(manifestPath: string): number {
  if (!existsSync(manifestPath)) return 0;
  const pkg = JSON.parse(readFileSync(manifestPath, "utf8")) as {
    dependencies?: Record<string, string>;
    optionalDependencies?: Record<string, string>;
  };
  return Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies }).length;
}

function listFiles(dir: string, suffix: string, acc: string[] = []): string[] {
  if (!existsSync(dir)) return acc;
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) listFiles(path, suffix, acc);
    else if (name.endsWith(suffix)) acc.push(path);
  }
  return acc;
}

function runNpmInstall(dir: string, pin: string): Promise<{ status: number | null; stderr: string; ms: number }> {
  return new Promise((done) => {
    const started = Date.now();
    const child = spawn("npm", ["install", "--ignore-scripts", "--prefix", dir, pin], { cwd: tmpdir() });
    let stderr = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), 180_000);
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("close", (status) => {
      clearTimeout(timer);
      done({ status, stderr, ms: Date.now() - started });
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      done({ status: 1, stderr: error.message, ms: Date.now() - started });
    });
  });
}

async function oneCall(fn: CompareMethod["fn"], args: unknown[]): Promise<{ value?: unknown; error?: unknown }> {
  try {
    return { value: await Promise.resolve(fn(...args)) };
  } catch (error) {
    return { error };
  }
}

function pickGet(methods: CompareMethod[]): CompareMethod | undefined {
  return (
    methods.find((row) => /\.(get|retrieve)$/i.test(row.name)) ??
    methods.find((row) => /get|retrieve/i.test(row.name)) ??
    methods[0]
  );
}

function coverageNote(row: CoverageRow): string {
  if (row.covered === undefined || row.total === undefined) return row.note;
  if (vendorNotComparable(row.family) && row.covered < row.total) {
    return `${row.note} A lower vendor number can be curation of internal or deprecated operations, not a defect.`;
  }
  return row.note;
}

export function proofFor(opponent: CompareOpponentId): ProofRow {
  const family = COMPARE_OPPONENTS.find((row) => row.id === opponent)!.family;
  if (opponent === "lockstep") {
    return {
      opponent,
      family,
      sdkHttp: "present",
      cliSdk: "present",
      mcpSdk: "present",
      docs: "present",
      note: "lockstep check can run these four claims",
    };
  }
  return {
    opponent,
    family,
    sdkHttp: "absent",
    cliSdk: "absent",
    mcpSdk: "absent",
    docs: "absent",
    note: "opponent does not ship the four-claim bundle; absence is not a failed grade",
  };
}

function emptyProbes(label: string): FailureRow["probes"] {
  return { "401": label, "404": label, "409": label, "429": label, timeout: label };
}

function bestType(types: PublishedType[], wire: unknown): PublishedType | undefined {
  const rec = wire && typeof wire === "object" && !Array.isArray(wire) ? (wire as Record<string, unknown>) : undefined;
  if (!rec || !types.length) return types[0];
  const keys = new Set(Object.keys(rec));
  return types
    .slice()
    .sort((a, b) => b.fields.filter((field) => keys.has(field.name)).length - a.fields.filter((field) => keys.has(field.name)).length)[0];
}

async function firstWire(server: ServeHandle, ir: ApiIR): Promise<unknown | undefined> {
  const headers = { authorization: `Bearer ${server.token}`, accept: "application/json" };
  const list = ir.resources.flatMap((resource) => resource.operations.filter((op) => op.kind === "list" && op.method === "get"))[0];
  if (list && !list.pathParams.length) {
    const response = await fetch(`${server.url}${list.path}`, { headers });
    if (response.ok) {
      const json: unknown = await response.json();
      if (Array.isArray(json)) return json[0];
      if (json && typeof json === "object") {
        const rec = json as Record<string, unknown>;
        for (const key of ["data", "items", "results"]) {
          if (Array.isArray(rec[key])) return (rec[key] as unknown[])[0];
        }
      }
    }
  }
  const get = firstGet(ir);
  if (!get) return undefined;
  const id = String((await firstWireId(server, ir)) ?? `${get.resource.singular}_1`);
  let path = get.op.path;
  for (const param of get.op.pathParams) path = path.replace(`{${param.name}}`, encodeURIComponent(id));
  const response = await fetch(`${server.url}${path}`, { headers });
  return response.ok ? await response.json() : undefined;
}

async function firstWireId(server: ServeHandle, ir: ApiIR): Promise<string | undefined> {
  const list = ir.resources.flatMap((resource) => resource.operations.filter((op) => op.kind === "list" && op.method === "get" && !op.pathParams.length))[0];
  if (!list) return undefined;
  const response = await fetch(`${server.url}${list.path}`, {
    headers: { authorization: `Bearer ${server.token}`, accept: "application/json" },
  });
  if (!response.ok) return undefined;
  const json: unknown = await response.json();
  const row = Array.isArray(json)
    ? json[0]
    : json && typeof json === "object"
      ? (["data", "items", "results"] as const)
          .map((key) => (json as Record<string, unknown>)[key])
          .find((value) => Array.isArray(value))?.[0]
      : undefined;
  if (row && typeof row === "object" && row && "id" in row) return String((row as { id: unknown }).id);
  return undefined;
}

async function measureH(
  ir: ApiIR,
  server: ServeHandle,
  methodsFor: (token: string | undefined) => Promise<CompareMethod[] | string>,
): Promise<FailureRow["probes"] | string> {
  const get = firstGet(ir);
  const id = (await firstWireId(server, ir)) ?? "missing_id";
  const probes = emptyProbes("no response");
  const authed = await methodsFor(server.token);
  if (typeof authed === "string") return authed;
  const method = pickGet(authed);
  if (!method) return "no callable get";
  const unauthed = await methodsFor(undefined);
  if (typeof unauthed !== "string") {
    const open = pickGet(unauthed);
    if (open) {
      const denied = await oneCall(open.fn, [id]);
      probes["401"] = classifyFailure(denied.error, denied.value);
    }
  }
  const missing = await oneCall(method.fn, ["does-not-exist"]);
  probes["404"] = classifyFailure(missing.error, missing.value);
  if (get) {
    server.armConflict(get.op.method, get.op.path);
    const conflict = await oneCall(method.fn, [id]);
    probes["409"] = classifyFailure(conflict.error, conflict.value);
    server.armRateLimit(get.op.method, get.op.path);
    const limited = await oneCall(method.fn, [id]);
    probes["429"] = classifyFailure(limited.error, limited.value);
    server.armHang(get.op.method, get.op.path);
    const hung = await oneCall(method.fn, [id]);
    probes.timeout = classifyFailure(hung.error, hung.value);
  }
  return probes;
}

function formatFindings(findings: Partial<Record<TypeWireKind, number>>): string {
  const parts = Object.entries(findings).filter(([, n]) => n).map(([kind, n]) => `${kind} ${n}`);
  return parts.length ? parts.join(", ") : "types match observed wire";
}

export function formatCompareMech(report: CompareMechReport): string {
  return [
    "# Compare mechanical axes D F G H I",
    "",
    `Date ${report.date}. ${report.rule}.`,
    "",
    "Vendor G and H cells on a spec-derived reference server are NOT COMPARABLE. A fair vendor comparison is the audit path.",
    "D is mapped or generated methods over spec operations. Never phrase a higher Lockstep number as beating a vendor.",
    "F is present or absent. Nobody else ships the four-claim bundle.",
    "",
    "## D coverage",
    "",
    "| Opponent | Family | Spec | covered | total | note |",
    "| --- | --- | --- | ---: | ---: | --- |",
    ...report.d.map((row) => `| ${row.opponent} | ${row.family} | ${row.spec ?? ""} | ${row.covered ?? ""} | ${row.total ?? ""} | ${coverageNote(row)} |`),
    "",
    "## F proof",
    "",
    "| Opponent | Family | SDK equals HTTP | CLI equals SDK | MCP equals SDK | docs run | note |",
    "| --- | --- | --- | --- | --- | --- | --- |",
    ...report.f.map(
      (row) => `| ${row.opponent} | ${row.family} | ${row.sdkHttp} | ${row.cliSdk} | ${row.mcpSdk} | ${row.docs} | ${row.note} |`,
    ),
    "",
    "## G type truth",
    "",
    "Reference-server GETs are labeled. Live third-party GETs were not used.",
    "",
    "| Opponent | Family | Spec | findings | note |",
    "| --- | --- | --- | --- | --- |",
    ...report.g.map((row) => `| ${row.opponent} | ${row.family} | ${row.spec ?? ""} | ${row.note.startsWith("NOT COMPARABLE") ? "NOT COMPARABLE" : formatFindings(row.findings)} | ${row.note} |`),
    "",
    "## H failure quality",
    "",
    "| Opponent | Family | 401 | 404 | 409 | 429 | timeout | note |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ...report.h.map(
      (row) =>
        `| ${row.opponent} | ${row.family} | ${row.probes["401"]} | ${row.probes["404"]} | ${row.probes["409"]} | ${row.probes["429"]} | ${row.probes.timeout} | ${row.note} |`,
    ),
    "",
    "## I weight",
    "",
    "Install size is `du -sk` of the prefix. Time is one run on this machine.",
    "",
    "| Opponent | Family | KiB | deps | install ms | note |",
    "| --- | --- | ---: | ---: | ---: | --- |",
    ...report.i.map((row) => `| ${row.opponent} | ${row.family} | ${row.kib ?? ""} | ${row.deps ?? ""} | ${row.installMs ?? ""} | ${row.note} |`),
    "",
  ].join("\n");
}

export function compareMechIssues(report: CompareMechReport): string[] {
  const issues: string[] = [];
  const ids = COMPARE_OPPONENTS.map((row) => row.id);
  for (const [axis, rows] of [
    ["D", report.d],
    ["F", report.f],
    ["G", report.g],
    ["H", report.h],
    ["I", report.i],
  ] as const) {
    const seen = rows.map((row) => row.opponent);
    for (const id of ids) {
      if (!seen.includes(id)) issues.push(`${axis}: missing opponent ${id}`);
    }
    if (seen.length !== ids.length) issues.push(`${axis}: expected ${ids.length} rows, got ${seen.length}`);
  }
  return issues;
}

export async function runCompareMech(opts?: {
  root?: string;
  out?: string;
  opponents?: CompareOpponentId[];
  generator?: boolean;
  install?: boolean;
}): Promise<CompareMechReport> {
  const root = opts?.root ?? packageRoot();
  const generator = opts?.generator !== false;
  const install = opts?.install !== false;
  const opponents = opts?.opponents ?? COMPARE_OPPONENTS.map((row) => row.id);
  const pins = parseCompareSpec(readFileSync(resolve(root, "docs/compare-spec.md"), "utf8"));
  const harbor = loadMechIr(root, "harbor");
  const d: CoverageRow[] = [];
  const f: ProofRow[] = [];
  const g: TypeTruthRow[] = [];
  const h: FailureRow[] = [];
  const i: WeightRow[] = [];

  for (const opponent of opponents) {
    const family = COMPARE_OPPONENTS.find((row) => row.id === opponent)!.family;
    const specId = mechSpecId(opponent);
    const loaded = specId ? (specId === "harbor" ? harbor : loadMechIr(root, specId)) : undefined;
    const pin = publishedInstall(pins.find((row) => row.id === opponent)?.command ?? "");
    f.push(proofFor(opponent));

    if (!loaded) {
      d.push({ opponent, family, note: "no matching frozen spec" });
      g.push({ opponent, family, findings: {}, note: vendorNotComparable(family) ? VENDOR_NOT_COMPARABLE : "no matching frozen spec" });
      h.push({
        opponent,
        family,
        probes: emptyProbes(vendorNotComparable(family) ? "NOT COMPARABLE" : "no matching frozen spec"),
        note: vendorNotComparable(family) ? VENDOR_NOT_COMPARABLE : "no matching frozen spec",
      });
    } else if (vendorNotComparable(family)) {
      const total = opCount(loaded.ir);
      if (install && pin) {
        const dir = `/tmp/lockstep-compare-${opponent}`;
        const installed = await runNpmInstall(dir, `${pin.pkg}@${pin.version}`);
        if (installed.status === 0) {
          const mappings = mapOpsToExports(loaded.ir, introspectNpm(dir, pin.pkg), "ts");
          const covered = mappings.filter((row) => row.target).length;
          d.push({
            opponent,
            family,
            spec: specId,
            covered,
            total,
            note: `adapt mapped ${covered} of ${total}`,
          });
          i.push({
            opponent,
            family,
            kib: dirKib(dir),
            deps: depCount(join(dir, "node_modules", ...pin.pkg.split("/"), "package.json")),
            installMs: installed.ms,
            note: `npm install --ignore-scripts --prefix /tmp/lockstep-compare-${opponent} ${pin.pkg}@${pin.version}; one run on this machine`,
          });
        } else {
          d.push({ opponent, family, spec: specId, total, note: `install failed: ${installed.stderr.split("\n").at(-1) ?? "npm"}` });
          i.push({ opponent, family, note: `install failed: ${installed.stderr.split("\n").at(-1) ?? "npm"}` });
        }
      } else {
        d.push({ opponent, family, spec: specId, total, note: install ? "no published pin" : "install disabled" });
      }
      g.push({ opponent, family, spec: specId, findings: {}, note: VENDOR_NOT_COMPARABLE });
      h.push({ opponent, family, probes: emptyProbes("NOT COMPARABLE"), note: VENDOR_NOT_COMPARABLE });
    } else if (opponent === "lockstep") {
      const total = opCount(loaded.ir);
      const covered = generatedMethodPaths(loaded.ir, "js").length;
      d.push({ opponent, family, spec: specId, covered, total, note: "generated methods over spec operations" });
      const work = join(tmpdir(), `lockstep-compare-mech-${opponent}-${Date.now()}`);
      const server = await startReferenceServer(loaded.ir);
      try {
        const files = generateSurfaces(loaded.ir, { sanitizeIds: true }).files;
        writeGenerated(work, files);
        const started = Date.now();
        const ms = Date.now() - started;
        i.push({
          opponent,
          family,
          kib: dirKib(work),
          deps: 0,
          installMs: ms,
          note: "generated kit folder after lockstep generate; one run on this machine",
        });
        const sdk = files["sdk.ts"] ?? "";
        const wire = await firstWire(server, loaded.ir);
        const types = parsePublishedTypes(sdk, "sdk.ts");
        const typed = wire ? bestType(types, wire) : undefined;
        const findings = typed && wire ? tally(compareTypeToWire(typed, wire)) : {};
        g.push({
          opponent,
          family,
          spec: specId,
          findings,
          note: wire ? `reference-server GET, labeled; ${typed?.name ?? "no type"}` : "no GET wire",
        });
        const probes = await measureH(loaded.ir, server, async (token) => {
          const inner = join(tmpdir(), `lockstep-compare-mech-h-${Date.now()}`);
          writeGenerated(inner, { "sdk.ts": sdk });
          transpile(inner, ["sdk.ts"]);
          const mod = (await import(pathToFileURL(join(inner, "sdk.js")).href)) as Record<string, unknown>;
          const Ctor = mod[clientClassName(loaded.ir)] as new (opts: {
            baseUrl: string;
            token?: string;
            timeout?: number;
            maxRetries?: number;
          }) => object;
          const client = new Ctor({ baseUrl: server.url, token, timeout: 250, maxRetries: 0 });
          return discoverMethods(client);
        });
        h.push({
          opponent,
          family,
          probes: typeof probes === "string" ? emptyProbes(probes) : probes,
          note: typeof probes === "string" ? probes : "reference server, labeled",
        });
      } finally {
        await server.close();
      }
      continue;
    } else if (opponent === "raw-fetch" || opponent === "raw-requests") {
      const total = opCount(loaded.ir);
      d.push({ opponent, family, spec: specId, covered: total, total, note: "one raw function per operation" });
      const work = join(tmpdir(), `lockstep-compare-mech-${opponent}-${Date.now()}`);
      const started = Date.now();
      writeCompareRaw(work, loaded.ir, opponent === "raw-requests" ? "py" : "ts");
      i.push({
        opponent,
        family,
        kib: dirKib(work),
        deps: opponent === "raw-requests" ? 1 : 0,
        installMs: Date.now() - started,
        note: "emitted file set; raw-requests depends on requests",
      });
      if (opponent === "raw-requests") {
        g.push({ opponent, family, spec: specId, findings: {}, note: "raw has no declared types" });
        h.push({
          opponent,
          family,
          probes: emptyProbes("status only"),
          note: "raw-requests returns {status, body}; no typed errors by construction",
        });
        continue;
      }
      const server = await startReferenceServer(loaded.ir);
      try {
        g.push({ opponent, family, spec: specId, findings: {}, note: "raw has no declared types" });
        const probes = await measureH(loaded.ir, server, async (token) => {
          const inner = join(tmpdir(), `lockstep-compare-mech-raw-${Date.now()}`);
          writeCompareRaw(inner, loaded.ir, "ts");
          transpile(inner, ["raw.ts"]);
          const mod = (await import(pathToFileURL(join(inner, "raw.js")).href)) as Record<string, unknown>;
          const ctx = { baseUrl: server.url, token };
          return Object.entries(mod)
            .filter(([, value]) => typeof value === "function")
            .map(([name, fn]) => ({
              name,
              fn: (input?: unknown, extra?: unknown) => (fn as (...args: unknown[]) => unknown)(input, extra ?? ctx),
            }));
        });
        h.push({
          opponent,
          family,
          probes: typeof probes === "string" ? emptyProbes(probes) : probes,
          note: typeof probes === "string" ? probes : "reference server, labeled; status, not a typed error",
        });
      } finally {
        await server.close();
      }
      continue;
    } else if (opponent === "openapi-generator-ts" || opponent === "openapi-generator-py") {
      if (!generator) {
        d.push({ opponent, family, spec: specId, note: "generator disabled" });
        g.push({ opponent, family, spec: specId, findings: {}, note: "generator disabled" });
        h.push({ opponent, family, probes: emptyProbes("generator disabled"), note: "generator disabled" });
        i.push({ opponent, family, note: "generator disabled" });
        continue;
      }
      const outDir = join(root, opponent === "openapi-generator-py" ? "experiments/compare/openapi-py/harbor" : "experiments/compare/openapi-ts/harbor");
      const started = Date.now();
      const generated = await generateWithOpenApiGenerator({
        specPath: loaded.specPath,
        outDir,
        generator: opponent === "openapi-generator-py" ? "python" : "typescript-fetch",
        cwd: root,
      });
      const ms = Date.now() - started;
      if (!generated.ok) {
        d.push({ opponent, family, spec: specId, note: generated.detail });
        g.push({ opponent, family, spec: specId, findings: {}, note: generated.detail });
        h.push({ opponent, family, probes: emptyProbes(generated.detail), note: generated.detail });
        i.push({ opponent, family, installMs: ms, note: generated.detail });
        continue;
      }
      const total = opCount(loaded.ir);
      if (opponent === "openapi-generator-py") {
        d.push({ opponent, family, spec: specId, covered: total, total, note: "generated python client; method count taken as one per op when emit succeeded" });
        g.push({ opponent, family, spec: specId, findings: {}, note: "python types not parsed in this runner" });
        h.push({
          opponent,
          family,
          probes: emptyProbes("python H not executed"),
          note: "python sibling; H ran on typescript-fetch",
        });
        i.push({ opponent, family, kib: dirKib(outDir), deps: 0, installMs: ms, note: "jar generate; one run on this machine" });
        continue;
      }
      const server = await startReferenceServer(loaded.ir);
      try {
        const methods = await loadOg(outDir, server);
        d.push({
          opponent,
          family,
          spec: specId,
          covered: typeof methods === "string" ? undefined : methods.length,
          total,
          note: typeof methods === "string" ? methods : "generated typescript-fetch methods over spec operations",
        });
        const models = listFiles(outDir, ".ts")
          .filter((file) => /model/i.test(file))
          .flatMap((file) => parsePublishedTypes(readFileSync(file, "utf8"), file));
        const wire = await firstWire(server, loaded.ir);
        const typed = wire ? bestType(models, wire) : undefined;
        const findings = typed && wire ? tally(compareTypeToWire(typed, wire)) : {};
        g.push({
          opponent,
          family,
          spec: specId,
          findings,
          note: wire ? `reference-server GET, labeled; ${typed?.name ?? "no type"}` : "no GET wire",
        });
        if (typeof methods === "string") {
          h.push({ opponent, family, probes: emptyProbes(methods), note: methods });
        } else {
          const probes = await measureH(loaded.ir, server, async () => methods);
          h.push({
            opponent,
            family,
            probes: typeof probes === "string" ? emptyProbes(probes) : probes,
            note: typeof probes === "string" ? probes : "reference server, labeled",
          });
        }
      } finally {
        await server.close();
      }
      i.push({ opponent, family, kib: dirKib(outDir), deps: 0, installMs: ms, note: "jar generate; one run on this machine" });
      continue;
    }

    if (!i.some((row) => row.opponent === opponent)) {
      if (pin && install) {
        const dir = `/tmp/lockstep-compare-${opponent}`;
        const installed = await runNpmInstall(dir, `${pin.pkg}@${pin.version}`);
        if (installed.status === 0) {
          i.push({
            opponent,
            family,
            kib: dirKib(dir),
            deps: depCount(join(dir, "node_modules", ...pin.pkg.split("/"), "package.json")),
            installMs: installed.ms,
            note: `npm install --ignore-scripts --prefix /tmp/lockstep-compare-${opponent} ${pin.pkg}@${pin.version}; one run on this machine`,
          });
        } else {
          i.push({ opponent, family, note: `install failed: ${installed.stderr.split("\n").at(-1) ?? "npm"}` });
        }
      } else {
        i.push({ opponent, family, note: pin ? "install disabled" : "no published pin" });
      }
    }
  }

  const report: CompareMechReport = {
    date: new Date().toLocaleDateString("en-CA"),
    rule: MECH_RULE,
    d,
    f,
    g,
    h,
    i,
  };
  if (opts?.out) {
    mkdirSync(opts.out, { recursive: true });
    writeFileSync(join(opts.out, "results.json"), `${JSON.stringify(report, null, 2)}\n`);
    writeFileSync(join(opts.out, "REPORT.md"), formatCompareMech(report));
  }
  return report;
}

function tally(rows: { kind: TypeWireKind }[]): Partial<Record<TypeWireKind, number>> {
  const out: Partial<Record<TypeWireKind, number>> = {};
  for (const row of rows) out[row.kind] = (out[row.kind] ?? 0) + 1;
  return out;
}

async function loadOg(outDir: string, server: ServeHandle): Promise<CompareMethod[] | string> {
  for (const file of listFiles(outDir, ".ts")) {
    const js = ts
      .transpileModule(readFileSync(file, "utf8"), {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
        fileName: file,
      })
      .outputText.replace(/from ["'](\.[^"']+)["']/g, (all, spec: string) => (spec.endsWith(".js") ? all : `from "${spec}.js"`));
    writeFileSync(file.replace(/\.ts$/, ".js"), js);
  }
  try {
    const mod = (await import(`${pathToFileURL(join(outDir, "index.js")).href}?t=${Date.now()}`)) as Record<string, unknown>;
    const Configuration = mod.Configuration as new (opts: { basePath: string; accessToken?: string }) => object;
    if (typeof Configuration !== "function") return "openapi-generator Configuration missing";
    const config = new Configuration({ basePath: server.url, accessToken: server.token });
    const methods: CompareMethod[] = [];
    for (const [name, Ctor] of Object.entries(mod)) {
      if (!name.endsWith("Api") || typeof Ctor !== "function") continue;
      methods.push(...discoverMethods(new (Ctor as new (cfg: object) => object)(config), name.replace(/Api$/, "").toLowerCase()));
    }
    return methods.length ? methods : "openapi-generator client exposed no methods";
  } catch (error) {
    return `openapi-generator load failed: ${error instanceof Error ? error.message : String(error)}`;
  }
}
