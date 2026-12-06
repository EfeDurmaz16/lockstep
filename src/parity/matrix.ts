/**
 * runParity (design-pr7 5.12): every catalog example on every surface of a kit, each cell compared with the http
 * column, which PR 5's control builds from the spec alone.
 *
 * Plan: the catalog's entries, filtered by --examples and by shard (a hash of the id modulo n). Jobs (default one
 * per two cores, at most four) each own a recording server and one long-lived host per surface, and take the next
 * example from one queue, so a slow example does not hold up the others. In a job an example runs on the http
 * column first, then on each surface, one window at a time. The Go example host is built once, before any job
 * starts.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { formatRecordings, parseRecordings, RECORDINGS_FILE, RECORDINGS_SCHEMA } from "../examples/recordings.js";
import type { ExampleEntry, ExampleId, Recording, RecordingFile } from "../examples/types.js";
import type { Finding } from "../findings/types.js";
import { contractDigest } from "../graph/hash.js";
import type { RuntimeContext } from "../runtime/context.js";
import type { SurfaceManifestV2 } from "../surface/manifest.js";
import type { JsonValue } from "../source/json.js";
import { plannedKitSpec } from "../subjects/kit.js";
import type { SubjectSpec } from "../subjects/types.js";
import { FAKE_CREDENTIAL } from "../subjects/text.js";
import type { Exchange } from "../wirekit/exchange.js";
import type { HostProgram } from "../wirekit/hosts/index.js";
import { WirekitError } from "../wirekit/protocol.js";
import { startRecordingServer } from "../wirekit/server.js";
import { cliPlan } from "./drivers/cli.js";
import { message, type Driver, type DriverContext, type DriverResult } from "./drivers/driver.js";
import { httpDriver } from "./drivers/http.js";
import { adapterPlan, goExampleProgram, goPlan, hostDriver, type HostPlan } from "./drivers/language.js";
import { mcpPlan } from "./drivers/mcp.js";
import { casesFromCatalog, judgeParity, wireContextOf, type ParityCase } from "./evidence.js";
import { exampleFailedFinding, resultDiffFinding, wireDiffFinding, type CellFacts } from "./findings.js";
import { openParityKit, ParityCannotRun, type ParityKit } from "./kit.js";
import { curlAuth, normalResult, normalWire, queryDefaultsDropped, resultDifference, wireDifference, type NormalWire } from "./normalize.js";
import type { ParityAllowance, ParityCell, ParityOptions, ParityReport, ParityStatus, ParitySurface } from "./types.js";

export const PARITY_SURFACES: readonly ParitySurface[] = Object.freeze(["http", "ts", "python", "python-async", "go", "cli", "mcp"] as const);
export const PARITY_STATUSES: readonly ParityStatus[] = Object.freeze(["match", "wire-diff", "result-diff", "error", "refused", "excluded", "not-run"] as const);
/** The share of excluded cells a passing run may have (gate G7-06: at most 1 percent, each named). */
export const DEFAULT_MAX_EXCLUDED_SHARE = 0.01;
const MAX_JOBS = 4;

export interface ParityExtra {
  /** Where hosts write their files. Default: a scratch dir of the runtime's workspace. */
  scratch?: string;
  /** Where the Go example host is kept by content hash. Default: <workspace>/go-hosts, as check keeps its hosts. */
  goCacheDir?: string;
  /** Called with each cell as it is decided. */
  onCell?: (cell: ParityCell) => void;
}

/** One job per two cores, at most four. */
export function defaultJobs(): number {
  return Math.max(1, Math.min(MAX_JOBS, Math.floor(availableParallelism() / 2)));
}

/** Whether an example falls in shard `index` of `of` (1-based): a hash of its id modulo `of`. */
export function inShard(id: ExampleId, [index, of]: readonly [number, number]): boolean {
  return Number.parseInt(createHash("sha256").update(id).digest("hex").slice(0, 8), 16) % of === index - 1;
}

/**
 * Exit 0 holds when every cell matched or was excluded, and the excluded share of the kit's surface cells (the
 * http control left out) is within the limit.
 */
export function parityOk(report: ParityReport, limits: { maxExcludedShare: number } = { maxExcludedShare: DEFAULT_MAX_EXCLUDED_SHARE }): boolean {
  if (report.cells.some((cell) => cell.status !== "match" && cell.status !== "excluded")) return false;
  const surfaceCells = report.cells.filter((cell) => cell.surface !== "http");
  return surfaceCells.length === 0 || surfaceCells.filter((cell) => cell.status === "excluded").length / surfaceCells.length <= limits.maxExcludedShare;
}

/** What each kit column runs, from the surface manifest's packages. */
export function parityRan(packages: SurfaceManifestV2["packages"]): ParityReport["ran"] {
  const ran: ParityReport["ran"] = {};
  if (packages.ts) ran.ts = { file: packages.ts.entry, form: "compiled" };
  if (packages.python) ran.python = ran["python-async"] = { file: `${packages.python.importRoot}/${packages.python.module}`, form: "source" };
  if (packages.go) ran.go = { file: packages.go.dir, form: "source" };
  if (packages.cli) ran.cli = { file: packages.cli.entry, form: "compiled" };
  if (packages.mcp) ran.mcp = { file: packages.mcp.entry, form: "compiled" };
  return ran;
}

/** The kit surfaces' cells by status, and the http control's apart: it matches by construction. */
export function parityTotals(cells: readonly ParityCell[]): Pick<ParityReport, "totals" | "control"> {
  const zero = () => Object.fromEntries(PARITY_STATUSES.map((status) => [status, 0])) as Record<ParityStatus, number>;
  const totals = zero();
  const control = zero();
  for (const cell of cells) (cell.surface === "http" ? control : totals)[cell.status] += 1;
  return { totals, control };
}

function surfacesOf(options: ParityOptions): ParitySurface[] {
  const asked = options.surfaces ?? PARITY_SURFACES;
  for (const surface of asked) if (!PARITY_SURFACES.includes(surface)) throw new ParityCannotRun(`${surface} is not a parity surface (${PARITY_SURFACES.join(", ")})`);
  // The http column is what every other column is compared with: it always runs.
  return PARITY_SURFACES.filter((surface) => surface === "http" || asked.includes(surface));
}

function planOf(kit: ParityKit, options: ParityOptions): ExampleEntry[] {
  const known = new Set(kit.catalog.entries.map((entry) => entry.id));
  for (const id of options.examples ?? []) if (!known.has(id)) throw new ParityCannotRun(`the catalog has no example ${id}`);
  const wanted = options.examples ? new Set(options.examples) : undefined;
  if (options.shard) {
    const [index, of] = options.shard;
    if (!Number.isInteger(index) || !Number.isInteger(of) || of < 1 || index < 1 || index > of) throw new ParityCannotRun(`shard ${index}/${of}: expected i/n with 1 <= i <= n`);
  }
  return kit.catalog.entries.filter((entry) => (!wanted || wanted.has(entry.id)) && (!options.shard || inShard(entry.id, options.shard)));
}

/** The subject a surface's findings are about. */
function subjectOf(surface: Exclude<ParitySurface, "http">, kitDir: string): SubjectSpec {
  return plannedKitSpec(surface, kitDir, "committed");
}

interface Oracle {
  example: ParityCase;
  outcome: Extract<DriverResult, { kind: "ran" }>;
}

export async function runParity(kitDir: string, options: ParityOptions, runtime: RuntimeContext, extra: ParityExtra = {}): Promise<ParityReport> {
  const started = performance.now();
  const kit = openParityKit(kitDir);
  const surfaces = surfacesOf(options);
  const plan = planOf(kit, options);
  const { cases, refused } = casesFromCatalog(kit.catalog, kit.contract, kit.basePath);
  const jobs = Math.max(1, Math.min(options.jobs ?? defaultJobs(), plan.length || 1));
  const scratch = extra.scratch ?? runtime.workspace.scratch("parity");
  const goCacheDir = extra.goCacheDir ?? join(runtime.workspace.root, "go-hosts");
  const credential = FAKE_CREDENTIAL;

  // The Go example host, built once.
  let goProgram: HostProgram | { status: "not-run" | "error"; detail: string } | undefined;
  if (surfaces.includes("go") && plan.some((entry) => entry.files.go)) {
    try {
      goProgram = await goExampleProgram(kit, join(scratch, "go-build"), goCacheDir);
    } catch (error) {
      const missingTool = error instanceof WirekitError && error.code === "toolchain-missing";
      goProgram = { status: missingTool ? "not-run" : "error", detail: `the go example host did not build: ${message(error)}` };
    }
  }
  const planned = plan.map((entry) => cases.get(entry.id)).filter((found): found is ParityCase => found !== undefined);
  const hostPlans = new Map<ParitySurface, HostPlan | { status: "not-run" | "error"; detail: string }>();
  for (const surface of surfaces) {
    try {
      if (surface === "ts" || surface === "python" || surface === "python-async") hostPlans.set(surface, adapterPlan(kit, surface, credential));
      else if (surface === "cli") hostPlans.set(surface, cliPlan(kit, credential));
      else if (surface === "mcp") hostPlans.set(surface, mcpPlan(kit, credential));
      else if (surface === "go" && goProgram) hostPlans.set(surface, "command" in goProgram ? goPlan(kit, goProgram, credential) : goProgram);
    } catch (error) {
      // The manifest names no package for the surface.
      hostPlans.set(surface, { status: "error", detail: message(error) });
    }
  }

  const cells: ParityCell[] = [];
  const oracles = new Map<ExampleId, Oracle>();
  const push = (cell: ParityCell): void => {
    cells.push(cell);
    extra.onCell?.(cell);
  };
  let cursor = 0;

  const job = async (index: number): Promise<void> => {
    const server = await startRecordingServer();
    const context = (surface: ParitySurface): DriverContext => ({
      kit,
      server,
      credential,
      scratch: join(scratch, `job-${index}`, surface),
      goCacheDir,
      ...(options.callTimeoutMs !== undefined ? { callTimeoutMs: options.callTimeoutMs } : {}),
    });
    const http = httpDriver(context("http"), runtime);
    const drivers = new Map<ParitySurface, Driver>();
    const driverOf = (surface: Exclude<ParitySurface, "http">): Driver | { status: "not-run" | "error"; detail: string } => {
      const found = drivers.get(surface);
      if (found) return found;
      const hostPlan = hostPlans.get(surface);
      if (!hostPlan) return { status: "not-run", detail: `no ${surface} example was planned` };
      if ("status" in hostPlan) return hostPlan;
      const made = hostDriver(context(surface), hostPlan, planned);
      drivers.set(surface, made);
      return made;
    };
    try {
      for (let at = cursor++; at < plan.length; at = cursor++) {
        const entry = plan[at]!;
        const example = cases.get(entry.id);
        if (!example) {
          const why = refused.get(entry.id) ?? "no case";
          for (const surface of surfaces) push({ example: entry.id, operation: entry.operation, surface, status: "refused", detail: why, findings: [], ms: 0 });
          continue;
        }
        await runExample(example, http, driverOf);
      }
    } finally {
      await http.close().catch(() => undefined);
      for (const driver of drivers.values()) await driver.close().catch(() => undefined);
      await server.close().catch(() => undefined);
    }
  };

  const runExample = async (
    example: ParityCase,
    http: ReturnType<typeof httpDriver>,
    driverOf: (surface: Exclude<ParitySurface, "http">) => Driver | { status: "not-run" | "error"; detail: string },
  ): Promise<void> => {
    const id = example.entry.id;
    const base = { example: id, operation: example.operation.key };
    const wireContext = wireContextOf(example.operation, credential);
    const resultContext = (surface: ParitySurface) => ({ surface, ...(example.itemsPath ? { itemsPath: example.itemsPath } : {}) });
    // credential: where the spec declares no credential, the kit's curl example says where its surfaces put it.
    const declaresCredential = example.operation.security.some((alternative) => alternative.schemes.length > 0);
    const curl = declaresCredential ? undefined : kit.snippet(example.entry, "curl");
    const expectedAuth = curl === undefined ? undefined : curlAuth(curl);

    const answer = await http.run(`${id}@http`, example);
    let oracle: Oracle | undefined;
    if (answer.kind !== "ran") {
      push({ ...base, surface: "http", status: answer.kind, detail: answer.detail, findings: [], ms: 0 });
    } else {
      const findings = judgeParity(answer.wire, kit.contract, { id: `${id}@http`, case: example, subject: http.subject.spec });
      if (answer.outcome.kind === "error") push({ ...base, surface: "http", status: "error", detail: `the stand-in answered the spec's own request with an error: ${answer.outcome.error.message}`, findings, ms: answer.ms });
      else {
        oracle = { example, outcome: answer };
        // A fallback answer (an empty list) is not what the API answers: it is compared with, never recorded.
        if (!example.answer) oracles.set(id, oracle);
        push({ ...base, surface: "http", status: "match", ...(example.answer ? { detail: example.answer } : {}), findings, ms: answer.ms });
      }
    }

    for (const surface of surfaces) {
      if (surface === "http") continue;
      const lang = surface;
      const skip = example.entry.files[lang] ? undefined : example.entry.skip[lang] ?? `the catalog names no ${lang} example`;
      if (skip) {
        push({ ...base, surface, status: "excluded", detail: skip, findings: [], ms: 0 });
        continue;
      }
      if (!oracle) {
        // Without the http answer there is nothing to compare with; a refused http column refuses the example.
        const status = answer.kind === "refused" ? "refused" : "not-run";
        push({ ...base, surface, status, detail: `the http column has no answer to compare with: ${answer.kind === "ran" ? "it failed" : answer.detail}`, findings: [], ms: 0 });
        continue;
      }
      const driver = driverOf(surface);
      if ("status" in driver) {
        push({ ...base, surface, status: driver.status, detail: driver.detail, findings: [], ms: 0 });
        continue;
      }
      const ran = await driver.run(`${id}@${surface}`, example);
      const subject = subjectOf(surface, kit.kitDir);
      const facts = (detail: string, seq?: number): CellFacts => ({ kitDir: kit.kitDir, surface, subject, example, snippet: kit.snippet(example.entry, lang), detail, ...(seq !== undefined ? { seq } : {}) });
      if (ran.kind !== "ran") {
        const findings = ran.kind === "error" ? [exampleFailedFinding(facts(ran.detail))] : [];
        push({ ...base, surface, status: ran.kind, detail: ran.detail, findings, ms: 0 });
        continue;
      }
      const judged = judgeParity(ran.wire, kit.contract, { id: `${id}@${surface}`, case: example, subject });
      push({ ...base, surface, ...compare(oracle, ran, judged, wireContext, resultContext(surface), resultContext("http"), facts, expectedAuth) });
    }
  };

  // Each job closes its own hosts and server.
  await Promise.all(Array.from({ length: jobs }, (_, index) => job(index + 1)));

  const order = new Map(plan.map((entry, index) => [entry.id, index] as const));
  cells.sort((a, b) => order.get(a.example)! - order.get(b.example)! || PARITY_SURFACES.indexOf(a.surface) - PARITY_SURFACES.indexOf(b.surface));
  const report: ParityReport = {
    schema: "lockstep.parity/1",
    graph: kit.catalog.graph,
    surfaces,
    cells,
    ...parityTotals(cells),
    ran: Object.fromEntries(Object.entries(parityRan(kit.manifest.packages)).filter(([surface]) => surfaces.includes(surface as ParitySurface))),
    excluded: cells.filter((cell) => cell.status === "excluded").map((cell) => ({ example: cell.example, surface: cell.surface, reason: cell.detail ?? "" })),
    ...parityAllowances(cells),
    ...(options.shard ? { shard: [options.shard[0], options.shard[1]] as [number, number] } : {}),
    wallMs: Math.round(performance.now() - started),
  };
  if (options.record) writeRecordings(kit, oracles);
  return report;
}

/** The cells that match only under a counted rule, by rule. */
export function parityAllowances(cells: readonly ParityCell[]): Pick<ParityReport, "allowances"> {
  const out: NonNullable<ParityReport["allowances"]> = {};
  for (const cell of cells) {
    if (!cell.allowance) continue;
    const entry = (out[cell.allowance] ??= { cells: 0, examples: [] });
    entry.cells += 1;
    entry.examples.push({ example: cell.example, surface: cell.surface, detail: cell.detail ?? "" });
  }
  return Object.keys(out).length ? { allowances: out } : {};
}

function compare(
  oracle: Oracle,
  ran: Extract<DriverResult, { kind: "ran" }>,
  judged: Finding[],
  wireContext: ReturnType<typeof wireContextOf>,
  mine: Parameters<typeof normalResult>[1],
  theirs: Parameters<typeof normalResult>[1],
  facts: (detail: string, seq?: number) => CellFacts,
  expectedAuth: ReturnType<typeof curlAuth> | undefined,
): Pick<ParityCell, "status" | "detail" | "allowance" | "findings" | "ms"> {
  const ms = ran.ms;
  const seq = ran.wire[0]?.seq;
  if (ran.outcome.kind === "error") {
    const detail = `${ran.outcome.error.className}: ${ran.outcome.error.message}`;
    return { status: "error", detail, findings: [exampleFailedFinding(facts(detail, seq)), ...judged], ms };
  }
  const recorded = normalWire(oracle.outcome.wire, wireContext);
  if (!recorded) return { status: "not-run", detail: "the http column recorded no request", findings: judged, ms };
  const expected = expectedAuth === undefined ? recorded : { ...recorded, auth: expectedAuth };
  const sent = normalWire(ran.wire, wireContext);
  if (!sent) {
    const detail = "the example sent no request";
    return { status: "error", detail, findings: [exampleFailedFinding(facts(detail)), ...judged], ms };
  }
  // query-default, counted: the strict forms differ only by a query parameter sent with its declared default.
  const dropped = queryDefaultsDropped(expected, sent, wireContext.queryDefaults);
  const wire = dropped ? undefined : wireDifference(expected, sent);
  if (wire) return { status: "wire-diff", detail: wire, findings: [wireDiffFinding(facts(wire, seq)), ...judged], ms };
  const result = resultDifference(normalResult(oracle.outcome.outcome, theirs), normalResult(ran.outcome, mine));
  if (result) return { status: "result-diff", detail: result, findings: [resultDiffFinding(facts(result, seq)), ...judged], ms };
  if (dropped) {
    const allowance: ParityAllowance = "query-default";
    const pairs = (side: NormalWire): string => dropped.filter(([name, value]) => side.query.some(([n, v]) => n === name && v === value)).map(([name, value]) => `${name}=${value}`).join(", ") || "nothing";
    const detail = `equal under query-default (the spec's declared default): http sent ${pairs(expected)}, this surface sent ${pairs(sent)}`;
    return { status: "match", detail, allowance, findings: judged, ms };
  }
  return { status: "match", findings: judged, ms };
}

/** examples/recordings.json from the http column: entries of the examples this run answered replace their old ones. */
function writeRecordings(kit: ParityKit, oracles: ReadonlyMap<ExampleId, Oracle>): void {
  const path = join(kit.kitDir, RECORDINGS_FILE);
  let file: RecordingFile = { schema: RECORDINGS_SCHEMA, graph: kit.catalog.graph, entries: {} };
  if (existsSync(path)) {
    try {
      const old = parseRecordings(readFileSync(path, "utf8"));
      if (old.graph === kit.catalog.graph) file = { ...old, entries: { ...old.entries } };
    } catch {
      /* an unreadable file is replaced */
    }
  }
  for (const [id, oracle] of oracles) file.entries[id] = recordingOf(kit, id, oracle);
  writeFileSync(path, formatRecordings(file));
}

function recordingOf(kit: ParityKit, id: ExampleId, oracle: Oracle): Recording {
  const first: Exchange = oracle.outcome.wire[0]!;
  const value = oracle.outcome.outcome.kind === "value" ? oracle.outcome.outcome.value : null;
  return {
    example: id,
    contract: contractDigest(kit.contract.index, { operation: oracle.example.operation.key }),
    request: { method: first.request.method, path: first.request.path, query: first.request.query },
    status: first.response?.status ?? 0,
    result: (value === undefined ? null : value) as JsonValue,
  };
}
