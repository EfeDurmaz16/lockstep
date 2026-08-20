import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ApiIR } from "./ir.js";
import { clientClassName, generateSurfaces } from "./generate.js";
import { writeGenerated } from "./write.js";
import { compare, runHttp, runPython, runTs } from "./harness.js";
import { coverageOf, proposeScenarios, type ProposedScenario } from "./propose.js";
import { startReferenceServer } from "./serve.js";
import { executeScenario, type ClientTarget } from "./scenario.js";

export interface CheckReport {
  name: string;
  version: string;
  operations: number;
  resources: number;
  generated: string[];
  scenarios: number;
  findings: number;
  ok: boolean;
  lines: string[];
}

function materialize(value: unknown): unknown {
  if (typeof value === "string") {
    if (value === "TODO_email") return "user@example.com";
    if (value === "TODO_name") return "Example";
    if (value.startsWith("TODO_")) return `example-${value.slice(5)}`;
    return value;
  }
  if (Array.isArray(value)) return value.map(materialize);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) out[key] = materialize(item);
    return out;
  }
  return value;
}

function runnable(scenarios: ProposedScenario[]): ProposedScenario[] {
  return scenarios
    .filter((item) => item.reason !== "delete")
    .filter((item) => item.needsHuman.every((need) => need === "body"))
    .map((item) => materialize(item) as ProposedScenario);
}

export function formatCheck(report: CheckReport): string {
  return `${report.lines.join("\n")}\n`;
}

export async function runLocalCheck(ir: ApiIR, limit = 20): Promise<CheckReport> {
  const files = generateSurfaces(ir, { sanitizeIds: true });
  const dir = mkdtempSync(join(tmpdir(), "lockstep-check-"));
  writeGenerated(dir, files.files);
  const proposed = proposeScenarios(ir, limit);
  const coverage = coverageOf(ir, proposed);
  const scenarios = runnable(proposed);
  const server = await startReferenceServer(ir);
  const clients: ClientTarget[] = [
    {
      id: "generated-ts",
      label: "generated TypeScript",
      language: "ts",
      path: join(dir, "sdk.ts"),
      className: clientClassName(ir),
      kind: "generated",
    },
    {
      id: "generated-py",
      label: "generated Python",
      language: "py",
      path: join(dir, "sdk.py"),
      className: clientClassName(ir),
      kind: "generated",
    },
  ];

  let findings = 0;
  const causes: string[] = [];
  try {
    for (const scenario of scenarios) {
      const run = await executeScenario(ir, scenario, { baseUrl: server.url, token: server.token }, clients);
      findings += run.report.mismatches.length;
      for (const mismatch of run.report.mismatches) {
        causes.push(`${scenario.name} / ${mismatch.label ?? mismatch.surface} / ${mismatch.step}: ${mismatch.cause}`);
      }
    }
  } finally {
    await server.close();
  }

  const ok = findings === 0;
  const generated = Object.keys(files.files).filter((name) => !name.startsWith("skills/") && name !== "ir.json");
  const lines = [
    "LOCKSTEP CHECK",
    "",
    "API",
    `✓ ${ir.name} ${ir.version}, ${ir.source.operationCount} operations, ${ir.resources.length} resources`,
    "",
    "Generation",
    `✓ ${generated.join(", ")}`,
    "",
    "Proposal",
    `✓ ${coverage.scenarios} scenarios, ${coverage.resourcesCovered}/${coverage.resourcesTotal} resources`,
    "",
    "Conformance",
    `${ok ? "✓" : "✗"} ${scenarios.length} runnable scenarios against the reference server`,
    findings ? `  ${findings} findings\n  ${causes.slice(0, 8).join("\n  ")}` : "  generated TypeScript and Python matched HTTP",
    "",
    `Result: ${ok ? "PASS" : "FAIL"}`,
  ];

  return {
    name: ir.name,
    version: ir.version,
    operations: ir.source.operationCount,
    resources: ir.resources.length,
    generated,
    scenarios: scenarios.length,
    findings,
    ok,
    lines,
  };
}

export async function smokeGenerated(ir: ApiIR, baseUrl: string, token?: string): Promise<number> {
  const files = generateSurfaces(ir, { sanitizeIds: true });
  const dir = mkdtempSync(join(tmpdir(), "lockstep-smoke-"));
  writeGenerated(dir, files.files);
  const list = ir.resources.flatMap((resource) => resource.operations).find((op) => op.kind === "list" && !op.pathParams.length);
  if (!list) return 0;
  const steps = [{ name: "list", operationId: list.id, args: {} }];
  const http = await runHttp(ir, steps, { baseUrl, token });
  const ts = await runTs(join(dir, "sdk.ts"), clientClassName(ir), ir, steps, { baseUrl, token });
  const py = await runPython(join(dir, "sdk.py"), clientClassName(ir), ir, steps, { baseUrl, token });
  return compare(http, [...ts, ...py], ir.schemas).mismatches.length;
}
