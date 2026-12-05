// generate compiles the kit's TypeScript on a worker thread (src/ts-transpile.ts), so the compile overlaps the rest of
// generation and generate's own thread never loads the compiler. What the worker compiles must be byte for byte what
// this thread compiles: the CLI's kit (compiled on its worker) against the same sources compiled here.
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { compileTypeScriptArtifacts } from "../src/package-artifacts.js";
import { observationsStillHold, startTranspiles, startTranspileWorkers } from "../src/ts-transpile.js";
import { compileTsSdkModules } from "../src/ts-sdk-modules.js";
import { typescriptVersion } from "../src/typescript-lazy.js";
import { runAsync } from "./helpers/run-async.js";

const CLI = resolve("dist/src/cli.js");
const HARBOR = resolve("examples/harbor/openapi.yaml");
const root = mkdtempSync(join(tmpdir(), "lockstep-ts-transpile-"));
const kit = join(root, "harbor");
afterAll(() => rmSync(root, { recursive: true, force: true }));

beforeAll(async () => {
  const generated = await runAsync(process.execPath, [CLI, "generate", HARBOR, "--out", kit, "--skip-gates"], { cwd: root, timeoutMs: 300_000 });
  expect(generated.status, generated.stderr).toBe(0);
}, 300_000);

const read = (path: string): string => readFileSync(join(kit, path), "utf8");

describe("the transpile worker", () => {
  it("compiled the kit's CLI, MCP and SDK modules to the bytes this thread compiles", () => {
    const surfaces = compileTypeScriptArtifacts({ sdkTs: "", cliTs: read("cli.ts"), mcpTs: read("mcp.ts"), mcpServerTs: read("mcp-server.ts") });
    for (const path of ["dist/cli.mjs", "dist/cli.d.mts", "dist/mcp.mjs", "dist/mcp.d.mts", "dist/mcp-server.mjs", "dist/mcp-server.d.mts"]) {
      expect(read(path), path).toBe(surfaces[path]);
    }
    const sdk = compileTsSdkModules({ "sdk/client.ts": read("sdk/client.ts"), "sdk/resources/orders.ts": read("sdk/resources/orders.ts") });
    expect(Object.keys(sdk)).toEqual(["dist/sdk/client.mjs", "dist/sdk/client.d.mts", "dist/sdk/resources/orders.mjs", "dist/sdk/resources/orders.d.mts"]);
    for (const [path, text] of Object.entries(sdk)) expect(read(path), path).toBe(text);
  });

  it("compiles what this thread compiles, and a job it cannot do is done on this thread", async () => {
    const source = read("mcp.ts");
    const jobs = [
      { source, fileName: "mcp.mts", emit: "nodenext" as const },
      { source, fileName: "mcp.mts", emit: "declaration" as const },
      { source: read("sdk/client.ts"), fileName: "client.mts", emit: "esnext" as const, verbatimModuleSyntax: true },
    ];
    const stop = startTranspileWorkers(1);
    expect(stop).toBeDefined();
    let onWorker: readonly string[];
    try {
      onWorker = startTranspiles(jobs)();
    } finally {
      stop!();
    }
    expect(onWorker).toEqual(startTranspiles(jobs)());
    // A source the compiler throws on: the worker answers with the error, and this thread compiles the job, so the
    // compiler's own error surfaces here.
    const again = startTranspileWorkers(1);
    try {
      const started = startTranspiles([{ source: 42 as unknown as string, fileName: "bad.mts", emit: "esnext" }]);
      expect(() => started()).toThrow(TypeError);
    } finally {
      again!();
    }
  }, 60_000);

  it("answers the early typecheck's file system questions as this thread does", async () => {
    const file = join(root, "observed.txt");
    writeFileSync(file, "one");
    const observed = [["file", file, "true"], ["read", file, `=${createHash("sha256").update("one").digest("hex")}`], ["dir", root, "true"]] as const;
    const stop = startTranspileWorkers(1);
    try {
      expect(await observationsStillHold(observed)).toBe(true);
      writeFileSync(file, "two");
      expect(await observationsStillHold(observed)).toBe(false);
    } finally {
      stop!();
    }
    expect(await observationsStillHold(observed)).toBe(false);
  }, 60_000);

  it("names the compiler's version without loading the compiler", () => {
    expect(typescriptVersion()).toBe((createRequire(import.meta.url)("typescript") as { version: string }).version);
  });
});
