/**
 * lockstep audit, on the evidence engine (DESIGN 4.12).
 *
 *   config     lockstep.yaml or audit.json: the spec, the clients, the scenarios
 *   clients    each configured client is a subject behind its adapter (src/subjects/adapter.ts);
 *              `includeGenerated` adds the generated TypeScript and Python kit subjects
 *   scenarios  authored flows; with none, the engine plans its own
 *   target     --base-url (or mode: live with api.baseUrl) behind the admission policy, read-only
 *              unless `live.allowWrites` names the target's host; with no URL, the stand-in
 *   verdict    one, from `judgeRun`: kernel findings, one per cause
 *   folder     report.json, REPORT.md, report.html (renderAccessHtml), repro/
 *
 * No client process holds the real credential: subjects get the run's placeholder and the proxy
 * swaps it on requests it admits. Nothing written here may hold the secret; it is checked on write.
 */
import { randomBytes } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, parse, relative, resolve } from "node:path";
import { formatSurfaceLag, installedPackageVersion, registryEntriesFor, surfaceLag, type AdaptRegistry, type SurfaceLag } from "./adapt.js";
import { loadReviewedRegistry } from "./adapt/registry.js";
import type { Difference } from "./audit-difference.js";
import type { CaseInput } from "./cases/types.js";
import type { Contract } from "./contract/types.js";
import { callKey, normalizedRow, readRunDir } from "./engine/evidence.js";
import { planCheck } from "./engine/plan.js";
import { judgeRun } from "./engine/rejudge.js";
import { bindInput, resolveValue, runCheck, teardownRun } from "./engine/run.js";
import type { CallRow, CheckOptions, CheckPlan, JudgeFacts, RunManifest } from "./engine/types.js";
import type { Finding } from "./findings/types.js";
import type { FlowStep } from "./flows/types.js";
import { toLegacyIr } from "./graph/legacy.js";
import type { FindingClass } from "./harness.js";
import type { ApiIR } from "./ir.js";
import { overlayFromUnknown, type SpecOverlay } from "./overlay.js";
import type { PackageVersion } from "./packages.js";
import { parsePythonFloor } from "./python-floor.js";
import { defaultRuntime } from "./runtime/bootstrap.js";
import type { RuntimeContext } from "./runtime/context.js";
import { parseScenarioDoc, type Scenario, type ScenarioDoc, type ScenarioRun } from "./scenario.js";
import type { Severity } from "./severity.js";
import { parseYaml, stringifyYaml } from "./source/yaml.js";
import { PAGINATION_NOT_COMPARED, adapterSubject, classClientRef, type AdapterRef, type ClassClient } from "./subjects/adapter.js";
import { CONTROL_ID } from "./subjects/control.js";
import type { KitSubject, KitSubjectId, SubjectCall, SubjectId, SubjectSpec } from "./subjects/types.js";
import { SURFACE_MANIFEST_V2_FILE } from "./surface/manifest.js";
import { closeLedger, openLedger } from "./targets/ledger.js";
import { liveTarget } from "./targets/live.js";
import { PLACEHOLDER_PREFIX, refusedReason } from "./targets/policy.js";
import { makePlaceholders, startProxy } from "./targets/proxy.js";
import { standInTarget } from "./targets/standin.js";
import type { BudgetState, EvidenceRecord, PlaceholderMap, Target, TeardownReport } from "./targets/types.js";
import { explainCode } from "./verdict/explain.js";
import { TEARDOWN_FILE, buildAccessReport, renderAccessHtml, renderAccessText } from "./verdict/report.js";
import type { Verdict } from "./verdict/types.js";
import { exitCodeOf } from "./verdict/verdict.js";

export type AuditMode = "static" | "replay" | "live";

/** One client of an audit config: a client class file that wraps an SDK, or a generated kit. */
export interface AuditClient {
  id: string;
  label: string;
  language: "ts" | "py";
  path: string;
  className: string;
  kind: "generated" | "published";
  package?: string;
  version?: string;
  released?: string;
  callStyle?: "lockstep" | "kwargs";
  pythonRuntime?: string;
  /**
   * What the client class is known to do, when its file has no `capabilities` export of its own:
   * whether it returns the API's body with the same keys, sends every field it is given, and has a
   * pager. Without either, returned values and page walks are not compared.
   */
  capabilities?: { pager?: "walks" | "first-page" | "unknown"; responseMap?: "identity" | "key-normalized" | "unknown"; bodyComplete?: boolean };
  provenance?:
    /** installedFrom: an exact registry release lockstep adapt installed into this folder. */
    | { ecosystem: "local"; artifact: string; installedFrom?: "pypi" | "npm" }
    | { ecosystem: "npm" | "pypi"; lockfile: string; artifact: string; metadata: string; integrity: string };
}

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
  clients?: AuditClient[];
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
  /** `live.allowWrites`: hosts a live audit may write to. Without the target's host here the run sends only GET and HEAD. */
  live?: { allowWrites?: string[] };
}

/* ------------------------------------------------------------------------------------------------
 * The report shapes of audit before the engine. Types only, kept for src/regression.ts,
 * src/audit-explain.ts and the legacy finding adapter until the delete stage removes them.
 * ---------------------------------------------------------------------------------------------- */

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
  confidenceReasons?: string[];
  severityReason?: string;
  difference?: Difference;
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
  waivedOmissions?: string[];
}

/* ----------------------------------------------------------------------------------------- config */

function unavailableSurfaceLag(client: AuditClient, packageName: string, reason: string): SurfaceLag {
  return { package: packageName, language: client.language, version: client.version, mapping: "unavailable", reason };
}

export function configuredAuditSurfaceLag(ir: ApiIR, clients: AuditClient[], registry: AdaptRegistry): SurfaceLag[] {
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
      rows.push(unavailableSurfaceLag(client, packageName, "audit client is a local artifact with no registry-attributable package"));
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
      rows.push(unavailableSurfaceLag(client, packageName, `reviewed mapping version ${mappedVersion} does not match audited version ${client.version}`));
      continue;
    }
    rows.push(surfaceLag(ir, entry.mappings, entry.package, entry.language, client.version));
  }
  return rows;
}

const TOKEN_ENV = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function loadAuditConfig(path: string): AuditConfig {
  const text = readFileSync(path, "utf8");
  const raw = (path.endsWith(".json") ? JSON.parse(text) : parseYaml(text)) as Omit<AuditConfig, "redactExtraKeys" | "live"> & {
    api?: { spec?: string; baseUrl?: string; tokenEnv?: string; headers?: Record<string, string> };
    redactExtraKeys?: unknown;
    live?: unknown;
    audit?: { live?: unknown };
  };
  const root = dirname(resolve(path));
  const spec = raw.api?.spec ?? raw.spec;
  if (!spec) throw new Error("audit config needs spec or api.spec");
  const configuredTokenEnv = raw.api?.tokenEnv ?? raw.tokenEnv;
  const tokenEnv = configuredTokenEnv ?? "LOCKSTEP_TOKEN";
  if (!TOKEN_ENV.test(tokenEnv)) throw new Error("audit tokenEnv must be a shell-safe environment variable name");
  if (raw.redactExtraKeys !== undefined && (!Array.isArray(raw.redactExtraKeys) || raw.redactExtraKeys.some((key) => typeof key !== "string" || !key.trim()))) {
    throw new Error("audit redactExtraKeys must be an array of non-empty strings");
  }
  const live = (raw.audit?.live ?? raw.live) as { allowWrites?: unknown } | undefined;
  if (live?.allowWrites !== undefined && (!Array.isArray(live.allowWrites) || live.allowWrites.some((host) => typeof host !== "string" || !host.trim()))) {
    throw new Error("audit live.allowWrites must be an array of host names");
  }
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
    redactExtraKeys: raw.redactExtraKeys as string[] | undefined,
    scenarios: raw.scenarios ? resolve(root, raw.scenarios) : undefined,
    includeGenerated: raw.includeGenerated === true,
    live: live?.allowWrites ? { allowWrites: live.allowWrites as string[] } : undefined,
    clients: (raw.clients ?? []).map((client) => {
      if (client.pythonRuntime !== undefined && typeof client.pythonRuntime !== "string") throw new Error(`audit client ${client.id} pythonRuntime must be a Python minor version string`);
      if (typeof client.pythonRuntime === "string" && !/^3\.(?:9|1[0-4])$/.test(client.pythonRuntime)) throw new Error(`audit client ${client.id} pythonRuntime must be an exact minor from 3.9 through 3.14`);
      if (client.language !== "py" && client.pythonRuntime !== undefined) throw new Error(`audit client ${client.id} sets pythonRuntime but is not Python`);
      let pythonRuntime: string | undefined;
      if (client.language === "py" && client.pythonRuntime !== undefined) {
        try {
          pythonRuntime = parsePythonFloor(client.pythonRuntime).text;
        } catch (error) {
          throw new Error(`audit client ${client.id} has invalid pythonRuntime: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      return {
        ...client,
        path: resolve(root, client.path),
        pythonRuntime,
        provenance: client.provenance?.ecosystem === "local"
          ? { ...client.provenance, artifact: resolve(root, client.provenance.artifact) }
          : client.provenance
            ? { ...client.provenance, lockfile: resolve(root, client.provenance.lockfile), artifact: resolve(root, client.provenance.artifact), metadata: resolve(root, client.provenance.metadata) }
            : undefined,
      };
    }),
    overlay: overlayFromUnknown(raw.overlay),
  };
}

const SCENARIO_FILE = /\.(ya?ml|json)$/;

export function loadScenarios(target: string): ScenarioDoc {
  if (SCENARIO_FILE.test(target)) return parseScenarioDoc(readFileSync(target, "utf8"));
  const scenarios: Scenario[] = [];
  let name: string | undefined;
  let token: string | undefined;
  for (const file of readdirSync(target).filter((entry) => SCENARIO_FILE.test(entry)).sort()) {
    const doc = parseScenarioDoc(readFileSync(join(target, file), "utf8"));
    name ??= doc.name;
    token ??= doc.token;
    scenarios.push(...doc.scenarios);
  }
  return { name, token, scenarios };
}

/* ------------------------------------------------------------------------------------ the clients */

/** The latest release the metadata file of a registry install names (npm packument or PyPI JSON), when it is on disk. */
function latestOnDisk(client: AuditClient): SubjectSpec["latest"] {
  const provenance = client.provenance;
  if (!client.version || !provenance || provenance.ecosystem === "local" || !existsSync(provenance.metadata)) return undefined;
  try {
    const metadata = JSON.parse(readFileSync(provenance.metadata, "utf8")) as { "dist-tags"?: { latest?: unknown }; info?: { version?: unknown } };
    const latest = metadata["dist-tags"]?.latest ?? metadata.info?.version;
    return typeof latest === "string" && latest ? { version: latest, isLatest: latest === client.version } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The version a client's SDK declares on disk, for a config entry that names none: the installed
 * package's own metadata (package.json, a dist-info folder), else the `__version__` string of a
 * Python package folder. Only for the report; a reviewed mapping is still matched by the config's version.
 */
function versionOnDisk(client: AuditClient): string | undefined {
  const artifact = client.provenance?.artifact;
  if (client.version !== undefined || !client.package || !artifact) return client.version;
  const declared = installedPackageVersion(artifact, client.package, client.language);
  if (declared || client.language !== "py") return declared;
  for (const file of [join(artifact, client.package, "__init__.py"), join(artifact, "__init__.py")]) {
    if (!existsSync(file)) continue;
    const found = /^__version__\s*=\s*["']([^"'\s]+)["']\s*$/m.exec(readFileSync(file, "utf8"));
    if (found) return found[1];
  }
  return undefined;
}

function ecosystemOf(client: AuditClient): "npm" | "pypi" {
  const provenance = client.provenance;
  if (provenance && provenance.ecosystem !== "local") return provenance.ecosystem;
  return provenance?.installedFrom ?? (client.language === "py" ? "pypi" : "npm");
}

/** Finding.subject of a configured client: "sdk:npm:<package>", or "sdk:<id>" for one that names no package. */
export function clientFindingSubject(client: AuditClient): string {
  return client.package ? `sdk:${ecosystemOf(client)}:${client.package}` : `sdk:${client.id}`;
}

function classClientOf(client: AuditClient, headers: Record<string, string>): ClassClient {
  const artifact = client.language === "py" && client.kind === "published" ? client.provenance?.artifact : undefined;
  const own = dirname(client.path);
  const fromArtifact = artifact !== undefined ? relative(artifact, own) : "";
  const inside = artifact !== undefined && fromArtifact !== "" && !fromArtifact.startsWith("..") && !isAbsolute(fromArtifact);
  const latest = latestOnDisk(client);
  return {
    id: client.id,
    language: client.language,
    path: client.path,
    className: client.className,
    ...(client.callStyle ? { callStyle: client.callStyle } : {}),
    ...(client.pythonRuntime ? { pythonRuntime: client.pythonRuntime } : {}),
    ...(artifact ? { pythonPath: inside ? [own, artifact] : [artifact] } : {}),
    headers,
    source: client.kind === "published" ? "published" : "committed",
    findingSubject: clientFindingSubject(client),
    ...(versionOnDisk(client) !== undefined ? { version: versionOnDisk(client)! } : {}),
    ...(latest ? { latest } : {}),
    ...(client.capabilities ? { capabilities: client.capabilities } : {}),
  };
}

/** The adapter ref of every client class file, written into the runtime's scratch. */
export function clientRefs(clients: readonly AuditClient[], headers: Record<string, string>, contract: Contract, runtime: RuntimeContext): AdapterRef[] {
  const scratch = runtime.workspace.scratch("audit-adapters");
  return clients.map((client) => classClientRef(classClientOf(client, headers), contract, scratch));
}

/** The report row of every configured client: who it is, its version, and whether it started. */
export function clientRows(clients: readonly AuditClient[], unloaded: ReadonlyArray<{ subject: SubjectId; detail: string }>, inKit: (client: AuditClient) => boolean = () => false): AuditClientRow[] {
  const failed = new Map(unloaded.map((row) => [row.subject, row]));
  return clients.map((client) => {
    const latest = latestOnDisk(client);
    return {
      id: client.id, label: client.label, language: client.language, kind: client.kind,
      findingSubject: inKit(client) ? (client.language === "py" ? "sdk:python" : "sdk:typescript") : clientFindingSubject(client),
      ...(client.package ? { package: client.package } : {}),
      ...(versionOnDisk(client) !== undefined ? { version: versionOnDisk(client)! } : {}),
      ...(latest ? { latest } : {}),
      loaded: !failed.has(client.id),
      ...(failed.has(client.id) ? { detail: failed.get(client.id)!.detail } : {}),
    };
  });
}

/* --------------------------------------------------------------------------------------------------
 * Clients beside the engine's own subjects.
 *
 * WORKAROUND, to be removed: `runCheck` starts only the control and kit subjects, and takes no other
 * subject. Until it does (the change request is in the stage report), the clients run here, after
 * `runCheck`, against the same kind of target and policy: each client is asked for exactly the calls
 * the control made (the inputs are read from the control's rows, so nothing is generated twice), a
 * value an earlier step returned is taken from the client's own answer, and the rows are judged
 * together with the control's by `judgeRun`. Planted faults are not replayed for clients.
 * ------------------------------------------------------------------------------------------------ */

export interface ClientRun {
  verdict: Verdict;
  /** Page walks a client could not be asked for, per client. */
  notCompared: Array<{ subject: SubjectId; walks: number }>;
  /** Clients that did not start, with the host's words. */
  unloaded: Array<{ subject: SubjectId; reason: string; detail: string }>;
}

type NotRun = Extract<CallRow["result"], { kind: "not-provable" }>;
const NO_INPUT: CaseInput = { path: {}, query: {}, headers: {}, cookies: {} };
const NO_VALUE: NotRun = { kind: "not-provable", reason: "needs-value", detail: "an earlier step of the flow returned no value for this call" };

function answered(records: readonly EvidenceRecord[]): EvidenceRecord | undefined {
  return [...records].reverse().find((record) => record.exchange.response !== undefined && refusedReason(record.exchange) === undefined);
}

function readTeardown(file: string): TeardownReport | undefined {
  if (!existsSync(file)) return undefined;
  const parsed = JSON.parse(readFileSync(file, "utf8")) as TeardownReport;
  return { removed: parsed.removed, failed: parsed.failed, skipped: parsed.skipped };
}

export async function runWithClients(plan: CheckPlan, options: CheckOptions, refs: readonly AdapterRef[], runtime: RuntimeContext): Promise<ClientRun> {
  const first = await runCheck(plan, options, runtime);
  if (refs.length === 0 || first.result === "cannot-judge") return { verdict: first, notCompared: [], unloaded: [] };
  if (plan.target.kind === "replay") throw new Error("a recording cannot be replayed to configured clients");
  const contract = plan.contract;
  const base = readRunDir(plan.runDir);
  const facts = base.manifest.judge as JudgeFacts;
  const live = plan.target.kind === "live" ? plan.target : undefined;
  const redact = (text: string): string => runtime.creds.redact(text);
  const dir = join(plan.runDir, "clients");
  mkdirSync(dir, { recursive: true });

  const target: Target = live ? liveTarget(live, runtime) : standInTarget(contract, { seed: plan.seed, pageSize: 2 });
  const ledger = openLedger(dir);
  // One budget for the whole audit: the clients start where the control stopped.
  const budget: BudgetState = { sent: base.manifest.requests.sent, startedMs: runtime.now().getTime(), lastSentMs: 0 };
  let placeholder: PlaceholderMap = new Map();
  let token: string | undefined;
  if (live && live.credentials.length > 0) {
    token = `${PLACEHOLDER_PREFIX}${randomBytes(16).toString("hex")}`;
    placeholder = new Map([[token, { credential: live.credentials[0]!.env, placements: [...makePlaceholders(live.credentials, contract).values()].flatMap((entry) => entry.placements) }]]);
  }
  const controlRows = new Map<string, CallRow>();
  for (const row of base.rows) if (row.kind === "call" && row.subject === CONTROL_ID) controlRows.set(row.callId, row);

  const rows: CallRow[] = [];
  const records = new Map<string, EvidenceRecord[]>();
  const requests = { sent: base.manifest.requests.sent, refused: base.manifest.requests.refused, byMethod: { ...base.manifest.requests.byMethod } };
  const closers: Array<() => Promise<unknown> | unknown> = [() => target.close()];
  const subjects: KitSubject[] = [];
  const unloaded: ClientRun["unloaded"] = [];
  type Meta = Pick<CallRow, "callId" | "phase"> & Partial<Pick<CallRow, "caseId" | "flow">>;

  /** One call of one client: the row, its records, and the answer a later step may read a value from. */
  const put = async (subject: KitSubject, call: Omit<SubjectCall, "callId" | "script">, from: CallRow | undefined, meta: Meta & Pick<CallRow, "built">, script?: SubjectCall["script"]): Promise<EvidenceRecord | undefined> => {
    let result;
    try {
      result = await subject.invoke({ ...call, callId: meta.callId, ...(script ? { script } : {}) });
    } catch (error) {
      result = { kind: "not-provable" as const, reason: "load-failed" as const, detail: error instanceof Error ? error.message : String(error) };
    }
    const made = result.kind === "ran" ? result.records : [];
    rows.push(normalizedRow({
      kind: "call", subject: subject.spec.id, ...meta, call: { ...call, callId: meta.callId },
      result: result.kind === "ran" ? { kind: "ran", outcome: result.outcome, ms: result.ms } : result,
      ...(from?.control && !facts.target.deterministic ? { control: from.control } : {}),
      ...(from?.withoutCredential ? { withoutCredential: true } : {}),
    }));
    records.set(callKey(subject.spec.id, meta.callId), JSON.parse(JSON.stringify(made)) as EvidenceRecord[]);
    for (const record of made) {
      if (!record.admitted) requests.refused += 1;
      else {
        requests.sent += 1;
        const method = record.exchange.request.method.toUpperCase();
        requests.byMethod[method] = (requests.byMethod[method] ?? 0) + 1;
      }
    }
    return answered(made);
  };
  const skip = (subject: KitSubject, step: FlowStep, meta: Meta, result: NotRun): void => {
    rows.push(normalizedRow({ kind: "call", subject: subject.spec.id, ...meta, call: { callId: meta.callId, operationKey: step.operationKey, input: NO_INPUT, mode: step.mode }, built: { invented: [], fromExample: [], fromPool: [] }, result }));
  };

  const drive = async (subject: KitSubject): Promise<void> => {
    for (const one of plan.cases.cases) {
      const callId = `case:${one.id}`;
      await put(subject, { operationKey: one.operationKey, input: one.input, mode: one.mode }, controlRows.get(callId), { callId, phase: "case", caseId: one.id, built: one.built }, live ? undefined : one.respond);
    }
    for (const flow of plan.flows.flows) {
      const steps: Array<{ step: FlowStep; phase: CallRow["phase"] }> = [...flow.steps.map((step) => ({ step, phase: "flow" as const })), ...flow.teardown.map((step) => ({ step, phase: "teardown" as const }))];
      const earlier: Array<EvidenceRecord | undefined> = [];
      const inputs: Array<CaseInput | undefined> = [];
      for (const [index, { step, phase }] of steps.entries()) {
        earlier[index] = undefined;
        const meta: Meta = { callId: `${phase}:${flow.id}#${index + 1}`, phase, flow: { id: flow.id, step: index } };
        const from = controlRows.get(meta.callId);
        if (from?.result.kind === "not-provable") {
          skip(subject, step, meta, from.result);
          continue;
        }
        // The control makes no page walk; a walk step takes the input of the same operation's call before it.
        let input = from?.call.input ?? steps.map((other, at) => (at < index && other.step.operationKey === step.operationKey ? inputs[at] : undefined)).filter((found) => found !== undefined).pop();
        for (const [pointer, bound] of Object.entries(step.bind)) {
          const value = resolveValue(bound.value, earlier[bound.step]);
          input = input === undefined || value === undefined || value === null ? undefined : bindInput(input, pointer, value);
        }
        if (!input) {
          skip(subject, step, meta, NO_VALUE);
          continue;
        }
        inputs[index] = input;
        const call = { operationKey: step.operationKey, input, mode: step.mode, ...(from?.call.auth === false ? { auth: false as const } : {}) };
        earlier[index] = await put(subject, call, from, { ...meta, built: from?.built ?? { invented: [], fromExample: [], fromPool: Object.keys(step.bind) } });
      }
    }
  };

  let leftover = 0;
  try {
    const scratch = runtime.workspace.scratch("audit-hosts");
    for (const ref of refs) {
      const session = await startProxy({ target, contract, subject: ref.id, ...(live ? { policy: live.policy } : {}), ledger, budget, runtime, placeholder });
      closers.unshift(() => session.close());
      const subject = await adapterSubject(ref, { contract, session, runtime, scratch, goCacheDir: join(runtime.workspace.root, "go-hosts"), ...(token !== undefined ? { credential: token } : {}) });
      closers.unshift(() => subject.close());
      subjects.push(subject);
      const failure = subject.loadFailure();
      if (failure) unloaded.push({ subject: ref.id, reason: failure.reason, detail: failure.detail });
    }
    await Promise.all(subjects.map((subject) => drive(subject)));
    leftover = ledger.pending().length;
  } finally {
    for (const close of closers) await Promise.resolve().then(close).catch(() => undefined);
    closeLedger(ledger);
    // The transpiled copy of a .ts client sits next to its source; it never outlives the run.
    for (const ref of refs) for (const file of ref.temporary ?? []) rmSync(file, { force: true });
  }
  // What a client created and its flow did not remove: from the ledger, through the control, as check --teardown does.
  if (live && leftover > 0) {
    const mine = await teardownRun(dir, plan, runtime);
    const theirs = readTeardown(join(plan.runDir, TEARDOWN_FILE));
    const total: TeardownReport = { removed: mine.removed + (theirs?.removed ?? 0), failed: [...(theirs?.failed ?? []), ...mine.failed], skipped: mine.skipped + (theirs?.skipped ?? 0) };
    writeFileSync(join(plan.runDir, TEARDOWN_FILE), `${JSON.stringify(total, null, 2)}\n`);
  }

  const specs = subjects.map((subject) => subject.spec);
  const loaded = subjects.filter((subject) => subject.loadFailure() === undefined).map((subject) => subject.spec.id);
  const counted = [...facts.counted.filter((id) => id !== CONTROL_ID), ...loaded];
  const judge: JudgeFacts = {
    ...facts,
    subjects: [...facts.subjects, ...specs],
    counted: counted.length > 0 ? counted : [CONTROL_ID],
    ...(counted.length === 0 ? { cannotJudge: `no configured client could be loaded (${unloaded.map((row) => `${row.subject}: ${row.detail.split("\n")[0]}`).join("; ")})` } : {}),
  };
  const manifest: RunManifest = {
    ...base.manifest,
    subjects: [...base.manifest.subjects, ...specs.map((spec) => ({ id: spec.id, source: spec.source, findingSubject: spec.findingSubject, ...(spec.version !== undefined ? { version: spec.version } : {}), ...(spec.latest ? { latest: spec.latest } : {}) }))],
    requests,
    judge,
  };
  const { verdict } = judgeRun({ manifest, rows: [...base.rows, ...rows], records: new Map([...base.records, ...records]), cases: base.cases }, contract, redact);
  const walks = new Map<SubjectId, number>();
  for (const row of rows) if (row.result.kind === "not-provable" && row.result.detail.startsWith(PAGINATION_NOT_COMPARED)) walks.set(row.subject, (walks.get(row.subject) ?? 0) + 1);
  const extra = first.notes.filter((note) => !verdict.notes.includes(note));
  return { verdict: extra.length ? { ...verdict, notes: [...verdict.notes, ...extra] } : verdict, notCompared: [...walks].map(([subject, count]) => ({ subject, walks: count })), unloaded };
}

/* ------------------------------------------------------------------------------------------ audit */

export interface AuditRunOptions {
  baseUrl?: string;
  /** Registered under the config's token name when the runtime does not hold one. Never written anywhere. */
  token?: string;
  out?: string;
  headers?: Record<string, string>;
  /** Hosts this run may write to, in place of the config's `live.allowWrites`. */
  allowWrites?: readonly string[];
  maxRequests?: number;
  rps?: number;
  seed?: number;
}

export interface AuditClientRow {
  id: string;
  label: string;
  language: "ts" | "py";
  kind: AuditClient["kind"];
  findingSubject: string;
  package?: string;
  version?: string;
  /** Whether `version` is the latest release, when a registry metadata file on disk says so. */
  latest?: { version: string; isLatest: boolean };
  loaded: boolean;
  detail?: string;
}

export interface AuditRun {
  verdict: Verdict;
  config: AuditConfig;
  date: string;
  /** "live <host>", or "stand-in". */
  target: string;
  readOnly: boolean;
  clients: AuditClientRow[];
  notCompared: ClientRun["notCompared"];
  surfaceLag: SurfaceLag[];
  /** The engine's run directory, in the runtime's scratch; "" when nothing ran. */
  runDir: string;
}

function cannotAudit(config: AuditConfig, runtime: RuntimeContext, reason: string, target: string): AuditRun {
  const startedAt = runtime.now().toISOString();
  const manifest: RunManifest = { schema: "lockstep.run/v1", runId: "", lockstep: runtime.version, startedAt, seed: 0, contract: "" as RunManifest["contract"], subjects: [], target: { kind: "stand-in" }, requests: { sent: 0, refused: 0, byMethod: {} }, files: {} };
  const verdict: Verdict = {
    schema: "lockstep.check/v3", tool: "audit", result: "cannot-judge", ok: false, findings: [], gating: [], quarantined: [], baselined: [], expired: [], operations: [],
    coverage: { operations: 0, proven: 0, partial: 0, failed: 0, notProvable: 0, omitted: 0, provabilityIndex: 0, bySubject: {} },
    budget: { pairsJudged: 0, quarantined: 0, ambiguous: 0, ambiguousShare: 0, perThousandQuarantined: 0, degraded: false },
    run: manifest, notes: [], cannotJudge: reason,
  };
  return { verdict, config, date: startedAt.slice(0, 10), target, readOnly: true, clients: [], notCompared: [], surfaceLag: [], runDir: "" };
}

function scenariosNeedToken(source: string | undefined): boolean {
  if (!source || !existsSync(source)) return true;
  let doc: ScenarioDoc;
  try {
    doc = loadScenarios(source);
  } catch {
    return true;
  }
  return doc.scenarios.some((scenario) => scenario.auth !== false && scenario.steps.some((step) => step.auth !== false));
}

/** One scenario file the engine can read: the file itself, or the files of a folder merged into scratch. The token line is never copied. */
function scenarioFile(source: string, runtime: RuntimeContext): string {
  if (SCENARIO_FILE.test(source)) return source;
  const doc = loadScenarios(source);
  const file = join(runtime.workspace.scratch("audit-scenarios"), "scenarios.yaml");
  writeFileSync(file, stringifyYaml({ ...(doc.name ? { name: doc.name } : {}), scenarios: doc.scenarios }));
  return file;
}

/** Runs the audit and, with `options.out`, writes its folder. A run that could not judge writes a folder that says so. */
export async function runAudit(config: AuditConfig, options: AuditRunOptions = {}, runtime: RuntimeContext = defaultRuntime()): Promise<AuditRun> {
  const result = await audit(config, options, runtime);
  if (options.out) writeAuditFolder(options.out, result, runtime);
  return result;
}

async function audit(config: AuditConfig, options: AuditRunOptions, runtime: RuntimeContext): Promise<AuditRun> {
  const baseUrl = options.baseUrl ?? (config.mode === "live" ? config.baseUrl : undefined);
  let host = "";
  if (baseUrl !== undefined) {
    try {
      host = new URL(baseUrl).host;
    } catch {
      return cannotAudit(config, runtime, `--base-url ${baseUrl}: not a URL`, "live");
    }
  }
  const target = baseUrl !== undefined ? `live ${host}` : "stand-in";
  // Writes need the target's own host in the list: a list that names another host opens nothing here.
  const hostname = host.replace(/:\d+$/, "");
  const allowWrites = baseUrl === undefined ? [] : [...(options.allowWrites ?? config.live?.allowWrites ?? [])].filter((allowed) => allowed === host || allowed === hostname);

  const credential = config.tokenEnv ?? "LOCKSTEP_TOKEN";
  let scenarios: string | undefined;
  let scenarioToken: string | undefined;
  if (config.scenarios) {
    if (!existsSync(config.scenarios)) return cannotAudit(config, runtime, `scenarios ${config.scenarios}: no such file or folder`, target);
    try {
      scenarioToken = loadScenarios(config.scenarios).token;
      scenarios = scenarioFile(config.scenarios, runtime);
    } catch (error) {
      return cannotAudit(config, runtime, `scenarios ${config.scenarios}: ${error instanceof Error ? error.message : String(error)}`, target);
    }
  }
  const secret = options.token ?? config.token ?? scenarioToken;
  if (!runtime.creds.get(credential) && secret) runtime.creds.add(credential, secret, { from: "env" });
  const held = runtime.creds.get(credential) !== undefined;
  // A config that names its token variable says the API needs one: without it nothing is sent,
  // unless every scenario step opts out of the credential.
  if (baseUrl !== undefined && config.tokenEnvConfigured && !held && scenariosNeedToken(config.scenarios)) {
    return cannotAudit(config, runtime, `live audit configuration needs a token from ${credential}`, target);
  }

  /* ---- clients: kit subjects go through the engine, client class files behind their adapters */
  const clients = config.clients ?? [];
  const kitClient = clients.find((client) => client.kind === "generated" && existsSync(join(client.path, SURFACE_MANIFEST_V2_FILE)));
  const inKit = (client: AuditClient): boolean => kitClient !== undefined && client.kind === "generated" && client.path === kitClient.path;
  const kitIds: KitSubjectId[] = kitClient
    ? [...new Set(clients.filter(inKit).map((client): KitSubjectId => (client.language === "py" ? "python" : "ts")))]
    : config.includeGenerated ? ["ts", "python"] : [];
  const adapted = clients.filter((client) => !inKit(client));

  const cwd = config.sourcePath ? dirname(config.sourcePath) : runtime.cwd;
  const shared: CheckOptions = {
    spec: config.spec, cwd, tool: "audit",
    ...(baseUrl !== undefined ? { baseUrl, allowWrites, ...(held ? { credential } : {}) } : {}),
    ...(options.maxRequests !== undefined ? { maxRequests: options.maxRequests } : {}),
    ...(options.rps !== undefined ? { rps: options.rps } : {}),
    ...(options.seed !== undefined ? { seed: options.seed } : {}),
    ...(config.overlay ? { load: { overlay: config.overlay } } : {}),
    // The clients are judged from the control's rows, which are read back from the run directory.
    // It is in the runtime's scratch and is removed with it; nothing of it is copied to the audit folder.
    keepValues: true,
  };
  const withSubjects: CheckOptions = { ...shared, subjects: [CONTROL_ID, ...kitIds], ...(kitClient ? { kit: kitClient.path } : {}) };
  const planned = await planCheck({ ...withSubjects, ...(scenarios ? { scenarios } : {}) }, runtime);
  if ("cannotJudge" in planned) {
    const reason = /declares a credential and none is set/.test(planned.cannotJudge) ? `live audit configuration needs a token from ${credential}` : planned.cannotJudge;
    return cannotAudit(config, runtime, reason, target);
  }
  let plan = planned;
  // A read-only run keeps the scenarios that only read; the engine's own read walks reach the rest of the reads.
  if (scenarios && baseUrl !== undefined && allowWrites.length === 0) {
    const walks = await planCheck({ ...shared, subjects: [CONTROL_ID], record: plan.runDir }, runtime);
    if (!("cannotJudge" in walks)) {
      plan = { ...plan, cases: walks.cases, flows: { flows: [...plan.flows.flows, ...walks.flows.flows], unplanned: walks.flows.unplanned }, notes: [...(plan.notes ?? []), ...(walks.notes ?? [])] };
    }
  }

  const run = await runWithClients(plan, withSubjects, clientRefs(adapted, { ...config.headers, ...options.headers }, plan.contract, runtime), runtime);
  const rows = clientRows(clients, run.unloaded, inKit);
  const ir = toLegacyIr(plan.contract.graph, { doc: plan.contract.doc });
  return {
    verdict: run.verdict,
    config,
    date: run.verdict.run.startedAt.slice(0, 10),
    target,
    readOnly: baseUrl !== undefined && allowWrites.length === 0,
    clients: rows,
    notCompared: run.notCompared,
    // Reviewed mappings from the project (lockstep adapt) and the package copy, project first.
    surfaceLag: configuredAuditSurfaceLag(ir, clients, loadReviewedRegistry(config.sourcePath ? dirname(config.sourcePath) : undefined)),
    runDir: plan.runDir,
  };
}

/* ------------------------------------------------------------------------------------- the folder */

const AUDIT_MARKER = ".lockstep-audit.json";

function validateAuditOutput(out: string): string {
  const requested = resolve(out);
  if (requested === parse(requested).root) throw new Error("audit output must not be a filesystem root");
  mkdirSync(dirname(requested), { recursive: true });
  const output = join(realpathSync(dirname(requested)), basename(requested));
  if (output === parse(output).root) throw new Error("audit output must not resolve to a filesystem root");
  if (!existsSync(output)) return output;
  const stat = lstatSync(output);
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error("audit output must be a real directory");
  if (readdirSync(output).length > 0 && !hasValidAuditMarker(output)) throw new Error("audit output is non-empty and has no Lockstep ownership marker; choose a fresh output directory");
  return output;
}

function hasValidAuditMarker(output: string): boolean {
  const path = join(output, AUDIT_MARKER);
  if (!existsSync(path) || lstatSync(path).isSymbolicLink()) return false;
  try {
    return (JSON.parse(readFileSync(path, "utf8")) as { schemaVersion?: unknown }).schemaVersion === 1;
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

/** A finding whose excerpt names a key the config asks to keep out of reports loses that excerpt: the key's value may sit beside it. */
function withoutNamedKeys(finding: Finding, keys: readonly string[]): Finding {
  if (keys.length === 0) return finding;
  const names = (text: string | undefined): boolean => text !== undefined && keys.some((key) => text.toLowerCase().includes(key.toLowerCase()));
  if (!finding.evidence.some((item) => names(item.excerpt))) return finding;
  return { ...finding, evidence: finding.evidence.map((item) => (names(item.excerpt) ? { ...item, excerpt: "[REDACTED: the excerpt names a key listed in redactExtraKeys]" } : item)) };
}

function latestWords(row: Pick<AuditClientRow, "version" | "latest">): string {
  if (row.version === undefined) return "version not declared, so it cannot be compared with the latest release";
  if (!row.latest) return "whether this is the latest release is not known: no registry metadata for it is on disk and this run looked none up";
  return row.latest.isLatest ? "this is the latest release" : `not the latest release, which is ${row.latest.version}`;
}

/** The line audit prints first: what was audited and how it ended. */
export function formatAuditHeadline(run: Pick<AuditRun, "verdict" | "config" | "target" | "readOnly" | "clients">): string {
  const verdict = run.verdict;
  const result = verdict.result === "cannot-judge" ? `cannot judge: ${verdict.cannotJudge ?? "nothing was compared"}` : `${verdict.gating.length} finding${verdict.gating.length === 1 ? " that fails" : "s that fail"} the audit, ${verdict.findings.length - verdict.gating.length} advisory`;
  const scope = `${run.clients.length} client${run.clients.length === 1 ? "" : "s"}, target ${run.target}${run.readOnly ? " (read-only: GET and HEAD only)" : ""}`;
  return `${run.config.name}: ${result}; ${scope}\n`;
}

/** One line per configured client: who it is, its version, and whether that is the latest release. */
export function clientLines(run: Pick<AuditRun, "clients">): string[] {
  if (run.clients.length === 0) return ["- No client is configured: only the API was read against the spec."];
  return run.clients.map((row) => {
    const name = `${row.label}${row.package ? ` (${row.package})` : ""}`;
    const version = row.version !== undefined ? `version ${row.version}` : "no version";
    const state = row.loaded ? "" : `; did not load${row.detail ? `: ${row.detail.split("\n")[0]}` : ""}`;
    return `- ${name}, ${row.language}, ${version}; ${latestWords(row)}; findings are filed under ${row.findingSubject}${state}`;
  });
}

/** One line per client whose page walks were not compared (row PA-11). */
export function notComparedLines(run: Pick<AuditRun, "notCompared">): string[] {
  return run.notCompared.map((row) => `- ${row.subject}: ${PAGINATION_NOT_COMPARED} (${row.walks} page walk${row.walks === 1 ? "" : "s"}); the client declares no pager Lockstep can drive, so only single pages were compared`);
}

function accessOf(run: AuditRun): ReturnType<typeof buildAccessReport> {
  const keys = run.config.redactExtraKeys ?? [];
  return buildAccessReport({ ...run.verdict, findings: run.verdict.findings.map((finding) => withoutNamedKeys(finding, keys)) }, run.runDir, { spec: basename(run.config.spec), title: `Lockstep audit: ${run.config.name}` });
}

/** REPORT.md: who was audited, what was not compared, then the engine's own report text. */
export function renderAuditReport(run: AuditRun): string {
  const lag = run.surfaceLag.length ? run.surfaceLag.map((row) => `- ${formatSurfaceLag(row).trim().split("\n").join("\n  ")}`) : ["- No reviewed mapping of a published SDK is configured."];
  return [
    `# Lockstep audit: ${run.config.name}`,
    "",
    ...(run.config.company ? [run.config.company, ""] : []),
    `${run.date}. Target: ${run.target}${run.readOnly ? ", read-only: only GET and HEAD were sent" : ""}.`,
    "",
    "## Clients",
    "",
    ...clientLines(run),
    "",
    ...(run.notCompared.length ? ["## Not compared", "", ...notComparedLines(run), ""] : []),
    "## Published SDK coverage of the spec",
    "",
    ...lag,
    "",
    "## Report",
    "",
    "```text",
    renderAccessText(accessOf(run)).trimEnd(),
    "```",
    "",
  ].join("\n");
}

/** report.json: the verdict's kernel findings and what the run covered. */
export function auditJson(run: AuditRun): Record<string, unknown> {
  const verdict = run.verdict;
  const keys = run.config.redactExtraKeys ?? [];
  const clean = (findings: readonly Finding[]): Finding[] => findings.map((finding) => withoutNamedKeys(finding, keys));
  return {
    schema: "lockstep.audit/v2",
    name: run.config.name,
    ...(run.config.company ? { company: run.config.company } : {}),
    mode: run.config.mode,
    date: run.date,
    target: run.target,
    readOnly: run.readOnly,
    result: verdict.result,
    exit: exitCodeOf(verdict),
    ...(verdict.cannotJudge ? { cannotJudge: verdict.cannotJudge } : {}),
    clients: run.clients.map((row) => ({ ...row, latestRelease: latestWords(row) })),
    findings: clean(verdict.findings),
    gating: verdict.gating,
    quarantined: clean(verdict.quarantined),
    baselined: clean(verdict.baselined),
    notCompared: run.notCompared.map((row) => ({ ...row, what: PAGINATION_NOT_COMPARED })),
    operations: verdict.operations,
    coverage: verdict.coverage,
    requests: verdict.run.requests,
    surfaceLag: run.surfaceLag,
    notes: verdict.notes,
  };
}

function reproduceScript(config: AuditConfig): string {
  const envName = config.tokenEnv ?? "LOCKSTEP_TOKEN";
  if (!TOKEN_ENV.test(envName)) throw new Error("audit tokenEnv must be a shell-safe environment variable name");
  const fromHere = config.sourcePath ? relative(process.cwd(), config.sourcePath) : "lockstep.yaml";
  const hint = fromHere.startsWith("..") || isAbsolute(fromHere) ? basename(fromHere) : fromHere;
  return `#!/bin/sh
set -eu
# Rerun this audit against a live base URL. Read-only unless the config's live.allowWrites names the host.
# The token comes from ${envName}. Do not put it on the command line.
# Usage: ${envName}=... ./audit.sh https://sandbox.example.com [config]
BASE="\${1:?base url}"
CONFIG="\${2:-}"
if [ -z "$CONFIG" ]; then CONFIG='${hint.replace(/'/g, `'\\''`)}'; fi
: "\${${envName}:?set ${envName}}"
lockstep audit --config "$CONFIG" --base-url "$BASE" --out ./lockstep-audit
`;
}

/** Writes report.json, REPORT.md, report.html and repro/ into a folder Lockstep owns, by rename, so a failed write leaves the old folder. */
export function writeAuditFolder(out: string, run: AuditRun, runtime: Pick<RuntimeContext, "creds"> = defaultRuntime()): void {
  const files = new Map<string, string>();
  files.set("report.json", `${JSON.stringify(auditJson(run), null, 2)}\n`);
  files.set("REPORT.md", renderAuditReport(run));
  files.set("report.html", renderAccessHtml(accessOf(run)));
  files.set(join("repro", "audit.sh"), reproduceScript(run.config));
  const gating = new Set(run.verdict.gating);
  run.verdict.findings.filter((finding) => gating.has(finding.fingerprint)).forEach((finding, index) => {
    const repro = finding.repro;
    const lines = [`# ${finding.code} ${finding.subject}${finding.operationKey ? ` ${finding.operationKey}` : ""}`, "", finding.claim, "", `Fingerprint: ${finding.fingerprint}`, ""];
    if (repro?.curl) lines.push("The request the spec describes, to compare by hand (set LOCKSTEP_BASE_ORIGIN and the token variable first):", "", "```sh", repro.curl, "```", "");
    if (repro?.command) lines.push("With Lockstep:", "", "```sh", repro.command, "```", "");
    if (finding.fix) lines.push(`Fix: ${finding.fix.summary}`, "");
    files.set(join("repro", `${String(index + 1).padStart(2, "0")}-${finding.code.toLowerCase()}.md`), lines.join("\n"));
  });
  for (const [name, text] of files) {
    const safe = runtime.creds.redact(text);
    if (runtime.creds.contains(safe)) throw new Error(`audit refuses to write ${name}: it holds a registered secret that could not be taken out`);
    files.set(name, safe);
  }
  const target = validateAuditOutput(out);
  const staging = mkdtempSync(join(dirname(target), `.${basename(target)}.tmp-`));
  let promoted = false;
  try {
    writeFileSync(join(staging, AUDIT_MARKER), `${JSON.stringify({ schemaVersion: 1 }, null, 2)}\n`);
    mkdirSync(join(staging, "repro"), { recursive: true });
    for (const [name, text] of files) writeFileSync(join(staging, name), text, name.endsWith(".sh") ? { mode: 0o755 } : {});
    promoteAuditOutput(target, staging);
    promoted = true;
  } finally {
    if (!promoted) rmSync(staging, { recursive: true, force: true });
  }
}

/** `audit --explain`: for every code the run raised, the text `lockstep explain <code>` prints. */
export function explainAudit(run: Pick<AuditRun, "verdict">): string {
  const codes = [...new Set(run.verdict.findings.map((finding) => finding.code))].sort();
  return codes.map((code) => explainCode(code) ?? `${code}: no entry in the code table\n`).join("\n");
}
