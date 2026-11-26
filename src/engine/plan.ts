/**
 * planCheck: everything a check decides before a request is sent. The contract, the subjects, the
 * target with its policy, the cases, the flows, the run directory and how many requests are
 * planned. `check --plan` prints it and sends nothing.
 */
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { deriveCases, parseCaseFile } from "../cases/derive.js";
import type { CaseFile, WireCase } from "../cases/types.js";
import { DEFAULT_MAX_OMITTED, parseOmissionThreshold, withinOmissionThreshold } from "../subjects/omitted.js";
import { ContractRefused, openContract } from "../contract/doc.js";
import type { Contract } from "../contract/types.js";
import { parseAuthoredFlows, toFlow } from "../flows/authored.js";
import { buildFlowGraph } from "../flows/graph.js";
import { flowRequests, planFlows } from "../flows/plan.js";
import type { Flow, FlowPlan } from "../flows/types.js";
import type { OperationKey } from "../match/key.js";
import { isLoopbackHost } from "../runtime/credentials.js";
import type { RuntimeContext } from "../runtime/context.js";
import { CONTROL_ID } from "../subjects/control.js";
import { DOCS_ID } from "../subjects/text.js";
import { KIT_SUBJECT_IDS, generateTempKit, plannedKitSpec } from "../subjects/kit.js";
import type { KitSubjectId, SubjectSpec } from "../subjects/types.js";
import { SURFACE_MANIFEST_V2_FILE } from "../surface/manifest.js";
import { READ_ONLY_POLICY } from "../targets/policy.js";
import type { CredentialRef, SafetyPolicy, TargetSpec } from "../targets/types.js";
import { RUN_FILE } from "./evidence.js";
import type { CannotJudge, CheckOptions, CheckPlan, RunManifest } from "./types.js";

/** Requests per second to a loopback target when --rps is not given: there is no one to be polite to on this machine. */
export const LOOPBACK_RPS = 100;
/** Pages a planned list walk asks for. */
export const PAGES_PER_LIST = 3;
export const DEFAULT_SEED = 1;

const READS: ReadonlySet<string> = new Set(["GET", "HEAD"]);

const cannot = (cannotJudge: string): CannotJudge => ({ cannotJudge });

function methodOf(key: string): string {
  return key.slice(0, key.indexOf(" ")).toUpperCase();
}

/** The control as it is known before it starts. */
export function plannedControlSpec(version: string): SubjectSpec {
  return {
    id: CONTROL_ID,
    target: "control",
    source: "engine",
    root: "",
    findingSubject: "control",
    blame: "lockstep",
    version,
    capabilities: { pager: "first-page", responseMap: "identity", bodyComplete: true, modes: ["call"] },
    idempotency: "never",
  };
}

/** How a recorded run read its target, when `from` is a run directory this build wrote. */
export function recordedTarget(from: string): NonNullable<RunManifest["judge"]>["target"] | undefined {
  const file = join(from, RUN_FILE);
  if (!existsSync(file)) return undefined;
  try {
    return (JSON.parse(readFileSync(file, "utf8")) as RunManifest).judge?.target;
  } catch {
    return undefined;
  }
}

/** True when `from` is a run directory whose bodies were stored as shapes: it holds no answer a replay could give. */
function recordedWithoutValues(from: string): boolean {
  const file = join(from, RUN_FILE);
  if (!existsSync(file)) return false;
  try {
    return (JSON.parse(readFileSync(file, "utf8")) as RunManifest).judge?.valuesKept === false;
  } catch {
    return false;
  }
}

/**
 * On a target that is not the stand-in a case is sent only when it writes nothing and names no
 * path value: an id the engine made up addresses nothing on a real API, and a 404 for it would say
 * nothing about the API. Operations with a path value are reached by flows, with ids the API returned.
 */
function liveCases(cases: readonly WireCase[], contract: Contract): WireCase[] {
  return cases.filter((one) => {
    if (one.writes !== "none" || !READS.has(methodOf(one.operationKey))) return false;
    // A page-walk case counts the pages its own script serves; on a real target the walk is a flow step.
    if (one.mode !== "call") return false;
    if (Object.keys(one.input.path).length > 0) return false;
    return contract.operation(one.operationKey as OperationKey)?.safety === "safe";
  });
}

/** At most `limit` cases, one per operation first, so a small limit still reaches every operation it can. */
function limited(cases: readonly WireCase[], limit: number | undefined): WireCase[] {
  if (limit === undefined || cases.length <= limit) return [...cases];
  const picked = new Set<WireCase>();
  const seen = new Set<string>();
  for (const one of cases) {
    if (picked.size >= limit) break;
    if (seen.has(one.operationKey)) continue;
    seen.add(one.operationKey);
    picked.add(one);
  }
  for (const one of cases) {
    if (picked.size >= limit) break;
    picked.add(one);
  }
  return cases.filter((one) => picked.has(one));
}

/**
 * `--evolve`: the forward-compat cases (an unknown field, a new enum value, a dropped optional
 * field, an unknown union variant, an int64 above 2^53) added to the cases of a run. They are
 * answers only a script can give, so they exist on the stand-in alone. Only operations the run
 * already has a case for get them (so --limit and --scenarios keep their meaning), and a case
 * already there (a case file written with --evolve) is not added twice.
 */
function withEvolveCases(cases: readonly WireCase[], contract: Contract, seed: number): WireCase[] {
  const held = new Set(cases.map((one) => one.id));
  const operations = new Set(cases.map((one) => one.operationKey));
  const extra = deriveCases(contract, { seed, sources: ["forward-compat"] }).cases.filter((one) => !held.has(one.id) && operations.has(one.operationKey));
  return [...cases, ...extra];
}

export function policyOf(options: CheckOptions, baseUrl: URL, runTag: string): SafetyPolicy {
  const writes = (options.allowWrites ?? []).length > 0;
  return {
    mode: writes ? "sandbox-writes" : "read-only",
    hostAllow: [...(options.allowWrites ?? [])],
    allowOps: [],
    denyOps: [],
    deletes: writes ? "own-resources" : "never",
    budget: {
      maxRequests: options.maxRequests ?? READ_ONLY_POLICY.budget.maxRequests,
      maxRps: options.rps ?? (isLoopbackHost(baseUrl.hostname) ? LOOPBACK_RPS : READ_ONLY_POLICY.budget.maxRps),
      maxWallMs: READ_ONLY_POLICY.budget.maxWallMs,
    },
    runTag,
    tagRequests: options.noTag !== true,
    keepValues: options.keepValues === true,
  };
}

/** Everything decided before a request is sent. `check --plan` prints it and exits 0. */
export async function planCheck(options: CheckOptions, runtime: RuntimeContext): Promise<CheckPlan | CannotJudge> {
  const at = (path: string): string => (isAbsolute(path) ? path : resolve(options.cwd, path));
  if (!options.spec) return cannot("no spec: name an OpenAPI file, or set api.spec in lockstep.yaml");

  /* ---- contract */
  let contract: Contract;
  try {
    contract = openContract(options.spec, options.load ?? {});
  } catch (error) {
    if (error instanceof ContractRefused) {
      return cannot(error.reason === "graphql" ? `REST judgments only: ${error.message}` : error.message);
    }
    return cannot(`${options.spec}: ${error instanceof Error ? error.message : String(error)}`);
  }
  const notes: string[] = [];
  const seed = options.seed ?? DEFAULT_SEED;

  /* ---- omissions: refused before anything is generated or sent */
  let threshold;
  try {
    threshold = parseOmissionThreshold(options.maxOmitted);
  } catch (error) {
    return cannot(error instanceof Error ? error.message : String(error));
  }
  const omitted = contract.graph.diagnostics.filter((row) => row.severity === "operation").length;
  const declared = contract.graph.operations.size + omitted;
  if (!withinOmissionThreshold(threshold, omitted, declared)) {
    return cannot(`${omitted} of ${declared} declared operations are omitted, above --max-omitted ${threshold.text}; nothing was generated or sent`);
  }

  /* ---- subjects */
  const asked = options.subjects ? [...new Set(options.subjects)] : undefined;
  const known = new Set<string>([...KIT_SUBJECT_IDS, CONTROL_ID, DOCS_ID]);
  const unknown = (asked ?? []).filter((id) => !known.has(id));
  if (unknown.length) return cannot(`--subject ${unknown.join(", ")}: not a subject of this build (${[...known].join(", ")})`);
  // The kit's README examples run only when asked for by name (--subject docs): a run without the flag is the six surfaces.
  const docs = asked?.includes(DOCS_ID) === true;
  const kitIds = (asked ? asked.filter((id) => id !== CONTROL_ID && id !== DOCS_ID) : [...KIT_SUBJECT_IDS]) as KitSubjectId[];

  let kit: CheckPlan["kit"];
  if (kitIds.length > 0 || docs) {
    if (options.kit !== undefined) {
      const dir = at(options.kit);
      if (!existsSync(join(dir, SURFACE_MANIFEST_V2_FILE))) return cannot(`--kit ${options.kit}: no ${SURFACE_MANIFEST_V2_FILE} there, so it is not a Lockstep kit`);
      kit = { dir, source: "committed" };
    } else if (!options.gen && existsSync(join(options.cwd, SURFACE_MANIFEST_V2_FILE))) {
      kit = { dir: options.cwd, source: "committed" };
    } else if (!options.gen && options.kitOut !== undefined && existsSync(join(at(options.kitOut), SURFACE_MANIFEST_V2_FILE))) {
      // The project's own kit (generate.out): what the project ships is what is judged, not a fresh one.
      kit = { dir: at(options.kitOut), source: "committed" };
    } else if (options.planOnly) {
      kit = { dir: "", source: "generated" };
      notes.push("a kit would be generated into scratch for this run (--plan generates nothing)");
    } else {
      let made;
      try {
        made = await generateTempKit(contract, options.cwd, { maxOmitted: options.maxOmitted ?? DEFAULT_MAX_OMITTED, source: { spec: options.spec, ...(options.load ? { load: { ...options.load, parsed: undefined } } : {}) } }, runtime);
      } catch (error) {
        return cannot(`the kit could not be generated: ${error instanceof Error ? error.message : String(error)}`);
      }
      if ("refused" in made) return cannot(made.refused);
      kit = { dir: made.kitDir, source: "generated" };
    }
  }
  const subjects: SubjectSpec[] = kit && kitIds.length > 0 ? kitIds.map((id) => plannedKitSpec(id, kit.dir, kit.source)) : [plannedControlSpec(runtime.version)];

  /* ---- target */
  const runId = `${runtime.now().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14)}-${Math.random().toString(16).slice(2, 10)}`;
  let target: TargetSpec;
  let policy: SafetyPolicy | undefined;
  let judgedAs: TargetSpec["kind"] = "stand-in";
  if (options.replay !== undefined) {
    const from = at(options.replay);
    if (!existsSync(from)) return cannot(`--replay ${options.replay}: no such run directory or recording`);
    if (recordedWithoutValues(from)) return cannot(`--replay ${options.replay}: that run stored shapes and hashes of bodies, not values, so it holds no answer to replay; record with --keep-values`);
    target = { kind: "replay", from, strict: true };
    judgedAs = recordedTarget(from)?.kind ?? "replay";
  } else if (options.baseUrl !== undefined) {
    let url: URL;
    try {
      url = new URL(options.baseUrl);
    } catch {
      return cannot(`--base-url ${options.baseUrl}: not a URL`);
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") return cannot(`--base-url ${options.baseUrl}: only http and https targets can be checked`);
    if (contract.graph.auth.schemes.size > 0 && options.credential === undefined && options.emulate === undefined) {
      return cannot("the spec declares a credential and none is set for this target: export LOCKSTEP_TOKEN, or name another variable with --token-env <NAME>");
    }
    policy = policyOf(options, url, `lockstep-${runId}`);
    const credentials: CredentialRef[] = options.credential !== undefined ? [...contract.graph.auth.schemes.keys()].map((scheme) => ({ scheme, env: options.credential! })) : [];
    target = { kind: "live", baseUrl: options.baseUrl, policy, credentials };
    judgedAs = "live";
  } else {
    target = { kind: "stand-in" };
  }

  /* ---- flows, and the cases */
  let authored: Flow[] | undefined;
  let authoredSource: ReturnType<typeof parseAuthoredFlows>["flows"] = [];
  if (options.scenarios !== undefined) {
    let text: string;
    try {
      text = readFileSync(at(options.scenarios), "utf8");
    } catch (error) {
      return cannot(`--scenarios ${options.scenarios}: ${error instanceof Error ? error.message : String(error)}`);
    }
    const parsed = parseAuthoredFlows(text, contract);
    for (const problem of parsed.problems) notes.push(`--scenarios: ${problem}`);
    if (parsed.flows.length === 0) return cannot(`--scenarios ${options.scenarios}: no scenario could be read${parsed.problems.length ? ` (${parsed.problems[0]})` : ""}`);
    authoredSource = parsed.flows;
    authored = parsed.flows.map((flow) => toFlow(flow, contract));
  }

  let cases: CaseFile;
  if (options.cases !== undefined) {
    try {
      cases = parseCaseFile(readFileSync(at(options.cases), "utf8"));
    } catch (error) {
      return cannot(`--cases ${options.cases}: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (cases.contract !== contract.digest) notes.push(`--cases ${options.cases} was written for another revision of the spec (contract ${cases.contract}); its cases are judged against this one`);
  } else if (authored) {
    // Scenarios are the whole input: the run sends what the file says and nothing the engine would add.
    cases = { schema: "lockstep.cases/v1", contract: contract.digest, cases: [], skipped: [] };
  } else {
    cases = deriveCases(contract, { seed });
  }
  if (judgedAs !== "stand-in") {
    const kept = liveCases(cases.cases, contract);
    if (kept.length < cases.cases.length) notes.push(`${cases.cases.length - kept.length} cases are not sent to this target: they write, they name a path value the engine made up, or they count pages only a script serves; flows reach those operations with values the target returned`);
    cases = { ...cases, cases: kept };
  }
  cases = { ...cases, cases: limited(cases.cases, options.limit) };
  if (options.evolve && judgedAs === "stand-in") cases = { ...cases, cases: withEvolveCases(cases.cases, contract, seed) };

  const senders = (subjects.some((spec) => spec.target === "control") ? subjects.length : subjects.length + 1) + (options.extra?.ids.length ?? 0);
  const caseRequests = cases.cases.reduce((sum, one) => sum + one.expect.request.maxAttempts, 0);
  const graph = buildFlowGraph(contract, authoredSource);
  const where: SafetyPolicy | "stand-in" = judgedAs === "stand-in" ? "stand-in" : (policy ?? { ...READ_ONLY_POLICY, runTag: `lockstep-${runId}` });
  const perSubject = policy ? Math.max(0, Math.floor(policy.budget.maxRequests / senders) - caseRequests) : Number.MAX_SAFE_INTEGER;
  let flows: FlowPlan;
  if (authored) {
    const planned = planFlows(contract, graph, where, { maxRequests: perSubject, maxFlows: authored.length, pagesPerList: PAGES_PER_LIST }, seed, authored);
    const kept = planned.flows.filter((flow) => flow.kind === "authored");
    for (const flow of authored) if (!kept.some((one) => one.id === flow.id)) notes.push(`scenario ${flow.id} is not run: a step of it writes and this run is read-only, or the request budget ended`);
    flows = { flows: kept, unplanned: [] };
  } else {
    flows = planFlows(contract, graph, where, { maxRequests: perSubject, maxFlows: options.limit ?? Number.MAX_SAFE_INTEGER, pagesPerList: PAGES_PER_LIST }, seed);
  }

  /* ---- requests planned, per kind of request, over every sender */
  let read = 0;
  let write = 0;
  for (const one of cases.cases) {
    if (READS.has(methodOf(one.operationKey))) read += one.expect.request.maxAttempts;
    else write += one.expect.request.maxAttempts;
  }
  for (const flow of flows.flows) {
    const total = flowRequests(flow);
    const writes = [...flow.steps, ...flow.teardown].filter((step) => !READS.has(methodOf(step.operationKey))).length;
    write += writes;
    read += Math.max(0, total - writes);
  }

  const runDir = options.record !== undefined ? at(options.record) : options.planOnly ? "" : runtime.workspace.scratch("check-run");
  return {
    contract,
    subjects,
    target,
    cases,
    flows,
    seed,
    runDir,
    requestsPlanned: { read: read * senders, write: write * senders },
    ...(kit ? { kit } : {}),
    ...(docs && kit ? { docs: true } : {}),
    subjectIds: kit ? kitIds : [],
    runId,
    notes,
    ...(options.extra ? { extra: options.extra } : {}),
  };
}
