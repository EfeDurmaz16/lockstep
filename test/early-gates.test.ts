// generate starts the Go gate and the TypeScript checks while the rest of the kit still renders, on the files as
// the folder will hold them (src/emit/gates.ts startKitGates, src/emit/ts-check.ts TsChecks.early). An early
// result stands only when the written kit is what it checked; otherwise the gate runs again on the written kit.
// Through the real CLI, the real compiler and the real Go toolchain.
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { KitIdentity } from "../src/client/model.js";
import { startKitGates } from "../src/emit/gates.js";
import { startTsChecks } from "../src/emit/ts-check.js";
import type { RenderedKitFile } from "../src/kit/generate.js";
import { createRuntimeContext } from "../src/runtime/index.js";
import { runAsync } from "./helpers/run-async.js";

const CLI = resolve("dist/src/cli.js");
const HARBOR = resolve("examples/harbor/openapi.yaml");
const hasGo = spawnSync("go", ["version"]).status === 0;
const root = mkdtempSync(join(tmpdir(), "lockstep-early-gates-"));
const kit = join(root, "harbor");
const PLANTED = "\nexport const planted: number = \"not a number\";\n";
afterAll(() => rmSync(root, { recursive: true, force: true }));

beforeAll(async () => {
  const generated = await runAsync(process.execPath, [CLI, "generate", HARBOR, "--out", kit, "--skip-gates"], { cwd: root, timeoutMs: 300_000 });
  expect(generated.status, generated.stderr).toBe(0);
}, 300_000);

/** The kit's files as rendered, read back from the written kit, with `changes` laid over them. */
function rendered(paths: readonly string[], changes: Record<string, string> = {}): Map<string, RenderedKitFile> {
  return new Map(paths.map((path) => [path, { text: changes[path] ?? readFileSync(join(kit, path), "utf8"), userOwned: false }] as const));
}

describe("gates started before the kit is written", () => {
  it("fails generate on a user-owned TypeScript or Go file the user broke (kept, so not what was rendered)", async () => {
    const dir = join(root, "owned");
    const first = await runAsync(process.execPath, [CLI, "generate", HARBOR, "--out", dir], { cwd: root, timeoutMs: 300_000 });
    expect(first.status, first.stderr).toBe(0);
    appendFileSync(join(dir, "sdk/lib/hooks.ts"), PLANTED);
    appendFileSync(join(dir, "go/hooks.go"), "\nfunc planted() int { return \"not a number\" }\n");
    const again = await runAsync(process.execPath, [CLI, "generate", HARBOR, "--out", dir], { cwd: root, timeoutMs: 300_000 });
    expect(again.status).toBe(1);
    expect(again.stderr).toMatch(/^strict typecheck FAILED: tsc-strict/m);
    expect(again.stderr).toMatch(/sdk\/lib\/hooks\.ts\(\d+,\d+\): error TS2322: /);
    if (hasGo) expect(again.stderr).toMatch(/^go gate FAILED: .*go-vet/m);
  }, 300_000);

  it("checks the written kit again when the TypeScript files checked early are not the ones written", async () => {
    const files = ["cli.ts", "mcp.ts", "mcp-server.ts", "sdk.ts", "package.json", "sdk/resources/orders.ts"];
    // Checked early with an error the written kit does not have: the written kit is clean.
    const clean = startTsChecks(createRuntimeContext().spawn);
    if (typeof clean === "string") throw new Error(clean);
    clean.early(kit, new Map([...rendered(files, { "cli.ts": `${readFileSync(join(kit, "cli.ts"), "utf8")}${PLANTED}` })].map(([path, file]) => [path, file.text])));
    expect((await clean.run(kit)).map((outcome) => [outcome.id, outcome.ok, outcome.output])).toEqual([["tsc-strict", true, ""], ["kit-surfaces", true, ""]]);
    // Checked early clean, while the written kit has an error in an MCP module and an SDK module.
    const broken = startTsChecks(createRuntimeContext().spawn);
    if (typeof broken === "string") throw new Error(broken);
    broken.early(kit, new Map([...rendered(files)].map(([path, file]) => [path, file.text])));
    appendFileSync(join(kit, "mcp.ts"), PLANTED);
    appendFileSync(join(kit, "sdk/resources/orders.ts"), PLANTED);
    try {
      const [sdk, surfaces] = await broken.run(kit);
      expect(sdk!.output).toMatch(/^sdk\/resources\/orders\.ts\(\d+,\d+\): error TS2322: /m);
      expect(surfaces!.output).toMatch(/^mcp\.ts\(\d+,\d+\): error TS2322: /m);
    } finally {
      const fresh = await runAsync(process.execPath, [CLI, "generate", HARBOR, "--out", kit, "--skip-gates"], { cwd: root, timeoutMs: 300_000 });
      expect(fresh.status, fresh.stderr).toBe(0);
    }
  }, 300_000);

  it.runIf(hasGo)("runs the Go gate again on the written kit when the go folder checked early is not the one written", async () => {
    const spawn = createRuntimeContext({ processEnv: process.env }).spawn;
    const identity = {} as KitIdentity;
    const goFiles = ["go/go.mod", "go/client.go"];
    // Rendered with a compile error the written kit does not have.
    const clean = startKitGates(kit, identity, { level: "offline", spawn, targets: ["go"] });
    clean.hooks.afterGroup!("go", rendered(goFiles, { "go/client.go": `${readFileSync(join(kit, "go/client.go"), "utf8")}\nfunc planted() int { return "x" }\n` }));
    expect((await clean.finish()).map((outcome) => [outcome.id, outcome.ok])).toEqual([["gofmt", true], ["go-vet", true], ["go-build", true]]);
    // Rendered clean, written with a compile error.
    const broken = startKitGates(kit, identity, { level: "offline", spawn, targets: ["go"] });
    broken.hooks.afterGroup!("go", rendered(goFiles));
    appendFileSync(join(kit, "go/client.go"), "\nfunc planted() int { return \"x\" }\n");
    try {
      const outcomes = await broken.finish();
      expect(outcomes.find((outcome) => outcome.id === "go-build")!.ok).toBe(false);
      expect(outcomes.find((outcome) => outcome.id === "go-build")!.output).toContain("client.go");
    } finally {
      const fresh = await runAsync(process.execPath, [CLI, "generate", HARBOR, "--out", kit, "--skip-gates"], { cwd: root, timeoutMs: 300_000 });
      expect(fresh.status, fresh.stderr).toBe(0);
    }
  }, 300_000);
});
