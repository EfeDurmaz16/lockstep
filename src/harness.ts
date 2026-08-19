import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import type { ApiIR, Operation, Schema } from "./ir.js";
import { validateValue } from "./generate.js";
import { jsIdent, pyIdent } from "./ident.js";

export type Surface = "http" | "ts" | "py" | "cli";

export interface Step {
  name: string;
  operationId: string;
  args: Record<string, unknown>;
  body?: unknown;
  query?: Record<string, string | number | boolean | undefined>;
}

export interface Observation {
  surface: Surface;
  step: string;
  ok: boolean;
  status?: number;
  value?: unknown;
  error?: string;
}

export interface Mismatch {
  step: string;
  surface: Surface;
  expected: unknown;
  observed: unknown;
  cause: string;
}

export interface ConformanceReport {
  ok: boolean;
  oracle: Surface;
  observations: Observation[];
  mismatches: Mismatch[];
}

function normalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      out[key] = normalize((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

function equal(a: unknown, b: unknown): boolean {
  return JSON.stringify(normalize(a)) === JSON.stringify(normalize(b));
}

function findOp(api: ApiIR, id: string): Operation {
  for (const resource of api.resources) {
    const op = resource.operations.find((item) => item.id === id);
    if (op) return op;
  }
  throw new Error(`unknown operation ${id}`);
}

function fillPath(path: string, args: Record<string, unknown>): string {
  return path.replace(/\{([^}]+)\}/g, (_, name: string) => {
    const value = args[name];
    if (value === undefined) throw new Error(`missing path param ${name}`);
    return encodeURIComponent(String(value));
  });
}

export async function runHttp(api: ApiIR, steps: Step[], baseUrl: string): Promise<Observation[]> {
  const out: Observation[] = [];
  for (const step of steps) {
    const op = findOp(api, step.operationId);
    const path = fillPath(op.path, step.args);
    const url = new URL(`${baseUrl.replace(/\/$/, "")}${path.startsWith("/") ? path : `/${path}`}`);
    if (step.query) {
      for (const [key, value] of Object.entries(step.query)) {
        if (value !== undefined) url.searchParams.set(key, String(value));
      }
    }
    try {
      const response = await fetch(url, {
        method: op.method.toUpperCase(),
        headers: step.body ? { "content-type": "application/json" } : undefined,
        body: step.body === undefined ? undefined : JSON.stringify(step.body),
      });
      const text = await response.text();
      const value = text ? JSON.parse(text) : {};
      out.push({
        surface: "http",
        step: step.name,
        ok: response.ok,
        status: response.status,
        value,
      });
    } catch (error) {
      out.push({
        surface: "http",
        step: step.name,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return out;
}

function loadableSdk(sdkPath: string): string {
  if (!sdkPath.endsWith(".ts")) return sdkPath;
  const source = ts.sys.readFile(sdkPath);
  if (!source) throw new Error(`cannot read ${sdkPath}`);
  const js = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
    },
    fileName: sdkPath,
  }).outputText;
  const out = join(dirname(sdkPath), ".sdk.js");
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, js);
  return out;
}

export async function runTs(
  sdkPath: string,
  className: string,
  api: ApiIR,
  steps: Step[],
  baseUrl: string,
): Promise<Observation[]> {
  const mod = await import(pathToFileURL(loadableSdk(sdkPath)).href);
  const Client = mod[className];
  const client = new Client({ baseUrl });
  const out: Observation[] = [];
  for (const step of steps) {
    const op = findOp(api, step.operationId);
    try {
      const args = [
        ...op.pathParams.map((p) => step.args[p.name]),
        ...(op.body ? [step.body] : []),
        ...(op.queryParams.length ? [step.query ?? {}] : []),
      ];
      const method = typeof client[step.operationId] === "function" ? step.operationId : jsIdent(step.operationId);
      const value = await client[method](...args);
      validateValue(op.success, value, step.name);
      out.push({ surface: "ts", step: step.name, ok: true, value });
    } catch (error) {
      out.push({
        surface: "ts",
        step: step.name,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return out;
}

export async function runPython(sdkPath: string, className: string, api: ApiIR, steps: Step[], baseUrl: string): Promise<Observation[]> {
  const script = `
import json, sys
sys.path.insert(0, ${JSON.stringify(sdkPath.replace(/\/sdk\.py$/, ""))})
from sdk import ${className}
client = ${className}(${JSON.stringify(baseUrl)})
steps = json.loads(sys.stdin.read())
out = []
for step in steps:
    try:
        args = step.get("args", {})
        body = step.get("body")
        fn = getattr(client, step["operationId"], None) or getattr(client, step["pyId"])
        names = ${JSON.stringify(
          Object.fromEntries(
            api.resources.flatMap((r) => r.operations.map((op) => [op.id, op.pathParams.map((p) => p.name)])),
          ),
        )}
        positional = [args[name] for name in names[step["operationId"]]]
        if body is not None:
            positional.append(body)
        query = step.get("query")
        if query is not None:
            value = fn(*positional, query=query)
        else:
            value = fn(*positional)
        out.append({"surface": "py", "step": step["name"], "ok": True, "value": value})
    except Exception as error:
        out.append({"surface": "py", "step": step["name"], "ok": False, "error": str(error)})
print(json.dumps(out))
`;
  const file = join(tmpdir(), `lockstep-py-${Date.now()}.py`);
  writeFileSync(file, script);
  return new Promise((resolve) => {
    const child = spawn("python3", [file], { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      resolve(
        steps.map((step) => ({
          surface: "py" as const,
          step: step.name,
          ok: false,
          error: stderr || "python3 timed out",
        })),
      );
    }, 15_000);
    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("close", (status) => {
      clearTimeout(timer);
      if (status !== 0) {
        resolve(
          steps.map((step) => ({
            surface: "py" as const,
            step: step.name,
            ok: false,
            error: stderr || stdout || "python3 failed",
          })),
        );
        return;
      }
      resolve(JSON.parse(stdout) as Observation[]);
    });
    child.stdin.write(JSON.stringify(steps.map((step) => ({ ...step, pyId: pyIdent(step.operationId) }))));
    child.stdin.end();
  });
}

export function compare(
  oracle: Observation[],
  others: Observation[],
  schemas: Record<string, Schema>,
): ConformanceReport {
  const mismatches: Mismatch[] = [];
  const observations = [...oracle, ...others];
  for (const observed of others) {
    const expected = oracle.find((item) => item.step === observed.step);
    if (!expected) continue;
    if (!expected.ok && !observed.ok) continue;
    if (expected.ok !== observed.ok || !equal(expected.value, observed.value)) {
      const cause = describeCause(expected.value, observed.value);
      mismatches.push({
        step: observed.step,
        surface: observed.surface,
        expected: expected.value,
        observed: observed.value ?? observed.error,
        cause,
      });
    }
  }
  void schemas;
  return {
    ok: mismatches.length === 0,
    oracle: "http",
    observations,
    mismatches,
  };
}

function describeCause(expected: unknown, observed: unknown): string {
  if (isRecord(expected) && isRecord(observed)) {
    for (const key of new Set([...Object.keys(expected), ...Object.keys(observed)])) {
      if (!equal(expected[key], observed[key])) {
        const exp = expected[key];
        const obs = observed[key];
        if (typeof exp === "string" && obs === null) {
          return `${key}: expected string, observed null`;
        }
        return `${key}: expected ${JSON.stringify(exp)}, observed ${JSON.stringify(obs)}`;
      }
    }
  }
  return `value drift: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function formatReport(report: ConformanceReport): string {
  const lines = [
    `oracle: ${report.oracle}`,
    `ok: ${report.ok}`,
    "",
  ];
  for (const mismatch of report.mismatches) {
    lines.push(`${mismatch.surface.toUpperCase()}: FAIL`);
    lines.push(`  step: ${mismatch.step}`);
    lines.push(`  cause: ${mismatch.cause}`);
    lines.push(`  expected: ${JSON.stringify(mismatch.expected)}`);
    lines.push(`  observed: ${JSON.stringify(mismatch.observed)}`);
    lines.push("");
  }
  if (report.ok) lines.push("all surfaces agreed with HTTP.");
  return lines.join("\n");
}
