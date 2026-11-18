import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { it } from "vitest";
import { loadApi } from "../../src/source/load.js";
import { lowerApi } from "../../src/graph/lower.js";
import { pointerGet } from "../../src/source/pointers.js";

function specs(): string[] {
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
  const smoke = JSON.parse(readFileSync("/tmp/lockstep-c2/scratch-pr3/baseline/specs.json", "utf8")) as Record<string, string>;
  return [...out, ...Object.values(smoke)];
}

it("keywordNotConsumed breakdown", () => {
  const tally = new Map<string, { n: number; sample: string }>();
  for (const file of specs()) {
    const doc = loadApi(file);
    const graph = lowerApi(doc);
    for (const d of graph.diagnostics) {
      if (d.code !== "lockstep.keywordNotConsumed") continue;
      const kw = d.pointer.split("/").at(-1)!;
      const parent = d.pointer.slice(0, d.pointer.lastIndexOf("/"));
      const node = pointerGet(doc.root, parent) as Record<string, unknown>;
      const ty = node && typeof node === "object" ? JSON.stringify(node.type ?? (node.$ref ? "$ref" : node.allOf ? "allOf" : node.oneOf ? "oneOf" : node.anyOf ? "anyOf" : "?")) : "?";
      const key = `${kw} on ${ty}`;
      const entry = tally.get(key) ?? { n: 0, sample: `${file.split("/").at(-1)} ${d.pointer}` };
      entry.n += 1;
      tally.set(key, entry);
    }
  }
  for (const [k, v] of [...tally].sort((a, b) => b[1].n - a[1].n)) console.log(`${String(v.n).padStart(5)} ${k.padEnd(40)} ${v.sample}`);
}, 600_000);
