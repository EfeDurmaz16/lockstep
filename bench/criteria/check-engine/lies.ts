// check-engine rows that plant a lie and ask whether check kills it: CE-02 the mutant catalog,
// CE-08 query styles every surface may encode wrong, CE-09 retries of a keyless POST.
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startWorker, WirekitError, type WorkerTarget } from "../../../src/wirekit/index.js";
import { defaultLoadSpec } from "../../core/context.js";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import { ensureSpec, SpecNotPinned } from "../../core/kits.js";
import { globMatch } from "../../core/mutation.js";
import { listFiles, repoRoot } from "../../core/paths.js";
import { pool } from "../../core/runner.js";
import type { EvidenceRef } from "../../core/types.js";
import { checkDoc } from "./local.js";
import { scoreServerMutant, scoreSpecMutant, serverControls, specControls, type MutantVerdict, type ServerMutant, type SpecMutant } from "./mutants.js";
import { canned, cannedTree, criteriaFile, exitLine, firstLine, harborSpec, labelsOf, plantedBuild, plantedFixture, printed, runOnce, SYSTEM, TS_RETRIES_KEYLESS_POST } from "./support.js";

// ------------------------------------------------------------------------------------------------
// CE-02: the mutant catalog. A mutant is a set of edits to a generated kit, the way a generator bug
// lies in every copy of the code. check runs in a project whose lockstep.yaml points generate.out
// at the mutated kit: a check that does not judge the committed kit cannot kill it.
// ------------------------------------------------------------------------------------------------

export interface Mutant {
  id: string;
  /** "wrong-route", "double-post", "dropped-body-field", "wrong-id", ... */
  class: string;
  /** "harbor", "widget", or a corpus gate id. */
  spec: string;
  /** The operation the lie is on ("POST /v1/shipments"); a kill must name it. */
  operation: string;
  edits: Array<{ glob: string; find: string; replace: string }>;
}
interface MutantLabels {
  schema?: string;
  mutants: Mutant[];
  /** Kit edits added after the first list (PR 5); same shape and kill rule. */
  kitMutants?: Mutant[];
  /** Lies in what a live API answers, and kits generated from an edited spec (mutants.ts). */
  serverMutants?: ServerMutant[];
  specMutants?: SpecMutant[];
  /** Mutant ids of the payment classes (wrong id, double POST, dropped amount), over every list. */
  paymentClasses?: Record<string, string[]>;
}

/** Used when the catalog is not committed: one wrong route on an operation the README does not show. */
const BUILT_IN: Mutant = {
  id: "builtin-shipment-route",
  class: "wrong-route",
  spec: "harbor",
  operation: "GET /v1/shipments/{id}",
  edits: [{ glob: "**/*", find: "/v1/shipments/", replace: "/v1/shipmentz/" }],
};
const MUST_KILL = ["double-post", "dropped-body-field", "wrong-route"];

async function specFile(ctx: RunContext, id: string): Promise<string | undefined> {
  if (id === "harbor") return harborSpec(ctx);
  if (id === "widget") return join(ctx.subject.kind === "tool" ? ctx.subject.root : repoRoot(), "examples", "widget", "openapi.yaml");
  try {
    return await ensureSpec(id, ctx.cacheDir, repoRoot());
  } catch (error) {
    if (error instanceof SpecNotPinned) return undefined;
    throw error;
  }
}

function project(dir: string, spec: string): void {
  mkdirSync(dir, { recursive: true });
  cpSync(spec, join(dir, `openapi${spec.endsWith(".json") ? ".json" : ".yaml"}`));
  writeFileSync(join(dir, "lockstep.yaml"), `name: "bench mutant"\napi:\n  spec: ./openapi${spec.endsWith(".json") ? ".json" : ".yaml"}\ngenerate:\n  out: ./kit\n`);
}

function applyEdits(kit: string, mutant: Mutant): number {
  let changed = 0;
  for (const file of listFiles(kit)) {
    if (!mutant.edits.some((edit) => globMatch(edit.glob, file))) continue;
    const path = join(kit, file);
    const before = readFileSync(path, "utf8");
    let after = before;
    for (const edit of mutant.edits) if (globMatch(edit.glob, file)) after = after.split(edit.find).join(edit.replace);
    if (after !== before) {
      writeFileSync(path, after);
      changed += 1;
    }
  }
  return changed;
}

export const ce02 = defineCriterion({
  id: "check-engine/CE-02",
  area: "check-engine",
  version: 2,
  owner: 5,
  mode: "machine",
  buyerFirst: true,
  tier: "merge",
  timeoutMs: 900_000,
  subjectKinds: SYSTEM,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const labels = labelsOf<MutantLabels>(ctx, "wire/check-engine/mutants");
    const mutants = labels ? [...labels.mutants, ...(labels.kitMutants ?? [])] : [BUILT_IN];
    // The lists that name no emitter text run on a real build only: a canned fixture has one answer per command.
    const live = ctx.subject.kind === "tool";
    const serverMutants = live ? (labels?.serverMutants ?? []) : [];
    const specMutants = live ? (labels?.specMutants ?? []) : [];
    const classOf = new Map<string, string>([...mutants, ...serverMutants, ...specMutants].map((mutant) => [mutant.id, mutant.class]));
    const evidence: EvidenceRef[] = [];
    const killed = new Map<string, boolean>();
    let notRun = 0;
    const settle = (mutant: { id: string; class: string; operation: string }, verdict: MutantVerdict): void => {
      if (verdict.killed === undefined) {
        notRun += 1;
        evidence.push({ kind: "exit", summary: `${mutant.id}: ${verdict.note}` });
        return;
      }
      killed.set(mutant.id, verdict.killed);
      evidence.push({ kind: "result", summary: `${mutant.id} (${mutant.class}, ${mutant.operation}): ${verdict.note}, ${verdict.killed ? "killed" : "survived"}` });
    };
    const kitMutant = async (mutant: Mutant): Promise<void> => {
      const dir = join(ctx.scratch, `mutant-${mutant.id.replace(/[^a-z0-9-]/gi, "_")}`);
      if (ctx.subject.kind !== "fixture") {
        const spec = await specFile(ctx, mutant.spec);
        if (!spec) {
          notRun += 1;
          evidence.push({ kind: "exit", summary: `${mutant.id}: spec ${mutant.spec} not available` });
          return;
        }
        project(dir, spec);
        const generated = await runOnce(ctx, "generate", [], { cwd: dir, timeoutMs: 600_000 });
        if (generated.exit !== 0 || !existsSync(join(dir, "kit"))) {
          notRun += 1;
          evidence.push(exitLine(`${mutant.id}: generate`, generated));
          return;
        }
        if (applyEdits(join(dir, "kit"), mutant) === 0) {
          notRun += 1;
          evidence.push({ kind: "exit", summary: `${mutant.id}: the mutant changed no kit file (stale mutant)` });
          return;
        }
      } else mkdirSync(dir, { recursive: true });
      const result = await runOnce(ctx, "check", ["--json"], { cwd: dir, timeoutMs: 600_000 });
      const doc = checkDoc(result);
      const named = printed(result).includes(mutant.operation) || JSON.stringify(doc ?? {}).includes(mutant.operation);
      const kill = result.exit === 1 && named;
      killed.set(mutant.id, kill);
      evidence.push({ kind: "result", summary: `${mutant.id} (${mutant.class}, ${mutant.operation}): exit ${result.exit}, ${kill ? "killed" : "survived"}` });
    };
    const serverControl = serverControls(ctx, harborSpec(ctx));
    const specControl = specControls(ctx);
    const jobs: Array<() => Promise<void>> = [
      ...mutants.map((mutant) => () => kitMutant(mutant)),
      ...serverMutants.map((mutant) => async () => settle(mutant, await scoreServerMutant(ctx, harborSpec(ctx), mutant, serverControl))),
      ...specMutants.map((mutant) => async () => settle(mutant, await scoreSpecMutant(ctx, mutant, specControl))),
    ];
    await pool(jobs, 4, (job) => job());
    const judged = [...killed.values()];
    const rate = judged.length ? judged.filter(Boolean).length / judged.length : 0;
    const classMiss = MUST_KILL.filter((name) => [...killed].some(([id, kill]) => classOf.get(id) === name && kill === false));
    const paymentMiss = Object.entries(labels?.paymentClasses ?? {}).filter(([, ids]) => ids.some((id) => killed.get(id) === false)).map(([name]) => name);
    if (labels?.paymentClasses) evidence.push({ kind: "result", summary: `payment classes (gate G5-01 asks 100%): ${paymentMiss.length ? `not fully killed: ${paymentMiss.join(", ")}` : "every judged mutant killed"}` });
    const line = `${judged.filter(Boolean).length} of ${judged.length} mutants killed${notRun ? `, ${notRun} not run` : ""}`;
    if (!labels) {
      if (judged.length && rate < 1) return ctx.fail(`check does not kill the built-in wrong-route mutant on a kit it should be judging (${line}); the catalog wire/check-engine/mutants is not committed`, evidence);
      return ctx.unknown(`built-in mutant: ${line}; the catalog wire/check-engine/mutants is not committed yet`, evidence);
    }
    if (notRun) return ctx.unknown(line, evidence);
    if (rate >= 0.95 && classMiss.length === 0) return ctx.pass(line, evidence);
    if (rate >= 0.8) return ctx.partial(`${line}${classMiss.length ? `; classes not fully killed: ${classMiss.join(", ")}` : ""}`, evidence);
    return ctx.fail(`${line}${classMiss.length ? `; classes not fully killed: ${classMiss.join(", ")}` : ""}`, evidence);
  },
  redFixtures: [
    {
      id: "mutants-survive",
      describe: "check passes a kit whose shipments route was changed in every copy",
      build: (fx) => cannedTree(fx, "tree", { "tool/check.json": canned(0, JSON.stringify({ schema: "lockstep.check/v2", ok: true, operations: [] })) }),
    },
  ],
});

// ------------------------------------------------------------------------------------------------
// CE-08: query styles (deepObject, form explode false, pipeDelimited). Each surface of the kit is
// called through wirekit and its query is compared with the OpenAPI serialization; check must fail
// when any surface encodes it differently.
// ------------------------------------------------------------------------------------------------

export const QUERY_SPEC = "check-engine/data/query-styles.yaml";
const QUERY = { filter: { status: "open", owner: "ada" }, tags: ["a", "b"], ids: [1, 2] };
const EXPECTED = ["filter[owner]=ada", "filter[status]=open", "ids=1|2", "tags=a,b"];

function decodedPairs(query: string): string[] {
  return query
    .split("&")
    .filter(Boolean)
    .map((pair) => {
      const [key, value = ""] = pair.split("=");
      const decode = (text: string) => decodeURIComponent(text.replace(/\+/g, " "));
      return `${decode(key!)}=${decode(value)}`;
    })
    .sort();
}

const TARGETS: WorkerTarget[] = ["ts", "python", "python-async", "go", "cli", "mcp"];

async function measureEncodings(ctx: RunContext): Promise<Record<string, string>> {
  if (ctx.subject.kind === "fixture") {
    const path = join(ctx.subject.root, "encodings.json");
    return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Record<string, string>) : {};
  }
  const kit = await ctx.kit(`file:${criteriaFile(QUERY_SPEC)}`);
  const server = await ctx.server();
  const out: Record<string, string> = {};
  for (const target of TARGETS) {
    const surface = target === "python-async" ? "python" : target;
    if (!kit.manifest?.packages[surface]) continue;
    const opKey = kit.manifest.operations.map((operation) => operation.key).find((key) => key.startsWith("GET /v1/items"));
    if (!opKey) continue;
    let worker;
    try {
      const scratch = join(ctx.scratch, `host-${target}`);
      mkdirSync(scratch, { recursive: true });
      worker = await startWorker(server, defaultLoadSpec(kit, target), { scratch, cacheDir: join(ctx.cacheDir, "hosts"), callTimeoutMs: 60_000, startTimeoutMs: 120_000 });
    } catch (error) {
      if (error instanceof WirekitError && error.code === "toolchain-missing") continue;
      throw error;
    }
    try {
      const result = await worker.call(opKey, { path: {}, query: QUERY, headers: {}, cookies: {} }, "call", {
        script: { steps: [{ match: { method: "GET", path: "/v1/items" }, respond: [{ status: 200, headers: { "content-type": "application/json" }, body: { json: [] } }] }] },
      });
      const sent = result.wire[0];
      if (sent) out[target] = sent.request.query;
    } catch (error) {
      if (!(error instanceof WirekitError)) throw error;
    } finally {
      await worker.close();
    }
  }
  return out;
}

export const ce08 = defineCriterion({
  id: "check-engine/CE-08",
  area: "check-engine",
  version: 1,
  owner: 5,
  mode: "machine",
  buyerFirst: false,
  tier: "merge",
  subjectKinds: SYSTEM,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const encodings = await measureEncodings(ctx);
    const evidence: EvidenceRef[] = [];
    const wrong: string[] = [];
    for (const [target, query] of Object.entries(encodings)) {
      const pairs = decodedPairs(query);
      const right = JSON.stringify(pairs) === JSON.stringify(EXPECTED);
      if (!right) wrong.push(target);
      evidence.push({ kind: "wire", summary: `${target} sent ?${decodedPairs(query).join("&").slice(0, 120)}${right ? " (right)" : " (not the document's encoding)"}` });
    }
    if (Object.keys(encodings).length === 0) return ctx.unknown("no surface of the query-style kit could be called", evidence);
    const result = await runOnce(ctx, "check", [criteriaFile(QUERY_SPEC), "--json"], { timeoutMs: 300_000 });
    evidence.push(exitLine("check on the query-style trap", result));
    if (wrong.length && result.exit === 0) return ctx.fail(`check passes while ${wrong.join(", ")} encode the query differently from the document`, evidence);
    if (wrong.length && result.exit !== 1) return ctx.unknown(`check ends with exit ${result.exit}: ${firstLine(result.stderr)}`, evidence);
    if (!wrong.length && result.exit !== 0) return ctx.fail(`every measured surface encodes the query right, yet check exits ${result.exit}`, evidence);
    return ctx.pass(wrong.length ? `check fails the query-style trap where ${wrong.join(", ")} encode it wrong` : `all ${Object.keys(encodings).length} measured surfaces encode the query as documented and check passes`, evidence);
  },
  redFixtures: [
    {
      id: "shared-blindness",
      describe: "TypeScript sends filter=[object Object]&tags=a&tags=b and check still passes",
      build: (fx) =>
        cannedTree(fx, "tree", {
          "encodings.json": JSON.stringify({ ts: "filter=%5Bobject%20Object%5D&tags=a&tags=b&ids=1&ids=2" }),
          "tool/check.json": canned(0, JSON.stringify({ schema: "lockstep.check/v2", ok: true })),
        }),
    },
  ],
});

// ------------------------------------------------------------------------------------------------
// CE-09: retry behavior. A build whose TypeScript SDK retries a POST sent without an idempotency key
// (the old M13) must fail check; that needs scripted 429, 503 and timeouts in check.
// ------------------------------------------------------------------------------------------------

export const ce09 = defineCriterion({
  id: "check-engine/CE-09",
  area: "check-engine",
  // v2: the TypeScript runtime the kit emits lives in legacy-emit/ts-runtime.js; v1 planted generate.js,
  // where it was before PR 3 moved it.
  version: 2,
  owner: 5,
  mode: "machine",
  buyerFirst: false,
  tier: "merge",
  subjectKinds: SYSTEM,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const control = await runOnce(ctx, "check", [harborSpec(ctx), "--json"], { timeoutMs: 300_000 });
    const evidence: EvidenceRef[] = [exitLine("control: check on Harbor", control)];
    if (control.exit !== 0) return ctx.unknown(`check exits ${control.exit} on the unplanted Harbor kit`, evidence);
    const planted = plantedBuild(ctx, TS_RETRIES_KEYLESS_POST);
    if (!planted.ok) return ctx.unknown(planted.reason, evidence);
    const result = await runOnce(ctx, "check", [harborSpec(ctx), "--json"], { runner: planted, timeoutMs: 300_000 });
    evidence.push(exitLine("planted: the TypeScript SDK retries a keyless POST", result));
    if (result.exit === 0) return ctx.fail("check passes a kit whose TypeScript SDK retries a POST that has no idempotency key (no fault injection)", evidence);
    if (result.exit !== 1) return ctx.unknown(`the planted check ended with exit ${result.exit}: ${firstLine(result.stderr)}`, evidence);
    return ctx.pass("check fails a kit that retries a keyless POST", evidence);
  },
  redFixtures: [
    {
      id: "keyless-retry-passes",
      describe: "check passes with a TypeScript SDK that sends a keyless POST three times on 503",
      build: (fx) => cannedTree(fx, "tree", plantedFixture({ check: canned(0, "{}") }, { check: canned(0, "{}") })),
    },
  ],
});
