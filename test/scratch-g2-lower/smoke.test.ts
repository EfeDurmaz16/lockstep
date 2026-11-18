import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { it } from "vitest";
import { loadApi } from "../../src/source/load.js";
import { lowerApi } from "../../src/graph/lower.js";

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

it("lowers every spec", () => {
  const failures: string[] = [];
  for (const file of specs()) {
    try {
      const t = Date.now();
      const graph = lowerApi(loadApi(file));
      const nc = graph.diagnostics.filter((d) => d.code === "lockstep.keywordNotConsumed").length;
      console.log(`${relative(".", file).slice(-60).padEnd(60)} ops=${graph.operations.size} decls=${graph.types.size} nc=${nc} ms=${Date.now() - t}`);
    } catch (error) {
      failures.push(`${file}: ${(error as Error).stack?.split("\n").slice(0, 4).join(" | ")}`);
    }
  }
  console.log(failures.join("\n"));
}, 600_000);
