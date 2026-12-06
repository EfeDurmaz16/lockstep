// generateKit (design-pr3 3.12, 4.18, M2.3): one pure generation behind every caller. On six fixture specs
// (Harbor, Widget, Resend, the title-api trap, the collision widgets and the Swagger 2 notes) generateKit reads
// no file, no environment variable and no clock; a second generate writes nothing; a kit-root lockstep.yaml with
// publish: and naming: blocks is left byte for byte as the user wrote it; and verify is green right after
// generate. Fresh kits hold graph.ndjson and the two v2 manifest files, and no ir.json. The CLI runs end to end
// once: a v1 lock is migrated on the first generate and its notes print once.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs, { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { legacyApi, graphOfView } from "../src/graph/legacy.js";
import { generateKit, kitFiles, writeKit } from "../src/kit/generate.js";
import { resolveInputs } from "../src/kit/inputs.js";
import { loadProjectFile, type ProjectConfig } from "../src/project.js";
import { readSurfaceManifest } from "../src/surface/manifest.js";
import { parseLock } from "../src/lock/v2.js";
import { typescript } from "../src/typescript-lazy.js";
import { verifyKit } from "../src/kit/verify.js";

const SPECS: ReadonlyArray<readonly [string, string]> = [
  ["harbor", "examples/harbor/openapi.yaml"],
  ["widget", "examples/widget/openapi.yaml"],
  ["resend", "test/fixtures/naming-resend.yaml"],
  ["title-api", "bench/data/traps/title-api.yaml"],
  ["collision-widgets", "test/fixtures/collision-widgets.yaml"],
  ["swagger2-notes", "test/fixtures/swagger2-notes.yaml"],
];
const CLI = resolve("dist/src/cli.js");
const dirs: string[] = [];

function scratch(name: string): string {
  const dir = mkdtempSync(join(tmpdir(), `lockstep-kit-generate-${name}-`));
  dirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

afterEach(() => {
  vi.restoreAllMocks();
  syncBuiltinESMExports();
});

/** Every regular file under a folder, path to bytes. */
function tree(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (current: string) => {
    for (const name of readdirSync(current)) {
      const path = join(current, name);
      if (statSync(path).isDirectory()) walk(path);
      else out.set(relative(dir, path), readFileSync(path, "utf8"));
    }
  };
  walk(dir);
  return out;
}

/** One generation of a spec into a kit folder, the way `lockstep generate <spec> --out <kit>` runs it. */
function generation(kit: string, spec: string, project: ProjectConfig | null = null): { inputs: ReturnType<typeof resolveInputs>; view: ReturnType<typeof legacyApi> } {
  const text = readFileSync(spec, "utf8");
  const view = legacyApi(spec, { text, ...(project?.overlay ? { overlay: project.overlay } : {}) });
  const inputs = resolveInputs(kit, { cwd: kit, project, ...(project ? {} : { specOverride: spec }), specText: text });
  return { inputs, view };
}

// The TypeScript compiler is code, loaded the first time a step compiles (src/typescript-lazy.ts). Loading it
// reads its own files from node_modules, which is not generateKit reading an input, so it is loaded here,
// before anything is observed, as a static import used to load it.
typescript();

/** Counts every node:fs call, every process.env read and every clock read made inside `run`. */
function observed<T>(run: () => T): { value: T; fs: string[]; env: string[]; clock: number } {
  const calls: string[] = [];
  const env: string[] = [];
  let clock = 0;
  const real = { ...fs };
  for (const [name, value] of Object.entries(real)) {
    if (typeof value !== "function" || /^[A-Z]/.test(name)) continue;
    vi.spyOn(fs as unknown as Record<string, (...args: unknown[]) => unknown>, name).mockImplementation(((...args: unknown[]) => {
      calls.push(name);
      return (value as (...inner: unknown[]) => unknown)(...args);
    }) as never);
  }
  syncBuiltinESMExports();
  const realEnv = process.env;
  process.env = new Proxy(realEnv, {
    get(target, key, receiver) {
      if (typeof key === "string") env.push(key);
      return Reflect.get(target, key, receiver);
    },
    has(target, key) {
      if (typeof key === "string") env.push(key);
      return Reflect.has(target, key);
    },
    ownKeys(target) {
      env.push("*");
      return Reflect.ownKeys(target);
    },
  });
  const RealDate = Date;
  const counting = class extends RealDate {
    constructor(...args: ConstructorParameters<typeof Date>) {
      super(...args);
      clock += 1;
    }
    static override now(): number {
      clock += 1;
      return RealDate.now();
    }
  };
  globalThis.Date = counting as DateConstructor;
  try {
    return { value: run(), fs: calls, env, clock };
  } finally {
    globalThis.Date = RealDate;
    process.env = realEnv;
    vi.restoreAllMocks();
    syncBuiltinESMExports();
  }
}

describe.each(SPECS)("generateKit on %s", (id, path) => {
  const spec = resolve(path);

  it("reads no file, no environment variable and no clock, and gives the same kit twice", () => {
    const kit = scratch(id);
    const { inputs, view } = generation(kit, spec);
    const graph = graphOfView(view);
    // The view and its graph are the caller's; everything generateKit does from them is observed, the lazy groups included.
    const { value: files, fs: fsCalls, env, clock } = observed(() => kitFiles(generateKit(graph, inputs, { view })));
    expect(fsCalls, `${id} node:fs calls`).toEqual([]);
    expect(env, `${id} process.env reads`).toEqual([]);
    expect(clock, `${id} clock reads`).toBe(0);
    expect(kitFiles(generateKit(graph, inputs, { view }))).toEqual(files);
  });

  it("writes graph.ndjson and the v2 manifests, no ir.json, and a second generate writes nothing", () => {
    const kit = scratch(id);
    const first = generation(kit, spec);
    const written = writeKit(generateKit(graphOfView(first.view), first.inputs, { view: first.view }), kit);
    expect(written.skipped).toEqual([]);
    const files = tree(kit);
    for (const name of ["graph.ndjson", "surface-manifest.v2.json", "surface-contract.json", "lockstep.lock", "lockstep.yaml", "openapi.yaml"]) {
      expect(files.has(name), `${id} ${name}`).toBe(true);
    }
    // The v1 surface-manifest.json went with the legacy CLI and MCP renderers at stage x1-switch-cut.
    expect(files.has("surface-manifest.json")).toBe(false);
    expect(files.has("ir.json")).toBe(false);
    expect(files.has("ir.skipped.txt")).toBe(false);
    expect(parseLock(JSON.parse(files.get("lockstep.lock")!)).format).toBe(2);
    expect(readSurfaceManifest(kit).source).toBe("v2");

    const second = generation(kit, spec);
    const again = writeKit(generateKit(graphOfView(second.view), second.inputs, { view: second.view }), kit);
    expect(again.written, `${id} rewritten`).toEqual([]);
    expect(tree(kit)).toEqual(files);
  });

  it("leaves a kit-root lockstep.yaml with publish: and naming: blocks as the user wrote it, uses it, and verifies green", async () => {
    const kit = scratch(id);
    copyFileSync(spec, join(kit, "openapi.yaml"));
    const project = [
      "# The user's own project file.",
      `name: ${JSON.stringify(id)}`,
      "api:",
      "  spec: ./openapi.yaml",
      "generate:",
      "  out: .",
      "publish:",
      "  npm:",
      `    name: "@acme/${id}-sdk"`,
      "  pypi:",
      `    distribution: "acme-${id}"`,
      "naming:",
      "  errors:",
      "    NotFoundError: MissingError",
      "",
    ].join("\n");
    writeFileSync(join(kit, "lockstep.yaml"), project);
    const loaded = loadProjectFile(join(kit, "lockstep.yaml"));
    for (let run = 0; run < 2; run += 1) {
      const { inputs, view } = generation(kit, loaded.spec!, loaded);
      expect(inputs.options.writeProjectFile).toBe(false);
      writeKit(generateKit(graphOfView(view), inputs, { view }), kit);
      expect(readFileSync(join(kit, "lockstep.yaml"), "utf8")).toBe(project);
    }
    expect(JSON.parse(readFileSync(join(kit, "package.json"), "utf8")).name).toBe(`@acme/${id}-sdk`);
    // naming.errors renames the error class at the package root: the compiled entry exports it under that name.
    const entry = (await import(pathToFileURL(join(kit, "dist/sdk/index.mjs")).href)) as Record<string, unknown>;
    expect(typeof entry.MissingError).toBe("function");
    expect(entry.NotFoundError).toBeUndefined();
    const report = verifyKit({ kitDir: kit, cwd: kit, project: loaded, specOverride: loaded.spec! });
    expect(report.rows).toEqual([]);
    expect(report.ok).toBe(true);
  });
});

describe("generate over a kit an earlier release wrote", () => {
  const spec = resolve("examples/harbor/openapi.yaml");
  const removed = ["cli.ts", "dist/cli.mjs", "dist/mcp-server.mjs", "dist/mcp.mjs", "mcp.ts", "surface-manifest.json"];
  const leftover = ["dist/mcp.d.mts", "mcp-server.ts"];
  const orphaned = (path: string) => ({ path, state: "orphaned", detail: `an earlier Lockstep release wrote it; no release writes it now: git rm ${path}` });

  /**
   * A Harbor kit holding the files a kit of the release before PR 7 held, recorded in its artifact-manifest.json
   * as that release did; mcp-server.ts was edited since, and dist/mcp.d.mts is in no record.
   */
  function oldReleaseKit(name: string): string {
    const kit = scratch(name);
    const first = generation(kit, spec);
    writeKit(generateKit(graphOfView(first.view), first.inputs, { view: first.view }), kit);
    const old: Record<string, string> = {
      "cli.ts": "export const cli = 1;\n",
      "mcp.ts": "export const codeMode = 1;\n",
      "mcp-server.ts": "export const server = 1;\n",
      "surface-manifest.json": "{}\n",
      "dist/cli.mjs": "export {};\n",
      "dist/mcp.mjs": "export {};\n",
      "dist/mcp-server.mjs": "export {};\n",
    };
    const manifestPath = join(kit, "artifact-manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { files: Array<{ path: string; bytes: number; sha256: string }> };
    for (const [path, body] of Object.entries(old)) {
      writeFileSync(join(kit, path), body);
      manifest.files.push({ path, bytes: Buffer.byteLength(body), sha256: createHash("sha256").update(body).digest("hex") });
    }
    manifest.files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    writeFileSync(join(kit, "mcp-server.ts"), "export const server = 2;\n");
    writeFileSync(join(kit, "dist/mcp.d.mts"), "export {};\n");
    return kit;
  }

  it("writeKit removes the CLI and MCP modules PR 7 replaced when the record has their bytes, keeps the rest, and verify names what is left", () => {
    const kit = oldReleaseKit("retired");
    const second = generation(kit, spec);
    const result = writeKit(generateKit(graphOfView(second.view), second.inputs, { view: second.view }), kit);
    expect(result.removed).toEqual(removed);
    expect(result.leftover).toEqual(leftover);
    for (const path of result.removed) expect(existsSync(join(kit, path)), path).toBe(false);
    for (const path of result.leftover) expect(existsSync(join(kit, path)), path).toBe(true);

    // Nothing else drifted: the rest of the kit is what this release writes.
    const report = verifyKit({ kitDir: kit, cwd: kit, specOverride: spec });
    expect(report.rows).toEqual(leftover.map(orphaned));
    expect(report.ok).toBe(false);
  });

  it("lockstep generate (applyKit) removes the recorded ones, names the ones it kept, and verify fails on those", () => {
    const kit = oldReleaseKit("retired-cli");
    const cwd = scratch("cwd-retired");
    const run = (...args: string[]) => spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: "utf8" });
    const generated = run("generate", spec, "--out", kit, "--skip-gates");
    expect(generated.status, generated.stderr).toBe(0);
    expect(generated.stdout).toContain(`removed ${removed.length} files the generator no longer writes: ${removed.join(", ")}`);
    expect(generated.stderr).toContain(`kept ${leftover.length} files an earlier Lockstep release wrote, because they changed since or no record names them: ${leftover.join(", ")}`);
    for (const path of removed) expect(existsSync(join(kit, path)), path).toBe(false);
    for (const path of leftover) expect(existsSync(join(kit, path)), path).toBe(true);

    const verified = run("verify", spec, "--out", kit, "--json");
    expect(verified.status, verified.stderr).toBe(1);
    expect((JSON.parse(verified.stdout) as { rows: unknown[] }).rows).toEqual(leftover.map(orphaned));
  });
});

describe("lockstep generate on a kit that holds a v1 lock", () => {
  it("migrates the lock on the first generate, prints the notes once, and verify is green after", () => {
    const kit = scratch("v1");
    for (const name of ["lockstep.lock", "openapi.yaml"]) copyFileSync(resolve("test/fixtures/lock-v1/harbor", name), join(kit, name));
    const cwd = scratch("cwd");
    const run = (...args: string[]) => spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: "utf8" });
    const first = run("generate", resolve("examples/harbor/openapi.yaml"), "--out", kit, "--skip-go-gate");
    expect(first.status, first.stderr).toBe(0);
    expect(first.stderr).toContain("lock format 1 migrated to format 2");
    expect(parseLock(JSON.parse(readFileSync(join(kit, "lockstep.lock"), "utf8"))).format).toBe(2);
    const second = run("generate", resolve("examples/harbor/openapi.yaml"), "--out", kit, "--skip-go-gate");
    expect(second.status, second.stderr).toBe(0);
    expect(second.stderr).not.toContain("lock format 1");
    expect(second.stdout).toMatch(/wrote (\d+) files to .* \((\d+) unchanged\)/);
    const [, total, unchanged] = /wrote (\d+) files to .* \((\d+) unchanged\)/.exec(second.stdout)!;
    expect(unchanged).toBe(total);
    const verify = run("verify", resolve("examples/harbor/openapi.yaml"), "--out", kit);
    expect(verify.status, verify.stdout + verify.stderr).toBe(0);
  });

  it("upgrade with nothing to accept leaves the v1 lock and says generate will migrate it, not that it did", () => {
    const kit = scratch("v1-upgrade");
    for (const name of ["lockstep.lock", "openapi.yaml"]) copyFileSync(resolve("test/fixtures/lock-v1/harbor", name), join(kit, name));
    const before = readFileSync(join(kit, "lockstep.lock"), "utf8");
    const cwd = scratch("cwd-upgrade");
    const upgrade = spawnSync(process.execPath, [CLI, "upgrade", resolve("examples/harbor/openapi.yaml"), "--out", kit], { cwd, encoding: "utf8" });
    expect(upgrade.status, upgrade.stderr).toBe(0);
    expect(upgrade.stderr).not.toContain("lock format 1 migrated to format 2");
    expect(upgrade.stderr).toContain("the next lockstep generate migrates it to format 2");
    expect(readFileSync(join(kit, "lockstep.lock"), "utf8")).toBe(before);
  });
});
