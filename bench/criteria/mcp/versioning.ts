// mcp section 4.13, versioning and distribution: V3 (buyer-first) drift between the spec and the MCP
// surface is caught and reported at tool level. The subject's `diff` is run over its own spec and a
// copy with one operation removed, and the reported change must carry an `mcp` surface entry.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineCriterion } from "../../core/criterion.js";
import type { EvidenceRef } from "../../core/types.js";
import { repoRoot } from "../../core/paths.js";
import { kitSpec, operationOf, otherOperation } from "./regen.js";
import { ref } from "./refs.js";

interface DiffChange {
  category?: string;
  operationId?: string;
  path?: string;
  surfaces?: Array<{ surface: string; name: string }>;
}

export const v3 = defineCriterion({
  id: "mcp/V3",
  area: "mcp",
  version: 1,
  owner: 8,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["kit", "fixture"],
  exemplarRefs: [ref.github("docs/tool-renaming.md", undefined, "detect and alias renamed tools"), ref.github("docs/testing.md", undefined, "toolsnaps detect schema drift")],
  applies(ctx) {
    if (ctx.subject.kind === "fixture") return true;
    if (!ctx.subject.lockstepCli) return { na: "the subject has no diff tool to run" };
    return ctx.has("mcp") ? true : { na: "the subject ships no MCP server" };
  },
  async run(ctx) {
    const evidence: EvidenceRef[] = [];
    let v1 = "a";
    let v2 = "b";
    if (ctx.subject.kind !== "fixture") {
      const spec = kitSpec(ctx.subject.root);
      if (!spec) return ctx.unknown("the kit ships no copy of its spec");
      const removed = otherOperation(ctx.subject.manifest, [ctx.role("get")?.opKey ?? "", ctx.role("list")?.opKey ?? ""]);
      if (!removed) return ctx.unknown("the API has no second operation to remove for a drift check");
      const ext = spec.json ? "json" : "yaml";
      v1 = join(ctx.scratch, `v1.${ext}`);
      v2 = join(ctx.scratch, `v2.${ext}`);
      writeFileSync(v1, spec.text);
      const { parse, stringify } = await import("yaml");
      const doc = (spec.json ? JSON.parse(spec.text) : parse(spec.text)) as Record<string, any>;
      const [method, path] = removed.split("#")[0]!.split(" ");
      if (operationOf(doc as never, removed) && doc.paths?.[path!]) delete doc.paths[path!][method!.toLowerCase()];
      writeFileSync(v2, spec.json ? JSON.stringify(doc, null, 2) : stringify(doc));
      evidence.push({ kind: "file", summary: `removed ${removed} from a copy of the spec` });
    }
    const result = await ctx.tool.run("diff", [v1, v2, "--json"], { timeoutMs: 120_000 });
    let changes: DiffChange[];
    try {
      changes = (result.json() as { changes?: DiffChange[] }).changes ?? [];
    } catch {
      return ctx.fail(`the diff command did not return JSON (exit ${result.exit}): ${(result.stderr || result.stdout).slice(0, 160)}`, evidence);
    }
    const removal = changes.find((change) => /remove/i.test(change.category ?? "")) ?? changes[0];
    const surfaces = removal?.surfaces ?? [];
    const mcp = surfaces.find((surface) => surface.surface === "mcp");
    evidence.push({ kind: "result", summary: `diff reported ${changes.length} changes; the change carries surfaces ${surfaces.map((surface) => surface.surface).join(", ") || "none"}` });
    if (!removal) return ctx.fail("the diff reported no change for a removed operation", evidence);
    if (!mcp) return ctx.fail("the diff reports the change on other surfaces but not at the MCP tool level", evidence);
    // An alias for a renamed tool is the remaining gap the regrade names; report it as a partial.
    const hasAlias = JSON.stringify(removal).toLowerCase().includes("alias");
    if (!hasAlias) return ctx.partial(`drift is reported at the MCP tool level (${mcp.name}); no tool alias is emitted for renames`, evidence);
    return ctx.pass(`drift between the spec and the MCP surface is reported at the tool level (${mcp.name}) with an alias`, evidence);
  },
  redFixtures: [
    {
      id: "no-mcp-delta",
      describe: "the diff reports the change on other surfaces but never names the MCP tool",
      async build(fx) {
        return fx.canned(join(repoRoot(), "bench/criteria/mcp/red/v3-no-mcp-delta"));
      },
    },
  ],
});

export const versioningCriteria = [v3];
