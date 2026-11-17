import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { operationRef, type ApiIR, type Omission } from "./ir.js";
import { omissionLine } from "./adapter.js";
import { splitWaivedOmissions } from "./overlay.js";
import { asyncClientClassName, clientClassName, generateSurfaces, kitCalls, surfacePlanFromFiles } from "./generate.js";
import { jsIdent } from "./ident.js";
import { writeGenerated } from "./write.js";
import { compare, runHttp, runPython, runTs } from "./harness.js";
import { coverageOf, proposeScenarios, scenarioInputGaps, type ProposedScenario } from "./propose.js";
import { startReferenceServer } from "./serve.js";
import { executeScenario, type ClientTarget, type GoClientTarget } from "./scenario.js";
import { disposeGoHarness, goPlanFor } from "./go/harness.js";
import { goToolchain } from "./go/gate.js";
import { runDocsExamples, type DocsRunReport } from "./docs-run.js";
import { redactString } from "./redact.js";
import { strictTypeErrors, type KitTypeError } from "./typecheck.js";

export { strictTypeErrors, type KitTypeError } from "./typecheck.js";

export interface ClaimResult {
  id: "1" | "2" | "3" | "4";
  title: string;
  ok: boolean;
  detail: string;
}

export interface CheckReport {
  name: string;
  version: string;
  operations: number;
  resources: number;
  generated: string[];
  scenarios: number;
  findings: number;
  ok: boolean;
  claims: ClaimResult[];
  /** Omissions the overlay waived so the claims could run at all. */
  waived?: string[];
  /** Whether claim 1 replayed the scenarios through the generated Go SDK, and if not, why. */
  go?: { ran: boolean; detail: string };
  lines: string[];
}

export interface CheckOptions {
  limit?: number;
  claims?: boolean;
  files?: Record<string, string>;
  waiveOmissions?: string[];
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

export function runnable(scenarios: ProposedScenario[]): ProposedScenario[] {
  return locallyRunnable(scenarios)
    .map((item) => materialize(item) as ProposedScenario);
}

function locallyRunnable(scenarios: ProposedScenario[]): ProposedScenario[] {
  return scenarios
    .filter((item) => item.reason !== "delete")
    .filter((item) => item.needsHuman.every((need) => need === "body"));
}

function asOptions(limitOrOptions: number | CheckOptions): CheckOptions {
  return typeof limitOrOptions === "number" ? { limit: limitOrOptions } : limitOrOptions;
}

function formatTypeErrors(errors: KitTypeError[]): string {
  return errors
    .slice(0, 3)
    .map((error) => `${error.file}:${error.line} ${error.message}`)
    .join("; ");
}

function compileJs(dir: string, names: string[]): void {
  writeFileSync(join(dir, "package.json"), `${JSON.stringify({ type: "module" })}\n`);
  for (const name of names) {
    const js = ts.transpileModule(readFileSync(join(dir, name), "utf8"), {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      fileName: name,
    }).outputText;
    writeFileSync(join(dir, name.replace(".ts", ".js")), js);
  }
}

function runProcess(command: string, args: string[], env: NodeJS.ProcessEnv): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((done, fail) => {
    const child = spawn(command, args, { env });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      fail(new Error(`${command} timed out`));
    }, 15_000);
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      fail(error);
    });
    child.on("close", (status) => {
      clearTimeout(timer);
      done({ status, stdout, stderr });
    });
  });
}

type SdkClient = Record<string, Record<string, (...args: unknown[]) => Promise<unknown>>>;

async function sdkValue(client: SdkClient, call: ReturnType<typeof kitCalls>[number]): Promise<unknown> {
  const ns = client[call.resource] ?? client[jsIdent(call.resource)];
  const fn = ns?.[call.verb];
  if (!fn) throw new Error(`SDK missing ${call.resource}.${call.verb}`);
  return fn(...call.pathArgs.map(String), ...call.tail);
}

export function formatCheck(report: CheckReport): string {
  return `${report.lines.join("\n")}\n`;
}

function formatSampledCheck(claim: ClaimResult): string {
  return `${claim.ok ? "✓" : "✗"} Check ${claim.id} ${claim.title}\n  ${claim.detail}`;
}

function omittedCheckReport(ir: ApiIR, withClaims: boolean, omitted: Omission[]): CheckReport {
  const count = omitted.length;
  const countDetail = `${count} declared operation${count === 1 ? " was" : "s were"} omitted`;
  const exactDetail = `${countDetail}: ${omitted.map(omissionLine).join("; ")}`;
  const allClaims: ClaimResult[] = [
    { id: "1", title: "generated SDKs match HTTP on proposed runnable scenarios", ok: false, detail: `not run; ${exactDetail}` },
    { id: "2", title: "selected CLI JSON calls match the SDK", ok: false, detail: `not run; ${exactDetail}` },
    { id: "3", title: "selected direct mcp.ts calls match the SDK", ok: false, detail: `not run; ${exactDetail}` },
    { id: "4", title: "generated README examples match documented JSON", ok: false, detail: `not run; ${exactDetail}` },
  ];
  const claims = withClaims ? allClaims : allClaims.slice(0, 1);
  const lines = [
    "LOCKSTEP CHECK",
    "",
    "API",
    `✗ ${ir.name} ${ir.version}, ${ir.source.operationCount} modeled operations, ${ir.resources.length} resources`,
    `  ${countDetail}`,
    ...omitted.map((row) => `  - ${omissionLine(row)}`),
    "",
    "Generation",
    "✗ not run because the IR is incomplete",
    "",
    "Proposal",
    "✗ not run because the IR is incomplete",
    "",
    "Sampled checks",
    ...claims.flatMap((claim) => formatSampledCheck(claim).split("\n")),
    "",
    "Result: FAIL",
    "",
    "That is not a published-client audit. Use audit for that.",
  ];
  return {
    name: ir.name,
    version: ir.version,
    operations: ir.source.operationCount,
    resources: ir.resources.length,
    generated: [],
    scenarios: 0,
    findings: 0,
    ok: false,
    claims,
    lines,
  };
}

export async function runLocalCheck(ir: ApiIR, limitOrOptions: number | CheckOptions = 20): Promise<CheckReport> {
  const options = asOptions(limitOrOptions);
  const limit = options.limit ?? 20;
  const withClaims = options.claims !== false;
  const { waived, refused } = splitWaivedOmissions(ir.omitted, options.waiveOmissions);
  if (refused.length) return omittedCheckReport(ir, withClaims, refused);
  const generated = options.files ?? generateSurfaces(ir, { sanitizeIds: true }).files;
  const surfacePlan = surfacePlanFromFiles(ir, generated);
  const dir = mkdtempSync(join(tmpdir(), "lockstep-check-"));
  writeGenerated(dir, generated);
  const proposed = proposeScenarios(ir, limit);
  const coverage = coverageOf(ir, proposed);
  const scenarios = locallyRunnable(proposed);
  const readiness = scenarios.map((scenario) => ({ scenario, gaps: scenarioInputGaps(ir, scenario) }));
  const readyScenarios = runnable(readiness.filter((entry) => entry.gaps.length === 0).map((entry) => entry.scenario));
  const operationCount = ir.resources.reduce((total, resource) => total + resource.operations.length, 0);
  const omittedCount = ir.omitted?.length ?? 0;
  const declaredOperationCount = operationCount + omittedCount;
  const omittedDetail = `${omittedCount} declared operation${omittedCount === 1 ? " was" : "s were"} omitted`;
  const server = await startReferenceServer(ir);
  const goPlan = generated["go/go.mod"] ? goPlanFor(ir, generated, surfacePlan) : undefined;
  const goSkip = !goPlan
    ? "no Go module was generated"
    : goPlan.unsupported ?? (goToolchain() ? undefined : "no go toolchain on PATH");
  const goTargets: GoClientTarget[] = goPlan && !goSkip
    ? [{ id: "generated-go", label: "generated Go", language: "go", path: join(dir, "go"), goPlan, kind: "generated" }]
    : [];
  const clients: Array<ClientTarget | GoClientTarget> = [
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
    {
      id: "generated-py-async",
      label: "generated Python async",
      language: "py",
      path: join(dir, "sdk.py"),
      className: asyncClientClassName(ir),
      kind: "generated",
    },
    ...goTargets,
  ];

  let findings = readiness.reduce((total, entry) => total + entry.gaps.length, 0);
  const causes: string[] = readiness.flatMap((entry) => entry.gaps.map((gap) => `${entry.scenario.name} / harness: ${gap}`));
  const claims: ClaimResult[] = [];
  try {
    for (const scenario of readyScenarios) {
      const run = await executeScenario(
        ir,
        scenario,
        { baseUrl: server.url, token: server.token, reset: server.reset, surfacePlan },
        clients,
      );
      findings += run.report.mismatches.length;
      for (const mismatch of run.report.mismatches) {
        causes.push(redactString(`${scenario.name} / ${mismatch.label ?? mismatch.surface} / ${mismatch.step}: ${mismatch.cause}`));
      }
    }
    claims.push({
      id: "1",
      title: "generated SDKs match HTTP on proposed runnable scenarios",
      ok: scenarios.length > 0 ? findings === 0 : declaredOperationCount === 0,
      detail: findings
        ? `${findings} findings\n  ${causes.slice(0, 8).join("\n  ")}`
          : scenarios.length
          ? `${scenarios.length} scenarios, TypeScript, Python, async Python${goTargets.length ? ", and Go" : ""} matched HTTP${goSkip ? `; Go not run: ${goSkip}` : ""}`
          : declaredOperationCount === 0
            ? "the spec declares no operations"
            : `0 runnable scenarios from ${proposed.length} proposed; the SDK-vs-HTTP sample was not exercised${omittedCount ? `; ${omittedDetail}` : ""}`,
    });

    if (withClaims) {
      const calls = kitCalls(ir, surfacePlan);
      const surfaces = ["sdk.ts", "cli.ts", "mcp.ts"];
      const typeErrors = strictTypeErrors(dir, surfaces);

      const classicMcp = !(generated["mcp.ts"] ?? "").includes("export async function execute(");
      const mcpTitle = classicMcp
        ? "selected direct mcp.ts tool calls match the SDK"
        : "selected direct mcp.ts execute calls match the SDK";
      if (!typeErrors) {
        // An unrunnable gate is an unknown, never a pass. See docs/limitations.md.
        const detail = "strict typecheck unavailable: node ambient types did not resolve, so the generated TypeScript was not verified. Install @types/node beside lockstep.";
        claims.push({ id: "2", title: "selected CLI JSON calls match the SDK", ok: false, detail });
        claims.push({ id: "3", title: mcpTitle, ok: false, detail });
      } else if (typeErrors.length) {
        const detail = `generated TypeScript does not typecheck: ${formatTypeErrors(typeErrors)}`;
        claims.push({ id: "2", title: "selected CLI JSON calls match the SDK", ok: false, detail });
        claims.push({ id: "3", title: mcpTitle, ok: false, detail });
      } else if (!calls.length) {
        // A webhooks-only document declares no operations at all: there is no
        // surface to disagree, which is a vacuous pass (claim 1 already treats
        // zero scenarios this way), not an unknown.
        const emptyDetail = declaredOperationCount === 0
          ? "the spec declares no operations"
          : `no comparable call${omittedCount ? `; ${omittedDetail}` : ""}`;
        claims.push({ id: "2", title: "selected CLI JSON calls match the SDK", ok: declaredOperationCount === 0, detail: emptyDetail });
        claims.push({ id: "3", title: mcpTitle, ok: declaredOperationCount === 0, detail: emptyDetail });
      } else {
        compileJs(dir, surfaces);
        const sdkMod = await import(pathToFileURL(join(dir, "sdk.js")).href);
        const Client = sdkMod[clientClassName(ir)] as new (opts: { baseUrl: string; token?: string }) => SdkClient;
        const client = new Client({ baseUrl: server.url, token: server.token });
        const env = { ...process.env, LOCKSTEP_BASE_URL: server.url, LOCKSTEP_TOKEN: server.token };
        const cliFails: string[] = [];
        const mcpFails: string[] = [];
        const previousUrl = process.env.LOCKSTEP_BASE_URL;
        const previousToken = process.env.LOCKSTEP_TOKEN;
        process.env.LOCKSTEP_BASE_URL = server.url;
        process.env.LOCKSTEP_TOKEN = server.token;
        try {
          const mcpMod = (await import(pathToFileURL(join(dir, "mcp.js")).href)) as {
            execute?: (code: string) => Promise<unknown>;
            callTool?: (name: string, args: Record<string, unknown>) => Promise<{ content: { text: string }[]; isError?: boolean }>;
          };
          for (const call of calls) {
            // A comparable call can still blow up at runtime (the client builds a
            // path the reference server never routes). That is a red claim with a
            // cause, never a crash that eats the whole report.
            let got: unknown;
            try {
              if (call.body) await server.reset?.();
              got = await sdkValue(client, call);
            } catch (error) {
              const cause = `${call.resource} ${call.verb} threw ${error instanceof Error ? error.message : String(error)}`;
              cliFails.push(cause);
              mcpFails.push(cause);
              continue;
            }
            if (call.body) await server.reset?.();
            const cli = await runProcess(process.execPath, [join(dir, "cli.js"), ...call.cliArgs], env);
            if (cli.status !== 0) cliFails.push(`${call.resource} ${call.verb} exited ${cli.status}: ${cli.stderr.trim()}`);
            else if (cli.stdout !== `${JSON.stringify(got)}\n`) cliFails.push(`${call.resource} ${call.verb} JSON did not match the SDK`);
            try {
              if (call.body) await server.reset?.();
              if (classicMcp) {
                const result = await mcpMod.callTool?.(call.toolName, call.toolArgs);
                const text = result?.isError ? undefined : result?.content[0]?.text;
                if (text !== JSON.stringify(got)) mcpFails.push(`${call.toolName} tool JSON did not match the SDK`);
              } else {
                const exec = await mcpMod.execute?.(`async () => ${call.tsExpr}`);
                if (JSON.stringify(exec) !== JSON.stringify(got)) mcpFails.push(`${call.resource} ${call.verb} execute JSON did not match the SDK`);
              }
            } catch (error) {
              mcpFails.push(`${call.resource} ${call.verb} threw ${error instanceof Error ? error.message : String(error)}`);
            }
          }
        } finally {
          if (previousUrl === undefined) delete process.env.LOCKSTEP_BASE_URL;
          else process.env.LOCKSTEP_BASE_URL = previousUrl;
          if (previousToken === undefined) delete process.env.LOCKSTEP_TOKEN;
          else process.env.LOCKSTEP_TOKEN = previousToken;
        }
        claims.push({
          id: "2",
          title: "selected CLI JSON calls match the SDK",
          ok: cliFails.length === 0,
          detail: cliFails.length
            ? cliFails.join("; ")
            : `${calls.length} CLI --json call${calls.length === 1 ? "" : "s"} matched JSON.stringify of the SDK, strict typecheck clean`,
        });
        claims.push({
          id: "3",
          title: mcpTitle,
          ok: mcpFails.length === 0,
          detail: mcpFails.length
            ? mcpFails.join("; ")
            : `${calls.length} ${classicMcp ? "tool" : "execute"} call${calls.length === 1 ? "" : "s"} matched the SDK, strict typecheck clean`,
        });
      }

      // The documented JSON describes the seeded store; the claims above may have
      // grown it (a walked GraphQL connection extends the collection), so reset first.
      await server.reset?.();
      if (operationCount === 0) {
        claims.push({
          id: "4",
          title: "generated README examples match documented JSON",
          ok: declaredOperationCount === 0,
          detail: declaredOperationCount === 0
            ? "the spec declares no operations to document"
            : `${omittedDetail}; no generated example exists`,
        });
      } else {
      const docs: DocsRunReport = await runDocsExamples({
        ir,
        spec: ir.name,
        readme: generated["README.md"] ?? "",
        files: generated,
        baseUrl: server.url,
        token: server.token,
        reset: server.reset,
      });
      claims.push({
        id: "4",
        title: "generated README examples match documented JSON",
        ok: docs.ok,
        detail: docs.ok
          ? `${docs.runnable} examples matched documented JSON`
          : docs.examples
              .filter((row) => row.status === "fail")
              .map((row) => `${row.lang}: ${row.detail}`)
              .join("; ")
            // Zero failures and zero passes means the gate never ran. Name the counts;
            // the old fallback said only that examples did not run, which is the input.
            || `0 runnable, ${docs.unrunnable} unrunnable examples`,
      });
      }
    }
  } finally {
    await server.close();
    for (const target of goTargets) await disposeGoHarness(target.path);
  }

  const ok = claims.every((claim) => claim.ok);
  const written = Object.keys(generated).filter((name) => !name.startsWith("skills/") && name !== "ir.json");
  const lines = [
    "LOCKSTEP CHECK",
    "",
    "API",
    `✓ ${ir.name} ${ir.version}, ${ir.source.operationCount} operations, ${ir.resources.length} resources`,
    ...(waived.length
      ? [
        `  ${waived.length} spec operation${waived.length === 1 ? "" : "s"} omitted, waived by overlay waiveOmissions`,
        ...waived.map((row) => `  - waived ${omissionLine(row)}`),
      ]
      : []),
    "",
    "Generation",
    `✓ ${written.join(", ")}`,
    "",
    "Proposal",
    `✓ ${coverage.scenarios} scenarios, ${coverage.resourcesCovered}/${coverage.resourcesTotal} resources`,
    "",
    "Sampled checks",
    ...claims.flatMap((claim) => formatSampledCheck(claim).split("\n")),
    "",
    `Result: ${ok ? "PASS" : "FAIL"}`,
    "",
    "That is not a published-client audit. Use audit for that.",
  ];

  return {
    name: ir.name,
    version: ir.version,
    operations: ir.source.operationCount,
    resources: ir.resources.length,
    generated: written,
    scenarios: readyScenarios.length,
    findings,
    ok,
    claims,
    ...(waived.length ? { waived: waived.map(omissionLine) } : {}),
    go: goTargets.length
      ? { ran: readyScenarios.length > 0, detail: `${readyScenarios.length} scenarios replayed through the generated Go SDK` }
      : { ran: false, detail: goSkip ?? "not run" },
    lines,
  };
}

export async function smokeGenerated(ir: ApiIR, baseUrl: string, token?: string): Promise<number> {
  const files = generateSurfaces(ir, { sanitizeIds: true });
  const dir = mkdtempSync(join(tmpdir(), "lockstep-smoke-"));
  writeGenerated(dir, files.files);
  const list = ir.resources.flatMap((resource) => resource.operations).find((op) => op.kind === "list" && !op.pathParams.length);
  if (!list) return 0;
  const steps = [{ name: "list", operationId: operationRef(ir, list), args: {} }];
  const http = await runHttp(ir, steps, { baseUrl, token });
  const surfacePlan = surfacePlanFromFiles(ir, files.files);
  const target = { baseUrl, token, target: "generated-semantic" as const, surfacePlan };
  const ts = await runTs(join(dir, "sdk.ts"), clientClassName(ir), ir, steps, target);
  const py = await runPython(join(dir, "sdk.py"), clientClassName(ir), ir, steps, target);
  const pyAsync = await runPython(join(dir, "sdk.py"), asyncClientClassName(ir), ir, steps, target);
  return compare(http, [...ts, ...py, ...pyAsync], ir.schemas).mismatches.length;
}
