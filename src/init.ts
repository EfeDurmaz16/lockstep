import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { customerTemplateDir } from "./project.js";

export interface InitResult {
  yaml: string;
  written: string[];
  skipped: string[];
}

const ALWAYS = ["lockstep.yaml", "adapters/typescript.ts", "adapters/python.py"] as const;
const IF_MISSING = ["openapi.yaml", "scenarios/proposed.yaml"] as const;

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

  for (const rel of ALWAYS) {
    const dest = rel === "lockstep.yaml" ? destYaml : join(root, rel);
    writeFileSync(dest, readFileSync(join(template, rel), "utf8"));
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
  if (hasJson && !existsSync(join(root, "openapi.yaml"))) {
    writeFileSync(destYaml, readFileSync(destYaml, "utf8").replace("spec: ./openapi.yaml", "spec: ./openapi.json"));
  }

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
  lines.push("Next: set api.spec if needed, set LOCKSTEP_TOKEN, then:");
  lines.push("  lockstep inspect");
  lines.push("  lockstep generate");
  lines.push("  lockstep check");
  lines.push("Wire adapters/ to your published SDKs, then lockstep audit.");
  return `${lines.join("\n")}\n`;
}
