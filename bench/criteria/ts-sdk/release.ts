// ts-sdk release and agent-surface rows.
// Te3: breaking changes are caught before release. Two private copies of the kit lose the same
//   response field of the get (else list) operation in their own spec (changeflow.ts). The first is
//   rebuilt with no approval (`generate`) and its release dry run (`publish ... --npm
//   --previous-manifest`, npm at a dead local registry) must refuse it. The second goes through the
//   documented approval (`bump --base-spec <v1> --write`, then `generate`) and the same dry run must
//   let it through: that pair shows the gate caught the change, not that it refuses everything. Pass
//   also asks the refusal to name the change (or say how to approve it), the approval to name it as
//   breaking, and the approved version to be a breaking step. A published package carries no release
//   gate (it lives in the SDK's repository), so an exemplar is unknown.
//   An earlier draft (never recorded) regenerated into a new folder with --previous and no version
//   step and compared it with an unchanged control through that flow; the control was refused on every
//   kit ("changed IR cannot reuse the same SDK version"), so the row was unknown everywhere. The pair
//   above is the documented flow (journey J03) and needs no unchanged control.
// Ag2: the tool surface agrees with the SDK. The subject's MCP server starts from its entrypoint, the tool
//   that runs the get (else list) operation is called on the same scripted response as the SDK method,
//   and both must send the same request and return the same JSON.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineCriterion } from "../../core/criterion.js";
import { writeFile } from "../../core/mutation.js";
import { pythonReleaseToolchain } from "../../core/toolchain.js";
import type { EvidenceRef } from "../../core/types.js";
import { kitSpec } from "../mcp/regen.js";
import { resultJson, roleScript, routeFor, withMcp } from "../mcp/support.js";
import { breakingStep, kitCopyWithoutField, kitVersion, releaseEnv, releaseNotes, wordPattern } from "./changeflow.js";
import { ref } from "./refs.js";

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => Boolean(value) && typeof value === "object" && !Array.isArray(value);

const APPROVAL = /accept|approv|--allow|major release|acknowledg|confirm|set [^\n]*version|bump/i;
const PREREQUISITE = /found nothing|not installed|Fix: .*install/i;

/** The CI workflows of a subject that ships its repository, and the scripts and task runners they call. */
function repoGateFiles(root: string): Array<{ path: string; text: string }> {
  const read = (path: string): string => {
    try {
      return readFileSync(path, "utf8");
    } catch {
      return "";
    }
  };
  const dir = join(root, ".github", "workflows");
  if (!existsSync(dir)) return [];
  const workflows = readdirSync(dir).filter((name) => /\.ya?ml$/.test(name)).map((name) => ({ path: `.github/workflows/${name}`, text: read(join(dir, name)) }));
  const called = new Set<string>();
  for (const { text } of workflows) for (const match of text.matchAll(/(?:^|[\s"'])\.?\/?(scripts?\/[\w.-]+)/gm)) called.add(match[1]!);
  const scripts = [...called].filter((path) => existsSync(join(root, path))).map((path) => ({ path, text: read(join(root, path)) }));
  const runners = ["justfile", "Justfile", "Makefile", "package.json"].filter((name) => existsSync(join(root, name))).map((name) => ({ path: name, text: read(join(root, name)) }));
  return [...workflows, ...scripts, ...runners];
}

/** A step that compiles the previous revision's tests against the new SDK: it restores tests from a git base and type-checks. */
const OLD_TESTS = (text: string): boolean => /git\s+(checkout|restore)\s+\S+\s+--\s+\S*test|git\s+show\s+\S+:\S*test|git\s+ls-tree\b[^\n]*\btests?\b/.test(text) && /\btsc\b|type-?check/.test(text);
/** A step that diffs the public type surface with the last release. */
const SURFACE_DIFF = /api-extractor|api[-_ ]?diff|dts[-_ ]?diff|public[-_ ]api[-_ ]report|semver-checks/i;
/** An explicit approval of a breaking change: a label, an override input or a named acknowledgement. */
const BREAK_APPROVAL = /breaking[-_ ]change[-_ ]?(approved|ok|accepted|allowed)|allow[-_ ]breaking|approve[-_ ]breaking|skip[-_ ]breaking/i;

// v2: on a subject with no generator that ships its repository (a composite exemplar), the release gate
// is read in the CI it ships, as go-sdk/V4 does: a workflow, script or task runner step that compiles
// the previous revision's tests against the new SDK, one that diffs the public type surface, and an
// explicit approval for a break. v1 said unknown on every exemplar ("a published package's release gate
// lives in its repository") even when the repository was part of the subject.
export const te3 = defineCriterion({
  id: "ts-sdk/Te3",
  area: "ts-sdk",
  version: 2,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  timeoutMs: 600_000,
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("scripts/detect-breaking-changes", undefined, "previous tests compiled against the new SDK"), ref.sentry("develop-docs/sdk/getting-started/standards/api-architecture.mdx", 59, "approval for any public API change")],
  applies(ctx) {
    if (!ctx.has("ts")) return { na: "the subject has no TypeScript SDK" };
    return ctx.role("get") || ctx.role("list") ? true : { na: "the API has no get or list operation whose response can change" };
  },
  async run(ctx) {
    if (!ctx.subject.lockstepCli || !kitSpec(ctx.subject.root)) {
      const files = repoGateFiles(ctx.subject.root);
      if (!files.some((file) => file.path.startsWith(".github/"))) return ctx.unknown("the subject carries no generator and spec to make a release from, and no repository CI to read a release gate in");
      const oldTests = files.find((file) => OLD_TESTS(file.text));
      const surface = files.find((file) => SURFACE_DIFF.test(file.text));
      const approval = files.find((file) => BREAK_APPROVAL.test(file.text));
      const workflows = files.filter((file) => file.path.startsWith(".github/")).map((file) => file.path.split("/").pop()).join(", ");
      const evidence: EvidenceRef[] = [{ kind: "file", summary: `no generator to release with; read ${files.length} CI, script and runner files (workflows: ${workflows}); previous tests compiled against the new SDK: ${oldTests?.path ?? "none"}; public type surface diff: ${surface?.path ?? "none"}; explicit approval of a break: ${approval?.path ?? "none"}` }];
      const missing = [!oldTests ? "no step compiles the previous revision's tests against the new SDK" : "", !surface ? "no step diffs the public type surface with the last release" : "", !approval ? "no explicit approval step for a breaking change" : ""].filter(Boolean);
      if (!oldTests && !surface) return ctx.fail(`the repository's CI (${workflows}) has no breaking-change gate: ${missing.join("; ")}`, evidence);
      if (missing.length) return ctx.partial(`${oldTests ? `${oldTests.path} compiles the previous revision's tests against the new SDK` : `${surface!.path} diffs the public type surface`}; ${missing.join("; ")}`, evidence);
      return ctx.pass(`${oldTests!.path} compiles the previous tests against the new SDK, ${surface!.path} diffs the public surface, and ${approval!.path} asks for an explicit approval of a break`, evidence);
    }
    const role = (ctx.role("get") ?? ctx.role("list"))!;
    const previous = join(ctx.subject.root, "release-manifest.json");
    if (!existsSync(previous)) return ctx.unknown("the kit carries no record of its last release to compare a new release with");
    const evidence: EvidenceRef[] = [];
    const chain = await pythonReleaseToolchain(ctx.cacheDir);
    if ("missing" in chain) evidence.push({ kind: "exit", summary: `release prerequisites not provisioned: ${chain.missing}` });
    const env = releaseEnv(ctx, chain);
    const budget = () => Math.max(60_000, Math.floor((ctx.deadline - Date.now()) / 2) - 10_000);
    const gate = async (dir: string) => {
      const result = await ctx.tool.run("publish", [dir, "--npm", "--previous-manifest", previous], { cwd: ctx.scratch, env, timeoutMs: budget() });
      const text = `${result.stdout}\n${result.stderr}`;
      const lines = text.split("\n");
      // Absolute paths are cut to their last segment, so the reason fits the note.
      const first = (lines.find((line) => /^\s*FAILED\b/.test(line)) ?? lines.find((line) => /FAIL|error|refus/i.test(line)) ?? text.trim().split("\n").pop() ?? "").trim().replace(/\/(?:[^\s'"/]+\/)+([^\s'"/]+)/g, "$1").replace(/\s+/g, " ");
      return { exit: result.exit, text, first };
    };

    // 1. The breaking v2 with no approval: rebuilt and sent to the release dry run as it is.
    const plain = kitCopyWithoutField(ctx, "te3-unapproved", role.opKey);
    if ("unknown" in plain) return ctx.unknown(plain.unknown, evidence);
    const removed = plain.removed!;
    const rebuilt = await ctx.tool.run("generate", [], { cwd: plain.dir, timeoutMs: 300_000 });
    if (rebuilt.exit !== 0) return ctx.unknown(`the kit does not rebuild from its edited spec (generate exit ${rebuilt.exit}): ${(rebuilt.stderr || rebuilt.stdout).trim().split("\n").pop()?.slice(0, 160) ?? ""}`, evidence);
    const refused = await gate(plain.dir);
    evidence.push({ kind: "exit", summary: `v2 removes the response field ${removed} of ${role.opKey}, no approval: release dry run exit ${refused.exit}: ${refused.first.slice(0, 200)}` });
    if (refused.exit !== 0 && PREREQUISITE.test(refused.text)) return ctx.unknown("the release gate stopped on a missing prerequisite before it compared the release with the last one", evidence);
    if (refused.exit === 0) return ctx.fail(`the release gate passes a v2 that removes the response field ${removed} without asking for approval`, evidence);

    // 2. The same v2 through the documented approval: the gate must let it through.
    const approved = kitCopyWithoutField(ctx, "te3-approved", role.opKey);
    if ("unknown" in approved) return ctx.unknown(approved.unknown, evidence);
    const bump = await ctx.tool.run("bump", ["--base-spec", approved.v1, "--write"], { cwd: approved.dir, env, timeoutMs: 120_000 });
    const bumpText = `${bump.stdout}\n${bump.stderr}`;
    evidence.push({ kind: "exit", summary: `approval (bump --base-spec v1 --write): exit ${bump.exit}: ${bumpText.trim().split("\n")[0]?.slice(0, 160) ?? ""}` });
    if (bump.exit !== 0) return ctx.unknown(`the approval step failed (exit ${bump.exit}), so whether the gate lets an approved breaking release through is not known`, evidence);
    const again = await ctx.tool.run("generate", [], { cwd: approved.dir, timeoutMs: 300_000 });
    if (again.exit !== 0) return ctx.unknown(`the approved kit does not rebuild (generate exit ${again.exit})`, evidence);
    const passed = await gate(approved.dir);
    const from = kitVersion(ctx.subject.root);
    const to = kitVersion(approved.dir);
    evidence.push({ kind: "exit", summary: `v2 after approval (${from ?? "?"} to ${to ?? "?"}): release dry run exit ${passed.exit}: ${passed.first.slice(0, 200)}` });
    if (passed.exit !== 0) return ctx.unknown(`the release gate refuses the approved v2 too (${passed.first.slice(0, 120)}), so its refusal of the unapproved v2 does not show it caught the removed ${removed}`, evidence);

    const word = wordPattern(removed);
    const names = word.test(refused.text);
    const says = APPROVAL.test(refused.text);
    const approval = `${bumpText}\n${releaseNotes(approved.dir)}`;
    const breakingLine = approval.split("\n").find((line) => word.test(line) && /break|removed|incompatible/i.test(line));
    const step = breakingStep(from, to);
    evidence.push({ kind: "text", summary: `refusal ${names ? "names" : "does not name"} ${removed}${says ? " and says how to approve" : ""}; approval ${breakingLine ? `names it: ${breakingLine.trim().slice(0, 140)}` : "does not name it as breaking"}; ${from ?? "?"} to ${to ?? "?"} is ${step ? "" : "not "}a breaking step` });
    const gaps: string[] = [];
    if (!names) gaps.push(says ? `its refusal says how to approve but does not name the removed ${removed}` : `its refusal names neither the removed ${removed} nor how to approve the release`);
    if (!breakingLine) gaps.push(`the approval does not name ${removed} as a breaking change`);
    if (!step) gaps.push(`the approved release moves ${from ?? "?"} to ${to ?? "?"}, not a breaking step`);
    if (gaps.length) return ctx.partial(`the release gate refuses an unapproved v2 that removes ${removed} and lets the approved one through; ${gaps.join("; ")}`, evidence);
    return ctx.pass(`the release gate refuses an unapproved v2 that removes ${removed}, names it, and lets it through once approved as ${to} (old tests against the new SDK are not compiled here)`, evidence);
  },
  redFixtures: [
    {
      id: "gate-waves-through",
      describe: "the generator's release dry run accepts anything",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        const copy = await fx.copy(base);
        const standIn = join(fx.scratch, "te3-stand-in.mjs");
        writeFileSync(
          standIn,
          `import { spawnSync } from "node:child_process";\nconst args = process.argv.slice(2);\nif (args[0] === "publish") { console.log("publish dry run: ok"); process.exit(0); }\nconst result = spawnSync(process.execPath, [${JSON.stringify(base.lockstepCli ?? "")}, ...args], { stdio: "inherit" });\nprocess.exit(result.status ?? 1);\n`,
        );
        return { ...copy, lockstepCli: standIn };
      },
    },
  ],
});

/** The JSON an MCP result carries, unwrapped from a one-key envelope when the SDK value is inside it. */
function sameJson(sdk: unknown, mcp: unknown): boolean {
  const text = JSON.stringify(sdk);
  if (JSON.stringify(mcp) === text) return true;
  if (isObject(mcp)) for (const key of ["result", "data", "value", "body", "response"]) if (key in mcp && JSON.stringify(mcp[key]) === text) return true;
  return false;
}

export const ag2 = defineCriterion({
  id: "ts-sdk/Ag2",
  area: "ts-sdk",
  version: 1,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.stripe("README.md", undefined, "the hosted MCP server and @stripe/agent-toolkit call the same API as the SDK")],
  applies(ctx) {
    if (!ctx.has("ts")) return { na: "the subject has no TypeScript SDK" };
    return ctx.role("get") || ctx.role("list") ? true : { na: "the API has no get or list operation to compare" };
  },
  async run(ctx) {
    const role = (ctx.role("get") ?? ctx.role("list"))!;
    if (!ctx.has("mcp")) return ctx.fail("no MCP server or tool definitions ship with the SDK package");
    const evidence: EvidenceRef[] = [];
    const script = roleScript(role);
    const sdk = await (await ctx.worker("ts")).call(role.opKey, role.args, "call", { script });
    if (sdk.outcome.kind !== "value") return ctx.unknown(`the SDK call failed: ${sdk.outcome.error.message.slice(0, 160)}`);
    const sdkValue = sdk.outcome.value;
    let outcome: { tool?: string; via?: string; value?: unknown; error?: string; wire: Array<{ request: { method: string; path: string; query: string } }> };
    try {
      outcome = await withMcp(ctx, {}, async (session) => {
        const route = await routeFor(ctx, session, role.opKey);
        if (!route) return { error: `no tool runs ${role.opKey}`, wire: [] };
        const called = await session.call(route.tool, route.args(role.args), { script });
        return { tool: route.tool, via: route.via, value: called.result && !called.result.isError ? resultJson(called.result) : undefined, ...(called.result?.isError || called.error ? { error: called.error?.message ?? "the tool returned isError" } : {}), wire: called.wire };
      });
    } catch (error) {
      return ctx.fail(`the MCP server does not start from its entrypoint: ${(error instanceof Error ? error.message : String(error)).slice(0, 200)}`, evidence);
    }
    const line = (exchange: { request: { method: string; path: string; query: string } }) => `${exchange.request.method} ${exchange.request.path}${exchange.request.query ? `?${exchange.request.query}` : ""}`;
    const sdkWire = sdk.wire.map(line);
    const mcpWire = outcome.wire.map(line);
    evidence.push({ kind: "wire", summary: `SDK sent ${sdkWire.join(", ") || "nothing"}; tool ${outcome.tool ?? "(none)"}${outcome.via ? ` (${outcome.via})` : ""} sent ${mcpWire.join(", ") || "nothing"}` });
    if (!outcome.tool) return ctx.fail(outcome.error ?? `no tool runs ${role.opKey}`, evidence);
    if (outcome.error) return ctx.fail(`the tool for ${role.opKey} fails where the SDK succeeds: ${outcome.error.slice(0, 160)}`, evidence);
    const sameRequest = sdkWire.length > 0 && JSON.stringify(sdkWire) === JSON.stringify(mcpWire);
    const sameResult = sameJson(sdkValue, outcome.value);
    evidence.push({ kind: "result", summary: `results ${sameResult ? "match" : "differ"}: SDK ${JSON.stringify(sdkValue)?.slice(0, 100)}; tool ${JSON.stringify(outcome.value)?.slice(0, 100)}` });
    if (!sameRequest && !sameResult) return ctx.fail(`the tool and the SDK send different requests and return different results for ${role.opKey}`, evidence);
    if (!sameRequest) return ctx.partial(`the tool returns the SDK's result but sends a different request (${mcpWire[0] ?? "none"} vs ${sdkWire[0] ?? "none"})`, evidence);
    if (!sameResult) return ctx.partial(`the tool sends the SDK's request but returns a different result`, evidence);
    return ctx.pass(`the MCP server starts, and its tool for ${role.opKey} sends the SDK's request and returns the SDK's result`, evidence);
  },
  redFixtures: [
    {
      id: "server-entrypoint-broken",
      describe: "the MCP server entrypoint exits at once",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, writeFile("bin/harbor-mcp.mjs", "#!/usr/bin/env node\nprocess.exit(3);\n", "the MCP entrypoint exits"));
      },
    },
  ],
});

