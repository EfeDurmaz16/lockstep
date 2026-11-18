// change-impact rows on the release loop: CH-09 bump --write, generate, verify converges (journey
// J03), CH-10 every file that states the next version agrees with bump. Both layouts the docs name:
// the spec inside the kit (generate <spec> --out .) and the kit beside the spec (generate.out).
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import { treeHash } from "../../core/paths.js";
import type { ToolResult } from "../../core/tools.js";
import type { EvidenceRef } from "../../core/types.js";
import { canned, cannedTree, exitLine, harborSpec, jsonOf, memoScope, runOnce, SYSTEM } from "../check-engine/support.js";

const TOOL = SYSTEM;
type Layout = "spec-inside-kit" | "kit-beside-spec";
const LAYOUTS: Layout[] = ["spec-inside-kit", "kit-beside-spec"];

/** The v2 edit: an additive response field, the change the regrade's bump loop used. */
const EDIT = { find: "        phone: { type: string, nullable: true }\n        created_at: { type: string }\n", replace: "        phone: { type: string, nullable: true }\n        tier: { type: string }\n        created_at: { type: string }\n" };

export interface ReleaseFlow {
  layout: Layout;
  kit: string;
  plan?: { kit?: { level?: string; to?: string } };
  steps: EvidenceRef[];
  verify?: ToolResult;
  /** A second generate wrote no byte. Undefined when the flow stopped early. */
  stable?: boolean;
  stopped?: string;
}

const flows = new Map<string, Promise<ReleaseFlow>>();

/** bump --write then generate in a fresh v1 kit with a v2 spec, then verify and generate again. Shared by CH-09 and CH-10. */
export function releaseFlow(ctx: RunContext, layout: Layout): Promise<ReleaseFlow> {
  const key = `${memoScope(ctx)}\0${layout}`;
  const hit = ctx.subject.kind === "tool" ? flows.get(key) : undefined;
  if (hit) return hit;
  const started = runFlow(ctx, layout);
  if (ctx.subject.kind === "tool") flows.set(key, started);
  return started;
}

async function runFlow(ctx: RunContext, layout: Layout): Promise<ReleaseFlow> {
  const root = join(ctx.scratch, layout);
  const project = layout === "spec-inside-kit" ? join(root, "kit") : join(root, "project");
  const kit = layout === "spec-inside-kit" ? project : join(project, "kit");
  const flow: ReleaseFlow = { layout, kit, steps: [] };
  mkdirSync(project, { recursive: true });
  const spec = harborSpec(ctx);
  cpSync(spec, join(project, "openapi.v1.yaml"));
  cpSync(spec, join(project, "openapi.yaml"));
  const step = async (label: string, name: string, args: string[]): Promise<ToolResult> => {
    const result = await runOnce(ctx, name, args, { cwd: project, timeoutMs: 600_000 });
    flow.steps.push(exitLine(`${layout}: ${label}`, result));
    return result;
  };
  if (layout === "kit-beside-spec") writeFileSync(join(project, "lockstep.yaml"), `name: "Harbor"\napi:\n  spec: ./openapi.yaml\ngenerate:\n  out: ./kit\n`);
  const first = await step("generate v1", "generate", layout === "spec-inside-kit" ? ["openapi.yaml", "--out", "."] : []);
  if (first.exit !== 0) return { ...flow, stopped: "the v1 generate failed" };
  const text = readFileSync(join(project, "openapi.yaml"), "utf8");
  if (ctx.subject.kind !== "fixture") {
    if (text.split(EDIT.find).length !== 2) return { ...flow, stopped: "the v2 edit no longer matches the Harbor spec" };
    writeFileSync(join(project, "openapi.yaml"), text.replace(EDIT.find, EDIT.replace));
  }
  flow.plan = jsonOf(await step("bump --json", "bump", ["--base-spec", "openapi.v1.yaml", "--json"])) as ReleaseFlow["plan"];
  const wrote = await step("bump --write", "bump", ["--base-spec", "openapi.v1.yaml", "--write"]);
  if (wrote.exit !== 0) return { ...flow, stopped: `bump --write exits ${wrote.exit}` };
  const regen = await step("generate", "generate", []);
  if (regen.exit !== 0) return { ...flow, stopped: `generate after bump exits ${regen.exit}` };
  flow.verify = await step("verify", "verify", ["--json"]);
  const before = existsSync(kit) ? treeHash(kit) : "";
  await step("generate again", "generate", []);
  flow.stable = (existsSync(kit) ? treeHash(kit) : "") === before;
  return flow;
}

export const ch09 = defineCriterion({
  id: "change-impact/CH-09",
  area: "change-impact",
  version: 1,
  owner: 8,
  mode: "machine",
  buyerFirst: true,
  tier: "merge",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const evidence: EvidenceRef[] = [];
    const problems: string[] = [];
    for (const layout of LAYOUTS) {
      const flow = await releaseFlow(ctx, layout);
      evidence.push(...flow.steps);
      if (flow.stopped) return ctx.unknown(`${layout}: ${flow.stopped}`, evidence);
      const drifted = (jsonOf(flow.verify!) as { files?: { drifted?: number } } | undefined)?.files?.drifted;
      if (flow.verify!.exit !== 0) problems.push(`${layout}: verify exits ${flow.verify!.exit} after bump --write and generate${drifted !== undefined ? ` (${drifted} files drifted)` : ""}`);
      if (flow.stable === false) problems.push(`${layout}: a second generate changes files`);
    }
    if (problems.length) return ctx.fail(problems.join("; "), evidence);
    return ctx.pass("in both layouts verify exits 0 after bump --write and generate, and a second generate is a no-op", evidence);
  },
  redFixtures: [
    {
      id: "verify-red-after-bump",
      describe: "verify reports 4 drifted files (CHANGELOG.md and the manifests) after bump --write and generate",
      build: (fx) =>
        cannedTree(fx, "tree", {
          "tool/generate.json": canned(0, "strict typecheck clean\n"),
          "tool/bump.json": canned(0, JSON.stringify({ kit: { level: "minor", to: "0.1.1" } })),
          "tool/verify.json": canned(1, JSON.stringify({ ok: false, files: { drifted: 4 } })),
        }),
    },
  ],
});

/** Every place a kit states its version, after the release loop. */
function statedVersions(kit: string): Array<{ where: string; version: string }> {
  const out: Array<{ where: string; version: string }> = [];
  const read = (file: string): string | undefined => (existsSync(join(kit, file)) ? readFileSync(join(kit, file), "utf8") : undefined);
  const pkg = read("package.json");
  if (pkg) {
    const version = (JSON.parse(pkg) as { version?: string }).version;
    if (version) out.push({ where: "package.json", version });
  }
  const pyproject = read("pyproject.toml")?.match(/^version\s*=\s*"([^"]+)"/m)?.[1];
  if (pyproject) out.push({ where: "pyproject.toml", version: pyproject });
  const changelog = read("CHANGELOG.md")?.match(/^## \[([^\]]+)\]/m)?.[1];
  if (changelog) out.push({ where: "CHANGELOG.md", version: changelog });
  const go = read("go/version.go")?.match(/"(v?\d+\.\d+\.\d+[^"]*)"/)?.[1];
  if (go) out.push({ where: "go/version.go", version: go.replace(/^v/, "") });
  for (const match of read("README.md")?.matchAll(/(?:@|==|version )(\d+\.\d+\.\d+)\b/g) ?? []) out.push({ where: "README.md", version: match[1]! });
  return out;
}

export const ch10 = defineCriterion({
  id: "change-impact/CH-10",
  area: "change-impact",
  version: 1,
  owner: 8,
  mode: "machine",
  buyerFirst: false,
  tier: "merge",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const evidence: EvidenceRef[] = [];
    const problems: string[] = [];
    for (const layout of LAYOUTS) {
      const flow = await releaseFlow(ctx, layout);
      if (flow.stopped) return ctx.unknown(`${layout}: ${flow.stopped}`, [...evidence, ...flow.steps]);
      const next = flow.plan?.kit?.to;
      const level = flow.plan?.kit?.level;
      if (!next) return ctx.unknown(`${layout}: bump --json states no next version`, [...evidence, ...flow.steps]);
      const stated = ctx.subject.kind === "fixture" ? ((jsonOf({ stdout: existsSync(join(ctx.subject.root, "stated.json")) ? readFileSync(join(ctx.subject.root, "stated.json"), "utf8") : "[]" } as ToolResult) as Array<{ where: string; version: string }>) ?? []) : statedVersions(flow.kit);
      const wrong = stated.filter((row) => row.version !== next);
      evidence.push({ kind: "file", summary: `${layout}: bump says ${level} to ${next}; ${stated.map((row) => `${row.where} ${row.version}`).join(", ")}` });
      if (wrong.length) problems.push(`${layout}: ${wrong.map((row) => `${row.where} says ${row.version}`).join(", ")} where bump says ${next}`);
      const top = ctx.subject.kind === "fixture" ? "" : (readFileSync(join(flow.kit, "CHANGELOG.md"), "utf8").split(/^## \[/m)[1] ?? "");
      if (top && level === "major" && !/### Breaking/i.test(top)) problems.push(`${layout}: bump says major, the changelog entry has no Breaking section`);
      if (top && level !== "major" && /### Breaking/i.test(top)) problems.push(`${layout}: bump says ${level}, the changelog entry lists breaking changes`);
    }
    if (problems.length) return ctx.fail(problems.join("; "), evidence);
    return ctx.pass("bump, the changelog, the README and the package files state the same next version and level", evidence);
  },
  redFixtures: [
    {
      id: "package-version-rolled-back",
      describe: "after the loop package.json says 0.1.0 while CHANGELOG.md tops at 0.1.1",
      build: (fx) =>
        cannedTree(fx, "tree", {
          "tool/generate.json": canned(0, ""),
          "tool/bump.json": canned(0, JSON.stringify({ kit: { level: "minor", to: "0.1.1" } })),
          "tool/verify.json": canned(1, "{}"),
          "stated.json": JSON.stringify([{ where: "CHANGELOG.md", version: "0.1.1" }, { where: "package.json", version: "0.1.0" }]),
        }),
    },
  ],
});
