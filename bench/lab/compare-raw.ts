import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ApiIR, Operation } from "../../src/ir.js";

function segments(path: string): string[] {
  return path.split("/").filter(Boolean).map((part) => (part.startsWith("{") && part.endsWith("}") ? part.slice(1, -1) : part));
}

function bits(raw: string): string[] {
  return raw.split(/[^A-Za-z0-9]+/).filter(Boolean);
}

export function rawFunctionName(method: string, path: string, lang: "ts" | "py"): string {
  const parts = [method.toLowerCase(), ...segments(path)];
  if (lang === "py") return parts.flatMap((part) => bits(part).map((bit) => bit.toLowerCase())).join("_");
  const [head, ...rest] = parts;
  const tail = rest.flatMap((part) => bits(part)).map((bit) => bit.charAt(0).toUpperCase() + bit.slice(1));
  return `${head ?? "op"}${tail.join("")}`;
}

function tsHelpers(): string {
  return `function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function asCtx(input: unknown, extra: unknown): { baseUrl: string; token?: string } {
  for (const value of [extra, input]) {
    const rec = asRecord(value);
    if (rec && typeof rec.baseUrl === "string") return { baseUrl: rec.baseUrl, token: typeof rec.token === "string" ? rec.token : undefined };
  }
  throw new Error("raw client needs baseUrl");
}

function arg(input: unknown, extra: unknown, name: string): unknown {
  if (typeof input === "string" || typeof input === "number") return input;
  for (const value of [input, extra]) {
    const rec = asRecord(value);
    if (!rec) continue;
    if (rec[name] !== undefined) return rec[name];
    const path = asRecord(rec.path);
    if (path && path[name] !== undefined) return path[name];
  }
  return undefined;
}

function asQuery(input: unknown, extra: unknown): Record<string, unknown> | undefined {
  for (const value of [extra, input]) {
    const rec = asRecord(value);
    if (!rec || typeof rec.baseUrl === "string") continue;
    if (rec.query && typeof rec.query === "object" && rec.query) return rec.query as Record<string, unknown>;
  }
  const rec = asRecord(input);
  if (rec && typeof rec.baseUrl !== "string" && !rec.body && !rec.path) return rec;
  return undefined;
}

function asBody(input: unknown, extra: unknown): unknown {
  for (const value of [extra, input]) {
    const rec = asRecord(value);
    if (rec && rec.body !== undefined) return rec.body;
  }
  const rec = asRecord(input);
  if (rec && typeof rec.baseUrl !== "string" && !rec.query && !rec.path) return rec;
  return undefined;
}

function enc(value: unknown): string {
  return encodeURIComponent(String(value ?? ""));
}
`;
}

function emitTsOp(op: Operation): string {
  const name = rawFunctionName(op.method, op.path, "ts");
  const pathExpr = op.path.replace(/\{([^}]+)\}/g, (_, field: string) => `\${enc(arg(input, extra, ${JSON.stringify(field)}))}`);
  const bodyLine = op.body && op.method !== "get" ? "const body = asBody(input, extra);" : "const body = undefined;";
  return `export async function ${name}(input?: unknown, extra?: unknown): Promise<{ status: number; body: unknown }> {
  const ctx = asCtx(input, extra);
  const url = new URL(\`\${ctx.baseUrl.replace(/\\/$/, "")}${pathExpr.startsWith("/") ? "" : "/"}${pathExpr}\`);
  const query = asQuery(input, extra);
  if (query) for (const [key, value] of Object.entries(query)) if (value !== undefined) url.searchParams.set(key, String(value));
  const headers: Record<string, string> = { accept: "application/json" };
  if (ctx.token) headers.authorization = "Bearer " + ctx.token;
  ${bodyLine}
  if (body !== undefined) headers["content-type"] = "application/json";
  const response = await fetch(url, { method: ${JSON.stringify(op.method.toUpperCase())}, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let parsed: unknown = undefined;
  try { parsed = await response.json(); } catch { parsed = await response.text(); }
  return { status: response.status, body: parsed };
}`;
}

function emitPyOp(op: Operation): string {
  const name = rawFunctionName(op.method, op.path, "py");
  let pathExpr = op.path;
  for (const param of op.pathParams) {
    pathExpr = pathExpr.replace(`{${param.name}}`, `{args.get("${param.name}", args.get("id", ""))}`);
  }
  return `def ${name}(args):
    url = args["baseUrl"].rstrip("/") + f"${pathExpr}"
    headers = {"accept": "application/json"}
    if args.get("token"):
        headers["authorization"] = "Bearer " + args["token"]
    query = args.get("query")
    body = args.get("body")
    response = requests.request(${JSON.stringify(op.method.toUpperCase())}, url, headers=headers, params=query, json=body)
    try:
        parsed = response.json()
    except Exception:
        parsed = response.text
    return {"status": response.status_code, "body": parsed}`;
}

export function emitCompareRaw(ir: ApiIR, lang: "ts" | "py"): string {
  const ops = ir.resources.flatMap((resource) => resource.operations);
  if (lang === "py") {
    return ["import requests", "", ...ops.map(emitPyOp)].join("\n\n") + "\n";
  }
  return `${tsHelpers()}\n${ops.map(emitTsOp).join("\n\n")}\n`;
}

export function writeCompareRaw(outDir: string, ir: ApiIR, lang: "ts" | "py"): string {
  mkdirSync(outDir, { recursive: true });
  const file = lang === "py" ? "raw.py" : "raw.ts";
  const path = join(outDir, file);
  writeFileSync(path, emitCompareRaw(ir, lang));
  return path;
}
