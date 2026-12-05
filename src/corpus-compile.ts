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
import { OPENAPI_INVENTORY_VERSION, inventorySpec, type SpecInventory } from "./openapi-inventory.js";
import { selectCorpusSpecs, type CorpusShard } from "./corpus-shard.js";
import { viewKitFiles } from "./kit/generate.js";
import { legacyApi } from "./graph/legacy.js";
import { strictTypeErrors } from "./typecheck.js";
import { LAYOUT } from "./surfaces/layout.js";
import { writeGenerated } from "./write.js";

/** The SDK entry and the CLI and MCP entries, each strict-checked with what it imports. */
const SURFACES = ["sdk.ts", LAYOUT.cli.entry, LAYOUT.mcp.entry];

export interface CorpusCompileResult {
  name: string;
  status: "ok" | "parse-fail" | "gen-crash";
  modeledOperations: number;
  omitted: { method?: string; path: string; reason: string }[];
  /** Strict tsc error count when status is "ok"; -1 when node's ambient types did not resolve. */
  tscErrors: number;
  errorCodes: string[];
  detail?: string;
}

/** Parse, generate, and strict-typecheck one OpenAPI document. Never throws. */
export function compileCorpusSpec(name: string, sourcePath: string, text: string): CorpusCompileResult {
  let ir;
  try {
    ir = legacyApi(sourcePath, { text });
  } catch (error) {
    return { name, status: "parse-fail", modeledOperations: 0, omitted: [], tscErrors: 0, errorCodes: [], detail: message(error) };
  }
  const modeledOperations = ir.resources.reduce((total, resource) => total + resource.operations.length, 0);
  const omitted = (ir.omitted ?? []).map((row) => ({ method: row.method, path: row.path, reason: row.reason }));
  let files: Record<string, string>;
  try {
    files = viewKitFiles(ir);
  } catch (error) {
    return { name, status: "gen-crash", modeledOperations, omitted, tscErrors: 0, errorCodes: [], detail: message(error) };
  }
  const dir = mkdtempSync(join(tmpdir(), "lockstep-corpus-"));
  try {
    writeGenerated(dir, files);
    const errors = strictTypeErrors(dir, SURFACES);
    if (!errors) return { name, status: "ok", modeledOperations, omitted, tscErrors: -1, errorCodes: [], detail: "node types unresolved, tsc unverified" };
    return {
      name,
      status: "ok",
      modeledOperations,
      omitted,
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
    mode: "full" | "shard";
    shard?: CorpusShard;
    selectedIds: string[];
    membersSha256: string;
    policySha256: string;
    approvedPolicySha256: string;
    policyLockSha256: string;
  };
  results: (CorpusCompileResult & {
    id: string;
    gate: CorpusGate;
    inputSha256: string;
    inventoryVersion: typeof OPENAPI_INVENTORY_VERSION;
    inventory?: SpecInventory;
    inventoryError?: string;
  })[];
  missing: string[];
  changed: { id: string; expected: string; actual: string }[];
  attempted: number;
  selected: number;
  strictClean: number;
  required: number;
  requiredClean: number;
  quarantined: number;
  topErrorCodes: { code: string; count: number }[];
}

/** Compile every manifest spec against the exact content lock. Missing or changed inputs fail the authoritative gate. */
export function compileCorpusManifest(
  manifestPath: string,
  options: { root?: string; lockPath?: string; policyPath?: string; shard?: CorpusShard } = {},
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
  const queue = options.shard ? selectCorpusSpecs(registry.specs, options.shard) : registry.specs;
  for (const spec of queue) {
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
    const text = bytes.toString("utf8");
    const compiled = compileCorpusSpec(spec.name, file, text);
    let inventory: SpecInventory | undefined;
    let inventoryError: string | undefined;
    try {
      inventory = inventorySpec(text);
    } catch (error) {
      inventoryError = message(error);
    }
    results.push({
      ...compiled,
      id: spec.id,
      gate: spec.gates.compile,
      inputSha256,
      inventoryVersion: OPENAPI_INVENTORY_VERSION,
      inventory,
      inventoryError,
    });
  }
  const attempted = results.length;
  const strictClean = results.filter((row) => row.status === "ok" && row.tscErrors === 0 && row.omitted.length === 0).length;
  const requiredRows = results.filter((row) => row.gate === "required");
  const required = queue.filter((row) => row.gates.compile === "required").length;
  const requiredClean = requiredRows.filter((row) => row.status === "ok" && row.tscErrors === 0 && row.omitted.length === 0).length;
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
      mode: options.shard ? "shard" : "full",
      shard: options.shard,
      selectedIds: queue.map((spec) => spec.id),
      membersSha256: corpusMembersSha256(queue.map((spec) => spec.id)),
      policySha256: corpusPolicySha256(registry, "compile"),
      approvedPolicySha256: policy.lock.stages.compile.sha256,
      policyLockSha256: policy.sha256,
    },
    results,
    missing,
    changed,
    attempted,
    selected: queue.length,
    strictClean,
    required,
    requiredClean,
    quarantined: queue.length - required,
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
    } else if (row.omitted.length) {
      lines.push(`${row.name}: ${row.omitted.length} omitted operations`);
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
