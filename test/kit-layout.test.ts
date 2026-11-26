// The native kit's layout (design-pr6 6.5 I.2, I.3), through the real CLI on Harbor: generate prints one gate line
// per language at --gate=fast (the default runs the offline checks only); api.md holds the docs' route tables and one Stainless section per SDK, which the api.md reader
// parses back to every operation; .lockstep.stats.yml and .lockstep/runtime.json are written; the hook stubs are
// the user's (a second generate writes no byte and leaves an edited hook as the user left it); sdk.ts and sdk.py
// are re-exports that reach the client classes. A planted type error in a generated file makes the gates exit 1.
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { apimdReader } from "../src/read/manifests/apimd.js";
import { runKitGates, formatGates, gatesFailed, gateTargets } from "../src/emit/gates.js";
import { createRuntimeContext } from "../src/runtime/index.js";
import { readSurfaceManifest } from "../src/surface/manifest.js";
import { runAsync } from "./helpers/run-async.js";

const CLI = resolve("dist/src/cli.js");
const HARBOR = resolve("examples/harbor/openapi.yaml");
const root = mkdtempSync(join(tmpdir(), "lockstep-kit-layout-"));
const kit = join(root, "harbor");
afterAll(() => rmSync(root, { recursive: true, force: true }));

async function generate(...extra: string[]) {
  return runAsync(process.execPath, [CLI, "generate", HARBOR, "--out", kit, ...extra], { cwd: root, timeoutMs: 300_000 });
}

const hasUv = spawnSync("uv", ["--version"]).status === 0;
const hasGo = spawnSync("go", ["version"]).status === 0;

describe("the native Harbor kit", () => {
  it("prints one gate line per language at --gate=fast and writes the stats, the runtime stamp and api.md", async () => {
    const first = await generate("--gate=fast");
    expect(first.status, first.stderr).toBe(0);
    expect(first.stdout).toMatch(/^strict typecheck clean: tsc-strict, kit-surfaces/m);
    expect(first.stdout).toMatch(hasUv ? /^python gate clean: py-links, py-compile, py-import/m : /^python gate clean: py-links \([^)]*\); the rest skipped: no uv on PATH/m);
    expect(first.stdout).toMatch(hasGo ? /^go gate clean: gofmt, go-vet, go-build/m : /^go gate skipped: /m);
    expect(readFileSync(join(kit, ".lockstep.stats.yml"), "utf8")).toMatch(/^configured_endpoints: 12$/m);
    const stamp = JSON.parse(readFileSync(join(kit, ".lockstep/runtime.json"), "utf8")) as { entries: { target: string; files: { path: string }[] }[]; userOwned?: string[] };
    expect(stamp.entries.map((entry) => entry.target).sort()).toEqual(["go", "python", "ts"]);
    for (const entry of stamp.entries) for (const file of entry.files) expect(existsSync(join(kit, file.path)), file.path).toBe(true);
    const api = readFileSync(join(kit, "api.md"), "utf8");
    for (const section of ["## TypeScript", "## Python", "## Go"]) expect(api).toContain(section);
    const operations = readSurfaceManifest(kit).manifest.operations.length;
    const read = await apimdReader.read({ read: async () => api, link: () => "", list: async () => [] } as never, "api.md");
    // Go writes the pager beside its list method, so there are at least three lines per operation.
    expect(read?.operations?.length ?? 0).toBeGreaterThanOrEqual(operations * 3);
  }, 300_000);

  it("runs only the offline checks by default and names the other levels", async () => {
    const run = await generate();
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toMatch(hasUv ? /^python gate clean: py-links, py-compile \(/m : /^python gate clean: py-links \(/m);
    expect(run.stdout).not.toMatch(/^(strict typecheck|go gate)|py-import/m);
    expect(run.stdout).toMatch(/^offline gates only .*--gate=fast.*--gate=full/m);
  }, 300_000);

  it("keeps the hooks the user's: a second generate writes no byte and leaves an edited hook alone", async () => {
    const hooks = ["sdk/lib/hooks.ts", "src/harbor/lib/hooks.py", "go/hooks.go"];
    for (const path of hooks) expect(existsSync(join(kit, path)), path).toBe(true);
    const stamp = JSON.parse(readFileSync(join(kit, ".lockstep/runtime.json"), "utf8")) as { userOwned?: string[] };
    expect([...(stamp.userOwned ?? [])].sort()).toEqual([...hooks].sort());
    const manifest = readFileSync(join(kit, "artifact-manifest.json"), "utf8");
    for (const path of hooks) expect(manifest).not.toContain(`"${path}"`);
    const mine = (path: string) => (path.endsWith(".py") ? "\n# mine\n" : "\n// mine\n");
    for (const path of hooks) appendFileSync(join(kit, path), mine(path));
    const second = await generate("--skip-gates");
    expect(second.status, second.stderr).toBe(0);
    const wrote = /wrote (\d+) files to .* \((\d+) unchanged\)/.exec(second.stdout);
    expect(wrote, second.stdout).not.toBeNull();
    expect(wrote![1]).toBe(wrote![2]);
    for (const path of hooks) expect(readFileSync(join(kit, path), "utf8").endsWith(mine(path))).toBe(true);
    expect(second.stdout).not.toMatch(/gate|typecheck/);
  }, 300_000);

  it("resolves sdk.ts and sdk.py to the client classes", async () => {
    const ts = (await import(pathToFileURL(join(kit, "sdk.ts")).href)) as Record<string, unknown>;
    expect(typeof ts.HarborClient).toBe("function");
    if (!hasUv) return;
    const py = await runAsync("uv", ["run", "--no-project", "--python", "3.9", "--with", "typing-extensions", "--with", "httpx", "--with", "pydantic>=2.11,<2.14", "python", "-c", "import sdk; print(sdk.HarborClient.__name__, sdk.AsyncHarborClient.__name__)"], { cwd: kit, timeoutMs: 180_000 });
    expect(py.status, py.stderr).toBe(0);
    expect(py.stdout.trim()).toBe("HarborClient AsyncHarborClient");
  }, 300_000);

  it("fails the gates on a planted type error and names the file", async () => {
    appendFileSync(join(kit, "sdk/resources/orders.ts"), "\nexport const planted: number = \"not a number\";\n");
    const runtime = createRuntimeContext();
    const identity = { packages: { pyImport: "harbor" } } as Parameters<typeof runKitGates>[1];
    const outcomes = await runKitGates(kit, identity, { level: "fast", spawn: runtime.spawn, targets: ["ts"] });
    expect(gatesFailed(outcomes)).toBe(true);
    expect(formatGates(outcomes)).toMatch(/^strict typecheck FAILED: tsc-strict/m);
    expect(formatGates(outcomes)).toContain("sdk/resources/orders.ts");
    // The CLI rewrites the generated file, so the next generate is clean again and exits 0.
    const again = await generate("--skip-gates=python,go");
    expect(again.status, again.stderr).toBe(0);
  }, 300_000);
});

describe("gateTargets", () => {
  it("reads --skip-gates, a list, and --skip-go-gate as an alias", () => {
    expect(gateTargets([])).toEqual({ targets: ["ts", "python", "go"] });
    expect(gateTargets(["--skip-gates"])).toEqual({ targets: [] });
    expect(gateTargets(["--skip-gates=ts,go"])).toEqual({ targets: ["python"] });
    expect(gateTargets(["--skip-go-gate"])).toEqual({ targets: ["ts", "python"] });
    expect(gateTargets(["--skip-gates=rust"])).toEqual({ error: '--skip-gates takes ts, python or go, got "rust"' });
  });
});
