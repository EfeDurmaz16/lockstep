#!/usr/bin/env node
// Measures the kit table of a spec (design-pr7 stage T0 acceptance): operations and types, how long
// buildKitTable takes, the size of agent/table/** (total and largest file), the context parameters with their
// share, and how many links each rule produced. Run it under `/usr/bin/time -l` for the peak resident memory.
// The field-by-field check against the model is test/kit-table.test.ts (BENCH_CACHE=<cache> adds the pinned specs).
//
//   node scripts/pr7/table-check.mjs [--dist <dir holding src/>] <spec>...
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const argv = process.argv.slice(2);
const at = argv.indexOf("--dist");
const dist = at >= 0 ? resolve(argv[at + 1]) : join(dirname(fileURLToPath(import.meta.url)), "..", "..", "dist");
const specs = argv.filter((_, index) => index !== at && index !== at + 1);
const load = (path) => import(pathToFileURL(join(dist, "src", path)).href);
const [{ graphOfView, legacyApi }, { indexGraph }, { inputsOf }, { planClient }, { buildKitTable }, { tableKitFiles }, { linkRuleCounts }] = await Promise.all([
  load("graph/legacy.js"), load("graph/index.js"), load("kit/inputs.js"), load("client/plan.js"), load("kit-table/build.js"), load("kit-table/write.js"), load("client/links.js"),
]);

for (const spec of specs) {
  const text = readFileSync(spec, "utf8");
  const inputs = inputsOf({}, { cwd: process.cwd(), project: null, specOverride: spec, specText: text });
  const started = performance.now();
  const graph = graphOfView(legacyApi(spec, { text }));
  const index = indexGraph(graph);
  const model = planClient(graph, inputs.client, inputs.lock);
  const planned = performance.now();
  const table = buildKitTable(graph, index, model);
  const built = performance.now();
  const files = tableKitFiles(table);
  const sizes = Object.entries(files).map(([path, body]) => [path, Buffer.byteLength(body)]);
  const total = sizes.reduce((sum, [, bytes]) => sum + bytes, 0);
  const largest = sizes.reduce((max, row) => (row[1] > max[1] ? row : max), ["", 0]);
  process.stdout.write(`${JSON.stringify({
    spec,
    operations: table.operations.length,
    types: table.types.length,
    planMs: Math.round(planned - started),
    buildKitTableMs: Math.round(built - planned),
    tableFiles: sizes.length,
    tableBytes: total,
    largestFile: { path: largest[0], bytes: largest[1] },
    context: model.context.map((param) => ({ name: param.name, share: Number(param.share.toFixed(3)), fields: param.fields.size })),
    links: linkRuleCounts(model.links),
    heapUsedMb: Math.round(process.memoryUsage().heapUsed / 1048576),
    rssMb: Math.round(process.memoryUsage().rss / 1048576),
  })}\n`);
}
