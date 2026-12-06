import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { buildChangeSet, loadedSpec } from "../change/changeset.js";
import { observeChangeSet } from "../change/observe.js";
import { policyOf } from "../change/policy.js";
import { renderTerminal } from "../change/render/terminal.js";
import { EXIT } from "../exit-policy.js";
import { packageRoot } from "../project.js";
import { engineErrorExit, formatFiles, ioOf, reducedOr, sideInputs } from "./diff.js";
import type { CommandContext } from "./registry.js";

/** Harbor v1 to v2, end to end: the kit, the files that regenerate, and the change with the stand-in probed. */
export async function run(ctx: CommandContext): Promise<number> {
  const io = ioOf(ctx);
  try {
    const root = packageRoot();
    const side = (file: string) => {
      const input = resolve(root, "examples/harbor", file);
      return sideInputs({ input, text: readFileSync(input, "utf8"), project: undefined, cwd: root });
    };
    const input = { base: side("openapi.yaml"), head: side("openapi-v2.yaml"), policy: policyOf(undefined), labels: { base: "harbor v1", head: "harbor v2" }, files: true };
    const set = await buildChangeSet(input, ctx.runtime);
    const observe = await observeChangeSet(set, { base: loadedSpec(input.base), head: loadedSpec(input.head) }, {}, ctx.runtime);
    const base = loadedSpec(input.base).graph;
    await io.out([
      "UNDERSTAND",
      `${base.api.title} ${base.api.version}: ${base.operations.size} operations`,
      "REGENERATE",
      formatFiles(set).trimEnd(),
      "VERIFY",
      "  Harbor published Python 0.1.0: 4 findings (see demo-harbor)",
      "EVOLVE",
      renderTerminal({ set, specPath: "examples/harbor/openapi-v2.yaml", observe, detail: true }),
    ].join("\n"));
    return reducedOr(set, observe.some((row) => row.outcome === "failed") ? EXIT.finding : EXIT.ok);
  } catch (error) {
    return engineErrorExit(error, io, "demo-evolve");
  }
}
