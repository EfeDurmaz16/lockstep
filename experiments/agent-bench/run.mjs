import { mkdirSync, writeFileSync, readFileSync, cpSync, existsSync, rmSync, symlinkSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

import { fileURLToPath } from "node:url";
import { dirname } from "node:path";
const L = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const SPEC = process.argv[2];
if (!SPEC) { console.error("usage: node experiments/agent-bench/run.mjs <openapi.json> [model]"); process.exit(2); }
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
const KIT = mkdtempSync(join(tmpdir(), "agent-bench-kit-"));
{
  const gen = spawnSync(process.execPath, [join(L, "dist/src/cli.js"), "generate", SPEC, "--out", KIT], { encoding: "utf8" });
  if (gen.status !== 0) { console.error(gen.stderr); process.exit(1); }
  const ts = (await import(`file://${L}/node_modules/typescript/lib/typescript.js`)).default;
  const js = ts.transpileModule(readFileSync(join(KIT, "sdk.ts"), "utf8"), { compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 } }).outputText;
  writeFileSync(join(KIT, "sdk.mjs"), js);
}
const MODEL = process.argv[3] ?? process.env.BENCH_MODEL ?? "claude-haiku-4-5-20251001";
const ROOT = mkdtempSync(join(tmpdir(), "agent-bench-runs-"));

const { parseOpenApi } = await import(`${L}/dist/src/parse.js`);
const { startReferenceServer } = await import(`${L}/dist/src/serve.js`);
const ir = parseOpenApi(SPEC, readFileSync(SPEC, "utf8"));

const kitMod = await import(`file://${KIT}/sdk.mjs`);
const Client = Object.entries(kitMod).find(([k, v]) => k.endsWith("Client") && !k.startsWith("Async") && typeof v === "function")[1];

// Official-SDK arm: the vendor's published client, installed out of tree. Same
// pre-bench sanity the kit gets via groundTruth: import it and list products
// against a fresh reference server, or refuse to run the arm's cells blind.
const OFFICIAL_NM = process.env.OFFICIAL_NODE_MODULES ?? "/private/tmp/linear-cmp/node_modules";
const OFFICIAL_PKG = "@polar-sh/sdk";
{
  if (!existsSync(join(OFFICIAL_NM, OFFICIAL_PKG))) { console.error(`official arm: ${OFFICIAL_PKG} not found in ${OFFICIAL_NM}`); process.exit(1); }
  const { Polar } = await import(`file://${join(OFFICIAL_NM, OFFICIAL_PKG, "dist/esm/index.js")}`);
  const server = await startReferenceServer(ir, 0);
  const polar = new Polar({ accessToken: server.token, serverURL: server.url });
  let n = 0;
  for await (const page of await polar.products.list({ limit: 10 })) n += page.result.items.length;
  await server.close();
  if (n === 0) { console.error("official arm sanity: listed zero products"); process.exit(1); }
  console.log(`official arm sanity: ${OFFICIAL_PKG} listed ${n} products`);
}

// Ground truth per task, computed against a fresh server with our kit (the
// four-claims machinery already proved the kit tells the truth about it).
const TASKS = [
  { id: "count-products", text: "How many products exist in total? Walk pagination if needed.", expect: async (c) => { let n = 0; for await (const row of c.products.paginate({ limit: 2 })) n += 1; return n; } },
  { id: "get-product-name", text: "What is the name of the product with id \"product_2\"?", expect: async (c) => (await c.products.get("product_2")).name },
  { id: "first-customer-email", text: "List the customers and report the email of the first one.", expect: async (c) => (await c.customers.list({})).items[0].email },
  { id: "missing-product-status", text: "Request the product with id \"product_999\" and report the HTTP status code the API answers with, as a number.", expect: async () => 404 },
  { id: "update-product-name", text: "Update the product \"product_1\" so its name becomes \"Renamed\", then report the name field from the API's response.", expect: async () => "Renamed" },
  { id: "count-benefits", text: "How many benefits exist in total?", expect: async (c) => { let n = 0; for await (const row of c.benefits.paginate({})) n += 1; return n; } },
  { id: "create-customer-email", text: "Create a customer with email \"bench@example.com\" and name \"Bench\", then fetch that customer back from the API and report the email field from the fetched record.", expect: async () => "bench@example.com" },
  { id: "org-of-product", text: "Report the organization_id of the product with id \"product_3\".", expect: async (c) => (await c.products.get("product_3")).organization_id },
];

async function groundTruth() {
  const out = {};
  for (const task of TASKS) {
    const server = await startReferenceServer(ir, 0);
    const c = new Client({ baseUrl: server.url, token: server.token });
    out[task.id] = await task.expect(c);
    await server.close();
  }
  return out;
}

function armDir(arm, task) {
  const dir = join(ROOT, `${arm}-${task}`);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  if (arm === "kit") {
    cpSync(`${KIT}/sdk.mjs`, join(dir, "sdk.mjs"));
    cpSync(`${KIT}/AGENTS.md`, join(dir, "AGENTS.md"));
    cpSync(`${KIT}/README.md`, join(dir, "README.md"));
    writeFileSync(join(dir, "USAGE.md"), "Import the client from ./sdk.mjs (ESM). Construct with { baseUrl: process.env.LOCKSTEP_BASE_URL, token: process.env.LOCKSTEP_TOKEN }. README.md shows a worked call and lists every resource and method; AGENTS.md has kit conventions.\n");
  } else if (arm === "official") {
    writeFileSync(join(dir, "package.json"), JSON.stringify({ type: "module" }) + "\n");
    symlinkSync(OFFICIAL_NM, join(dir, "node_modules"));
    writeFileSync(join(dir, "USAGE.md"), `The official ${OFFICIAL_PKG} package is installed (node_modules is present, ESM). Import with: import { Polar } from "${OFFICIAL_PKG}". Construct: new Polar({ accessToken: process.env.LOCKSTEP_TOKEN, serverURL: process.env.LOCKSTEP_BASE_URL }). The package ships its own README and type declarations under node_modules/${OFFICIAL_PKG}.\n`);
  } else {
    cpSync(SPEC, join(dir, "openapi.json"));
    writeFileSync(join(dir, "USAGE.md"), "openapi.json is the API's OpenAPI document. Call the API with plain fetch from node. Base URL is process.env.LOCKSTEP_BASE_URL; send the bearer token from process.env.LOCKSTEP_TOKEN.\n");
  }
  return dir;
}

const PROMPT = (task) => `You are completing one task against a running HTTP API.

TASK: ${task}

Rules: read USAGE.md first. Write node script(s) in this directory and run them with node. When you know the final answer, write it to answer.json as {"answer": <value>} and stop. Be precise about types (numbers as numbers).`;

const truth = await groundTruth();
console.log("ground truth:", JSON.stringify(truth));

const liveServers = new Set();
process.on("exit", () => { for (const child of liveServers) child.kill(); });

const results = [];
const jobs = [];
const ARMS = ["kit", "spec", "official"];
for (const arm of ARMS) for (const task of TASKS) jobs.push({ arm, task });
let cursor = 0;
async function worker() {
  for (;;) {
    const job = jobs[cursor];
    cursor += 1;
    if (!job) return;
    const { arm, task } = job;
    // The server lives in its own process: spawnSync blocks this event loop,
    // and an in-process server would go silent for the whole agent run.
    const child = (await import("node:child_process")).spawn(process.execPath, [join(L, "experiments/agent-bench/serve-one.mjs"), SPEC], { stdio: ["ignore", "pipe", "inherit"] });
    liveServers.add(child);
    const info = await new Promise((ok, bad) => {
      let buf = "";
      child.stdout.on("data", (c) => { buf += c; if (buf.includes("\n")) ok(JSON.parse(buf.trim())); });
      child.on("exit", (code) => bad(new Error(`reference server died before announcing (exit ${code})`)));
    });
    const dir = armDir(arm, task.id);
    const t0 = Date.now();
    const run = spawnSync("claude", [
      "-p", PROMPT(task.text),
      "--model", MODEL,
      "--output-format", "json",
      "--max-turns", "20",
      "--allowedTools", "Bash,Read,Write,Edit",
    ], {
      cwd: dir,
      encoding: "utf8",
      timeout: 300_000,
      env: { ...process.env, LOCKSTEP_BASE_URL: info.url, LOCKSTEP_TOKEN: info.token },
    });
    child.kill();
    liveServers.delete(child);
    let meta = {};
    try { meta = JSON.parse(run.stdout.trim().split("\n").at(-1)); } catch {}
    let got;
    try { got = JSON.parse(readFileSync(join(dir, "answer.json"), "utf8")).answer; } catch {}
    const expected = truth[task.id];
    const ok = JSON.stringify(got) === JSON.stringify(expected);
    const row = { arm, task: task.id, ok, expected, got, turns: meta.num_turns, costUsd: meta.total_cost_usd, seconds: Math.round((Date.now() - t0) / 1000) };
    results.push(row);
    console.log(`${arm.padEnd(8)} ${task.id.padEnd(24)} ${ok ? "OK " : "FAIL"} got=${JSON.stringify(got)} turns=${row.turns} ${row.seconds}s`);
  }
}
await Promise.all(Array.from({ length: 4 }, worker));

writeFileSync(join(ROOT, "results.json"), JSON.stringify(results, null, 2));
console.log("results:", join(ROOT, "results.json"));
const summary = {};
for (const arm of ARMS) {
  const rows = results.filter((r) => r.arm === arm);
  summary[arm] = {
    pass: rows.filter((r) => r.ok).length,
    of: rows.length,
    avgTurns: (rows.reduce((s, r) => s + (r.turns ?? 0), 0) / rows.length).toFixed(1),
    totalCost: rows.reduce((s, r) => s + (r.costUsd ?? 0), 0).toFixed(4),
  };
}
console.log(JSON.stringify(summary, null, 2));
