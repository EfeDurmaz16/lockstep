#!/usr/bin/env node
// Prints the KitConstants Lockstep renders for one SDK target of one kit, as canonical JSON. Each runtime's
// constants fixture (runtime/ts/src/constants.ts, runtime/python/lockstep_runtime/_constants.py,
// runtime/go/internal/runtime/constants.go) must equal this for the Harbor example; the runtimes' fixture tests
// run it, and the Go snapshot testdata/harbor.constants.json is its output. Reads the built Lockstep (dist), so
// run `pnpm build` first.
//
// node scripts/pr6/kit-constants.mjs <ts|python|go> [kit dir, default examples/harbor] [--out <file>]
import { writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const args = process.argv.slice(2);
const outAt = args.indexOf("--out");
const out = outAt >= 0 ? args.splice(outAt, 2)[1] : undefined;
const [target, kit = "examples/harbor"] = args;
if (!["ts", "python", "go"].includes(target ?? "") || (outAt >= 0 && !out)) {
  console.error("usage: node scripts/pr6/kit-constants.mjs <ts|python|go> [kit dir] [--out <file>]");
  process.exit(2);
}
const kitDir = resolve(root, kit);
const load = (path) => import(pathToFileURL(join(root, "dist/src", path)).href);
const { resolveInputs } = await load("kit/inputs.js");
const { planClient } = await load("client/plan.js");
const { openApi } = await load("graph/lower.js");
const { kitConstants } = await load("emit/contract.js");
const { canonicalJson } = await load("corpus-registry.js");

const inputs = resolveInputs(kitDir, { cwd: kitDir });
const graph = openApi(inputs.spec.input, { text: inputs.spec.text }).graph;
const model = planClient(graph, inputs.client, inputs.lock);
const text = `${canonicalJson(kitConstants(model, inputs.runtimes.contract, target, inputs.runtimes.packs[target].version))}\n`;
if (out) writeFileSync(resolve(process.cwd(), out), text);
else process.stdout.write(text);
