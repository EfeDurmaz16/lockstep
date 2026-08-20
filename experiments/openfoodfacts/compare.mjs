import { readFileSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { parseOpenApi } from "../../dist/src/parse.js";
import { clientClassName } from "../../dist/src/generate.js";
import { jsonEqual } from "../../dist/src/normalize.js";
import { withFetchTrace } from "../../dist/src/wire.js";

const BASE = "https://world.openfoodfacts.org";
const UA = "Lockstep/0.1 (https://github.com/EfeDurmaz16/lockstep)";
const BARCODE = "3017620422003";
const python = process.env.OFF_PYTHON ?? "/tmp/lockstep-polar-py311/bin/python";

async function httpGet(path) {
  const response = await fetch(`${BASE}${path}`, {
    headers: { accept: "application/json", "user-agent": UA },
  });
  const text = await response.text();
  try {
    return { status: response.status, body: JSON.parse(text) };
  } catch {
    return { status: response.status, body: { error: "non-json", preview: text.slice(0, 80) } };
  }
}

function runOfficial(code) {
  return new Promise((resolve, reject) => {
    const child = spawn(python, ["-c", code], { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("close", (status) => {
      if (status !== 0) reject(new Error(stderr.trim() || `python exited ${status}`));
      else resolve(JSON.parse(stdout));
    });
  });
}

function summarize(value) {
  if (Array.isArray(value)) return { keys: ["<array>"], length: value.length };
  if (!value || typeof value !== "object") return { keys: [] };
  return {
    keys: Object.keys(value).slice(0, 8),
    name: typeof value.product_name === "string" ? value.product_name : undefined,
    status: value.status,
    count: typeof value.count === "number" ? value.count : undefined,
  };
}

const ir = parseOpenApi("off", readFileSync("experiments/corpus/snapshots/off-api-v2.yaml", "utf8"));
const sdkTs = readFileSync("/tmp/lockstep-off-gen/sdk.ts", "utf8");
writeFileSync(
  "/tmp/lockstep-off-gen/.sdk.js",
  ts.transpileModule(sdkTs, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText,
);
const mod = await import(pathToFileURL("/tmp/lockstep-off-gen/.sdk.js").href);
const Generated = mod[clientClassName(ir)];
const generated = new Generated({ baseUrl: BASE });

const officialProduct = await runOfficial(`
import json, openfoodfacts
api = openfoodfacts.API(user_agent=${JSON.stringify(UA)})
print(json.dumps(api.product.get(${JSON.stringify(BARCODE)}, fields=["code", "product_name"])))
`);

const rows = [];

{
  const httpFields = await httpGet(`/api/v2/product/${BARCODE}.json?fields=code,product_name`);
  const httpFull = await httpGet(`/api/v2/product/${BARCODE}.json`);
  const { value: generatedValue, traces } = await withFetchTrace(() => generated.products.get(BARCODE));
  rows.push({
    id: "product_get",
    http: httpFull.status,
    officialMatch: jsonEqual(httpFields.body.product, officialProduct),
    officialUnwrapsProduct: true,
    generatedMatch: jsonEqual(httpFull.body, generatedValue),
    official: summarize(officialProduct),
    generated: summarize(generatedValue),
    httpKeys: summarize(httpFull.body).keys,
    wireHasUa: traces[0]?.requestHeaders["user-agent"]?.includes("lockstep-generated"),
  });
}

{
  const http = await httpGet("/api/v2/attribute_groups");
  const { value: generatedValue } = await withFetchTrace(() => generated.get_attribute_groups());
  rows.push({
    id: "attribute_groups",
    http: http.status,
    officialMatch: null,
    generatedMatch: jsonEqual(http.body, generatedValue),
    httpIsArray: Array.isArray(http.body),
    generated: summarize(generatedValue),
  });
}

{
  const http = await httpGet("/api/v2/search?page_size=1&sort_by=product_name");
  const { value: generatedValue } = await withFetchTrace(() =>
    generated.search.list({ page_size: 1, sort_by: "product_name" }),
  );
  rows.push({
    id: "search",
    http: http.status,
    officialMatch: null,
    generatedMatch: jsonEqual(http.body, generatedValue),
    officialNote: "openfoodfacts.product.text_search uses /cgi/search.pl, not GET /api/v2/search",
    httpSummary: summarize(http.body),
    generated: summarize(generatedValue),
  });
}

console.log(
  JSON.stringify(
    {
      package: { name: "openfoodfacts", version: "5.3.0" },
      generatedClass: clientClassName(ir),
      operations: ir.source.operationCount,
      rows,
    },
    null,
    2,
  ),
);
