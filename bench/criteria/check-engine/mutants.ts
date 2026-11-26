// The mutants of wire/check-engine/mutants that do not name emitter text (lists serverMutants and
// specMutants, added by PR 5 stage C0), and the planted project the case, replay and export rows share.
//
// A server mutant is a lie in what a live API answers: bench plants it in its own independent Harbor
// script and check runs against that server with --base-url. A spec mutant is a kit generated from
// an edited spec and checked against the true one, so honest generated code lies on the wire. For
// both, a kill is: check exits 1 and names the operation, and the same run without the lie exits 0
// (a check that is red on a correct pair proves nothing by being red on a wrong one).
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startRecordingServer, type Respond, type Script } from "../../../src/wirekit/index.js";
import type { RunContext } from "../../core/criterion.js";
import { ensureSpec, SpecNotPinned } from "../../core/kits.js";
import { repoRoot } from "../../core/paths.js";
import type { ToolResult } from "../../core/tools.js";
import { harborApiScript, HARBOR_TOKEN } from "./harbor-api.js";
import { printed, repoOf, runOnce } from "./support.js";

export type ServerLie =
  | { kind: "drop-field"; field: string; inside?: string; path?: string }
  | { kind: "retype-field"; field: string; to: "string"; inside?: string; path?: string }
  | { kind: "set-field"; field: string; value: unknown; inside?: string; onlyWhenPresent?: boolean; path?: string }
  | { kind: "wrap"; key: string; path?: string }
  | { kind: "content-type"; contentType: string; text: string; path?: string }
  | { kind: "status"; status: number; body: unknown; path?: string };

export interface ServerMutant {
  id: string;
  class: string;
  payment?: boolean;
  /** "harbor": the lie is planted in bench's independent Harbor script. */
  spec: string;
  /** The operation whose answers lie ("GET /v1/customers/{id}"); a kill must name it. */
  operation: string;
  /** The lie needs a create to be seen: check runs with --allow-writes 127.0.0.1. */
  writes: boolean;
  describe: string;
  lie: ServerLie;
}

export interface SpecMutant {
  id: string;
  class: string;
  payment?: boolean;
  /** "harbor", a corpus gate id, or "file:<path under the bench repo>". */
  spec: string;
  operation: string;
  describe: string;
  /** Find and replace on the spec text the kit is generated from. Each must change the text. */
  specEdits: Array<{ find: string; replace: string }>;
}

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => Boolean(value) && typeof value === "object" && !Array.isArray(value);

/** The records a lie edits: the body, each element of an array body, or each element of body[inside]. */
function records(body: unknown, inside: string | undefined): Json[] {
  const root = inside !== undefined && isObject(body) ? body[inside] : body;
  if (Array.isArray(root)) return root.filter(isObject);
  return isObject(root) ? [root] : [];
}

/** One answer with the lie applied, and whether anything changed. */
function lieTo(respond: Respond, lie: ServerLie): { respond: Respond; changed: boolean } {
  if (lie.kind === "status") return { respond: { status: lie.status, headers: { "content-type": "application/json" }, body: { json: lie.body } }, changed: true };
  if (lie.kind === "content-type") return { respond: { ...respond, headers: { ...(respond.headers ?? {}), "content-type": lie.contentType }, body: { text: lie.text } }, changed: true };
  const body = respond.body && "json" in respond.body ? (structuredClone(respond.body.json) as unknown) : undefined;
  if (body === undefined) return { respond, changed: false };
  if (lie.kind === "wrap") return { respond: { ...respond, body: { json: { [lie.key]: body } } }, changed: true };
  let changed = false;
  for (const record of records(body, lie.inside)) {
    if (lie.kind === "drop-field") {
      if (lie.field in record) {
        delete record[lie.field];
        changed = true;
      }
    } else if (lie.kind === "retype-field") {
      if (lie.field in record && typeof record[lie.field] !== "string") {
        record[lie.field] = String(record[lie.field]);
        changed = true;
      }
    } else {
      const present = record[lie.field] !== undefined && record[lie.field] !== null;
      if ((!lie.onlyWhenPresent || present) && record[lie.field] !== lie.value) {
        record[lie.field] = lie.value;
        changed = true;
      }
    }
  }
  return { respond: changed ? { ...respond, body: { json: body } } : respond, changed };
}

/**
 * The independent Harbor script with one lie: every 2xx answer of the mutant's operation (of the one
 * path, when the lie names a path) is rewritten. Throws when the lie changed no answer: a mutant
 * that applies as a no-op is never scored.
 */
export function lyingHarborScript(mutant: ServerMutant): Script {
  const script = harborApiScript();
  let changed = 0;
  const steps = script.steps.map((step) => {
    if (step.id !== mutant.operation) return step;
    if (mutant.lie.path !== undefined && step.match.path !== mutant.lie.path) return step;
    const respond = step.respond.map((answer) => {
      if (answer.status < 200 || answer.status > 299) return answer;
      const lied = lieTo(answer, mutant.lie);
      if (lied.changed) changed += 1;
      return lied.respond;
    });
    return { ...step, respond };
  });
  if (changed === 0) throw new Error(`server mutant ${mutant.id} changed no answer of ${mutant.operation} in the independent Harbor script (a no-op lie)`);
  return { ...script, name: `${script.name ?? "independent harbor"} (${mutant.id})`, steps };
}

export interface MutantVerdict {
  id: string;
  /** undefined: not run (the reason is in note). */
  killed?: boolean;
  note: string;
}

const named = (result: ToolResult, operation: string): boolean => printed(result).includes(operation);

async function liveCheck(ctx: RunContext, spec: string, script: Script, writes: boolean): Promise<ToolResult> {
  const server = await startRecordingServer();
  try {
    server.load(script);
    const args = [spec, "--base-url", server.url, ...(writes ? ["--allow-writes", "127.0.0.1"] : []), "--json"];
    return await runOnce(ctx, "check", args, { fresh: true, timeoutMs: 300_000, env: { LOCKSTEP_TOKEN: HARBOR_TOKEN } });
  } finally {
    await server.close();
  }
}

/** The run without a lie, per write mode: started once, shared by every server mutant of a criterion run. */
export function serverControls(ctx: RunContext, spec: string): (writes: boolean) => Promise<ToolResult> {
  const memo = new Map<boolean, Promise<ToolResult>>();
  return (writes) => {
    let run = memo.get(writes);
    if (!run) {
      run = liveCheck(ctx, spec, harborApiScript(), writes);
      memo.set(writes, run);
    }
    return run;
  };
}

export async function scoreServerMutant(ctx: RunContext, spec: string, mutant: ServerMutant, control: (writes: boolean) => Promise<ToolResult>): Promise<MutantVerdict> {
  if (mutant.spec !== "harbor") return { id: mutant.id, note: `server mutants run on the independent Harbor script only, not on ${mutant.spec}` };
  const script = lyingHarborScript(mutant);
  const clean = await control(mutant.writes);
  const lied = await liveCheck(ctx, spec, script, mutant.writes);
  const mode = mutant.writes ? "--base-url --allow-writes" : "--base-url";
  if (clean.exit !== 0) return { id: mutant.id, killed: false, note: `check ${mode} exits ${clean.exit} on the server without the lie, so exit ${lied.exit} with it proves nothing` };
  const kill = lied.exit === 1 && named(lied, mutant.operation);
  return { id: mutant.id, killed: kill, note: `check ${mode}: exit ${lied.exit}${lied.exit === 1 && !kill ? `, ${mutant.operation} not named` : ""}` };
}

// ------------------------------------------------------------------------------------------------
// A planted project: lockstep.yaml, the true spec, and a kit generated from an edited copy of it.
// ------------------------------------------------------------------------------------------------

export async function specPath(ctx: RunContext, id: string): Promise<string | undefined> {
  try {
    return await ensureSpec(id, ctx.cacheDir, id.startsWith("file:") ? repoRoot() : repoOf(ctx));
  } catch (error) {
    if (error instanceof SpecNotPinned) return undefined;
    throw error;
  }
}

export type Planted = { ok: true; dir: string; specName: string; generate: ToolResult } | { ok: false; reason: string; generate?: ToolResult };

/**
 * Write a project in `dir` whose kit (./kit) is generated from `spec` with `edits` applied, then put
 * the true spec back, so that check and replay in `dir` judge that kit against the true contract.
 * With no edits the kit is the true kit (the control). An edit that changes nothing is refused.
 */
export async function plantedProject(ctx: RunContext, dir: string, spec: string, edits: SpecMutant["specEdits"]): Promise<Planted> {
  const truth = readFileSync(spec, "utf8");
  let lied = truth;
  for (const edit of edits) {
    if (!lied.includes(edit.find)) return { ok: false, reason: `the spec edit ${JSON.stringify(edit.find.trim().slice(0, 60))} is not in the spec (a stale mutant)` };
    const next = lied.split(edit.find).join(edit.replace);
    if (next === lied) return { ok: false, reason: `the spec edit ${JSON.stringify(edit.find.trim().slice(0, 60))} changes nothing` };
    lied = next;
  }
  const specName = `openapi${spec.endsWith(".json") ? ".json" : ".yaml"}`;
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, specName), lied);
  writeFileSync(join(dir, "lockstep.yaml"), `name: "bench planted"\napi:\n  spec: ./${specName}\ngenerate:\n  out: ./kit\n`);
  const generate = await runOnce(ctx, "generate", [], { cwd: dir, timeoutMs: 600_000 });
  if (generate.exit !== 0 || !existsSync(join(dir, "kit"))) return { ok: false, reason: `generate on the edited spec exits ${generate.exit}`, generate };
  writeFileSync(join(dir, specName), truth);
  return { ok: true, dir, specName, generate };
}

/** Put the true kit in a planted project: generate again from the true spec that is now in it (the fix). */
export async function fixProject(ctx: RunContext, planted: Extract<Planted, { ok: true }>): Promise<ToolResult> {
  return runOnce(ctx, "generate", [], { cwd: planted.dir, timeoutMs: 600_000 });
}

/** The true-kit run per spec, started once per criterion run: check in a project whose kit comes from the true spec. */
export function specControls(ctx: RunContext): (specId: string, spec: string) => Promise<ToolResult | string> {
  const memo = new Map<string, Promise<ToolResult | string>>();
  return (specId, spec) => {
    let run = memo.get(specId);
    if (!run) {
      run = (async () => {
        const project = await plantedProject(ctx, join(ctx.scratch, `spec-control-${memo.size}`), spec, []);
        if (!project.ok) return project.reason;
        return runOnce(ctx, "check", ["--json"], { cwd: project.dir, timeoutMs: 600_000 });
      })();
      memo.set(specId, run);
    }
    return run;
  };
}

export async function scoreSpecMutant(ctx: RunContext, mutant: SpecMutant, control: (specId: string, spec: string) => Promise<ToolResult | string>): Promise<MutantVerdict> {
  const spec = await specPath(ctx, mutant.spec);
  if (!spec) return { id: mutant.id, note: `spec ${mutant.spec} not available` };
  const project = await plantedProject(ctx, join(ctx.scratch, `spec-mutant-${mutant.id.replace(/[^a-z0-9-]/gi, "_")}`), spec, mutant.specEdits);
  if (!project.ok) return { id: mutant.id, note: project.reason };
  const clean = await control(mutant.spec, spec);
  if (typeof clean === "string") return { id: mutant.id, note: `no control run: ${clean}` };
  const lied = await runOnce(ctx, "check", ["--json"], { cwd: project.dir, timeoutMs: 600_000 });
  if (clean.exit !== 0) return { id: mutant.id, killed: false, note: `check exits ${clean.exit} on the true kit of ${mutant.spec}, so exit ${lied.exit} on the lying kit proves nothing` };
  const kill = lied.exit === 1 && named(lied, mutant.operation);
  return { id: mutant.id, killed: kill, note: `check on a kit generated from the edited spec: exit ${lied.exit}${lied.exit === 1 && !kill ? `, ${mutant.operation} not named` : ""}` };
}

/** Copy a project (for a second run that must not see the first run's files). */
export function copyProject(from: string, to: string): string {
  cpSync(from, to, { recursive: true, filter: (path) => !path.endsWith("/.tmp") });
  return to;
}
