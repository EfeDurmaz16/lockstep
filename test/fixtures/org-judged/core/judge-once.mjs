// One judged run of the Harbor fleet in a process of its own, for test/org-judged-determinism.test.ts: the fleet door
// (explicitInventory), the facts, and buildJudgedReport with every reader kind passing the bar, so findings are shown
// and planned. Reads the built modules (dist/src). argv: <dist dir> <work dir> <clock ISO>. Prints the report JSON.
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [dist, work, clock] = process.argv.slice(2);
const load = (path) => import(pathToFileURL(join(dist, path)).href);
const [{ explicitInventory, parseSources }, { buildJudgedReport }, { deriveFacts }, { buildFactsReport }, { memoryFactStore }, { toJudgedJson }, { DEFAULT_JUDGED_BUDGET }, { createRuntimeContext }] = await Promise.all([
  load("org/judged/explicit.js"),
  load("org/judged/run.js"),
  load("org/facts.js"),
  load("org/report/facts.js"),
  load("org/store.js"),
  load("org/report/model.js"),
  load("org/judged/types.js"),
  load("runtime/index.js"),
]);
const now = () => new Date(clock);
const runtime = createRuntimeContext({ processEnv: {}, cwd: work, cacheDir: join(work, `cache-${process.pid}`), now });
const kinds = ["missing-in-sdk", "verb-drift", "path-drift", "prefix-drift", "sdk-only", "undocumented", "param-drift", "deprecated-still-shipped"];
const precision = { schema: "lockstep.precision/v1", corpusHash: "sha256:synthetic", date: "2026-12-01", cells: kinds.map((kind) => ({ kind, evidenceClass: "inferred", n: 150, defect: 150, trueNotDefect: 0, false: 0, lowerBound: 0.975 })) };
const { inventory, sources } = await explicitInventory(parseSources(["node=sdks/node", "python=sdks/python", "opaque=sdks/opaque"]), runtime, { registry: false, store: memoryFactStore(now), docs: "docs" });
const facts = deriveFacts(inventory);
const factsReport = buildFactsReport(inventory, facts, { version: runtime.version, now: now(), command: "lockstep fleet" });
const options = { spec: ["spec/harbor.yaml"], docs: "docs", prove: false, budget: { ...DEFAULT_JUDGED_BUDGET }, precision };
const report = await buildJudgedReport({ inventory, facts, factsReport, options, sources }, runtime);
process.stdout.write(toJudgedJson(report));
