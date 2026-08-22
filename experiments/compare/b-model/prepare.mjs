import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { anonymizeK14, excerptErrorTypes, excerptGeneratedResource } from "../../../dist/src/kit-panel.js";
import { loadK10Slice } from "../../../dist/src/compare-b.js";
import { deriveCompareTasks } from "../../../dist/src/compare-tasks.js";
import { generateSurfaces, generatedMethodPaths } from "../../../dist/src/generate.js";
import { introspectNpm, mapOpsToExports } from "../../../dist/src/adapt.js";
import { packageRoot } from "../../../dist/src/project.js";

const here = dirname(fileURLToPath(import.meta.url));
const root = packageRoot();
const vendorSandbox = join(root, "experiments/dx-score/vendor");
const vendorStripe = join(vendorSandbox, "node_modules/stripe/esm");

function takeBalanced(text, start) {
  let depth = 0;
  let seen = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "{") {
      depth += 1;
      seen = true;
    } else if (ch === "}") {
      depth -= 1;
      if (seen && depth === 0) {
        const end = text[i + 1] === ";" ? i + 2 : i + 1;
        return text.slice(start, end);
      }
    }
  }
  return text.slice(start);
}

function excerptVendorClass(text, className) {
  const match = new RegExp(`export declare class ${className}\\b`).exec(text);
  if (!match || match.index == null) return "";
  return takeBalanced(text, match.index);
}

function excerptVendorErrors(text) {
  const start = text.search(/^export declare class \w+Error/m);
  if (start < 0) return text.split("\n").slice(0, 30).join("\n");
  return text.slice(start).split("\n").slice(0, 30).join("\n");
}

function excerptVendorClientFields(text, names) {
  const keys = new Set(names.map((name) => name.replace(/_([a-z])/g, (_, c) => c.toUpperCase())));
  keys.add("customers");
  keys.add("quotes");
  const lines = text.split("\n").filter((line) => {
    const field = /^\s{4}([A-Za-z_]\w*):/.exec(line);
    return field && keys.has(field[1]);
  });
  return ["export declare class Client {", ...lines, "}"].join("\n");
}

function unique(values) {
  return [...new Set(values.filter(Boolean))];
}

function vendorTruth(kind, mapped, mappedGet) {
  if (kind === "read" || kind === "missing" || kind === "rate-limit") {
    return { names: ["customers.retrieve"], note: mapped && mapped !== "customers.retrieve" ? `adapt mapped ${mapped}` : undefined };
  }
  if (kind === "list-filter" || kind === "cursor") {
    return { names: ["customers.list"], note: mapped && mapped !== "customers.list" ? `adapt mapped ${mapped}` : undefined };
  }
  if (kind === "nested") {
    return { names: ["quotes.accept"], note: mapped && mapped !== "quotes.accept" ? `adapt mapped ${mapped}` : undefined };
  }
  return {
    names: ["customers.create", "customers.retrieve"],
    note:
      mapped === "customers.create"
        ? undefined
        : `adapt mapped create to ${mapped ?? "missing"}; grade uses CustomerResource.create from the excerpt`,
  };
}

const ir = loadK10Slice(root, "stripe");
const tasks = deriveCompareTasks(ir);
const generated = generateSurfaces(ir);
const sdk = generated.files["sdk.ts"] ?? "";
const oursMethods = generatedMethodPaths(ir, "js");
const tree = introspectNpm(vendorSandbox, "stripe");
const theirsMap = mapOpsToExports(ir, tree, "ts");

const oursResources = unique(
  oursMethods
    .filter((row) => tasks.some((task) => task.operationId === row.operationId || task.createGetOperationId === row.operationId))
    .map((row) => row.resource),
);
const oursBlocks = [
  ...oursResources.map((name) => excerptGeneratedResource(sdk, name)),
  excerptErrorTypes(sdk),
].filter(Boolean);

const customersDts = readFileSync(join(vendorStripe, "resources/Customers.d.ts"), "utf8");
const quotesDts = readFileSync(join(vendorStripe, "resources/Quotes.d.ts"), "utf8");
const coreDts = readFileSync(join(vendorStripe, "stripe.core.d.ts"), "utf8");
const errorDts = readFileSync(join(vendorStripe, "Error.d.ts"), "utf8");
const theirsBlocks = [
  excerptVendorClientFields(coreDts, oursResources),
  excerptVendorClass(customersDts, "CustomerResource"),
  excerptVendorClass(quotesDts, "QuoteResource"),
  excerptVendorErrors(errorDts),
].filter(Boolean);

const ours = anonymizeK14(oursBlocks.join("\n\n"));
const theirs = anonymizeK14(theirsBlocks.join("\n\n"));

const publicTasks = tasks.map((task) => ({
  kind: task.kind,
  ask: task.ask,
  resource: task.resource,
}));

const truth = {
  assignment: { oursFirst: false, ours: "B", theirs: "A", rule: 'sha1("stripe")[0] % 2' },
  tasks: tasks.map((task) => {
    const oursHit = oursMethods.find((row) => row.operationId === task.operationId);
    const oursGet = task.createGetOperationId
      ? oursMethods.find((row) => row.operationId === task.createGetOperationId)
      : undefined;
    const theirsHit = theirsMap.find((row) => row.operationId === task.operationId);
    const theirsGet = task.createGetOperationId
      ? theirsMap.find((row) => row.operationId === task.createGetOperationId)
      : undefined;
    const theirsTruth = vendorTruth(task.kind, theirsHit?.target, theirsGet?.target);
    return {
      kind: task.kind,
      ask: task.ask,
      operationId: task.operationId,
      createGetOperationId: task.createGetOperationId,
      ours: [oursHit && `${oursHit.resource}.${oursHit.name}`, oursGet && `${oursGet.resource}.${oursGet.name}`].filter(
        Boolean,
      ),
      theirs: theirsTruth.names,
      adapt: [theirsHit?.target, theirsGet?.target].filter(Boolean),
      adaptNote: theirsTruth.note,
    };
  }),
};

mkdirSync(join(here, "packs"), { recursive: true });
writeFileSync(join(here, "packs/client-a.ts"), `${theirs}\n`);
writeFileSync(join(here, "packs/client-b.ts"), `${ours}\n`);
writeFileSync(join(here, "packs/tasks.json"), `${JSON.stringify(publicTasks, null, 2)}\n`);
writeFileSync(
  join(here, "packs/PROMPT.md"),
  [
    "You are completing jobs with one TypeScript API client.",
    "You will be given that client's source and a task list.",
    "Do not guess the vendor or the generator. Do not mention product names.",
    "You see one client only. Do not search the repository. Do not open other files.",
    "You cannot call HTTP. Completion means you named the method you would call.",
    "For each task, list method names you would try, in order, until you believe you have the right one.",
    "Wrong guesses are names before the first name you believe is correct.",
    "Use dotted names when the client nests methods on a resource, for example resource.method.",
    "Reply with JSON only:",
    '{"tasks":[{"kind":"...","guesses":["..."],"chosen":"...","completes":true}]}',
    "",
  ].join("\n"),
);
writeFileSync(join(here, "truth.json"), `${JSON.stringify(truth, null, 2)}\n`);

console.log(JSON.stringify({ taskCount: tasks.length, oursLines: ours.split("\n").length, theirsLines: theirs.split("\n").length, truth }, null, 2));
