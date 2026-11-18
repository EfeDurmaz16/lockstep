// cold-start/CS-08 (owner PR 1): `lockstep help <command>` exits 0 with non-empty text for every
// non-hidden command in the registry.
import { defineCriterion } from "../../core/criterion.js";
import type { EvidenceRef } from "../../core/types.js";
import { fakeTree } from "../architecture/support.js";
import { registryRows } from "../registry-rows.js";

export const cs08 = defineCriterion({
  id: "cold-start/CS-08",
  area: "cold-start",
  version: 1,
  owner: 1,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["tool", "fixture"],
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const rows = (registryRows(ctx.subject.root) ?? []).filter((row) => !row.hidden);
    if (rows.length === 0) return ctx.fail("no command registry rows found in src/commands/index.ts");
    const bad: string[] = [];
    for (const row of rows) {
      const help = await ctx.tool.run("help", [row.name], { cwd: ctx.scratch, timeoutMs: 30_000 });
      if (help.exit !== 0 || help.stdout.trim().length === 0) bad.push(`${row.name} (exit ${help.exit}${help.stdout.trim() ? "" : ", empty"})`);
    }
    const evidence: EvidenceRef[] = [{ kind: "exit", summary: `lockstep help <command>: ${rows.length - bad.length} of ${rows.length} exit 0 with text${bad.length ? `; failing: ${bad.slice(0, 6).join(", ")}` : ""}` }];
    if (bad.length) return ctx.fail(`${bad.length} of ${rows.length} commands have no help: ${bad.slice(0, 4).join(", ")}`, evidence);
    return ctx.pass(`lockstep help <command> exits 0 with text for all ${rows.length} commands`, evidence);
  },
  redFixtures: [
    {
      id: "help-unknown",
      describe: "help for a registry command says unknown command and exits 2",
      build: (fx) =>
        fakeTree(fx, "tree", {
          "src/commands/index.ts": '  { name: "generate", group: "provider", load: lazy(() => import("./generate.js")) },\n',
          "tool/help.json": JSON.stringify({ exit: 2, stdout: "", stderr: "unknown command generate\n" }),
        }),
    },
  ],
});
