import { resolve } from "node:path";
import { arg, positionals, usage } from "./flags.js";
import type { CommandContext } from "./registry.js";
import { loadOpenApi, specRef, writeJson } from "./shared.js";

export async function run({ argv }: CommandContext): Promise<void> {
  const file = positionals(argv)[0];
  const out = arg("--out", argv) ?? "ir.json";
  if (!file) usage();
  const ir = loadOpenApi(specRef(file));
  writeJson(resolve(out), ir);
  process.stdout.write(
    `${ir.name}: ${ir.source.operationCount} operations, ${ir.resources.length} resources → ${out}\n`,
  );
}
