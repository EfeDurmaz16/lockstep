// ci-github CG-01, CG-02 (buyer-first, owner PR 8) and CG-09 (owner PR 8): the drift gate on the
// path a customer takes. CG-01: a fresh kit verifies green in a clean clone, and the commit the
// rendered workflow pins generates the same bytes as this build (scripts/action-pin-parity.mjs).
// CG-02: `bump --write`, `generate`, `verify` exits 0 in both layouts. CG-09: a stale kit's verify
// message names the generator build commit, and its counts add up.
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import type { EvidenceRef } from "../../core/types.js";
import { fakeTree } from "../architecture/support.js";
import { exitLine, fakeBuild, gitIn, proc } from "../security/support.js";
import { harborApiRepo } from "./repo.js";

const HARBOR_STUB: Record<string, string> = {
  "examples/harbor/openapi.yaml": "openapi: 3.0.3\ninfo: { title: Harbor, version: '1' }\npaths: {}\n",
  "examples/harbor/openapi-v2.yaml": "openapi: 3.0.3\ninfo: { title: Harbor, version: '2' }\npaths: {}\n",
};

async function commitAll(dir: string, message: string): Promise<void> {
  await gitIn(dir, ["add", "-A"]);
  await gitIn(dir, ["commit", "-q", "--allow-empty", "-m", message]);
}

/** A kit generated with `--out .` into its own git repo (the kit is the repo root), committed. */
async function kitRootRepo(ctx: RunContext, dir: string, specFile: string): Promise<{ exit: number | null }> {
  mkdirSync(dir, { recursive: true });
  const generated = await ctx.tool.run("generate", [specFile, "--out", dir], { cwd: dirname(dir), timeoutMs: 300_000 });
  await gitIn(dir, ["init", "-q"]);
  await commitAll(dir, "kit v1");
  return { exit: generated.exit };
}

/** The spec copy a kit-root project reads (its lockstep.yaml names it). */
function kitSpecFile(dir: string): string {
  const yaml = existsSync(join(dir, "lockstep.yaml")) ? readFileSync(join(dir, "lockstep.yaml"), "utf8") : "";
  const named = /^\s*spec:\s*(\S+)\s*$/m.exec(yaml)?.[1];
  return join(dir, named ?? "openapi.yaml");
}

export const cg01 = defineCriterion({
  id: "ci-github/CG-01",
  area: "ci-github",
  version: 1,
  owner: 8,
  mode: "machine",
  buyerFirst: true,
  tier: "nightly",
  subjectKinds: ["tool", "fixture"],
  exemplarRefs: [],
  applies: (ctx) => (existsSync(join(ctx.subject.root, "scripts", "action-pin-parity.mjs")) || ctx.subject.kind === "fixture" ? true : { na: "the tree has no scripts/action-pin-parity.mjs" }),
  async run(ctx) {
    const evidence: EvidenceRef[] = [];
    const failures: string[] = [];
    // A fresh kit, committed, cloned into a clean checkout, verified there with this build.
    const origin = join(ctx.scratch, "kit-origin");
    const spec = join(ctx.subject.root, "examples", "harbor", "openapi.yaml");
    const made = await kitRootRepo(ctx, origin, spec);
    const clone = join(ctx.scratch, "checkout");
    await gitIn(ctx.scratch, ["clone", "-q", origin, clone]);
    const verify = await ctx.tool.run("verify", [], { cwd: clone, timeoutMs: 120_000 });
    evidence.push({ kind: "exit", summary: exitLine(`fresh kit (generate exit ${made.exit}), lockstep verify in a clean clone`, verify) });
    if (verify.exit !== 0) failures.push(`verify exits ${verify.exit} on a fresh kit in a clean checkout`);
    // The pinned commit against this build, as the rendered workflow's first job would see it.
    const parity = await proc(ctx, "action-pin-parity", process.execPath, [join(ctx.subject.root, "scripts", "action-pin-parity.mjs")], { cwd: ctx.subject.root, env: { TMPDIR: ctx.scratch }, timeoutMs: Math.max(60_000, ctx.deadline - Date.now() - 10_000) });
    evidence.push({ kind: "exit", summary: exitLine("node scripts/action-pin-parity.mjs", parity, 8) });
    const drifted = (parity.stdout.match(/DRIFT/g) ?? []).length;
    if (parity.timedOut) return ctx.unknown("the pin parity run did not finish before the deadline", evidence);
    if (/could not be fetched|did not install|is missing; run pnpm build/.test(parity.stderr) && parity.exit !== 0) {
      if (failures.length) return ctx.fail(failures.join("; "), evidence);
      return ctx.unknown(`the pin parity run could not start: ${parity.stderr.trim().split("\n").pop()?.slice(0, 160) ?? ""}`, evidence);
    }
    if (parity.exit !== 0) failures.push(`the pinned action commit does not generate the same bytes as this build (${drifted} fixture kits drift, exit ${parity.exit})`);
    if (failures.length) return ctx.fail(failures.join("; "), evidence);
    return ctx.pass("a fresh kit verifies in a clean checkout, and the pinned action commit verifies every fixture kit this build generates", evidence);
  },
  redFixtures: [
    {
      id: "pin-drift",
      describe: "the pinned action commit sees every fixture kit of this build as drifted",
      build: (fx) =>
        fakeTree(fx, "tree", {
          ...HARBOR_STUB,
          "tool/generate.json": JSON.stringify({ exit: 0, stdout: "wrote 131 files\n" }),
          "tool/verify.json": JSON.stringify({ exit: 0, stdout: "verify: kit . matches openapi.yaml\n" }),
          "proc/action-pin-parity.json": JSON.stringify({ exit: 1, stdout: "  examples/harbor/openapi.yaml       DRIFT (exit 1)\n  examples/widget/openapi.yaml       DRIFT (exit 1)\n" }),
        }),
    },
  ],
});

interface LayoutResult {
  layout: string;
  steps: string[];
  verify: number | null;
}

export const cg02 = defineCriterion({
  id: "ci-github/CG-02",
  area: "ci-github",
  version: 1,
  owner: 8,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["tool"],
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const evidence: EvidenceRef[] = [];
    const results: LayoutResult[] = [];
    // Layout 1: the kit inside the API repo (lockstep.yaml at the root, generate.out ./generated).
    {
      const repo = await harborApiRepo(ctx, join(ctx.scratch, "api-repo"), { kit: true, fleet: false });
      const steps: string[] = [];
      const bump = await ctx.tool.run("bump", ["openapi.yaml", "--base", "main", "--write"], { cwd: repo.dir, timeoutMs: 120_000 });
      steps.push(`bump exit ${bump.exit}`);
      const generate = await ctx.tool.run("generate", [], { cwd: repo.dir, timeoutMs: 300_000 });
      steps.push(`generate exit ${generate.exit}`);
      await commitAll(repo.dir, "kit: regenerate");
      const verify = await ctx.tool.run("verify", [], { cwd: repo.dir, timeoutMs: 120_000 });
      steps.push(exitLine("verify", verify, 1));
      results.push({ layout: "kit inside the API repo", steps, verify: verify.exit });
    }
    // Layout 2: the kit is the repo root (generate --out .), the spec edited in place.
    {
      const dir = join(ctx.scratch, "kit-root");
      const made = await kitRootRepo(ctx, dir, join(ctx.subject.root, "examples", "harbor", "openapi.yaml"));
      const steps: string[] = [`generate v1 exit ${made.exit}`];
      cpSync(join(ctx.subject.root, "examples", "harbor", "openapi-v2.yaml"), kitSpecFile(dir));
      await commitAll(dir, "spec: v2");
      const bump = await ctx.tool.run("bump", ["--base", "HEAD~1", "--write"], { cwd: dir, timeoutMs: 120_000 });
      steps.push(`bump exit ${bump.exit}`);
      const generate = await ctx.tool.run("generate", [], { cwd: dir, timeoutMs: 300_000 });
      steps.push(`generate exit ${generate.exit}`);
      await commitAll(dir, "kit: regenerate");
      const verify = await ctx.tool.run("verify", [], { cwd: dir, timeoutMs: 120_000 });
      steps.push(exitLine("verify", verify, 1));
      results.push({ layout: "kit as the repo root", steps, verify: verify.exit });
    }
    for (const result of results) evidence.push({ kind: "exit", summary: `${result.layout}: ${result.steps.join("; ")}`.slice(0, 400) });
    const red = results.filter((result) => result.verify !== 0);
    if (red.length === results.length) return ctx.fail(`verify is red after bump --write and generate in both layouts`, evidence);
    if (red.length) return ctx.partial(`verify is red after bump --write and generate when the ${red.map((result) => result.layout).join(", ")}`, evidence);
    return ctx.pass("bump --write, generate, verify exits 0 in both layouts", evidence);
  },
  redFixtures: [
    {
      id: "verify-red-after-bump",
      describe: "a build whose verify disagrees with generate after a bump",
      build: (fx) =>
        fakeBuild(
          fx,
          "build",
          `// A fake Lockstep: generate and bump succeed; verify always finds drift.
const [command] = process.argv.slice(2);
if (command === "generate" || command === "bump") process.exit(0);
if (command === "verify") { process.stdout.write("verify: 25 of 131 files drifted\\n"); process.exit(1); }
process.stderr.write("unknown command " + command + "\\n"); process.exit(2);
`,
          HARBOR_STUB,
        ),
    },
  ],
});

/** The commit of the Lockstep build under test, or undefined when it is not in a git checkout. */
async function buildCommit(ctx: RunContext): Promise<string | undefined> {
  if (ctx.subject.kind === "fixture") return readFileSafe(join(ctx.subject.root, "build-commit.txt"))?.trim();
  if (!ctx.subject.lockstepCli) return undefined;
  const result = await gitIn(dirname(ctx.subject.lockstepCli), ["rev-parse", "HEAD"]);
  return result.exit === 0 ? result.stdout.trim() : undefined;
}
function readFileSafe(path: string): string | undefined {
  return existsSync(path) ? readFileSync(path, "utf8") : undefined;
}

/**
 * Make the kit's record name another generator build. A v2 record (design-pr8.md 2.8: generator is a
 * GeneratorRef with version, contract, commit and tree) is edited as JSON: an older version, the contract
 * one lower and another commit. A v1 record keeps the v1 edit (the first x.y.z "version" becomes 0.0.1).
 */
function recordAnotherGenerator(manifest: string): boolean {
  if (!existsSync(manifest)) return false;
  const text = readFileSync(manifest, "utf8");
  try {
    const doc = JSON.parse(text) as { generator?: Record<string, unknown> };
    const generator = doc.generator;
    if (generator && typeof generator === "object" && typeof generator.version === "string") {
      generator.version = "0.0.1";
      if (typeof generator.contract === "number") generator.contract = Math.max(0, generator.contract - 1);
      if (typeof generator.commit === "string") generator.commit = "0".repeat(40);
      writeFileSync(manifest, `${JSON.stringify(doc, null, 2)}\n`);
      return true;
    }
  } catch {
    // not JSON: the v1 edit below
  }
  const next = text.replace(/("version":\s*")(\d+\.\d+\.\d+[^"]*)(")/, "$10.0.1$3");
  if (next === text) return false;
  writeFileSync(manifest, next);
  return true;
}

// v2: the record is edited as JSON when it is a v2 manifest (a GeneratorRef with contract and commit),
// and a kit that verify calls generator-upgrade with exit 0 (design-pr8.md 2.8: exit 1 only with
// --strict) is asked again with --strict, so the generator half of the row is judged instead of skipped.
// The rule is unchanged: a stale kit's message names the build commit and its counts add up.
export const cg09 = defineCriterion({
  id: "ci-github/CG-09",
  area: "ci-github",
  version: 2,
  owner: 8,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["tool", "fixture"],
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const evidence: EvidenceRef[] = [];
    const commit = await buildCommit(ctx);
    if (!commit) return ctx.unknown("the build under test is not in a git checkout, so its commit is unknown");
    const dir = join(ctx.scratch, "kit");
    await kitRootRepo(ctx, dir, join(ctx.subject.root, "examples", "harbor", "openapi.yaml"));
    const messages: Array<{ state: string; text: string; exit: number | null }> = [];
    // Stale by a spec edit that was not regenerated.
    const specFile = kitSpecFile(dir);
    if (existsSync(specFile)) writeFileSync(specFile, readFileSync(specFile, "utf8").replace(/(\n\s*version:\s*)(\S+)/, "$1$2-bench"));
    const bySpec = await ctx.tool.run("verify", [], { cwd: dir, timeoutMs: 120_000 });
    messages.push({ state: "spec edited, not regenerated", text: `${bySpec.stdout}\n${bySpec.stderr}`, exit: bySpec.exit });
    await gitIn(dir, ["checkout", "-q", "--", "."]);
    // Stale by a different generator: the generation record names another build.
    const edited = ctx.subject.kind === "fixture" || recordAnotherGenerator(join(dir, "artifact-manifest.json"));
    if (edited) {
      const byGenerator = await ctx.tool.run("verify", [], { cwd: dir, timeoutMs: 120_000 });
      messages.push({ state: "record names another generator", text: `${byGenerator.stdout}\n${byGenerator.stderr}`, exit: byGenerator.exit });
      if (byGenerator.exit === 0) {
        const strict = await ctx.tool.run("verify", ["--strict"], { cwd: dir, timeoutMs: 120_000 });
        messages.push({ state: "record names another generator, verify --strict", text: `${strict.stdout}\n${strict.stderr}`, exit: strict.exit });
      }
    } else evidence.push({ kind: "text", summary: "the kit's artifact-manifest.json names no generator version to change, so only the spec half is judged" });
    const failures: string[] = [];
    const short = commit.slice(0, 7);
    let staleSeen = 0;
    for (const message of messages) {
      const count = /(\d+) of (\d+) files/.exec(message.text);
      const names = message.text.includes(short);
      evidence.push({ kind: "exit", summary: `${message.state}: verify exit ${message.exit}; ${count ? `"${count[0]}"` : "no file count"}; ${names ? "names" : "does not name"} the build commit ${short}` });
      if (message.exit === 0) continue;
      staleSeen += 1;
      if (count && Number(count[1]) > Number(count[2])) failures.push(`${message.state}: "${count[0]}" counts more drifted files than files`);
      if (!names) failures.push(`${message.state}: the message does not name the generator build commit ${short}`);
    }
    if (staleSeen === 0) return ctx.unknown("verify called neither stale kit stale", evidence);
    if (failures.length) return ctx.fail(failures.join("; "), evidence);
    return ctx.pass(`${staleSeen} stale states: each message names build ${short} and its counts add up`, evidence);
  },
  redFixtures: [
    {
      id: "counts-and-no-commit",
      describe: "verify says 124 of 42 files drifted and names no build commit",
      build: (fx) =>
        fakeTree(fx, "tree", {
          ...HARBOR_STUB,
          "build-commit.txt": "9338690aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n",
          "tool/generate.json": JSON.stringify({ exit: 0 }),
          "tool/verify.json": JSON.stringify({ exit: 1, stdout: "verify: kit . is out of sync with openapi.yaml: 124 of 42 files drifted\n  generator generated by Lockstep 0.2.0, verified by Lockstep 0.2.0\n" }),
        }),
    },
    {
      id: "upgrade-names-versions-only",
      describe: "verify reports a generator upgrade naming two versions and no build commit",
      build: (fx) =>
        fakeTree(fx, "tree", {
          ...HARBOR_STUB,
          "build-commit.txt": "9338690aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n",
          "tool/generate.json": JSON.stringify({ exit: 0 }),
          "tool/verify.json": JSON.stringify({ exit: 1, stdout: "verify: generator-upgrade: recorded by Lockstep 0.0.1 (contract 6), checked by Lockstep 0.4.1 (contract 7); 0 of 131 files drifted\n" }),
        }),
    },
  ],
});
