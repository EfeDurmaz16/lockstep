import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  corpusDatasetEvidence,
  corpusMembersSha256,
  corpusPolicySha256,
  loadCorpusRegistry,
  sha256Bytes,
  type CorpusDatasetEvidence,
  type CorpusGate,
} from "./corpus-registry.js";
import { corpusInputFilePath, loadCorpusLock, readCorpusInput } from "./corpus-lock.js";
import { loadCorpusPolicyLock } from "./corpus-policy.js";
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
  try {
    writeGenerated(dir, files);
    const errors = strictTypeErrors(dir, SURFACES);
    if (!errors) return { name, status: "ok", tscErrors: -1, errorCodes: [], detail: "node types unresolved, tsc unverified" };
    return {
      name,
      status: "ok",
      tscErrors: errors.length,
      errorCodes: errors.map((row) => row.message.match(/^TS\d+/)?.[0] ?? "TS?"),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface CorpusCompileReport {
  dataset: CorpusDatasetEvidence;
  lock: { path: string; sha256: string; inputSetSha256: string };
  scope: {
    mode: "full";
    selectedIds: string[];
    membersSha256: string;
    policySha256: string;
    approvedPolicySha256: string;
    policyLockSha256: string;
  };
  results: (CorpusCompileResult & { id: string; gate: CorpusGate; inputSha256: string })[];
  missing: string[];
  changed: { id: string; expected: string; actual: string }[];
  attempted: number;
  strictClean: number;
  required: number;
  requiredClean: number;
  quarantined: number;
  topErrorCodes: { code: string; count: number }[];
}

/** Compile every manifest spec against the exact content lock. Missing or changed inputs fail the authoritative gate. */
export function compileCorpusManifest(
  manifestPath: string,
  options: { root?: string; lockPath?: string; policyPath?: string } = {},
): CorpusCompileReport {
  const registry = loadCorpusRegistry(manifestPath, options);
  if (!options.lockPath) throw new Error("corpus compile requires a content lock");
  if (!options.policyPath) throw new Error("corpus compile requires a policy lock");
  const locked = loadCorpusLock(registry, options.lockPath);
  const policy = loadCorpusPolicyLock(registry, options.policyPath);
  const expected = new Map(locked.lock.entries.map((entry) => [entry.id, entry]));
  const results: CorpusCompileReport["results"] = [];
  const missing: string[] = [];
  const changed: CorpusCompileReport["changed"] = [];
  for (const spec of registry.specs) {
    const expectedEntry = expected.get(spec.id);
    if (!expectedEntry) {
      changed.push({ id: spec.id, expected: "missing", actual: "unbound" });
      continue;
    }
    const file = corpusInputFilePath(registry, spec, expectedEntry);
    if (!existsSync(file)) {
      missing.push(spec.id);
      continue;
    }
    const bytes = readCorpusInput(registry, spec, expectedEntry, `corpus input ${spec.id}`);
    const inputSha256 = sha256Bytes(bytes);
    if (expectedEntry.rawSha256 !== inputSha256) {
      changed.push({ id: spec.id, expected: expectedEntry.rawSha256, actual: inputSha256 });
      continue;
    }
    results.push({
      ...compileCorpusSpec(spec.name, file, bytes.toString("utf8")),
      id: spec.id,
      gate: spec.gates.compile,
      inputSha256,
    });
  }
  const attempted = results.length;
  const strictClean = results.filter((row) => row.status === "ok" && row.tscErrors === 0).length;
  const requiredRows = results.filter((row) => row.gate === "required");
  const required = registry.specs.filter((row) => row.gates.compile === "required").length;
  const requiredClean = requiredRows.filter((row) => row.status === "ok" && row.tscErrors === 0).length;
  const codeCounts = new Map<string, number>();
  for (const row of results) {
    for (const code of row.errorCodes) codeCounts.set(code, (codeCounts.get(code) ?? 0) + 1);
  }
  const topErrorCodes = [...codeCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([code, count]) => ({ code, count }));
  return {
    dataset: corpusDatasetEvidence(registry),
    lock: { path: options.lockPath, sha256: sha256Bytes(locked.text), inputSetSha256: locked.lock.inputSetSha256 },
    scope: {
      mode: "full",
      selectedIds: registry.specs.map((spec) => spec.id),
      membersSha256: corpusMembersSha256(registry.specs.map((spec) => spec.id)),
      policySha256: corpusPolicySha256(registry, "compile"),
      approvedPolicySha256: policy.lock.stages.compile.sha256,
      policyLockSha256: policy.sha256,
    },
    results,
    missing,
    changed,
    attempted,
    strictClean,
    required,
    requiredClean,
    quarantined: registry.specs.length - required,
    topErrorCodes,
  };
}

export function formatCorpusCompile(report: CorpusCompileReport): string {
  const lines: string[] = [
    `CORPUS COMPILE ${report.dataset.dataset}`,
    `  declared ${report.dataset.declared}  unique ${report.dataset.unique}  aliases ${report.dataset.aliasCount}`,
  ];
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
  if (report.changed.length) {
    lines.push(`\nChanged, refresh or restore the corpus lock: ${report.changed.map((row) => row.id).join(", ")}`);
  }
  lines.push(`\n${report.strictClean}/${report.attempted} specs strict-clean; required ${report.requiredClean}/${report.required}; quarantined ${report.quarantined}`);
  if (report.topErrorCodes.length) {
    lines.push(`Top TS error codes: ${report.topErrorCodes.map((row) => `${row.code} (${row.count})`).join(", ")}`);
  }
  return lines.join("\n") + "\n";
}
