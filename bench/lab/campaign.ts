import { createHash } from "node:crypto";
import { formatGates, gatesFailed, runKitGates } from "../../src/emit/gates.js";
import type { KitIdentity } from "../../src/client/model.js";
import { createRuntimeContext } from "../../src/runtime/index.js";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import ts from "typescript";
import { parseOpenApi, generateSurfaces } from "./compat.js";
import { writeGenerated } from "../../src/write.js";
import { needsSanitizing } from "../../src/ident.js";
import type { ApiIR } from "../../src/ir.js";
import { pythonArgv, pythonImportArgs } from "../../src/python-floor.js";

export type StageStatus = "pass" | "fail" | "skip" | "partial";

export interface StageResult {
  status: StageStatus;
  ms: number;
  detail?: string;
}

export interface Candidate {
  id: string;
  name: string;
  url?: string;
  file?: string;
  category: string;
  why?: string;
}

export interface ApiReport {
  name: string;
  source: string;
  spec_url?: string;
  repository?: string;
  version: string;
  operations: number;
  schemas: number;
  resources: number;
  auth: string;
  category: string;
  license: string;
  snapshot: string;
  sha256?: string;
  bytes?: number;
  openapi?: string;
  lockstep_status: string;
  ids_need_sanitize: number;
  stages: Record<string, StageResult>;
}

export interface CampaignSummary {
  run: string;
  started: string;
  finished: string;
  sanitizeIds: boolean;
  totals: {
    candidates: number;
    fetched: number;
    parsed: number;
    generated: number;
    ts_compiled: number;
    py_compiled: number;
    go_compiled: number;
    cli_compiled: number;
    mcp_compiled: number;
  };
  rates: {
    parse: number;
    generate: number;
    ts_compile: number;
    py_compile: number;
  };
  apis: ApiReport[];
}

const USER_AGENT = "lockstep-corpus/0.1 (+https://github.com/EfeDurmaz16)";
const MAX_BYTES = 20 * 1024 * 1024;

function stage(status: StageStatus, ms: number, detail?: string): StageResult {
  return { status, ms, detail };
}

function timed<T>(fn: () => T): { value?: T; error?: string; ms: number } {
  const start = Date.now();
  try {
    return { value: fn(), ms: Date.now() - start };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error), ms: Date.now() - start };
  }
}

async function timedAsync<T>(fn: () => Promise<T>): Promise<{ value?: T; error?: string; ms: number }> {
  const start = Date.now();
  try {
    return { value: await fn(), ms: Date.now() - start };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error), ms: Date.now() - start };
  }
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function extFor(url: string, contentType: string, text: string): string {
  if (url.endsWith(".yaml") || url.endsWith(".yml")) return ".yaml";
  if (url.endsWith(".json")) return ".json";
  if (contentType.includes("yaml")) return ".yaml";
  const start = text.trimStart();
  return start.startsWith("{") ? ".json" : ".yaml";
}

function compileTs(source: string, fileName: string): { ok: boolean; detail: string } {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
  const scans = (file as unknown as { parseDiagnostics?: ts.Diagnostic[] }).parseDiagnostics ?? [];
  const result = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
      strict: true,
    },
    reportDiagnostics: true,
    fileName,
  });
  const diagnostics = [...scans, ...(result.diagnostics ?? [])].filter(
    (item) => item.category === ts.DiagnosticCategory.Error,
  );
  if (diagnostics.length) {
    const first = diagnostics[0];
    const message = first ? ts.flattenDiagnosticMessageText(first.messageText, "\n") : "ts error";
    return { ok: false, detail: message.slice(0, 240) };
  }
  if (!result.outputText.trim()) return { ok: false, detail: "empty transpile" };
  return { ok: true, detail: `${source.length} bytes` };
}

function runCommand(cmd: string, args: string[], cwd?: string): Promise<{ ok: boolean; detail: string }> {
  return new Promise((resolvePromise) => {
    const child = spawn(cmd, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      resolvePromise({ ok: false, detail: `${cmd} timed out` });
    }, 30_000);
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      resolvePromise({ ok: false, detail: error.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolvePromise({
        ok: code === 0,
        detail: code === 0 ? "ok" : (stderr.split("\n").find((line) => line.trim()) ?? `${cmd} exit ${code}`).slice(0, 240),
      });
    });
  });
}

async function fetchSpec(url: string): Promise<{ text: string; contentType: string; bytes: number }> {
  const response = await fetch(url, {
    headers: { "user-agent": USER_AGENT, accept: "application/json, application/yaml, text/yaml, text/plain, */*" },
    signal: AbortSignal.timeout(45_000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const contentType = response.headers.get("content-type") ?? "";
  const text = await response.text();
  if (text.length > MAX_BYTES) throw new Error(`too large: ${text.length} bytes`);
  if (contentType.includes("text/html") && text.includes("<html")) {
    throw new Error("HTML page, not an OpenAPI document");
  }
  return { text, contentType, bytes: text.length };
}

function countUnsafeIds(ir: ApiIR): number {
  let n = 0;
  for (const resource of ir.resources) {
    for (const op of resource.operations) {
      if (needsSanitizing(op.id)) n += 1;
    }
  }
  return n;
}

function skipIrIfHuge(files: Record<string, string>): Record<string, string> {
  const ir = files["ir.json"];
  if (ir && ir.length > 1_500_000) {
    const next = { ...files };
    delete next["ir.json"];
    next["ir.skipped.txt"] = `ir.json omitted (${ir.length} bytes)\n`;
    return next;
  }
  return files;
}

export async function processApi(
  candidate: Candidate,
  opts: { root: string; sanitizeIds: boolean },
): Promise<ApiReport> {
  const snapshots = resolve(opts.root, "experiments/corpus/snapshots");
  const generation = resolve(opts.root, "experiments/generation/out", candidate.id);
  mkdirSync(snapshots, { recursive: true });

  const stages: Record<string, StageResult> = {};
  const report: ApiReport = {
    name: candidate.name,
    source: candidate.url ?? candidate.file ?? "unknown",
    spec_url: candidate.url,
    version: "",
    operations: 0,
    schemas: 0,
    resources: 0,
    auth: "",
    category: candidate.category,
    license: "see source",
    snapshot: "",
    lockstep_status: "pending",
    ids_need_sanitize: 0,
    stages,
  };

  const existingSnap = ["json", "yaml", "yml"]
    .map((ext) => join(snapshots, `${candidate.id}.${ext}`))
    .find((path) => existsSync(path));

  let text = "";
  if (existingSnap) {
    const fetched = timed(() => readFileSync(existingSnap, "utf8"));
    if (fetched.error || fetched.value === undefined) {
      stages.fetch = stage("fail", fetched.ms, fetched.error);
      report.lockstep_status = "fetch_fail";
      return report;
    }
    text = fetched.value;
    stages.fetch = stage("pass", fetched.ms, `snapshot ${existingSnap.replace(`${opts.root}/`, "")}`);
    report.snapshot = existingSnap.replace(`${opts.root}/`, "");
    report.bytes = text.length;
    report.sha256 = sha256(text);
  } else if (candidate.file && existsSync(resolve(opts.root, candidate.file))) {
    const fetched = timed(() => readFileSync(resolve(opts.root, candidate.file!), "utf8"));
    if (fetched.error || fetched.value === undefined) {
      stages.fetch = stage("fail", fetched.ms, fetched.error);
      report.lockstep_status = "fetch_fail";
      return report;
    }
    text = fetched.value;
    stages.fetch = stage("pass", fetched.ms, `local ${candidate.file}`);
    report.snapshot = candidate.file;
    report.bytes = text.length;
    report.sha256 = sha256(text);
  } else if (candidate.url) {
    const fetched = await timedAsync(() => fetchSpec(candidate.url!));
    if (fetched.error || !fetched.value) {
      stages.fetch = stage("fail", fetched.ms, fetched.error);
      report.lockstep_status = "fetch_fail";
      return report;
    }
    text = fetched.value.text;
    const snap = join(snapshots, `${candidate.id}${extFor(candidate.url, fetched.value.contentType, text)}`);
    mkdirSync(dirname(snap), { recursive: true });
    writeFileSync(snap, text);
    stages.fetch = stage("pass", fetched.ms, `${fetched.value.bytes} bytes`);
    report.snapshot = snap.replace(`${opts.root}/`, "");
    report.bytes = fetched.value.bytes;
    report.sha256 = sha256(text);
  } else {
    stages.fetch = stage("fail", 0, "no url or file");
    report.lockstep_status = "fetch_fail";
    return report;
  }

  const parsed = timed(() => parseOpenApi(candidate.id, text));
  if (parsed.error || !parsed.value) {
    stages.parse = stage("fail", parsed.ms, parsed.error);
    report.lockstep_status = "parse_fail";
    return report;
  }
  const ir = parsed.value;
  if (ir.source.operationCount === 0) {
    stages.parse = stage("fail", parsed.ms, "0 operations; document is not a usable OpenAPI path set");
    report.lockstep_status = "parse_empty";
    report.version = ir.version;
    report.openapi = ir.source.openapi;
    return report;
  }
  stages.parse = stage("pass", parsed.ms, `${ir.source.operationCount} ops`);
  report.version = ir.version;
  report.operations = ir.source.operationCount;
  report.schemas = Object.keys(ir.schemas).length;
  report.resources = ir.resources.length;
  report.auth = ir.auth;
  report.openapi = ir.source.openapi;
  report.ids_need_sanitize = countUnsafeIds(ir);

  const generated = timed(() => generateSurfaces(ir, { sanitizeIds: opts.sanitizeIds }));
  if (generated.error || !generated.value) {
    stages.generate = stage("fail", generated.ms, generated.error);
    report.lockstep_status = "generate_fail";
    return report;
  }
  const files = skipIrIfHuge(generated.value.files);
  writeGenerated(generation, files);
  stages.generate = stage("pass", generated.ms, `${Object.keys(files).length} files`);
  stages.docs = stage(files["README.md"] ? "pass" : "fail", 0);
  stages.skills = stage(
    Object.keys(files).some((key) => key.startsWith("skills/")) ? "pass" : "fail",
    0,
    `${Object.keys(files).filter((key) => key.startsWith("skills/")).length} skills`,
  );

  const ts = compileTs(files["sdk.ts"] ?? "", "sdk.ts");
  stages.ts_sdk = stage(ts.ok ? "pass" : "fail", 0, ts.detail);
  const cli = compileTs(files["cli.ts"] ?? "", "cli.ts");
  stages.cli = stage(cli.ok ? "pass" : "fail", 0, cli.detail);
  const mcp = compileTs(files["mcp.ts"] ?? "", "mcp.ts");
  stages.mcp = stage(mcp.ok ? "pass" : "fail", 0, mcp.detail);

  const pyFile = join(generation, "sdk.py");
  const pyCmd = pythonArgv();
  const py = await runCommand(pyCmd.command, [...pyCmd.args, ...pythonImportArgs(pyFile)]);
  stages.py_sdk = stage(py.ok ? "pass" : "fail", 0, py.detail);

  // gofmt -e only proved the file parsed. The gate is gofmt -l, vet and build.
  // generate's own Go gate (src/emit/gates.ts) at the default level: gofmt -l, go vet, go build. The Go pack's
  // commands read only the kit folder, so no identity is needed.
  const goOutcomes = await runKitGates(generation, {} as KitIdentity, { level: "offline", spawn: createRuntimeContext({ processEnv: process.env }).spawn, targets: ["go"] });
  const goRan = goOutcomes.filter((outcome) => !outcome.skipped);
  stages.go_sdk = goRan.length === 0
    ? stage("skip", 0, goOutcomes[0]?.skipped ?? "no Go gate ran")
    : stage(gatesFailed(goOutcomes) ? "fail" : "pass", 0, formatGates(goOutcomes));

  stages.execute = stage("skip", 0, "compile only in corpus pass");
  stages.http = stage("skip", 0, "no credentials in corpus pass");
  stages.conformance = stage("skip", 0, "see live/drift labs");

  const compiled = [stages.ts_sdk, stages.py_sdk].every((item) => item.status === "pass");
  report.lockstep_status = compiled ? "compile_pass" : "compile_fail";
  return report;
}

export function loadCandidates(root: string): Candidate[] {
  const widget: Candidate = {
    id: "widget",
    name: "Widget fixture",
    file: "examples/widget/openapi.yaml",
    category: "demo",
    why: "local CRUD fixture",
  };
  const path = resolve(root, "experiments/corpus/candidates.json");
  const extra = JSON.parse(readFileSync(path, "utf8")) as Candidate[];
  return [widget, ...extra];
}

export async function runCampaign(opts: {
  root: string;
  sanitizeIds?: boolean;
  limit?: number;
  only?: string[];
}): Promise<CampaignSummary> {
  const started = new Date().toISOString();
  const sanitizeIds = opts.sanitizeIds === true;
  let candidates = loadCandidates(opts.root);
  if (opts.only?.length) candidates = candidates.filter((item) => opts.only!.includes(item.id));
  if (opts.limit) candidates = candidates.slice(0, opts.limit);

  const apis: ApiReport[] = [];
  for (const candidate of candidates) {
    process.stdout.write(`campaign ${candidate.id}...\n`);
    const report = await processApi(candidate, { root: opts.root, sanitizeIds });
    apis.push(report);
    const out = resolve(opts.root, "experiments/corpus/reports", `${candidate.id}.json`);
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, JSON.stringify(report, null, 2) + "\n");
    process.stdout.write(`  ${report.lockstep_status} ops=${report.operations} ts=${report.stages.ts_sdk?.status} py=${report.stages.py_sdk?.status}\n`);
  }

  const count = (pred: (api: ApiReport) => boolean) => apis.filter(pred).length;

  const totals = {
    candidates: apis.length,
    fetched: count((api) => api.stages.fetch?.status === "pass"),
    parsed: count((api) => api.stages.parse?.status === "pass"),
    generated: count((api) => api.stages.generate?.status === "pass"),
    ts_compiled: count((api) => api.stages.ts_sdk?.status === "pass"),
    py_compiled: count((api) => api.stages.py_sdk?.status === "pass"),
    go_compiled: count((api) => api.stages.go_sdk?.status === "pass"),
    cli_compiled: count((api) => api.stages.cli?.status === "pass"),
    mcp_compiled: count((api) => api.stages.mcp?.status === "pass"),
  };
  const denom = (n: number) => (totals.candidates ? Math.round((n / totals.candidates) * 1000) / 10 : 0);
  const summary: CampaignSummary = {
    run: sanitizeIds ? "run-2-sanitized" : "run-1-raw",
    started,
    finished: new Date().toISOString(),
    sanitizeIds,
    totals,
    rates: {
      parse: denom(totals.parsed),
      generate: denom(totals.generated),
      ts_compile: denom(totals.ts_compiled),
      py_compile: denom(totals.py_compiled),
    },
    apis,
  };
  const summaryPath = resolve(
    opts.root,
    "experiments/corpus",
    sanitizeIds ? "summary-run-2.json" : "summary-run-1.json",
  );
  writeFileSync(summaryPath, JSON.stringify(summary, null, 2) + "\n");
  writeFileSync(resolve(opts.root, "experiments/corpus/manifest.json"), JSON.stringify({
    updated: summary.finished.slice(0, 10),
    run: summary.run,
    specs: apis.map((api) => ({
      name: api.name,
      source: api.source,
      spec_url: api.spec_url,
      version: api.version,
      operations: api.operations,
      schemas: api.schemas,
      auth: api.auth,
      category: api.category,
      license: api.license,
      snapshot: api.snapshot,
      sha256: api.sha256,
      lockstep_status: api.lockstep_status,
    })),
  }, null, 2) + "\n");
  return summary;
}

export function formatSummary(summary: CampaignSummary): string {
  const lines = [
    `run: ${summary.run}`,
    `candidates: ${summary.totals.candidates}`,
    `fetched: ${summary.totals.fetched}`,
    `parsed: ${summary.totals.parsed} (${summary.rates.parse}%)`,
    `generated: ${summary.totals.generated} (${summary.rates.generate}%)`,
    `ts compile: ${summary.totals.ts_compiled} (${summary.rates.ts_compile}%)`,
    `py compile: ${summary.totals.py_compiled} (${summary.rates.py_compile}%)`,
    `go compile: ${summary.totals.go_compiled}`,
    "",
  ];
  for (const api of summary.apis) {
    lines.push(
      `${api.name.padEnd(28)} parse=${api.stages.parse?.status ?? "-"} gen=${api.stages.generate?.status ?? "-"} ts=${api.stages.ts_sdk?.status ?? "-"} py=${api.stages.py_sdk?.status ?? "-"} ops=${api.operations}`,
    );
  }
  return lines.join("\n") + "\n";
}
