import type { ApiIR } from "./ir.js";
import { generateSurfaces } from "./generate.js";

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
] as const;

function symbols(source: string): Set<string> {
  const out = new Set<string>();
  for (const pattern of NAMES) {
    for (const match of source.matchAll(pattern)) {
      if (match[1]) out.add(match[1]);
    }
  }
  return out;
}

export function diffGenerated(before: ApiIR, after: ApiIR): RegenReport {
  const left = generateSurfaces(before, { sanitizeIds: true }).files;
  const right = generateSurfaces(after, { sanitizeIds: true }).files;
  const names = new Set([...Object.keys(left), ...Object.keys(right)]);
  const files: FileDelta[] = [];
  for (const file of [...names].sort()) {
    if (file.startsWith("skills/") || file === "ir.json") continue;
    const a = left[file];
    const b = right[file];
    if (a === undefined && b !== undefined) {
      files.push({ file, status: "added", added: [...symbols(b)], removed: [] });
      continue;
    }
    if (a !== undefined && b === undefined) {
      files.push({ file, status: "removed", added: [], removed: [...symbols(a)] });
      continue;
    }
    if (a === b) continue;
    const beforeNames = symbols(a ?? "");
    const afterNames = symbols(b ?? "");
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
