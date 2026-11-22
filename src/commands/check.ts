import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { omissionLine } from "../adapter.js";
import { parseOmissionThreshold } from "../check-coverage.js";
import { checkJson, formatCheck, localFlagConflict, runLocalCheck } from "../check.js";
import type { EmulatorFixtureEvidence } from "../emulator-driver.js";
import { judgeCheckScope, judgeOracleCheck } from "../exit-policy.js";
import { clientClassName } from "../legacy-emit/plan.js";
import { viewKitFiles } from "../kit/generate.js";
import { readGraph } from "../graph/serialize.js";
import { toLegacyIr } from "../graph/legacy.js";
import { compare, formatReport, runHttp, runPython, runTs, type Step } from "../harness.js";
import { formatOracleCheck, runOracleCheck, withEmulator } from "../oracle-check.js";
import { splitWaivedOmissions } from "../overlay.js";
import { loadRawSpec } from "../raw-oracle.js";
import { isSpecUrl } from "../spec-source.js";
import { arg, parseHeaders, positiveNumberFlag, usage } from "./flags.js";
import type { CommandContext } from "./registry.js";
import { loadProjectApi, mcpModeOf, projectOf, refuseStub, remoteRefOptions, reportJudgment, sources, specFrom } from "./shared.js";
import { exitAfterOutput } from "./exit.js";

/** `check --ir file --base-url url --gen dir`: the first check, kept for its callers. */
async function checkIr(argv: string[]): Promise<void> {
  const irPath = arg("--ir", argv);
  const baseUrl = arg("--base-url", argv);
  const gen = arg("--gen", argv);
  if (!irPath || !baseUrl || !gen) usage();
  // graph.ndjson, or an older kit's ir.json, which readGraph migrates.
  const ir = toLegacyIr(readGraph(readFileSync(resolve(irPath), "utf8")));
  if (ir.omitted?.length) {
    throw new Error([
      "check --ir refuses an incomplete IR:",
      ...ir.omitted.map((row) => `- ${omissionLine(row)}`),
    ].join("\n"));
  }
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
  return exitAfterOutput(report.ok ? 0 : 1);
}

export async function run({ argv }: CommandContext): Promise<void> {
  if (arg("--ir", argv)) return checkIr(argv);
  const project = projectOf(argv);
  const stub = refuseStub("check", argv, project);
  const ir = loadProjectApi(argv);
  const scope = judgeCheckScope(ir);
  if (scope) {
    process.exitCode = reportJudgment(scope);
    return;
  }
  const limitRaw = arg("--limit", argv);
  const limit = positiveNumberFlag("--limit", limitRaw, true) ?? 20;
  const against = arg("--against", argv);
  const emulate = arg("--emulate", argv);
  // The corpus harness reads this verdict off a pipe, so every exit below sets
  // the status and returns: process.exit() would drop the tail of a verdict
  // larger than the 64 KiB pipe buffer and read back as a missing verdict.
  const waiveOmissions = project?.overlay?.waiveOmissions;
  const refused = splitWaivedOmissions(ir.omitted, waiveOmissions).refused.length > 0;
  const files = refused
    ? undefined
    : viewKitFiles(ir, { project: project ?? null, mcpMode: mcpModeOf(argv, project) });
  const conflict = localFlagConflict(argv);
  if (conflict) {
    process.stderr.write(`${conflict}\n`);
    process.exitCode = 2;
    return;
  }
  if (against || emulate) {
    const opts = { limit, files, token: arg("--token", argv), headers: parseHeaders(argv), waiveOmissions };
    const runAgainst = (url: string, evidence?: EmulatorFixtureEvidence) => runOracleCheck(ir, url, {
      ...opts,
      source: evidence
        ? { kind: "emulator-fixture" as const, service: evidence.service, evidence }
        : emulate
          ? { kind: "emulator-fixture" as const, service: emulate }
          : { kind: "independent-http" as const },
    });
    // A refused IR never contacts the oracle, so do not stand an emulator up for it.
    const report = emulate && !refused ? await withEmulator(emulate, runAgainst) : await runAgainst(against ?? `emulator:${emulate}`);
    process.stdout.write(formatOracleCheck(report));
    if (stub.stub) process.stdout.write("Checked the init placeholder (--allow-stub). This result says nothing about your API.\n");
    process.exitCode = reportJudgment(judgeOracleCheck(report, refused));
    return;
  }
  try {
    parseOmissionThreshold(arg("--max-omitted", argv));
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 2;
    return;
  }
  // The oracle reads the document itself, never the IR: see src/raw-oracle.ts.
  const rawSpecPath = specFrom(argv, project);
  const report = await runLocalCheck(ir, {
    limit,
    files: files ?? viewKitFiles(ir, { project: project ?? null, mcpMode: mcpModeOf(argv, project) }),
    waiveOmissions,
    rawSpec: loadRawSpec(
      rawSpecPath,
      project?.overlay,
      remoteRefOptions(),
      isSpecUrl(rawSpecPath) && sources.has(rawSpecPath) ? sources.read(rawSpecPath) : undefined,
    ),
    maxOmitted: arg("--max-omitted", argv),
    sweep: !argv.includes("--no-sweep"),
    requireOracle: argv.includes("--require-oracle"),
  });
  if (argv.includes("--json")) {
    process.stdout.write(`${JSON.stringify(checkJson(ir, report), null, 2)}\n`);
  } else {
    process.stdout.write(formatCheck(report));
    if (stub.stub) process.stdout.write("Checked the init placeholder (--allow-stub). This result says nothing about your API.\n");
  }
  process.exitCode = report.ok ? 0 : 1;
}
