import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { it } from "vitest";
import { compareSpec, pathText } from "../support/graph-diff.js";
import { deltaCounts } from "../support/parse-v1/deltas.js";

export function specs(): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) { if (!/lock-v1|name-parity|node_modules/.test(full)) walk(full); continue; }
      if (!/\.(ya?ml|json)$/.test(name) || statSync(full).size > 8e6) continue;
      const head = readFileSync(full, "utf8").slice(0, 4000);
      if (/^(openapi|swagger)\s*:|"(openapi|swagger)"\s*:/m.test(head)) out.push(full);
    }
  };
  walk("test/fixtures"); walk("examples");
  if (process.env.SMOKE) {
    const smoke = JSON.parse(readFileSync("/tmp/lockstep-c2/scratch-pr3/baseline/specs.json", "utf8")) as Record<string, string>;
    return Object.entries(smoke).map(([id, path]) => path);
  }
  return out;
}

const short = (v: unknown): string => { const t = JSON.stringify(v) ?? "undefined"; return t.length > 220 ? `${t.slice(0, 220)}...` : t; };

it("dump", () => {
  const lines: string[] = [];
  for (const file of specs()) {
    try {
      const result = compareSpec(file);
      const { counts, unexplained } = deltaCounts(result.entries, result.context);
      lines.push(`## ${file} ops v1=${result.operations.v1} graph=${result.operations.graph} entries=${unexplained.length} counts=${JSON.stringify(counts)} inl=${JSON.stringify(result.context.inlined)} col=${JSON.stringify(result.context.collapsed)}`);
      for (const entry of unexplained.slice(0, 400)) lines.push(`  ${pathText(entry.path)}\n     v1: ${short(entry.a)}\n     gr: ${short(entry.b)}`);
    } catch (error) {
      lines.push(`## ${file} ERROR ${(error as Error).stack?.split("\n").slice(0, 3).join(" | ")}`);
    }
  }
  writeFileSync(process.env.OUT ?? "/tmp/lockstep-c2/scratch-pr3/g2-lower/dump.txt", lines.join("\n"));
}, 600_000);
