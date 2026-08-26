import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { generateSurfaces } from "./generate.js";
import { parseOpenApi } from "./parse.js";
import { strictTypeErrors } from "./typecheck.js";
import { writeGenerated } from "./write.js";

const SURFACES = ["sdk.ts", "cli.ts", "mcp.ts"];

export interface CorpusCompileResult {
  name: string;
  status: "ok" | "parse-fail" | "gen-crash";
  /** Strict tsc error count when status is "ok"; -1 when node's ambient types did not resolve. */
  tscErrors: number;
  errorCodes: string[];
  detail?: string;
}

/** Parse, generate, and strict-typecheck one OpenAPI document. Never throws. */
export function compileCorpusSpec(name: string, sourcePath: string, text: string): CorpusCompileResult {
  let ir;
  try {
    ir = parseOpenApi(sourcePath, text);
  } catch (error) {
    return { name, status: "parse-fail", tscErrors: 0, errorCodes: [], detail: message(error) };
  }
  let files: Record<string, string>;
  try {
    files = generateSurfaces(ir, { sanitizeIds: true }).files;
  } catch (error) {
    return { name, status: "gen-crash", tscErrors: 0, errorCodes: [], detail: message(error) };
  }
  const dir = mkdtempSync(join(tmpdir(), "lockstep-corpus-"));
  writeGenerated(dir, files);
  const errors = strictTypeErrors(dir, SURFACES);
  if (!errors) return { name, status: "ok", tscErrors: -1, errorCodes: [], detail: "node types unresolved, tsc unverified" };
  return {
    name,
    status: "ok",
    tscErrors: errors.length,
    errorCodes: errors.map((row) => row.message.match(/^TS\d+/)?.[0] ?? "TS?"),
  };
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface CorpusCompileReport {
  results: CorpusCompileResult[];
  missing: string[];
  attempted: number;
  strictClean: number;
  topErrorCodes: { code: string; count: number }[];
}

/** Compile every manifest spec whose file exists on disk. Specs still awaiting `corpus:fetch` are reported as missing, not failed. */
export function compileCorpusManifest(manifestPath: string): CorpusCompileReport {
  const manifest = JSON.parse(readFileSync(resolve(manifestPath), "utf8")) as {
    specs: { name: string; file: string }[];
  };
  const results: CorpusCompileResult[] = [];
  const missing: string[] = [];
  for (const spec of manifest.specs) {
    const file = resolve(spec.file);
    if (!existsSync(file)) {
      missing.push(spec.name);
      continue;
    }
    results.push(compileCorpusSpec(spec.name, file, readFileSync(file, "utf8")));
  }
  const attempted = results.length;
  const strictClean = results.filter((row) => row.status === "ok" && row.tscErrors === 0).length;
  const codeCounts = new Map<string, number>();
  for (const row of results) {
    for (const code of row.errorCodes) codeCounts.set(code, (codeCounts.get(code) ?? 0) + 1);
  }
  const topErrorCodes = [...codeCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([code, count]) => ({ code, count }));
  return { results, missing, attempted, strictClean, topErrorCodes };
}

export function formatCorpusCompile(report: CorpusCompileReport): string {
  const lines: string[] = [];
  for (const row of report.results) {
    if (row.status !== "ok") {
      lines.push(`${row.name}: ${row.status} - ${row.detail}`);
    } else if (row.tscErrors === -1) {
      lines.push(`${row.name}: unverified (${row.detail})`);
    } else if (row.tscErrors === 0) {
      lines.push(`${row.name}: ok`);
    } else {
      lines.push(`${row.name}: ${row.tscErrors} tsc errors (${row.errorCodes.slice(0, 3).join(", ")}${row.errorCodes.length > 3 ? ", ..." : ""})`);
    }
  }
  if (report.missing.length) {
    lines.push(`\nSkipped, run corpus:fetch: ${report.missing.join(", ")}`);
  }
  lines.push(`\n${report.strictClean}/${report.attempted} specs strict-clean`);
  if (report.topErrorCodes.length) {
    lines.push(`Top TS error codes: ${report.topErrorCodes.map((row) => `${row.code} (${row.count})`).join(", ")}`);
  }
  return lines.join("\n") + "\n";
}
