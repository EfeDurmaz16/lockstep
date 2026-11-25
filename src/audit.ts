import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import { typescript } from "./typescript-lazy.js";
import { parseYaml, stringifyYaml } from "./source/yaml.js";
import type { ApiIR } from "./ir.js";
import { omissionLine } from "./adapter.js";
import { legacyApi } from "./graph/legacy.js";
import { overlayFromUnknown, splitWaivedOmissions, type SpecOverlay } from "./overlay.js";
import { clientClassName } from "./legacy-emit/plan.js";
import { viewKitFiles } from "./kit/generate.js";
import { writeGenerated } from "./write.js";
import { parsePythonFloor, pythonImportArgs, spawnPython } from "./python-floor.js";
import { formatFailures } from "./format.js";
import { classifyFindingClass, type FindingClass, type Mismatch } from "./harness.js";
import { executeScenario, parseScenarioDoc, type ClientTarget, type Scenario, type ScenarioDoc, type ScenarioRun } from "./scenario.js";
import { lookupNpm, lookupPypi, type PackageVersion } from "./packages.js";
import { buyerImpact, type Severity } from "./severity.js";
import type { Difference } from "./audit-difference.js";
import { auditNormalizationRows, normalizationJson, renderExplain, renderNormalization } from "./audit-explain.js";
import { REDACTED, redactString, redactValue, secretsFrom } from "./redact.js";
import {
  formatSurfaceLag,
  lagLabel,
  registryEntriesFor,
  surfaceLag,
  type AdaptRegistry,
  type SurfaceLag,
} from "./adapt.js";
import { renderAuditWorkflowBlocked } from "./ci-workflow.js";
import { loadReviewedRegistry } from "./adapt/registry.js";
import {
  captureRegressionInputs,
  createRegressionCandidates,
  regressionTracePaths,
  renderAuditProjectCi,
  renderAuditRegressionCi,
  type RegressionInputSnapshot,
} from "./regression.js";

export type AuditMode = "static" | "replay" | "live";

export interface AuditConfig {
  name: string;
  sourcePath?: string;
  company?: string;
  mode: AuditMode;
  spec: string;
  scenarios?: string;
  token?: string;
  tokenInline?: boolean;
  tokenEnv?: string;
  tokenEnvConfigured?: boolean;
  baseUrl?: string;
  headers?: Record<string, string>;
  clients?: ClientTarget[];
  packages?: { npm?: string[]; pypi?: string[] };
  includeGenerated?: boolean;
  redactExtraKeys?: string[];
  regressionCi?: {
    installCommand: string;
    buildCommand?: string;
    auditCommand: string;
    nodeVersion: string;
    pythonVersion?: string;
    baseUrlEnv: string;
    baseUrlSecret: string;
    tokenSecret: string;
    environment: string;
  };
  overlay?: SpecOverlay;
}

export interface AuditFinding {
  id: string;
  title: string;
  severity: Severity;
  class: FindingClass;
  client: string;
  clientId?: string;
  scenario?: string;
  scenarioId?: string;
  step: string;
  stepId?: string;
  operationId?: string;
  cause: string;
  expected: unknown;
  observed: unknown;
  impact: string;
  reproduce: string;
  confidence: "high" | "medium" | "low";
  /** Why this confidence. Absent on findings built outside audit normalization. */
  confidenceReasons?: string[];
  /** Why this severity, from the severity table in docs/audit.md. */
  severityReason?: string;
  /** The first real difference, structured: kind, path, and both sides. */
  difference?: Difference;
  /** Every real value difference on this step, first one included, when there is more than one. */
  differences?: Difference[];
}

export interface AuditResult {
  name: string;
  company?: string;
  mode: AuditMode;
  date: string;
  ir: ApiIR;
  operations: number;
  resources: number;
  auth: string;
  generated: boolean;
  tsCompile: boolean;
  pyCompile: boolean;
  packages: PackageVersion[];
  runs: ScenarioRun[];
  findings: AuditFinding[];
  before?: { ok: boolean; findings: number };
  after?: { ok: boolean; findings: number };
  startedAt?: number;
  finishedAt?: number;
  timeToFirstFindingMs?: number;
  surfaceLag?: SurfaceLag[];
  /** Omissions the overlay waived so the audit could run at all. */
  waivedOmissions?: string[];
}

export interface AuditRunOptions {
  baseUrl?: string;
  token?: string;
  out?: string;
  headers?: Record<string, string>;
  now?: () => Date;
}

function unavailableSurfaceLag(client: ClientTarget, packageName: string, reason: string): SurfaceLag {
  return {
    package: packageName,
    language: client.language,
    version: client.version,
    mapping: "unavailable",
    reason,
  };
}

export function configuredAuditSurfaceLag(
  ir: ApiIR,
  clients: ClientTarget[],
  registry: AdaptRegistry,
): SurfaceLag[] {
  const seen = new Set<string>();
  const rows: SurfaceLag[] = [];
  for (const client of clients) {
    if (client.kind !== "published") continue;
    const packageName = client.package ?? client.label;
    const identity = client.package ? `package:${client.package}` : `missing-package:${client.id}`;
    const key = `${identity}\0${client.language}\0${client.version ?? "unversioned"}`;
    if (seen.has(key)) continue;
    seen.add(key);
    // A folder lockstep adapt installed from a registry is that release: bind it like one.
    if (client.provenance?.ecosystem === "local" && !(client.provenance.installedFrom && client.package && client.version)) {
      // A vendored artifact has no ecosystem identity to bind a reviewed mapping to, even
      // when it names a package. Say so on a row instead of vanishing from the report.
      rows.push(unavailableSurfaceLag(
        client,
        packageName,
        "audit client is a local artifact with no registry-attributable package",
      ));
      continue;
    }
    if (!client.package) {
      rows.push(unavailableSurfaceLag(client, packageName, "audit client does not declare a package"));
      continue;
    }
    if (!client.version) {
      rows.push(unavailableSurfaceLag(client, packageName, "audit client does not declare an exact version"));
      continue;
    }
    // The record key is storage, not identity. Trust what each entry declares about itself.
    const byPackage = registryEntriesFor(registry, client.package);
    if (!byPackage.length) {
      rows.push(unavailableSurfaceLag(client, packageName, "no reviewed adapter mapping for this package"));
      continue;
    }
    const byLanguage = byPackage.filter((candidate) => candidate.language === client.language);
    if (!byLanguage.length) {
      const languages = [...new Set(byPackage.map((candidate) => candidate.language))].join(", ");
      rows.push(unavailableSurfaceLag(client, packageName, `reviewed mapping language is ${languages}`));
      continue;
    }
    const entry = byLanguage.find((candidate) => candidate.version && candidate.version === client.version);
    if (!entry) {
      const mappedVersion = [...new Set(byLanguage.map((candidate) => candidate.version ?? "unversioned"))].join(", ");
      rows.push(unavailableSurfaceLag(
        client,
        packageName,
        `reviewed mapping version ${mappedVersion} does not match audited version ${client.version}`,
      ));
      continue;
    }
    rows.push(surfaceLag(ir, entry.mappings, entry.package, entry.language, client.version));
  }
  return rows;
}

const AUDIT_MARKER = ".lockstep-audit.json";

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export function loadAuditConfig(path: string): AuditConfig {
  const text = readFileSync(path, "utf8");
  const raw = (path.endsWith(".json") ? JSON.parse(text) : parseYaml(text)) as Omit<AuditConfig, "redactExtraKeys"> & {
    api?: { spec?: string; baseUrl?: string; tokenEnv?: string; headers?: Record<string, string> };
    redactExtraKeys?: unknown;
  };
  const root = dirname(resolve(path));
  const spec = raw.api?.spec ?? raw.spec;
  if (!spec) throw new Error("audit config needs spec or api.spec");
  const configuredTokenEnv = raw.api?.tokenEnv ?? raw.tokenEnv;
  const tokenEnv = configuredTokenEnv ?? "LOCKSTEP_TOKEN";
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(tokenEnv)) throw new Error("audit tokenEnv must be a shell-safe environment variable name");
  if (
    raw.redactExtraKeys !== undefined &&
    (!Array.isArray(raw.redactExtraKeys) ||
      raw.redactExtraKeys.some((key) => typeof key !== "string" || !key.trim()))
  ) {
    throw new Error("audit redactExtraKeys must be an array of non-empty strings");
  }
  const redactExtraKeys = raw.redactExtraKeys as string[] | undefined;
  const fromEnv = process.env[tokenEnv];
  return {
    ...raw,
    sourcePath: resolve(path),
    // A URL api.spec stays a URL so the CLI can refuse it by name instead of a mangled path.
    spec: /^https?:\/\//i.test(spec) ? spec : resolve(root, spec),
    baseUrl: raw.api?.baseUrl ?? raw.baseUrl,
    headers: raw.api?.headers ?? raw.headers,
    tokenEnv,
    tokenEnvConfigured: configuredTokenEnv !== undefined,
    token: fromEnv || raw.token,
    tokenInline: typeof raw.token === "string" && raw.token.length > 0,
    redactExtraKeys,
    scenarios: raw.scenarios ? resolve(root, raw.scenarios) : undefined,
    includeGenerated: raw.includeGenerated === true,
    clients: (raw.clients ?? []).map((client) => {
      if (client.pythonRuntime !== undefined && typeof client.pythonRuntime !== "string") {
        throw new Error(`audit client ${client.id} pythonRuntime must be a Python minor version string`);
      }
      if (typeof client.pythonRuntime === "string" && !/^3\.(?:9|1[0-4])$/.test(client.pythonRuntime)) {
        throw new Error(`audit client ${client.id} pythonRuntime must be an exact minor from 3.9 through 3.14`);
      }
      if (client.language !== "py" && client.pythonRuntime !== undefined) {
        throw new Error(`audit client ${client.id} sets pythonRuntime but is not Python`);
      }
      let pythonRuntime: string | undefined;
      if (client.language === "py" && client.pythonRuntime !== undefined) {
        try {
          pythonRuntime = parsePythonFloor(client.pythonRuntime).text;
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          throw new Error(`audit client ${client.id} has invalid pythonRuntime: ${reason}`);
        }
      }
      return {
        ...client,
        path: resolve(root, client.path),
        pythonRuntime,
        provenance: client.provenance?.ecosystem === "local"
          ? { ...client.provenance, artifact: resolve(root, client.provenance.artifact) }
          : client.provenance
            ? {
                ...client.provenance,
                lockfile: resolve(root, client.provenance.lockfile),
                artifact: resolve(root, client.provenance.artifact),
                metadata: resolve(root, client.provenance.metadata),
              }
            : undefined,
      };
    }),
    overlay: overlayFromUnknown(raw.overlay),
  };
}

export function loadScenarios(target: string): ScenarioDoc {
  if (target.endsWith(".yaml") || target.endsWith(".yml") || target.endsWith(".json")) {
    return parseScenarioDoc(readFileSync(target, "utf8"));
  }
  const files = readdirSync(target).filter((name) => /\.(ya?ml|json)$/.test(name)).sort();
  const scenarios: Scenario[] = [];
  let name: string | undefined;
  let token: string | undefined;
  for (const file of files) {
    const doc = parseScenarioDoc(readFileSync(join(target, file), "utf8"));
    name ??= doc.name;
    token ??= doc.token;
    scenarios.push(...doc.scenarios);
  }
  return { name, token, scenarios };
}

function scenariosNeedToken(source?: string): boolean {
  if (!source || !existsSync(source)) return true;
  let doc: ScenarioDoc;
  try {
    doc = loadScenarios(source);
  } catch {
    return true;
  }
  if (doc.token) return false;
  // A scenario whose every step opts out never sends a credential, so do not demand one.
  return doc.scenarios.some((scenario) =>
    scenario.auth !== false && scenario.steps.some((step) => step.auth !== false)
  );
}

function compileTs(source: string): boolean {
  const result = typescript().transpileModule(source, {
    compilerOptions: { module: typescript().ModuleKind.ESNext, target: typescript().ScriptTarget.ES2022, strict: true },
    reportDiagnostics: true,
    fileName: "sdk.ts",
  });
  const errors = (result.diagnostics ?? []).filter((item) => item.category === typescript().DiagnosticCategory.Error);
  return errors.length === 0 && Boolean(result.outputText.trim());
}

function compilePy(file: string): Promise<boolean> {
  return new Promise((resolvePromise) => {
    const child = spawnPython(pythonImportArgs(file), { stdio: ["ignore", "ignore", "pipe"] });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      resolvePromise(false);
    }, 15_000);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolvePromise(code === 0);
    });
    child.on("error", () => {
      clearTimeout(timer);
      resolvePromise(false);
    });
  });
}

function findingsFrom(runs: ScenarioRun[]): AuditFinding[] {
  const out: AuditFinding[] = [];
  let n = 0;
  for (const run of runs) {
    for (const mismatch of run.report.mismatches) {
      n += 1;
      const id = `F${String(n).padStart(2, "0")}`;
      out.push({
        id,
        title: `${mismatch.label ?? mismatch.surface} disagrees on ${mismatch.step}`,
        severity: mismatch.severity,
        class: mismatch.class ?? classifyFindingClass(mismatch.cause, mismatch.observed),
        client: mismatch.label ?? mismatch.surface,
        clientId: mismatch.clientId,
        scenario: run.scenario,
        scenarioId: run.scenarioId,
        step: mismatch.step,
        stepId: mismatch.stepId,
        operationId: mismatch.operationId,
        cause: mismatch.cause,
        expected: mismatch.expected,
        observed: mismatch.observed,
        impact: mismatch.impact ?? buyerImpact(mismatch.severity),
        reproduce: `lockstep audit --out ./lockstep-audit`,
        confidence: mismatch.confidence ?? "high",
        ...(mismatch.confidenceReasons ? { confidenceReasons: mismatch.confidenceReasons } : {}),
        ...(mismatch.severityReason ? { severityReason: mismatch.severityReason } : {}),
        ...(mismatch.difference ? { difference: mismatch.difference } : {}),
        ...(mismatch.differences ? { differences: mismatch.differences } : {}),
      });
    }
  }
  const rank: Record<Severity, number> = { critical: 0, high: 1, medium: 2, low: 3, informational: 4 };
  return out.sort((a, b) => rank[a.severity] - rank[b.severity]);
}

export async function runAudit(config: AuditConfig, options?: AuditRunOptions): Promise<AuditResult> {
  const startedAt = Date.now();
  const runDate = (options?.now?.() ?? new Date(startedAt)).toISOString().slice(0, 10);
  const baseUrl = options?.baseUrl ?? config.baseUrl;
  assertRedactionKeysAvoidControlPlane([
    ...(config.redactExtraKeys ?? []),
    ...Object.keys(config.headers ?? {}),
    ...Object.keys(options?.headers ?? {}),
  ]);
  let token = options?.token ?? config.token;
  if (config.mode === "live" && !baseUrl) throw new Error("live audit needs an independent base URL");
  if (config.mode === "live" && !config.scenarios) throw new Error("live audit needs scenario sources");
  const specText = readFileSync(config.spec, "utf8");
  const ir = legacyApi(config.spec, { text: specText, overlay: config.overlay });
  const omissions = splitWaivedOmissions(ir.omitted, config.overlay?.waiveOmissions);
  if (omissions.refused.length) {
    throw new Error([
      "audit refuses a spec with omitted operations:",
      ...omissions.refused.map((row) => `- ${omissionLine(row)}`),
    ].join("\n"));
  }
  const tokenEnvConfigured = config.tokenEnvConfigured ?? (config.tokenEnv !== undefined);
  if (config.mode === "live" && tokenEnvConfigured && !token && scenariosNeedToken(config.scenarios)) {
    throw new Error(`live audit configuration needs a token from ${config.tokenEnv ?? "LOCKSTEP_TOKEN"}`);
  }
  let regressionSnapshot: RegressionInputSnapshot | undefined;
  let regressionSnapshotError: string | undefined;
  if (config.mode === "live" && (config.clients ?? []).some((client) => client.kind === "published")) {
    const runtimeHeaders = Object.keys(options?.headers ?? {});
    const runtimeTokenOverridesConfig = Boolean(options?.token && options.token !== config.token);
    if (runtimeHeaders.length) {
      regressionSnapshotError = "regression provenance refuses runtime --header values; configure noncredential headers in the source config";
    } else if (runtimeTokenOverridesConfig) {
      regressionSnapshotError = "regression provenance refuses a runtime token outside the configured tokenEnv";
    } else {
      try {
        regressionSnapshot = captureRegressionInputs(config);
      } catch (error) {
        regressionSnapshotError = error instanceof Error ? error.message : String(error);
      }
    }
  }
  const generated = { files: viewKitFiles(ir) };
  const includeGenerated = options?.out ? config.includeGenerated === true : false;
  const genDir = options?.out && includeGenerated
    ? mkdtempSync(join(tmpdir(), `lockstep-audit-generated-${process.pid}-`))
    : undefined;
  const pyDir = genDir ? undefined : mkdtempSync(join(tmpdir(), `lockstep-audit-python-${process.pid}-`));
  try {
  if (genDir) writeGenerated(genDir, generated.files);
  const tsCompile = compileTs(generated.files["sdk.ts"] ?? "");
  const pySource = generated.files["sdk.py"] ?? "";
  const pyFile = genDir ? join(genDir, "sdk.py") : join(pyDir ?? "", "sdk.py");
  if (pyDir) writeFileSync(pyFile, pySource);
  const pyCompile = await compilePy(pyFile);

  const packages: PackageVersion[] = [];
  for (const name of config.packages?.npm ?? []) packages.push(await lookupNpm(name));
  for (const name of config.packages?.pypi ?? []) packages.push(await lookupPypi(name));

  const clients: ClientTarget[] = [...(config.clients ?? [])];
  if (genDir) {
    clients.unshift(
      {
        id: "generated-ts",
        label: "Generated TypeScript",
        language: "ts",
        path: join(genDir, "sdk.ts"),
        className: clientClassName(ir),
        kind: "generated",
      },
      {
        id: "generated-py",
        label: "Generated Python",
        language: "py",
        path: join(genDir, "sdk.py"),
        className: clientClassName(ir),
        kind: "generated",
      },
    );
  }

  const runs: ScenarioRun[] = [];
  const headers = { ...config.headers, ...options?.headers };
  let timeToFirstFindingMs: number | undefined;
  if (config.mode === "live" && baseUrl && config.scenarios) {
    const doc = loadScenarios(config.scenarios);
    token ??= doc.token;
    for (const scenario of doc.scenarios) {
      const run = await executeScenario(ir, scenario, {
        baseUrl,
        token,
        headers,
        // Audit normalization: named rules for live-API noise, every waiver recorded.
        normalize: {
          hiddenKeys: [
            ...(config.redactExtraKeys ?? []),
            ...Object.keys(config.headers ?? {}),
            ...Object.keys(options?.headers ?? {}),
          ],
        },
      }, clients);
      runs.push(run);
      if (timeToFirstFindingMs === undefined && run.report.mismatches.length) {
        timeToFirstFindingMs = Date.now() - startedAt;
      }
    }
  }

  const findings = findingsFrom(runs);
  const finishedAt = Date.now();
  // Reviewed mappings from the project (lockstep adapt) and the package copy, project first.
  const surfaceLags = configuredAuditSurfaceLag(ir, config.clients ?? [], loadReviewedRegistry(config.sourcePath ? dirname(config.sourcePath) : undefined));
  const result: AuditResult = {
    name: config.name,
    company: config.company,
    mode: config.mode,
    date: runDate,
    ir,
    operations: ir.source.operationCount,
    resources: ir.resources.length,
    auth: ir.auth,
    generated: includeGenerated,
    tsCompile,
    pyCompile: Boolean(pyCompile),
    packages,
    runs,
    findings,
    startedAt,
    finishedAt,
    timeToFirstFindingMs,
    surfaceLag: surfaceLags,
    ...(omissions.waived.length ? { waivedOmissions: omissions.waived.map(omissionLine) } : {}),
  };
  if (options?.out) {
    writeAuditFolder(
      options.out,
      result,
      specText,
      generated.files,
      config,
      token,
      regressionSnapshot,
      regressionSnapshotError,
      Object.keys(options.headers ?? {}),
    );
  }
  return result;
  } finally {
    if (genDir) rmSync(genDir, { recursive: true, force: true });
    if (pyDir) rmSync(pyDir, { recursive: true, force: true });
  }
}

export function writeAuditFolder(
  out: string,
  result: AuditResult,
  specText: string,
  generated: Record<string, string>,
  config: AuditConfig,
  token?: string,
  regressionSnapshot?: RegressionInputSnapshot,
  regressionSnapshotError?: string,
  runtimeHeaderNames: string[] = [],
): void {
  // Header values are evidence, not needles: a benign "application/json" or "1" would
  // otherwise be split out of every string in the bundle and destroy the stable IDs.
  // Configured header names are redacted by key instead.
  const extras = secretsFrom(token);
  const extraKeys = [
    ...(config.redactExtraKeys ?? []),
    ...Object.keys(config.headers ?? {}),
    ...runtimeHeaderNames,
  ];
  assertAuditControlPlaneSurvivesRedaction(result, extras, extraKeys);
  const safe = redactValue(result, extras) as AuditResult;
  if (extraKeys.length) {
    safe.runs = redactPayloadKeys(safe.runs, extras, extraKeys) as ScenarioRun[];
    safe.findings = redactPayloadKeys(safe.findings, extras, extraKeys) as AuditFinding[];
  }
  const target = validateAuditOutput(out);
  const output = mkdtempSync(join(dirname(target), `.${basename(target)}.tmp-`));
  let promoted = false;
  try {
  writeFileSync(
    join(output, AUDIT_MARKER),
    `${JSON.stringify({ schemaVersion: 1 }, null, 2)}\n`,
  );
  mkdirSync(join(output, "findings"), { recursive: true });
  mkdirSync(join(output, "traces"), { recursive: true });
  mkdirSync(join(output, "scenarios"), { recursive: true });
  mkdirSync(join(output, "ci"), { recursive: true });
  if (config.includeGenerated) {
    mkdirSync(join(output, "artifacts", "generated"), { recursive: true });
    writeGenerated(join(output, "artifacts", "generated"), generated);
  }
  writeFileSync(join(output, "report.json"), JSON.stringify(toJson(safe), null, 2) + "\n");
  writeFileSync(join(output, "README.md"), renderReadme(safe));
  writeFileSync(join(output, "EXECUTIVE.md"), renderExecutive(safe));
  writeFileSync(join(output, "FINDINGS.md"), renderFindings(safe));
  writeFileSync(join(output, "matrix.md"), renderMatrix(safe));
  writeFileSync(join(output, "inventory.md"), renderInventory(safe, specText));
  writeFileSync(join(output, "clients.md"), renderClients(safe, config));
  writeFileSync(join(output, "surface-lag.md"), renderSurfaceLag(safe));
  writeFileSync(join(output, "report.html"), renderHtml(safe));
  writeFileSync(join(output, "reproduce.sh"), renderReproduce(config), { mode: 0o755 });
  const published = (config.clients ?? []).some((client) => client.kind === "published");
  writeFileSync(join(output, "ci", "lockstep.yml"), auditCiWorkflow(result, config, published, extras));
  writeFileSync(join(output, "normalization.md"), renderNormalization(auditNormalizationRows(safe)));
  writeFileSync(join(output, "EXPLAIN.md"), renderExplain(safe));
  for (const finding of safe.findings) {
    writeFileSync(join(output, "findings", `${finding.id.toLowerCase()}.md`), renderFinding(finding, safe));
  }
  const tracePaths = regressionTracePaths(safe.runs);
  for (const [index, run] of safe.runs.entries()) {
    writeFileSync(join(output, tracePaths[index] ?? `traces/run-${index + 1}.json`), JSON.stringify(run, null, 2) + "\n");
  }
  if (result.mode === "live" && published && safe.findings.some((finding) => finding.class === "client")) {
    let regressionCandidates: ReturnType<typeof createRegressionCandidates> | {
      schemaVersion: 1;
      status: "blocked";
      assertion: "matches-live-http";
      reason: string;
      cases: [];
    };
    try {
      if (!regressionSnapshot) throw new Error(regressionSnapshotError ?? "regression inputs were not captured before audit execution");
      regressionCandidates = createRegressionCandidates(safe, config, regressionSnapshot);
    } catch (error) {
      let reason = error instanceof Error ? error.message : String(error);
      const roots = [process.cwd(), config.sourcePath ? dirname(resolve(config.sourcePath)) : ""]
        .filter(Boolean)
        .sort((a, b) => b.length - a.length);
      for (const root of roots) reason = reason.split(root).join("[PATH]");
      reason = reason
        .replace(/file:\/\/\/[^\s)'"`,;]+/g, "[PATH]")
        .replace(/(^|[\s('"`])\/[^\s)'"`,;]+/g, "$1[PATH]");
      reason = redactString(reason, extras);
      regressionCandidates = {
        schemaVersion: 1,
        status: "blocked",
        assertion: "matches-live-http",
        reason,
        cases: [],
      };
    }
    if (regressionCandidates) {
      writeFileSync(join(output, "regression-candidates.json"), `${JSON.stringify(regressionCandidates, null, 2)}\n`);
    }
  }
  if (config.scenarios && existsSync(config.scenarios)) {
    const sources = config.scenarios.endsWith(".yaml") || config.scenarios.endsWith(".yml") || config.scenarios.endsWith(".json")
      ? [readFileSync(config.scenarios, "utf8")]
        : readdirSync(config.scenarios)
          .filter((name) => /\.(ya?ml|json)$/.test(name))
          .sort()
          .map((name) => readFileSync(join(config.scenarios ?? "", name), "utf8"));
    const text = sources
      .map((source) => redactScenarioSource(source, extras, extraKeys))
      .join("\n---\n");
    writeFileSync(join(output, "scenarios", "used.yaml"), text);
  }
  promoteAuditOutput(target, output);
  promoted = true;
  } finally {
    if (!promoted) rmSync(output, { recursive: true, force: true });
  }
}

function auditCiWorkflow(
  result: AuditResult,
  config: AuditConfig,
  published: boolean,
  extras: string[],
): string {
  try {
    return result.mode !== "live" || !published ? renderAuditProjectCi(config) : renderAuditRegressionCi(config);
  } catch (error) {
    return renderAuditWorkflowBlocked(redactString(error instanceof Error ? error.message : String(error), extras));
  }
}

// Stable identities the audit is written to preserve. A redaction rule that names one of
// them, or a secret that is a substring of one, would silently rewrite the evidence.
const CONTROL_PLANE_KEYS = new Set([
  "class", "client", "clientid", "confidence", "id", "label", "mode", "name",
  "operationid", "oracle", "scenario", "scenarioid", "severity", "step", "stepid", "surface",
]);

function assertRedactionKeysAvoidControlPlane(extraKeys: readonly string[]): void {
  for (const key of extraKeys) {
    if (CONTROL_PLANE_KEYS.has(key.toLowerCase())) {
      throw new Error(`audit redaction key ${key} names a control-plane field; redact a payload key instead`);
    }
  }
}

function assertAuditControlPlaneSurvivesRedaction(
  result: AuditResult,
  extras: string[],
  extraKeys: string[] = [],
): void {
  assertRedactionKeysAvoidControlPlane(extraKeys);
  const check = (path: string, value: unknown): void => {
    if (typeof value !== "string" || redactString(value, extras) === value) return;
    throw new Error(`audit redaction overlaps control-plane ${path}; use a nonsecret stable identifier`);
  };

  check("mode", result.mode);
  for (const [runIndex, run] of result.runs.entries()) {
    check(`runs[${runIndex}].scenarioId`, run.scenarioId);
    check(`runs[${runIndex}].scenario`, run.scenario);
    check(`runs[${runIndex}].report.oracle`, run.report.oracle);
    for (const [stepIndex, step] of run.steps.entries()) {
      check(`runs[${runIndex}].steps[${stepIndex}].id`, step.id);
      check(`runs[${runIndex}].steps[${stepIndex}].name`, step.name);
      check(`runs[${runIndex}].steps[${stepIndex}].operationId`, step.operationId);
    }
    for (const [observationIndex, observation] of run.report.observations.entries()) {
      const root = `runs[${runIndex}].report.observations[${observationIndex}]`;
      check(`${root}.surface`, observation.surface);
      check(`${root}.step`, observation.step);
      check(`${root}.clientId`, observation.clientId);
      check(`${root}.label`, observation.label);
      check(`${root}.stepId`, observation.stepId);
      check(`${root}.operationId`, observation.operationId);
    }
    for (const [mismatchIndex, mismatch] of run.report.mismatches.entries()) {
      const root = `runs[${runIndex}].report.mismatches[${mismatchIndex}]`;
      check(`${root}.surface`, mismatch.surface);
      check(`${root}.step`, mismatch.step);
      check(`${root}.clientId`, mismatch.clientId);
      check(`${root}.label`, mismatch.label);
      check(`${root}.stepId`, mismatch.stepId);
      check(`${root}.operationId`, mismatch.operationId);
      check(`${root}.severity`, mismatch.severity);
      check(`${root}.class`, mismatch.class);
    }
  }
  for (const [findingIndex, finding] of result.findings.entries()) {
    const root = `findings[${findingIndex}]`;
    check(`${root}.id`, finding.id);
    check(`${root}.severity`, finding.severity);
    check(`${root}.class`, finding.class);
    check(`${root}.client`, finding.client);
    check(`${root}.clientId`, finding.clientId);
    check(`${root}.scenario`, finding.scenario);
    check(`${root}.scenarioId`, finding.scenarioId);
    check(`${root}.step`, finding.step);
    check(`${root}.stepId`, finding.stepId);
    check(`${root}.operationId`, finding.operationId);
    check(`${root}.confidence`, finding.confidence);
  }
}

/** `redactExtraKeys` names fields in the customer's API payloads, not in our audit model.
 *  Applied to the whole result they would blank typed envelope fields: a payload field
 *  named `report` replaces every `ScenarioRun.report` and the renderers throw before any
 *  bundle is written. They reach evidence payloads only, so the envelope stays walkable. */
const PAYLOAD_KEYS = new Set([
  "args",
  "body",
  "expected",
  "headers",
  "observed",
  "query",
  "request",
  "response",
  "value",
  "walk",
  "wire",
]);

function redactPayloadKeys(value: unknown, extras: string[], extraKeys: readonly string[]): unknown {
  const configured = new Set(extraKeys.filter(Boolean).map((key) => key.toLowerCase()));
  const walk = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(walk);
    if (node && typeof node === "object") {
      const out: Record<string, unknown> = {};
      for (const [name, item] of Object.entries(node)) {
        if (!PAYLOAD_KEYS.has(name)) {
          out[name] = walk(item);
          continue;
        }
        // A payload boundary is still a key. `redactExtraKeys: [body]` has to blank
        // the body itself, not only a nested `body` inside it.
        out[name] = configured.has(name) ? REDACTED : redactValue(item, extras, extraKeys);
      }
      return out;
    }
    return node;
  };
  return walk(value);
}

function validateAuditOutput(out: string): string {
  const requested = resolve(out);
  if (requested === parse(requested).root) throw new Error("audit output must not be a filesystem root");
  mkdirSync(dirname(requested), { recursive: true });
  const parent = realpathSync(dirname(requested));
  const output = join(parent, basename(requested));
  if (output === parse(output).root) throw new Error("audit output must not resolve to a filesystem root");
  if (!existsSync(output)) return output;
  const stat = lstatSync(output);
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error("audit output must be a real directory");
  }
  const entries = readdirSync(output);
  const owned = entries.length === 0 || hasValidAuditMarker(output);
  if (!owned) {
    throw new Error("audit output is non-empty and has no Lockstep ownership marker; choose a fresh output directory");
  }
  return output;
}

function hasValidAuditMarker(output: string): boolean {
  const path = join(output, AUDIT_MARKER);
  if (!existsSync(path) || lstatSync(path).isSymbolicLink()) return false;
  try {
    const marker = JSON.parse(readFileSync(path, "utf8")) as { schemaVersion?: unknown };
    return marker.schemaVersion === 1;
  } catch {
    return false;
  }
}

function promoteAuditOutput(target: string, staging: string): void {
  const backup = `${target}.previous-${process.pid}-${Date.now()}`;
  const hadPrevious = existsSync(target);
  if (hadPrevious) renameSync(target, backup);
  try {
    renameSync(staging, target);
    if (hadPrevious) rmSync(backup, { recursive: true, force: true });
  } catch (error) {
    if (!existsSync(target) && hadPrevious && existsSync(backup)) renameSync(backup, target);
    throw error;
  }
}

function toJson(result: AuditResult): unknown {
  return {
    name: result.name,
    company: result.company,
    mode: result.mode,
    date: result.date,
    operations: result.operations,
    resources: result.resources,
    auth: result.auth,
    tsCompile: result.tsCompile,
    pyCompile: result.pyCompile,
    packages: result.packages,
    findings: result.findings,
    normalization: normalizationJson(auditNormalizationRows(result)),
    scenarios: result.runs.map((run) => ({
      name: run.scenario,
      ok: run.report.ok,
      mismatches: run.report.mismatches.length,
    })),
    before: result.before,
    after: result.after,
    timeToFirstFindingMs: result.timeToFirstFindingMs,
    surfaceLag: result.surfaceLag?.map((lag) =>
      lag.mapping === "unavailable"
        ? {
            package: lag.package,
            language: lag.language,
            version: lag.version,
            mapping: "unavailable",
            reason: lag.reason,
          }
        : {
            package: lag.package,
            language: lag.language,
            version: lag.version,
            mapping: "available",
            covered: lag.covered,
            total: lag.total,
            uncovered: lag.uncovered,
          },
    ),
    durationMs:
      result.startedAt !== undefined && result.finishedAt !== undefined
        ? result.finishedAt - result.startedAt
        : undefined,
    waivedOmissions: result.waivedOmissions,
  };
}

function redactScenarioSource(text: string, extras: string[], extraKeys: string[] = []): string {
  const parsed = parseYaml(text) as unknown;
  const safe = redactValue(parsed, extras, extraKeys);
  return redactString(stringifyYaml(safe), extras).replace(/^(token:\s*).+$/gm, `$1${REDACTED}`);
}

function surfaceLagBullets(result: AuditResult): string[] {
  const lags = result.surfaceLag ?? [];
  if (!lags.length) return ["- No configured registry-backed published SDK mapping is available"];
  return lags.map((lag) => {
    if (lag.mapping === "unavailable") {
      return `- published client mapping unavailable (${lagLabel(lag)}): ${lag.reason}`;
    }
    const uncovered = lag.uncovered.length ? `; uncovered ${lag.uncovered.map((row) => `${row.method} ${row.path}`).join(", ")}` : "";
    return `- published client covers ${lag.covered} of ${lag.total} operations (${lagLabel(lag)})${uncovered}`;
  });
}

function renderSurfaceLag(result: AuditResult): string {
  const lags = result.surfaceLag ?? [];
  if (!lags.length) {
    return [
      "# Surface lag",
      "",
      "No configured registry-backed published SDK mapping is available.",
      "",
    ].join("\n");
  }
  const parts = ["# Surface lag", "", "Published clients versus the current spec. HTTP is still the oracle.", ""];
  for (const lag of lags) {
    parts.push(`## ${lag.package}`, "", formatSurfaceLag(lag).trimEnd(), "");
  }
  return `${parts.join("\n")}\n`;
}

function counts(findings: AuditFinding[]): Record<Severity, number> {
  const out: Record<Severity, number> = { critical: 0, high: 0, medium: 0, low: 0, informational: 0 };
  for (const finding of findings) out[finding.severity] += 1;
  return out;
}

export function classCounts(findings: AuditFinding[]): Record<FindingClass, number> {
  const out: Record<FindingClass, number> = { client: 0, spec: 0, harness: 0 };
  for (const finding of findings) out[finding.class] += 1;
  return out;
}

function publishedClientProducedWire(runs: ScenarioRun[]): boolean {
  return runs.some((run) =>
    run.report.observations.some((obs) => obs.surface !== "http" && Boolean(obs.wire && obs.wire.length > 0)),
  );
}

export function harnessCouldNotDrive(result: Pick<AuditResult, "findings" | "runs">): boolean {
  if (!result.findings.length) return false;
  if (!result.findings.every((finding) => finding.class === "harness")) return false;
  return !publishedClientProducedWire(result.runs);
}

/** Why an audit checked nothing, for `audit --require-live`, or undefined
 * when it ran at least one scenario against live HTTP with at least one client. */
export function auditCheckedNothing(result: Pick<AuditResult, "mode" | "runs">, config: Pick<AuditConfig, "clients" | "includeGenerated" | "scenarios">): string | undefined {
  const reasons: string[] = [];
  if (result.mode !== "live") reasons.push(`mode is ${result.mode ?? "unset"}, not live`);
  if (!config.scenarios) reasons.push("no scenarios are declared");
  if (!(config.clients ?? []).length && !config.includeGenerated) reasons.push("no clients are declared");
  if (!reasons.length && !result.runs.length) reasons.push("no scenario ran");
  if (!reasons.length) return undefined;
  return `audit checked nothing: ${reasons.join(", ")}. Declare mode: live, scenarios, and clients in lockstep.yaml, and pass --base-url, or drop --require-live.`;
}

export function formatAuditHeadline(result: Pick<AuditResult, "name" | "findings" | "runs" | "mode">): string {
  const lead = harnessCouldNotDrive(result)
    ? "harness could not drive this client"
    : `${result.findings.length} findings`;
  return `${result.name}: ${lead}, ${result.runs.length} scenarios, mode ${result.mode ?? "not set"}\n`;
}

function renderReadme(result: AuditResult): string {
  return [
    `# Lockstep audit: ${result.name}`,
    "",
    "This folder is the deliverable. Start at `EXECUTIVE.md`.",
    "",
    "- `EXECUTIVE.md` is the two-minute story.",
    "- `FINDINGS.md` is every mismatch, worst first, with its confidence.",
    "- `EXPLAIN.md` says why each finding has its severity and confidence, and lists every waived difference.",
    "- `normalization.md` is every normalization rule, what it removes, what it never hides, and each time it fired.",
    "- `findings/` is one file per finding, with expected, observed, and impact.",
    "- `matrix.md` is scenario × surface.",
    "- `surface-lag.md` is published-client coverage of the current spec.",
    "- `traces/` is the raw HTTP and client observations.",
    "- `regression-candidates.json` proposes cases only when runtime provenance is proven; otherwise it records why promotion is blocked.",
    "- `reproduce.sh` reruns the suite.",
    "- `ci/lockstep.yml` reruns published clients against independent live HTTP when regression CI inputs are configured.",
    "",
    "The API is the source of truth. Clients should agree with it.",
    "",
  ].join("\n");
}

function evidenceStatus(observation?: { ok?: boolean; status?: number; error?: string }): string {
  if (observation?.status !== undefined && observation.status !== null) return String(observation.status);
  if (observation && observation.ok === false) return "not observed";
  return "unknown";
}

function requestLine(url?: string, method?: string): string {
  if (!url) return method ?? "unrecorded";
  try {
    const parsed = new URL(url);
    return `${(method ?? "GET").toUpperCase()} ${parsed.pathname}${parsed.search}`;
  } catch {
    return `${method ?? "GET"} ${url}`;
  }
}

function findingEvidence(result: AuditResult, finding: AuditFinding): string {
  const run = findingRun(result, finding);
  const http = run?.report.observations.find((item) => item.surface === "http" && sameStep(item, finding));
  const client = run?.report.observations.find(
    (item) => sameStep(item, finding) &&
      (finding.clientId ? item.clientId === finding.clientId : item.label === finding.client || item.clientId === finding.client),
  );
  const lines = [
    "## Evidence",
    "",
    "| Surface | Request | Status | Result |",
    "| --- | --- | --- | --- |",
    `| HTTP | ${requestLine(http?.request?.url, http?.request?.method)} | ${evidenceStatus(http)} | ${http?.ok ? "ok" : "fail"} |`,
    `| ${finding.client} | ${requestLine(client?.request?.url, client?.request?.method)} | ${evidenceStatus(client)} | ${client?.ok ? "ok" : "fail"} |`,
    "",
    `Cause: ${finding.cause}`,
    "",
    `Confidence: ${finding.confidence}${finding.confidenceReasons?.length ? `: ${finding.confidenceReasons.join("; ")}` : ""}. Predicted spec diffs are not this table.`,
    "",
  ];
  return lines.join("\n");
}

export function renderExecutive(result: AuditResult): string {
  const tally = counts(result.findings);
  const classes = classCounts(result.findings);
  const neverDrove = harnessCouldNotDrive(result);
  const top = result.findings[0];
  const tested = result.runs.length;
  const clients = new Set(result.runs.flatMap((run) => run.report.observations.map((item) => item.label ?? item.surface)));
  return [
    `# ${result.name}`,
    "",
    `API client conformance audit. ${result.date}. Mode: ${result.mode}.`,
    "",
    "## What we tested",
    "",
    `- API: ${result.ir.name} ${result.ir.version}. ${result.operations} operations, ${result.resources} resources, auth ${result.auth}`,
    `- Scenarios: ${tested}`,
    `- Surfaces: ${[...clients].join(", ") || "inventory only"}`,
    ...(result.packages.length
      ? result.packages.map((pkg) => `- Package: ${pkg.ecosystem} ${pkg.name} ${pkg.version ?? pkg.error ?? ""}`)
      : []),
    ...(result.timeToFirstFindingMs !== undefined
      ? [`- Time to first finding: ${result.timeToFirstFindingMs}ms (machine time after the run started)`]
      : []),
    "",
    "## What we found",
    "",
    ...(neverDrove
      ? ["- harness could not drive this client"]
      : [`- ${classes.client} client/API mismatches`]),
    `- ${classes.client} client, ${classes.spec} spec, ${classes.harness} harness`,
    `- ${tally.critical} critical, ${tally.high} high, ${tally.medium} medium, ${tally.low} low, ${tally.informational} informational`,
    ...surfaceLagBullets(result),
    "",
    top
      ? [
          "## Highest severity",
          "",
          `${top.severity} · ${top.title}`,
          "",
          findingEvidence(result, top),
          `Impact: ${top.impact}`,
          "",
          `Detail: findings/${top.id.toLowerCase()}.md`,
          "",
        ].join("\n")
      : "No behavioral mismatches on the scenarios we ran.\n",
    "## What this is not",
    "",
    "This is not a claim that Lockstep prevents all SDK drift.",
    "We compare live HTTP to the clients we executed.",
    "A predicted spec diff is not an observed runtime failure.",
    "We do not discover undocumented paths, and we do not type-check.",
    "",
    "## Recommended plan",
    "",
    neverDrove
      ? "Do not treat these as client defects. The harness could not drive this client.\n"
      : result.findings.length
        ? [
            "P0. Fix critical and high findings. Rerun the suite.",
            "P1. Keep the leftover `ci/lockstep.yml` in the client repo.",
            "P2. Add scenarios for the next release, not more languages.",
            "",
          ].join("\n")
        : "Keep the suite in CI. Add scenarios when the API changes.\n",
  ].join("\n");
}

function renderFindings(result: AuditResult): string {
  if (!result.findings.length) return "# Findings\n\nNone on the executed scenarios.\n";
  const lines = ["# Findings", "", "Worst first.", ""];
  for (const finding of result.findings) {
    lines.push(`## ${finding.id} ${finding.title}`);
    lines.push("");
    lines.push(`Severity: ${finding.severity}`);
    lines.push(`Class: ${finding.class}`);
    lines.push(`Client: ${finding.client}`);
    lines.push(`Step: ${finding.step}`);
    lines.push(`Confidence: ${finding.confidence}${finding.confidenceReasons?.length ? ` (${finding.confidenceReasons.join("; ")})` : ""}`);
    lines.push(`Cause: ${finding.cause}`);
    lines.push(`Impact: ${finding.impact}`);
    lines.push("");
    lines.push("```");
    lines.push(`expected: ${JSON.stringify(finding.expected)}`);
    lines.push(`observed: ${JSON.stringify(finding.observed)}`);
    lines.push("```");
    lines.push("");
  }
  return lines.join("\n");
}

function sameStep(item: { step: string; stepId?: string; operationId?: string }, finding: AuditFinding): boolean {
  if (finding.stepId && item.stepId) {
    return item.stepId === finding.stepId && item.operationId === finding.operationId;
  }
  return item.step === finding.step;
}

function findingMismatch(run: ScenarioRun, finding: AuditFinding): Mismatch | undefined {
  return run.report.mismatches.find((item) =>
    sameStep(item, finding) &&
    item.cause === finding.cause &&
    (!finding.clientId || !item.clientId || item.clientId === finding.clientId),
  );
}

function findingRun(result: AuditResult, finding: AuditFinding): ScenarioRun | undefined {
  if (finding.scenarioId) {
    const byId = result.runs.find((item) => item.scenarioId === finding.scenarioId);
    if (byId) return byId;
  }
  return result.runs.find((item) => findingMismatch(item, finding));
}

function renderFinding(finding: AuditFinding, result: AuditResult): string {
  const run = findingRun(result, finding);
  const mismatch = run ? findingMismatch(run, finding) : undefined;
  const pretty = run && mismatch ? formatFailures({ ...run.report, mismatches: [mismatch] }) : "";
  return [
    `# ${finding.id} ${finding.title}`,
    "",
    `| Field | Value |`,
    `| --- | --- |`,
    `| Severity | ${finding.severity} |`,
    `| Class | ${finding.class} |`,
    `| Client | ${finding.client} |`,
    `| Step | ${finding.step} |`,
    `| Confidence | ${finding.confidence} |`,
    ...(finding.severityReason ? [`| Why this severity | ${finding.severityReason} |`] : []),
    "",
    ...(finding.confidenceReasons?.length
      ? ["## Confidence", "", ...finding.confidenceReasons.map((reason) => `- ${reason}`), ""]
      : []),
    "## Cause",
    "",
    finding.cause,
    "",
    findingEvidence(result, finding).replace("## Evidence", "## HTTP vs client"),
    "",
    "## Impact",
    "",
    finding.impact,
    "",
    "## Expected (HTTP)",
    "",
    "```json",
    JSON.stringify(finding.expected, null, 2),
    "```",
    "",
    "## Observed",
    "",
    "```json",
    JSON.stringify(finding.observed, null, 2),
    "```",
    "",
    pretty ? `## Diff\n\n\`\`\`\n${pretty.trim()}\n\`\`\`\n` : "",
    "## Reproduction",
    "",
    "```bash",
    finding.reproduce,
    "```",
    "",
  ].join("\n");
}

function renderMatrix(result: AuditResult): string {
  const lines = ["# Conformance matrix", "", "| Scenario | HTTP | Result | Failures |", "| --- | --- | --- | --- |"];
  for (const run of result.runs) {
    const http = run.report.observations.find((item) => item.surface === "http");
    lines.push(
      `| ${run.scenario} | ${http?.ok ? "ok" : "fail"} | ${run.report.ok ? "PASS" : "FAIL"} | ${run.report.mismatches.map((item) => item.cause).join("; ") || ""} |`,
    );
  }
  if (!result.runs.length) lines.push("| (static mode) | | | |");
  return `${lines.join("\n")}\n`;
}

function renderInventory(result: AuditResult, specText: string): string {
  return [
    "# Inventory",
    "",
    `| Item | Value |`,
    `| --- | --- |`,
    `| API | ${result.ir.name} ${result.ir.version} |`,
    `| OpenAPI | ${result.ir.source.openapi} |`,
    `| Operations | ${result.operations} |`,
    `| Resources | ${result.resources} |`,
    `| Auth | ${result.auth} |`,
    `| Spec sha256 | ${sha256(specText)} |`,
    `| Spec bytes | ${specText.length} |`,
    "",
    ...(result.waivedOmissions?.length
      ? [
        "## Waived omissions",
        "",
        "Named by overlay waiveOmissions. The audit ran without them.",
        "",
        ...result.waivedOmissions.map((row) => `- ${row}`),
        "",
      ]
      : []),
    "## Resources",
    "",
    ...result.ir.resources.flatMap((resource) => [
      `### ${resource.name}`,
      "",
      ...resource.operations.map((op) => `- \`${op.method.toUpperCase()} ${op.path}\` ${op.id}`),
      "",
    ]),
  ].join("\n");
}

function renderClients(result: AuditResult, config: AuditConfig): string {
  const lines = [
    "# Clients",
    "",
    "Your API is the source of truth. Your clients should agree with it.",
    "",
    config.includeGenerated
      ? "Generated TypeScript and Python were executed against HTTP because `includeGenerated` is true."
      : "Generated clients are a compile check only. They were not compared to HTTP.",
    "",
    "| Client | Kind | Reality |",
    "| --- | --- | --- |",
    `| Generated TypeScript | compiler smoke | ${result.tsCompile ? "compiled" : "compile failed"} |`,
    `| Generated Python | compiler smoke | ${result.pyCompile ? "compiled" : "compile failed"} |`,
  ];
  for (const client of config.clients ?? []) {
    const failed = result.findings.filter((finding) => finding.client === client.label).length;
    lines.push(
      `| ${client.label} | ${client.kind} ${client.version ?? ""} | ${failed ? `${failed} mismatches` : result.runs.length ? "agreed with HTTP" : "not executed"} |`,
    );
  }
  if (result.packages.length) {
    lines.push("", "## Published package dates", "");
    lines.push("| Ecosystem | Package | Version | Released |");
    lines.push("| --- | --- | --- | --- |");
    for (const pkg of result.packages) {
      lines.push(`| ${pkg.ecosystem} | ${pkg.name} | ${pkg.version ?? pkg.error ?? ""} | ${pkg.released ?? ""} |`);
    }
  }
  return `${lines.join("\n")}\n`;
}

function renderReproduce(config: AuditConfig): string {
  const hint = portableConfigHint(config.sourcePath);
  const envName = config.tokenEnv ?? "LOCKSTEP_TOKEN";
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(envName)) throw new Error("audit tokenEnv must be a shell-safe environment variable name");
  return `#!/bin/sh
set -eu
# Rerun this audit against a live base URL.
# Token comes from ${envName}. Do not put it on the command line.
# Usage: ${envName}=... ./reproduce.sh https://sandbox.example.com [config]
BASE="\${1:?base url}"
CONFIG="\${2:-}"
if [ -z "$CONFIG" ]; then CONFIG=${shellQuote(hint)}; fi
: "\${${envName}:?set ${envName}}"
pnpm lockstep audit --config "$CONFIG" --base-url "$BASE" --out ./lockstep-audit
`;
}

function portableConfigHint(sourcePath?: string): string {
  if (!sourcePath) return "lockstep.yaml";
  const fromCwd = relative(process.cwd(), sourcePath);
  if (fromCwd && fromCwd !== ".." && !fromCwd.startsWith(`..${sep}`) && !isAbsolute(fromCwd)) return fromCwd;
  return basename(sourcePath);
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}

export function renderHtml(result: AuditResult): string {
  const tally = counts(result.findings);
  const top = result.findings[0];
  const rows = result.runs
    .map((run) => {
      const klass = run.report.ok ? "pass" : "fail";
      return `<tr class="${klass}"><td>${escape(run.scenario)}</td><td>${run.report.ok ? "PASS" : "FAIL"}</td><td>${escape(run.report.mismatches.map((item) => item.cause).join("; "))}</td></tr>`;
    })
    .join("");
  const findingBlocks = result.findings
    .map(
      (finding) => `<article class="finding ${finding.severity}">
  <p class="sev">${finding.severity} · ${escape(finding.id)}</p>
  <h3>${escape(finding.title)}</h3>
  <p>${escape(finding.cause)}</p>
  <pre>HTTP  ${escape(JSON.stringify(finding.expected))}
CLIENT ${escape(JSON.stringify(finding.observed))}</pre>
  <p class="impact">${escape(finding.impact)}</p>
</article>`,
    )
    .join("\n");
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Lockstep audit · ${escape(result.name)}</title>
  <style>
    :root { --ink:#1f1f1f; --muted:#6f6f6f; --seam:#d8d8d8; --canvas:#fdfdfd; --danger:#a5341e; --ok:#2f6340; --soft:#f1f1f1; }
    * { box-sizing: border-box; }
    body { margin:0; background:var(--canvas); color:var(--ink); font:16px/1.5 ui-sans-serif, system-ui, sans-serif; }
    header, main, footer { max-width: 880px; padding: 32px 24px; }
    h1,h2,h3 { font-weight:600; letter-spacing:-0.03em; }
    h1 { font-size: 40px; margin: 0 0 8px; }
    .muted { color: var(--muted); }
    .nums { display:grid; grid-template-columns:repeat(4,1fr); border:1px solid var(--seam); }
    .nums div { padding:16px; border-right:1px solid var(--seam); }
    .nums div:last-child { border-right:0; }
    .num { font-size:32px; margin:0; font-variant-numeric:tabular-nums; }
    table { width:100%; border-collapse:collapse; }
    th,td { text-align:left; padding:8px; border-bottom:1px solid var(--seam); }
    tr.fail td { color: var(--danger); }
    tr.pass td:nth-child(2) { color: var(--ok); }
    .finding { border-top:1px solid var(--seam); padding:20px 0; }
    .sev { text-transform:uppercase; letter-spacing:0.06em; font-size:12px; color:var(--muted); }
    .critical .sev { color: var(--danger); }
    pre { background:var(--soft); padding:12px; overflow:auto; }
    footer { color:var(--muted); border-top:1px solid var(--seam); }
  </style>
</head>
<body>
  <header>
    <p class="muted">LOCKSTEP · API CLIENT CONFORMANCE AUDIT</p>
    <h1>${escape(result.name)}</h1>
    <p class="muted">${escape(result.company ?? "Reference environment")} · ${result.date} · ${result.mode}</p>
    <div class="nums">
      <div><p class="num">${result.findings.length}</p><p class="muted">findings</p></div>
      <div><p class="num">${tally.critical}</p><p class="muted">critical</p></div>
      <div><p class="num">${tally.high}</p><p class="muted">high</p></div>
      <div><p class="num">${result.runs.length}</p><p class="muted">scenarios</p></div>
    </div>
  </header>
  <main>
    <h2>Executive</h2>
    <p>${
      top
        ? escape(`${top.severity.toUpperCase()}: ${top.title}. ${top.cause}`)
        : result.mode === "static"
          ? "Static inventory only. No live HTTP."
          : "No mismatches on the executed scenarios."
    }</p>
    <h2>Conformance matrix</h2>
    <table>
      <thead><tr><th>Scenario</th><th>Result</th><th>Difference</th></tr></thead>
      <tbody>${rows || "<tr><td colspan=3>Static mode. No scenarios executed.</td></tr>"}</tbody>
    </table>
    <h2>Surface lag</h2>
    ${
      result.surfaceLag?.length
        ? result.surfaceLag
            .map(
              (lag) =>
                lag.mapping === "unavailable"
                  ? `<p>${escape(`published client mapping unavailable (${lagLabel(lag)}): ${lag.reason}`)}</p>`
                  : `<p>${escape(`published client covers ${lag.covered} of ${lag.total} operations (${lagLabel(lag)})`)}</p>${
                      lag.uncovered.length
                        ? `<ul>${lag.uncovered.map((row) => `<li>${escape(`${row.method} ${row.path} ${row.operationId}`)}</li>`).join("")}</ul>`
                        : ""
                    }`,
            )
            .join("")
        : "<p class='muted'>No configured registry-backed published SDK mapping is available.</p>"
    }
    <h2>Findings</h2>
    ${findingBlocks || "<p class='muted'>None.</p>"}
    <h2>Recommended plan</h2>
    <ol>
      <li>Fix critical findings first.</li>
      <li>Rerun <code>reproduce.sh</code> until the matrix is green.</li>
      <li>Keep <code>ci/lockstep.yml</code> in the client repository.</li>
    </ol>
  </main>
  <footer>
    <p>HTTP is the oracle. Compile success is not conformance.</p>
  </footer>
</body>
</html>
`;
}

function escape(value: string | undefined | null): string {
  // A finding whose client never executed has no expected/observed; render blanks, not a crash.
  return String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function summarizeMismatches(mismatches: Mismatch[]): string {
  return mismatches.map((item) => `${item.step}: ${item.cause}`).join("; ");
}
