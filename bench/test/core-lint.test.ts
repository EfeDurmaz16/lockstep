// The kernel lint on small trees: a second kernel definition, a src import of bench, a measuring bench
// file importing non-kernel src, a fat cli.ts, a stale debt entry, a renderer reading the graph, a kit
// runtime file reaching outside itself. And the repo itself is clean.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { kernelLint } from "../core/lint.js";
import { repoRoot } from "../core/paths.js";

let dir: string;
const tree = (files: Record<string, string>): string => {
  dir = mkdtempSync(join(tmpdir(), "bench-lint-"));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  return dir;
};
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});
const rules = (root: string) => kernelLint(root).problems.map((problem) => `${problem.rule} ${problem.file}`);

describe("kernel lint", () => {
  it("flags a second Finding, a second recording server and a second wilson, not a type-only import of the kernel one", () => {
    const root = tree({
      "src/findings/types.ts": "export interface Finding { a: 1 }\n",
      "src/stats/wilson.ts": "export function wilson() { return 0; }\n",
      "src/report.ts": 'import { type Finding } from "./findings/types.js";\nexport interface Finding2 {}\nexport type Finding = { b: 2 };\n',
      "src/mock.ts": "export async function startRecordingServer() {}\nexport const wilsonLower = (n: number) => n;\nconst fingerprint = text();\n",
    });
    expect(rules(root).sort()).toEqual(["one-kernel src/mock.ts", "one-kernel src/mock.ts", "one-kernel src/report.ts"]);
  });

  // F1 kernel review: the name-based rules missed a server or matcher under a new name.
  it("flags a second HTTP server under any name, not a port probe or a listed product server", () => {
    const root = tree({
      "bench/criteria/x/fake-api.ts": 'import { createServer } from "node:http";\nexport function startFakeApi() { return createServer((req, res) => res.end("{}")); }\n',
      "bench/criteria/x/port.ts": 'import { createServer } from "node:net";\nexport const probe = () => createServer();\n',
      "src/serve.ts": 'import { createServer } from "node:http";\nexport const s = createServer(() => undefined);\n',
      "src/other.ts": 'const text = `createServer((a) => a)`;\n',
    });
    expect(rules(root)).toEqual(["one-server bench/criteria/x/fake-api.ts"]);
  });

  it("flags src importing bench, measuring bench code importing non-kernel src, and a fat cli.ts", () => {
    const root = tree({
      "src/cli.ts": `${"// x\n".repeat(201)}`,
      "src/a.ts": 'import { x } from "../bench/core/x.js";\n',
      "bench/core/x.ts": 'import { generateSurfaces } from "../../src/generate.js";\nimport { startWorker } from "../../src/wirekit/index.js";\nexport const x = 1;\n',
      "bench/lab/y.ts": 'import { generateSurfaces } from "../../src/generate.js";\n',
    });
    expect(rules(root).sort()).toEqual(["cli-size src/cli.ts", "imports bench/core/x.ts", "imports src/a.ts"]);
  });

  // PR 7 (design-pr7.md 1.2): a renderer never reads the graph, the source, the IR or the legacy emitters.
  it("flags a renderer under src/surfaces that imports src/graph, src/source, src/ir.ts or src/legacy-emit, types included", () => {
    const root = tree({
      "src/surfaces/cli/render.ts": 'import { buildGraph } from "../../graph/index.js";\nexport const x = buildGraph;\n',
      "src/surfaces/docs/readme.ts": 'import type { ApiIR } from "../../ir.js";\nexport type X = ApiIR;\n',
      "src/surfaces/mcp/describe.ts": 'import { readSource } from "../../source/read.js";\nexport const y = readSource;\n',
      "src/surfaces/registry.ts": 'export { emitCli } from "../legacy-emit/cli.js";\n',
      "src/surfaces/mcp/render.ts": 'import type { ClientModel } from "../../client/model.js";\nimport type { KitTable } from "../../kit-runtime/core/row.js";\nimport { layout } from "../layout.js";\nexport type Z = [ClientModel, KitTable, typeof layout];\n',
      "src/kit/generate.ts": 'import { buildGraph } from "../graph/index.js";\nexport const g = buildGraph;\n',
    });
    expect(rules(root).sort()).toEqual(["imports src/surfaces/cli/render.ts", "imports src/surfaces/docs/readme.ts", "imports src/surfaces/mcp/describe.ts", "imports src/surfaces/registry.ts"]);
  });

  // PR 7 (design-pr7.md 1.3): the kit runtime is copied into kits, so it imports only itself and Node.
  it("flags a kit runtime file that imports src outside src/kit-runtime, or a package other than Node built-ins and the MCP package in mcp/server.ts", () => {
    const root = tree({
      "src/kit-runtime/core/invoke.ts": 'import { planClient } from "../../client/plan.js";\nimport { gate } from "./safety.js";\nexport const i = [planClient, gate];\n',
      "src/kit-runtime/core/safety.ts": 'import type { Finding } from "../../findings/types.js";\nimport { readFileSync } from "node:fs";\nimport { join } from "path";\nexport const gate = (f: Finding) => [f, readFileSync, join];\n',
      "src/kit-runtime/core/paging.ts": 'import { z } from "zod";\nexport const p = z;\n',
      "src/kit-runtime/cli/main.ts": 'import { invoke } from "../core/invoke.js";\nimport { spawn } from "node:child_process";\nexport const m = [invoke, spawn];\n',
      "src/kit-runtime/mcp/server.ts": 'import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";\nimport { tools } from "./tools.js";\nexport const s = [McpServer, tools];\n',
      "src/kit-runtime/mcp/tools.ts": 'import type { Tool } from "@modelcontextprotocol/sdk/types.js";\nexport const tools: Tool[] = [];\n',
      "src/kit-runtime/mcp/era.ts": 'export { startWorker } from "../../wirekit/index.js";\n',
      "src/kit-runtime/cli/help.ts": 'const load = () => import("../../../runtime/ts/src/index.js");\nexport const h = load;\n',
    });
    expect(rules(root).sort()).toEqual([
      "imports src/kit-runtime/cli/help.ts",
      "imports src/kit-runtime/core/invoke.ts",
      "imports src/kit-runtime/core/paging.ts",
      "imports src/kit-runtime/core/safety.ts",
      "imports src/kit-runtime/mcp/era.ts",
      "imports src/kit-runtime/mcp/tools.ts",
    ]);
  });

  it("skips a listed duplicate and flags a debt entry whose symbol is gone or a list that grew", () => {
    const root = tree({
      "src/routes/fleet.ts": "export interface Finding { a: 1 }\n",
      "bench/data/kernel-debt.json": JSON.stringify({ schema: "bench.kernel-debt/v1", pr1Count: 1, entries: [{ symbol: "Finding", file: "src/routes/fleet.ts", ownerPr: 10, why: "t" }, { symbol: "compilePath", file: "src/serve.ts", ownerPr: 5, why: "t" }] }),
    });
    expect(rules(root).sort()).toEqual(["debt-stale bench/data/kernel-debt.json", "debt-stale src/serve.ts"]);
  });

  it("passes on this repo", () => {
    const result = kernelLint(repoRoot());
    expect(result.problems).toEqual([]);
  });
});
