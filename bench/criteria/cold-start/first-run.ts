// cold-start CS-01, CS-02 (buyer-first) and CS-09: a stranger's first minutes. CS-01: from a clean
// directory with the Resend spec, init, generate and check reach exit 0 with no manual edit inside
// 5 minutes of machine time. CS-02: init without a spec and `run <docs url>` each point at the no-spec
// path (fleet or recover). CS-09: `lockstep <spec>` on the Resend spec ends inside 120 s wall.
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { extname, join } from "node:path";
import { startRecordingServer } from "../../../src/wirekit/index.js";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import { ensureSpec } from "../../core/kits.js";
import type { EvidenceRef } from "../../core/types.js";
import { fakeTree } from "../architecture/support.js";
import { exitLine, gitIn } from "../security/support.js";

const RESEND = "resend";

/** The pinned Resend spec (fetched into the bench cache by its pinned URL and sha256); a fixture carries resend.yaml. */
export async function resendSpec(ctx: RunContext): Promise<string> {
  if (ctx.subject.kind === "fixture") return join(ctx.subject.root, "resend.yaml");
  return ensureSpec(RESEND, ctx.cacheDir, ctx.subject.root);
}

/** A clean directory holding only the spec, as a git repo (init stops its search at the git root). */
export async function cleanRepoWithSpec(ctx: RunContext, name: string, spec: string): Promise<string> {
  const dir = join(ctx.scratch, name);
  mkdirSync(dir, { recursive: true });
  if (existsSync(spec)) copyFileSync(spec, join(dir, `resend${extname(spec) || ".yaml"}`));
  await gitIn(dir, ["init", "-q"]);
  return dir;
}

const NO_SPEC_PATH = /\blockstep\s+(fleet|recover)\b/;

export const cs01 = defineCriterion({
  id: "cold-start/CS-01",
  area: "cold-start",
  version: 1,
  owner: 6,
  mode: "machine",
  buyerFirst: true,
  tier: "merge",
  subjectKinds: ["tool", "fixture"],
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const spec = await resendSpec(ctx);
    const dir = await cleanRepoWithSpec(ctx, "api", spec);
    const evidence: EvidenceRef[] = [];
    let total = 0;
    for (const step of ["init", "generate", "check"]) {
      const remaining = Math.max(10_000, ctx.deadline - Date.now() - 5_000);
      const result = await ctx.tool.run(step, [], { cwd: dir, timeoutMs: Math.min(300_000, remaining) });
      total += result.ms;
      evidence.push({ kind: "exit", summary: exitLine(`lockstep ${step}`, result) });
      if (result.timedOut) return ctx.fail(`lockstep ${step} did not finish inside its time (${(total / 1000).toFixed(0)} s so far)`, evidence);
      if (result.exit !== 0) return ctx.fail(`lockstep ${step} exits ${result.exit} on the Resend spec with no manual edit`, evidence);
    }
    evidence.push({ kind: "timing", summary: `init, generate, check: ${(total / 1000).toFixed(1)} s of machine time` });
    if (total > 300_000) return ctx.fail(`init, generate and check pass but take ${(total / 1000).toFixed(0)} s, above 5 minutes`, evidence);
    return ctx.pass(`init, generate and check exit 0 on the Resend spec in ${(total / 1000).toFixed(1)} s with no edit`, evidence);
  },
  redFixtures: [
    {
      id: "check-fails",
      describe: "check exits 1 on the stranger's own spec",
      build: (fx) =>
        fakeTree(fx, "tree", {
          "resend.yaml": "openapi: 3.1.0\n",
          "tool/init.json": JSON.stringify({ exit: 0, stdout: "wrote lockstep.yaml\n" }),
          "tool/generate.json": JSON.stringify({ exit: 0, stdout: "wrote 219 files\n" }),
          "tool/check.json": JSON.stringify({ exit: 1, stdout: "Result: FAIL\n" }),
        }),
    },
  ],
});

export const cs02 = defineCriterion({
  id: "cold-start/CS-02",
  area: "cold-start",
  version: 1,
  owner: 2,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["tool", "fixture"],
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const evidence: EvidenceRef[] = [];
    const missing: string[] = [];
    // init in a repo with no spec at all.
    const empty = join(ctx.scratch, "no-spec");
    mkdirSync(empty, { recursive: true });
    await gitIn(empty, ["init", "-q"]);
    const init = await ctx.tool.run("init", [], { cwd: empty, timeoutMs: 60_000 });
    const initText = `${init.stdout}\n${init.stderr}`;
    evidence.push({ kind: "exit", summary: `init with no spec: exit ${init.exit}; ${NO_SPEC_PATH.test(initText) ? `points at ${NO_SPEC_PATH.exec(initText)![0]}` : "names neither lockstep fleet nor lockstep recover"}` });
    if (!NO_SPEC_PATH.test(initText)) missing.push("init without a spec");
    // run on an HTML docs page served on a real socket.
    const docs = await startRecordingServer();
    try {
      docs.load({ steps: [], fallback: { status: 200, headers: { "content-type": "text/html; charset=utf-8" }, body: { text: "<!doctype html><html><head><title>API reference</title></head><body><h1>API reference</h1><pre>GET https://api.example.test/v1/items</pre></body></html>" } } });
      const cwd = join(ctx.scratch, "run");
      mkdirSync(cwd, { recursive: true });
      const run = await ctx.tool.run("run", [`${docs.url}/docs/`], { cwd, timeoutMs: 60_000 });
      const runText = `${run.stdout}\n${run.stderr}`;
      evidence.push({ kind: "exit", summary: `run <docs url>: exit ${run.exit}; ${NO_SPEC_PATH.test(runText) ? `points at ${NO_SPEC_PATH.exec(runText)![0]}` : "names neither lockstep fleet nor lockstep recover"}` });
      if (!NO_SPEC_PATH.test(runText)) missing.push("run <docs url>");
    } finally {
      await docs.close();
    }
    if (missing.length === 2) return ctx.fail("neither init without a spec nor run <docs url> points at lockstep fleet or lockstep recover", evidence);
    if (missing.length) return ctx.fail(`${missing.join(" and ")} does not point at lockstep fleet or lockstep recover`, evidence);
    return ctx.pass("init without a spec and run <docs url> both print the next command for the no-spec path", evidence);
  },
  redFixtures: [
    {
      id: "dead-ends",
      describe: "init and run end at a placeholder and a parser error with no next command",
      build: (fx) =>
        fakeTree(fx, "tree", {
          "tool/init.json": JSON.stringify({ exit: 0, stdout: "Wrote a placeholder spec. Next: lockstep inspect\n" }),
          "tool/run.json": JSON.stringify({ exit: 2, stderr: "is an HTML page, not an API description\n" }),
        }),
    },
  ],
});

export const cs09 = defineCriterion({
  id: "cold-start/CS-09",
  area: "cold-start",
  version: 1,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["tool", "fixture"],
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const spec = await resendSpec(ctx);
    const dir = await cleanRepoWithSpec(ctx, "spec-shortcut", spec);
    const file = join(dir, `resend${extname(spec) || ".yaml"}`);
    const result = await ctx.tool.run(ctx.subject.kind === "fixture" ? "spec" : file, [], { cwd: dir, timeoutMs: 130_000 });
    const evidence: EvidenceRef[] = [{ kind: "timing", summary: exitLine("lockstep <resend spec>", result) }];
    if (result.timedOut || result.ms > 120_000) return ctx.fail(`lockstep <spec> on the Resend spec ran past 120 s (${(result.ms / 1000).toFixed(0)} s)`, evidence);
    if (result.exit === null || result.exit > 2) return ctx.fail(`lockstep <spec> crashed (exit ${result.exit}) after ${(result.ms / 1000).toFixed(1)} s`, evidence);
    if (result.exit !== 0) return ctx.fail(`lockstep <spec> exits ${result.exit} on the Resend spec`, evidence);
    return ctx.pass(`lockstep <spec> on the Resend spec ends in ${(result.ms / 1000).toFixed(1)} s`, evidence);
  },
  redFixtures: [
    {
      id: "slow-shortcut",
      describe: "lockstep <spec> runs past 120 s",
      build: (fx) => fakeTree(fx, "tree", { "resend.yaml": "openapi: 3.1.0\n", "tool/spec.json": JSON.stringify({ exit: null, stderr: "killed\n" }) }),
    },
  ],
});
