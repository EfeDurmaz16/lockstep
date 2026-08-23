import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import { customerTemplateDir } from "./project.js";

export interface InitResult {
  yaml: string;
  written: string[];
  skipped: string[];
}

const IF_MISSING = ["openapi.yaml", "scenarios/proposed.yaml"] as const;

const ADAPTER_TS = `// Empty adapter. Wire a published TypeScript SDK here before lockstep audit.
`;

const ADAPTER_PY = `# Empty adapter. Wire a published Python SDK here before lockstep audit.
`;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function specRelFor(root: string): string {
  return existsSync(join(root, "openapi.json")) && !existsSync(join(root, "openapi.yaml"))
    ? "./openapi.json"
    : "./openapi.yaml";
}

function specHints(specPath: string): { title?: string; server?: string } {
  if (!existsSync(specPath)) return {};
  try {
    const text = readFileSync(specPath, "utf8");
    const raw = specPath.endsWith(".json") || text.trimStart().startsWith("{") ? JSON.parse(text) : parseYaml(text);
    if (!isRecord(raw)) return {};
    const info = isRecord(raw.info) ? raw.info : {};
    const title = typeof info.title === "string" && info.title.trim() ? info.title.trim() : undefined;
    const first = Array.isArray(raw.servers) && isRecord(raw.servers[0]) ? raw.servers[0].url : undefined;
    const server = typeof first === "string" && first.trim() ? first.trim() : undefined;
    return { title, server };
  } catch {
    return {};
  }
}

function kitYaml(specRel: string, hints: { title?: string; server?: string }): string {
  const name = hints.title ?? "API";
  const base = hints.server
    ? `  baseUrl: ${JSON.stringify(hints.server)}\n`
    : "  # Fill api.baseUrl if the spec has no servers.\n";
  return `# Kit project. Do not put secrets in this file.
# Token comes from the environment named in api.tokenEnv.

name: ${JSON.stringify(name)}

api:
  spec: ${specRel}
${base}  tokenEnv: LOCKSTEP_TOKEN

generate:
  out: ./generated

python:
  floor: "3.9"

evolve:
  before: ${specRel}
  after: ./openapi-next.yaml
  scenarios: ./scenarios/proposed.yaml

scenarios: ./scenarios/proposed.yaml
`;
}

export function initProject(outYaml: string, options?: { force?: boolean }): InitResult {
  const destYaml = resolve(outYaml);
  const root = dirname(destYaml);
  if (existsSync(destYaml) && !options?.force) {
    throw new Error(`${destYaml} already exists. Pass --force to overwrite.`);
  }
  const template = customerTemplateDir();
  const written: string[] = [];
  const skipped: string[] = [];
  mkdirSync(join(root, "adapters"), { recursive: true });
  mkdirSync(join(root, "scenarios"), { recursive: true });

  for (const [rel, body] of [
    ["adapters/typescript.ts", ADAPTER_TS],
    ["adapters/python.py", ADAPTER_PY],
  ] as const) {
    const dest = join(root, rel);
    writeFileSync(dest, body);
    written.push(dest);
  }

  const hasJson = existsSync(join(root, "openapi.json"));
  for (const rel of IF_MISSING) {
    const dest = join(root, rel);
    if (rel === "openapi.yaml" && hasJson && !existsSync(dest)) {
      skipped.push(dest);
      continue;
    }
    if (existsSync(dest) && !options?.force) {
      skipped.push(dest);
      continue;
    }
    if (existsSync(dest) && options?.force && rel === "openapi.yaml") {
      skipped.push(dest);
      continue;
    }
    writeFileSync(dest, readFileSync(join(template, rel), "utf8"));
    written.push(dest);
  }

  const specRel = specRelFor(root);
  writeFileSync(destYaml, kitYaml(specRel, specHints(join(root, specRel))));
  written.push(destYaml);

  return { yaml: destYaml, written, skipped };
}

export function formatInit(result: InitResult, cwd = process.cwd()): string {
  const rel = (path: string) => relative(cwd, path) || path;
  const lines = [`wrote ${rel(result.yaml)}`];
  for (const path of result.written.filter((item) => item !== result.yaml)) {
    lines.push(`  ${rel(path)}`);
  }
  for (const path of result.skipped) {
    if (!existsSync(path)) continue;
    lines.push(`  kept ${rel(path)}`);
  }
  lines.push("Next: set api.baseUrl if the spec has no servers, set LOCKSTEP_TOKEN, then:");
  lines.push("  lockstep inspect");
  lines.push("  lockstep generate");
  lines.push("  lockstep check");
  lines.push("Wire adapters/ to your published SDKs, then lockstep audit.");
  return `${lines.join("\n")}\n`;
}
