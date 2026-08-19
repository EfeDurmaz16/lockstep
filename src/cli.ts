#!/usr/bin/env node
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parseOpenApi } from "./parse.js";
import { clientClassName, generateSurfaces } from "./generate.js";
import { writeGenerated } from "./write.js";
import { compare, formatReport, runHttp, runPython, runTs, type Step } from "./harness.js";
import { startWidgetServer } from "../examples/widget/server.js";
import { formatSummary, runCampaign } from "./campaign.js";
import { runDriftLab } from "./drift.js";
import { runLiveLab } from "./live.js";
import type { ApiIR } from "./ir.js";

function usage(): never {
  process.stderr.write(`lockstep <command>

  ingest <openapi> --out ir.json
  generate <openapi> --out <dir> [--python-lie] [--sanitize]
  check --ir ir.json --base-url <url> --gen <dir>
  stats <openapi-or-ir>
  demo-lies
  corpus-stats <manifest.json>
  campaign [--sanitize] [--limit N]
  drift
  live
  run <openapi-or-url>
`);
  process.exit(2);
}

function arg(name: string, argv: string[]): string | undefined {
  const i = argv.indexOf(name);
  if (i === -1) return undefined;
  return argv[i + 1];
}

function loadOpenApi(path: string): ApiIR {
  return parseOpenApi(path, readFileSync(path, "utf8"));
}

function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value, null, 2) + "\n");
}

async function ingest(argv: string[]): Promise<void> {
  const file = argv[0];
  const out = arg("--out", argv) ?? "ir.json";
  if (!file) usage();
  const ir = loadOpenApi(resolve(file));
  writeJson(resolve(out), ir);
  process.stdout.write(
    `${ir.name}: ${ir.source.operationCount} operations, ${ir.resources.length} resources → ${out}\n`,
  );
}

async function generate(argv: string[]): Promise<void> {
  const file = argv[0];
  const out = arg("--out", argv);
  if (!file || !out) usage();
  const ir = loadOpenApi(resolve(file));
  const files = generateSurfaces(ir, {
    pythonLie: argv.includes("--python-lie"),
    sanitizeIds: argv.includes("--sanitize"),
  });
  writeGenerated(resolve(out), files.files);
  process.stdout.write(`wrote ${Object.keys(files.files).length} files to ${out}\n`);
}

async function check(argv: string[]): Promise<void> {
  const irPath = arg("--ir", argv);
  const baseUrl = arg("--base-url", argv);
  const gen = arg("--gen", argv);
  if (!irPath || !baseUrl || !gen) usage();
  const ir = JSON.parse(readFileSync(resolve(irPath), "utf8")) as ApiIR;
  const resource = ir.resources[0];
  const get = resource?.operations.find((op) => op.kind === "get");
  const list = resource?.operations.find((op) => op.kind === "list");
  const create = resource?.operations.find((op) => op.kind === "create");
  if (!get || !list || !create) throw new Error("need list/get/create on first resource");
  const created = await fetch(new URL(create.path, baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "ada@example.com", name: "Ada" }),
  }).then((r) => r.json()) as { id: string };
  const steps: Step[] = [
    { name: "list", operationId: list.id, args: {} },
    { name: "get", operationId: get.id, args: { id: created.id } },
  ];
  const http = await runHttp(ir, steps, baseUrl);
  const ts = await runTs(resolve(gen, "sdk.ts"), clientClassName(ir), ir, steps, baseUrl);
  const py = await runPython(resolve(gen, "sdk.py"), clientClassName(ir), ir, steps, baseUrl);
  const report = compare(http, [...ts, ...py], ir.schemas);
  process.stdout.write(formatReport(report));
  process.exit(report.ok ? 0 : 1);
}

function stats(file: string): void {
  const text = readFileSync(resolve(file), "utf8");
  const ir = file.endsWith(".json") && text.includes("\"resources\"")
    ? JSON.parse(text) as ApiIR
    : parseOpenApi(file, text);
  process.stdout.write(
    JSON.stringify(
      {
        name: ir.name,
        version: ir.version,
        openapi: ir.source.openapi,
        paths: ir.source.pathCount,
        operations: ir.source.operationCount,
        resources: ir.resources.length,
        schemas: Object.keys(ir.schemas).length,
        auth: ir.auth,
      },
      null,
      2,
    ) + "\n",
  );
}

async function demoLies(): Promise<void> {
  const server = await startWidgetServer(0);
  const spec = resolve("examples/widget/openapi.yaml");
  const ir = loadOpenApi(spec);
  const good = generateSurfaces(ir);
  const bad = generateSurfaces(ir, { pythonLie: true });
  const goodDir = resolve("generated/widget-good");
  const badDir = resolve("generated/widget-lie");
  writeGenerated(goodDir, good.files);
  writeGenerated(badDir, bad.files);
  writeJson(resolve(goodDir, "ir.json"), ir);

  const created = await fetch(`${server.url}/users`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "ada@example.com", name: "Ada" }),
  }).then((r) => r.json()) as { id: string };

  const get = ir.resources[0]?.operations.find((op) => op.kind === "get");
  if (!get) throw new Error("widget get missing");
  const steps: Step[] = [{ name: "get user", operationId: get.id, args: { id: created.id } }];

  const http = await runHttp(ir, steps, server.url);
  const ts = await runTs(resolve(goodDir, "sdk.ts"), clientClassName(ir), ir, steps, server.url);
  const pyGood = await runPython(resolve(goodDir, "sdk.py"), clientClassName(ir), ir, steps, server.url);
  const pyBad = await runPython(resolve(badDir, "sdk.py"), clientClassName(ir), ir, steps, server.url);

  const clean = compare(http, [...ts, ...pyGood], ir.schemas);
  const dirty = compare(http, [...ts, ...pyBad], ir.schemas);
  writeJson(resolve("generated/widget-lie/report.json"), { clean, dirty });
  process.stdout.write("clean run\n");
  process.stdout.write(formatReport(clean));
  process.stdout.write("\npython lie\n");
  process.stdout.write(formatReport(dirty));
  await server.close();
  if (clean.ok && !dirty.ok) {
    process.stdout.write("\ndetected the lie. repair is the good Python client.\n");
    process.exit(0);
  }
  process.exit(1);
}

async function corpusStats(manifestPath: string): Promise<void> {
  const manifest = JSON.parse(readFileSync(resolve(manifestPath), "utf8")) as {
    specs: { name: string; file: string }[];
  };
  for (const spec of manifest.specs) {
    try {
      process.stdout.write(`# ${spec.name}\n`);
      stats(spec.file);
    } catch (error) {
      process.stdout.write(`${spec.name}: ${error instanceof Error ? error.message : error}\n`);
    }
  }
}

async function main(): Promise<void> {
  const [command, ...argv] = process.argv.slice(2);
  if (!command) usage();
  if (command === "ingest") return ingest(argv);
  if (command === "generate") return generate(argv);
  if (command === "check") return check(argv);
  if (command === "stats") {
    if (!argv[0]) usage();
    return stats(argv[0]);
  }
  if (command === "demo-lies") return demoLies();
  if (command === "corpus-stats") {
    if (!argv[0]) usage();
    return corpusStats(argv[0]);
  }
  if (command === "campaign") {
    const limitRaw = arg("--limit", argv);
    const summary = await runCampaign({
      root: process.cwd(),
      sanitizeIds: argv.includes("--sanitize"),
      limit: limitRaw ? Number(limitRaw) : undefined,
    });
    process.stdout.write(formatSummary(summary));
    return;
  }
  if (command === "drift") {
    const report = await runDriftLab();
    process.stdout.write(`drift: ${report.mutations_detected}/${report.mutations_introduced} detected, ${report.mutations_missed} missed\n`);
    process.stdout.write(`${report.conclusion}\n`);
    return;
  }
  if (command === "live") {
    const results = await runLiveLab(process.cwd());
    for (const row of results) {
      process.stdout.write(`${row.id}: http=${row.http_ok} ts=${row.ts_ok} py=${row.py_ok} conformant=${row.conformant} ${row.detail}\n`);
    }
    return;
  }
  if (command === "run") {
    if (!argv[0]) usage();
    return runSpec(argv[0]);
  }
  if (looksLikeSpec(command)) return runSpec(command);
  usage();
}

function looksLikeSpec(value: string): boolean {
  return /^https?:\/\//.test(value) || /\.(ya?ml|json)$/.test(value);
}

async function runSpec(target: string): Promise<void> {
  let text: string;
  let source = target;
  if (/^https?:\/\//.test(target)) {
    const response = await fetch(target, { headers: { "user-agent": "lockstep/0.1" } });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    text = await response.text();
    source = target;
  } else {
    text = readFileSync(resolve(target), "utf8");
    source = resolve(target);
  }
  const ir = parseOpenApi(source, text);
  const files = generateSurfaces(ir, { sanitizeIds: true });
  const out = resolve("lockstep-out");
  writeGenerated(out, files.files);
  process.stdout.write(`Lockstep\n`);
  process.stdout.write(`API analyzed\n`);
  process.stdout.write(`${ir.source.operationCount} operations\n`);
  process.stdout.write(`${ir.resources.length} resources\n`);
  process.stdout.write(`${ir.auth} auth\n`);
  process.stdout.write(`\nGenerated:\n`);
  process.stdout.write(`  TypeScript SDK\n`);
  process.stdout.write(`  Python SDK\n`);
  process.stdout.write(`  Go SDK\n`);
  process.stdout.write(`  CLI\n`);
  process.stdout.write(`  MCP\n`);
  process.stdout.write(`  docs\n`);
  process.stdout.write(`  skills\n`);
  process.stdout.write(`\nwrote ${Object.keys(files.files).length} files to ${out}\n`);
}

main().catch((error) => {
  process.stderr.write((error instanceof Error ? error.message : String(error)) + "\n");
  process.exit(1);
});
