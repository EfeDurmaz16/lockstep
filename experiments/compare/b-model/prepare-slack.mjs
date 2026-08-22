import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { anonymizeK14, excerptErrorTypes, excerptGeneratedResource } from "../../../dist/src/kit-panel.js";
import { deriveCompareTasks } from "../../../dist/src/compare-tasks.js";
import { generateSurfaces, generatedMethodPaths } from "../../../dist/src/generate.js";
import { sliceIr } from "../../../dist/src/kit-benchmark.js";
import { parseOpenApi } from "../../../dist/src/parse.js";
import { introspectNpm, mapOpsToExports } from "../../../dist/src/adapt.js";
import { packageRoot } from "../../../dist/src/project.js";

const here = dirname(fileURLToPath(import.meta.url));
const root = packageRoot();
const out = join(here, "slack");
const vendorRoot = "/tmp/lockstep-compare-slack";
const methodsPath = join(vendorRoot, "node_modules/@slack/web-api/dist/methods.d.ts");
const errorsPath = join(vendorRoot, "node_modules/@slack/web-api/dist/errors.d.ts");

function strip(text) {
  return anonymizeK14(text)
    .replace(/Slack/g, "Vendor")
    .replace(/slack/g, "vendor");
}

function excerptApproved(methods) {
  const approved = methods.indexOf("approved: {");
  if (approved < 0) return "";
  const listBlock = methods.slice(approved);
  const end = listBlock.indexOf("clearResolution");
  return [
    "export declare abstract class Methods {",
    "    readonly admin: {",
    "        apps: {",
    listBlock.slice(0, end > 0 ? end : 400).trimEnd(),
    "        };",
    "    };",
    "}",
  ].join("\n");
}

const ir = sliceIr(parseOpenApi("slack", readFileSync(join(root, "experiments/corpus/snapshots/slack.json"), "utf8")), [], 16);
const tasks = deriveCompareTasks(ir);
const generated = generateSurfaces(ir);
const sdk = generated.files["sdk.ts"] ?? "";
const oursMethods = generatedMethodPaths(ir, "js");
const theirsMap = mapOpsToExports(ir, introspectNpm(vendorRoot, "@slack/web-api"), "ts");

const oursResources = [...new Set(
  oursMethods
    .filter((row) => tasks.some((task) => task.operationId === row.operationId || task.createGetOperationId === row.operationId))
    .map((row) => row.resource),
)];

const ours = strip(
  [...oursResources.map((name) => excerptGeneratedResource(sdk, name)), excerptErrorTypes(sdk)].filter(Boolean).join("\n\n"),
);
const theirs = strip([excerptApproved(readFileSync(methodsPath, "utf8")), readFileSync(errorsPath, "utf8").split("\n").slice(21, 51).join("\n")].join("\n\n"));

const publicTasks = tasks.map((task) => ({ kind: task.kind, ask: task.ask, resource: task.resource }));
const truth = {
  spec: "slack",
  assignment: { oursFirst: false, ours: "B", theirs: "A", rule: 'sha1("slack")[0] % 2' },
  slice: { prefer: [], maxOps: 16, ops: ir.source.operationCount, resources: ir.resources.map((row) => row.name) },
  tasks: tasks.map((task) => {
    const oursHit = oursMethods.find((row) => row.operationId === task.operationId);
    const theirsHit = theirsMap.find((row) => row.operationId === task.operationId);
    return {
      kind: task.kind,
      ask: task.ask,
      operationId: task.operationId,
      ours: oursHit ? [`${oursHit.resource}.${oursHit.name}`] : [],
      theirs: theirsHit?.target ? [theirsHit.target] : [],
    };
  }),
};

mkdirSync(join(out, "packs"), { recursive: true });
mkdirSync(join(out, "replies"), { recursive: true });
writeFileSync(join(out, "packs/client-a.ts"), `${theirs}\n`);
writeFileSync(join(out, "packs/client-b.ts"), `${ours}\n`);
writeFileSync(join(out, "packs/tasks.json"), `${JSON.stringify(publicTasks, null, 2)}\n`);
writeFileSync(join(out, "truth.json"), `${JSON.stringify(truth, null, 2)}\n`);
const prompt = readFileSync(join(here, "packs/PROMPT.md"), "utf8").trim();
for (const side of ["a", "b"]) {
  const src = readFileSync(join(out, "packs", `client-${side}.ts`), "utf8");
  writeFileSync(
    join(out, "packs", `cell-${side}.md`),
    [prompt, "", "## Tasks", "", "```json", JSON.stringify(publicTasks, null, 2), "```", "", "## Client source", "", "```ts", src.trim(), "```", ""].join("\n"),
  );
}
console.log(JSON.stringify({ taskCount: tasks.length, oursLines: ours.split("\n").length, theirsLines: theirs.split("\n").length, truth }, null, 2));
