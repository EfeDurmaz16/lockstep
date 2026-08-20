import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { parseOpenApi } from "../../dist/src/parse.js";
import { clientClassName } from "../../dist/src/generate.js";
import { jsonEqual } from "../../dist/src/normalize.js";
import { withFetchTrace } from "../../dist/src/wire.js";

const BASE = "https://api.coingecko.com/api/v3";
const UA = "Lockstep/0.1 (https://github.com/EfeDurmaz16/lockstep)";
const GEN = "/tmp/lockstep-cg-gen";

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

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

const ir = parseOpenApi(
  "experiments/corpus/snapshots/coingecko-demo.json",
  readFileSync("experiments/corpus/snapshots/coingecko-demo.json", "utf8"),
);
writeFileSync(
  `${GEN}/.sdk.js`,
  ts.transpileModule(readFileSync(`${GEN}/sdk.ts`, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText,
);
const mod = await import(pathToFileURL(`${GEN}/.sdk.js`).href);
const generated = new mod[clientClassName(ir)]({ baseUrl: BASE });

const rows = [];

{
  const http = await httpGet("/ping");
  await sleep(1500);
  const { value, traces } = await withFetchTrace(() => generated.ping.list());
  rows.push({
    id: "ping",
    http: http.status,
    generated: traces[0]?.status,
    match: http.status === 200 && traces[0]?.status === 200 && jsonEqual(http.body, value),
    keys: http.body && typeof http.body === "object" ? Object.keys(http.body) : [],
    path: traces[0]?.url,
  });
}

await sleep(2000);

{
  const path = "/simple/price?ids=bitcoin&vs_currencies=usd";
  const http = await httpGet(path);
  await sleep(1500);
  const { value, traces } = await withFetchTrace(() =>
    generated.simple.simple_price({ ids: "bitcoin", vs_currencies: "usd" }),
  );
  rows.push({
    id: "simple_price",
    http: http.status,
    generated: traces[0]?.status,
    match: http.status === 200 && traces[0]?.status === 200 && jsonEqual(http.body, value),
    keys: http.body && typeof http.body === "object" ? Object.keys(http.body) : [],
    path: traces[0]?.url,
  });
}

const report = {
  date: "2026-08-20",
  className: clientClassName(ir),
  operations: ir.source.operationCount,
  rows,
  matched: rows.filter((row) => row.match).length,
  compared: rows.length,
};
writeFileSync("experiments/coingecko/compare.json", `${JSON.stringify(report, null, 2)}\n`);
for (const row of rows) {
  process.stdout.write(`${row.match ? "PASS" : "FAIL"} ${row.id} HTTP ${row.http} gen ${row.generated}\n`);
}
process.exit(report.matched === report.compared && report.compared > 0 ? 0 : 1);
