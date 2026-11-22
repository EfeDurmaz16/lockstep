// ts-sdk release and agent-surface rows.
// Te3: breaking changes are caught before release. The subject's generator regenerates the kit twice
//   through the documented change flow (the previous spec named): a control from the unchanged spec, and
//   a v2 with one response field of the get operation removed. The kit's documented release gate runs as
//   a dry run against the previous release manifest on both (npm pointed at a dead local registry). It
//   must pass the control, refuse the v2, name the change and say how to approve it. A gate that refuses
//   the control too cannot show it caught anything: unknown. A published package carries no release gate
//   (it lives in the SDK's repository), so an exemplar is unknown.
// Ag2: the tool surface agrees with the SDK. The subject's MCP server starts from its entrypoint, the tool
//   that runs the get (else list) operation is called on the same scripted response as the SDK method,
//   and both must send the same request and return the same JSON.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineCriterion } from "../../core/criterion.js";
import { writeFile } from "../../core/mutation.js";
import { deref } from "../../core/spec.js";
import { pythonReleaseToolchain } from "../../core/toolchain.js";
import type { EvidenceRef } from "../../core/types.js";
import { kitSpec, operationOf, regenerate, type SpecDoc } from "../mcp/regen.js";
import { resultJson, roleScript, routeFor, withMcp } from "../mcp/support.js";
import { ref } from "./refs.js";

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => Boolean(value) && typeof value === "object" && !Array.isArray(value);

/** Remove one top-level property (not the id) from the success schema of opKey; returns its name. */
function removeResponseField(doc: SpecDoc, opKey: string): string | undefined {
  const op = operationOf(doc, opKey);
  const responses = op && isObject(op.responses) ? op.responses : undefined;
  const code = responses ? Object.keys(responses).filter((key) => /^2\d\d$/.test(key)).sort()[0] : undefined;
  const response = code ? deref(doc, responses![code]) : undefined;
  const content = isObject(response) && isObject(response.content) ? response.content : {};
  const media = Object.entries(content).find(([type]) => /json/i.test(type))?.[1];
  const raw = isObject(media) ? media.schema : undefined;
  const schema = deref(doc, raw);
  if (!isObject(schema) || !isObject(schema.properties)) return undefined;
  const name = Object.keys(schema.properties).find((key) => key !== "id") ?? Object.keys(schema.properties)[0];
  if (!name) return undefined;
  delete schema.properties[name];
  if (Array.isArray(schema.required)) schema.required = schema.required.filter((entry) => entry !== name);
  return name;
}

const APPROVAL = /accept|approv|--allow|major release|acknowledg|confirm|set [^\n]*version|bump/i;

export const te3 = defineCriterion({
  id: "ts-sdk/Te3",
  area: "ts-sdk",
  version: 1,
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
    if (!ctx.subject.lockstepCli || !kitSpec(ctx.subject.root)) return ctx.unknown("the subject carries no generator and spec to make a release from (a published package's release gate lives in its repository)");
    const role = (ctx.role("get") ?? ctx.role("list"))!;
    const evidence: EvidenceRef[] = [];
    const chain = await pythonReleaseToolchain(ctx.cacheDir);
    // The dry run never reaches a registry: npm points at a dead local port, with its cache and logs in scratch.
    const env: Record<string, string> = {
      ...("missing" in chain ? {} : { PATH: chain.path() }),
      npm_config_registry: "http://127.0.0.1:9/",
      npm_config_cache: join(ctx.scratch, "npm-cache"),
      npm_config_logs_dir: join(ctx.scratch, "npm-logs"),
      npm_config_update_notifier: "false",
    };
    if ("missing" in chain) evidence.push({ kind: "exit", summary: `release prerequisites not provisioned: ${chain.missing}` });
    const previous = join(ctx.subject.root, "release-manifest.json");
    // Two releases through the documented change flow (regenerate with the previous spec named, then the
    // release dry run against the previous manifest): a control that changes nothing, and a v2 that removes
    // one response field. Only a gate that passes the control and refuses the v2 shows it caught the change.
    const release = async (label: string, edit: (doc: SpecDoc) => void) => {
      const regenerated = await regenerate(ctx, label, edit, { previous: true });
      if ("unknown" in regenerated) return { unknown: regenerated.unknown };
      const gate = await ctx.tool.run("publish", [regenerated.dir, "--npm", "--previous-manifest", previous], { cwd: ctx.scratch, env, timeoutMs: Math.max(60_000, Math.floor((ctx.deadline - Date.now()) / 2) - 10_000) });
      const text = `${gate.stdout}\n${gate.stderr}`;
      const notes = ["CHANGELOG.md", "MIGRATION.md"].map((name) => join(regenerated.dir, name)).filter((path) => existsSync(path)).map((path) => readFileSync(path, "utf8")).join("\n");
      return { exit: gate.exit, text, notes, first: text.split("\n").find((line) => /FAIL|error|refus/i.test(line))?.trim() ?? text.trim().split("\n").pop() ?? "" };
    };
    let removed: string | undefined;
    const changed = await release("te3-breaking", (doc) => {
      removed = removeResponseField(doc, role.opKey);
    });
    if ("unknown" in changed) return ctx.unknown(changed.unknown ?? "regenerate failed");
    if (!removed) return ctx.unknown(`the response of ${role.opKey} has no field to remove`);
    evidence.push({ kind: "exit", summary: `v2 removes the response field ${removed} of ${role.opKey}: release dry run exit ${changed.exit}: ${changed.first.slice(0, 200)}` });
    if (/found nothing|not installed|Fix: .*install/i.test(changed.text) && changed.exit !== 0) return ctx.unknown("the release gate stopped on a missing prerequisite before it compared the surfaces", evidence);
    if (changed.exit === 0) return ctx.fail(`the release gate passes a v2 that removes the response field ${removed} without asking for approval`, evidence);
    const control = await release("te3-control", () => undefined);
    if ("unknown" in control) return ctx.unknown(control.unknown ?? "regenerate failed", evidence);
    evidence.push({ kind: "exit", summary: `control (the same spec through the same flow): release dry run exit ${control.exit}: ${control.first.slice(0, 200)}` });
    const all = `${changed.text}\n${changed.notes}`;
    const breakingLine = all.split("\n").find((line) => line.includes(removed!) && /break|removed|incompatible/i.test(line));
    evidence.push({ kind: "text", summary: breakingLine ? `the v2 release names the change: ${breakingLine.trim().slice(0, 160)}` : `nothing in the v2 release names ${removed} as breaking` });
    if (control.exit !== 0) return ctx.unknown(`the release gate also refuses the unchanged control (${control.first.slice(0, 120)}), so its refusal of the v2 does not show it caught the removed ${removed}${breakingLine ? "; the regenerated release notes do name it as breaking" : ""}`, evidence);
    if (!breakingLine) return ctx.partial(`the release gate refuses the v2 and passes the control, but nothing names the removed ${removed} as a breaking change`, evidence);
    if (!APPROVAL.test(all)) return ctx.partial("the release gate refuses the breaking v2, passes the control and names the change, but nothing says how to approve it", evidence);
    return ctx.pass(`the release gate passes an unchanged release, refuses a v2 that removes ${removed}, names it as breaking and says how to approve it`, evidence);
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

