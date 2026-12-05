import type { ApiIR } from "./ir.js";
import { GRAPH_FILE } from "./graph/serialize.js";
import { viewKitFiles } from "./kit/generate.js";

export interface FileDelta {
  file: string;
  status: "added" | "removed" | "changed";
  added: string[];
  removed: string[];
}

export interface RegenReport {
  from: { name: string; version: string };
  to: { name: string; version: string };
  files: FileDelta[];
}

const NAMES = [
  /^\s*async\s+\*?\s*([A-Za-z_][A-Za-z0-9_]*)\s*\(/gm,
  /^\s*(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/gm,
  /^\s*func\s+\([^)]*\)\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/gm,
  // TypeScript operations are named once, in the client's operation-id map: `listOrders: OrdersResource["list"];`.
  /^\s*([A-Za-z_][A-Za-z0-9_]*): \w+\["[^"\n]+"\];$/gm,
  // A native TypeScript resource method is not async: it returns an APIPromise or a PagePromise (design-pr6 4.12).
  /^\s+([A-Za-z_$][A-Za-z0-9_$]*)\([^\n]*\): (?:APIPromise|PagePromise)<[^\n]*\{$/gm,
] as const;

/** The surface contract names every operation once, by operationId, whatever each language calls its method. */
const CONTRACT_FILE = "surface-contract.json";

function contractOperations(source: string): Set<string> {
  try {
    const parsed = JSON.parse(source) as { operations?: Array<{ operationId?: unknown }> };
    return new Set((parsed.operations ?? []).flatMap((op) => (typeof op.operationId === "string" ? [op.operationId] : [])));
  } catch {
    return new Set();
  }
}

function symbols(source: string, file: string): Set<string> {
  if (file === CONTRACT_FILE) return contractOperations(source);
  const out = new Set<string>();
  for (const pattern of NAMES) {
    for (const match of source.matchAll(pattern)) {
      if (match[1]) out.add(match[1]);
    }
  }
  return out;
}

export function diffGenerated(before: ApiIR, after: ApiIR): RegenReport {
  const left = viewKitFiles(before);
  const right = viewKitFiles(after);
  const names = new Set([...Object.keys(left), ...Object.keys(right)]);
  const files: FileDelta[] = [];
  for (const file of [...names].sort()) {
    if (file.startsWith("skills/") || file === GRAPH_FILE) continue;
    const a = left[file];
    const b = right[file];
    if (a === undefined && b !== undefined) {
      files.push({ file, status: "added", added: [...symbols(b, file)], removed: [] });
      continue;
    }
    if (a !== undefined && b === undefined) {
      files.push({ file, status: "removed", added: [], removed: [...symbols(a, file)] });
      continue;
    }
    if (a === b) continue;
    const beforeNames = symbols(a ?? "", file);
    const afterNames = symbols(b ?? "", file);
    files.push({
      file,
      status: "changed",
      added: [...afterNames].filter((name) => !beforeNames.has(name)).sort(),
      removed: [...beforeNames].filter((name) => !afterNames.has(name)).sort(),
    });
  }
  return {
    from: { name: before.name, version: before.version },
    to: { name: after.name, version: after.version },
    files,
  };
}

export function formatRegen(report: RegenReport): string {
  const lines = [
    "REGENERATE",
    `${report.from.name} ${report.from.version} → ${report.to.name} ${report.to.version}`,
    "",
  ];
  if (!report.files.length) {
    lines.push("No generated surface changed.");
    return `${lines.join("\n")}\n`;
  }
  for (const file of report.files) {
    lines.push(`${file.status === "changed" ? "~" : file.status === "added" ? "+" : "-"} ${file.file}`);
    for (const name of file.added) lines.push(`  + ${name}`);
    for (const name of file.removed) lines.push(`  - ${name}`);
  }
  return `${lines.join("\n")}\n`;
}
