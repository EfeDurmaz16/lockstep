// Child process of test/contract-specs.test.ts. Opens one spec with the built contract, builds every
// operation, and compiles the schemas the operations reach: mode "used" in the direction each is used
// (parameters and request bodies as a request, response bodies and headers as a response), mode "compile"
// every one in both directions.
// Prints one JSON line with counts, times and the peak resident memory of this process, which holds
// nothing but the contract. argv: <compiled src/contract/doc.js> <spec> [build|used|compile]
import { pathToFileURL } from "node:url";

const [docModule, spec, mode] = process.argv.slice(2);
const { openContract } = await import(pathToFileURL(docModule).href);
const started = performance.now();
const contract = openContract(spec);
const opened = performance.now();
let throws = 0;
let firstThrow = "";
const handles = new Set();
const requestSide = new Set();
const responseSide = new Set();
for (const key of contract.keys()) {
  try {
    const operation = contract.operation(key);
    if (!operation) throw new Error(`no operation for ${key}`);
    for (const param of operation.params) requestSide.add(param.schema);
    for (const media of operation.body?.media ?? []) if (media.schema) requestSide.add(media.schema);
    for (const response of operation.responses) {
      for (const media of response.media) if (media.schema) responseSide.add(media.schema);
      for (const header of response.headers) if (header.schema) responseSide.add(header.schema);
    }
    if (contract.route(operation.node.route.method, operation.node.route.path.replace(/\{[^}]*\}/g, "x")).kind !== "match") {
      throw new Error("the operation's own path does not route");
    }
  } catch (error) {
    throws += 1;
    firstThrow ||= `${key}: ${error instanceof Error ? error.message : String(error)}`;
  }
}
const built = performance.now();
let compileRefused = 0;
const notJudged = new Map();
const refusals = new Map();
for (const handle of [...requestSide, ...responseSide]) handles.add(handle);
if (mode === "compile" || mode === "used") {
  for (const handle of handles) {
    if (mode === "compile" || requestSide.has(handle)) handle.validate(null, "request");
    if (mode === "compile" || responseSide.has(handle)) handle.validate(null, "response");
    for (const note of handle.notJudged("response")) {
      notJudged.set(note.keyword, (notJudged.get(note.keyword) ?? 0) + 1);
      if (note.keyword !== "compile") continue;
      compileRefused += 1;
      const reason = (note.detail ?? "").slice(0, 100);
      refusals.set(reason, (refusals.get(reason) ?? 0) + 1);
    }
  }
}
const done = performance.now();
process.stdout.write(`${JSON.stringify({
  operations: contract.keys().length,
  throws,
  firstThrow,
  schemas: handles.size,
  stats: contract.stats(),
  notJudged: Object.fromEntries(notJudged),
  compileRefused,
  refusals: [...refusals].slice(0, 5),
  openMs: Math.round(opened - started),
  buildMs: Math.round(built - opened),
  compileMs: Math.round(done - built),
  wallMs: Math.round(done - started),
  peakRssMb: Math.round(process.resourceUsage().maxRSS / 1024),
})}\n`);
