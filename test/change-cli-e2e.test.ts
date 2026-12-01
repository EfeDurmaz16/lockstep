// diff, regenerate, bump and pr-check (without GitHub) on the ChangeSet, run in process with a real runtime
// (design-pr8 2.13, 3.2; stage W1-flip). The wire engine is the stub that replays the pinned oasdiff's
// recordings through runtime.spawn, the native differ, or a refused download from a loopback release host.
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseChangeSet } from "../src/change/changeset.js";
import { runBump } from "../src/commands/bump.js";
import { runDiff, type CommandIo, type SpecOptions } from "../src/commands/diff.js";
import { runPrCheck } from "../src/commands/pr-check.js";
import { runRegenerate } from "../src/commands/regenerate.js";
import { graphOfView, legacyApi } from "../src/graph/legacy.js";
import { generateKit, writeKit } from "../src/kit/generate.js";
import { resolveInputs } from "../src/kit/inputs.js";
import { loadProjectFile, type ProjectConfig } from "../src/project.js";
import { createRuntimeContext, type RuntimeContext } from "../src/runtime/context.js";
import { startRecordingServer, type RecordingServer } from "../src/wirekit/index.js";

const SPECS = resolve("test/fixtures/change/oasdiff/specs");
const STUB = resolve("test/helpers/oasdiff-stub.mjs");

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "lockstep-change-cli-"));
}

function runtimeOf(env: Record<string, string> = { LOCKSTEP_OASDIFF: STUB }, githubWeb?: string): RuntimeContext {
  const root = tempDir();
  return createRuntimeContext({
    cwd: root,
    processEnv: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", ...env },
    cacheDir: join(root, "cache"),
    now: () => new Date("2026-12-01T00:00:00Z"),
    ...(githubWeb ? { endpoints: { githubWeb } } : {}),
  });
}

function capture(): { io: CommandIo; out: () => string; err: () => string } {
  let out = "";
  let err = "";
  return { io: { out: async (text) => void (out += text), err: (text) => void (err += text) }, out: () => out, err: () => err };
}

const options: SpecOptions = {
  cwd: SPECS,
  project: undefined,
  read: (ref) => {
    const input = resolve(SPECS, ref);
    return { input, text: readFileSync(input, "utf8") };
  },
};

async function diff(argv: string[], runtime = runtimeOf()) {
  const run = capture();
  const code = await runDiff(argv, run.io, runtime, options);
  return { code, stdout: run.out(), stderr: run.err() };
}

describe("lockstep diff", () => {
  it("prints the ChangeSet as JSON in one write, exits 0 on a predicted break, and 1 with --fail-on-predicted", async () => {
    const result = await diff(["acme-v1.yaml", "acme-v2.yaml", "--json"]);
    expect(result.code).toBe(0);
    const set = parseChangeSet(result.stdout);
    expect(set.engine.name).toBe("oasdiff");
    expect(set.findings.length).toBeGreaterThan(30);
    expect(result.stdout.endsWith("}\n")).toBe(true);
    expect((await diff(["acme-v1.yaml", "acme-v2.yaml", "--fail-on-predicted"])).code).toBe(1);
  });

  it("reads --engine's value as the engine, never as a spec path", async () => {
    const result = await diff(["--engine", "native", "acme-v1.yaml", "T05.yaml", "--json"], runtimeOf({}));
    expect(result.code).toBe(0);
    expect(parseChangeSet(result.stdout).engine).toMatchObject({ name: "native", why: "requested" });
    expect((await diff(["--engine", "fast", "acme-v1.yaml", "T05.yaml"])).code).toBe(2);
  });

  it("refuses --header with exit 2 rather than probing without the header it names", async () => {
    const result = await diff(["acme-v1.yaml", "acme-v2.yaml", "--observe", "--header", "x-api-key:secret"]);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("diff --header is not supported");
  });

  it("calls a Swagger 2.0 pair reduced coverage: banner, never success, exit 3", async () => {
    const swagger = resolve("test/fixtures/swagger2-notes.yaml");
    const result = await diff([swagger, swagger]);
    expect(result.stdout.split("\n")[0]).toMatch(/^REDUCED WIRE COVERAGE: /);
    expect(result.stdout).not.toMatch(/SUCCESS|No API change/);
    expect(result.code).toBe(3);
  });

  it("offline with an empty cache: runs native, the banner is the first line, and a clean pair exits 3", async () => {
    const result = await diff(["acme-v1.yaml", "acme-v1.yaml", "--offline"], runtimeOf({}));
    expect(result.stdout.split("\n")[0]).toMatch(/^REDUCED WIRE COVERAGE: /);
    expect(result.code).toBe(3);
    const chosen = await diff(["acme-v1.yaml", "acme-v1.yaml", "--engine", "native"], runtimeOf({}));
    expect(chosen.stdout).not.toContain("REDUCED WIRE COVERAGE");
    expect(chosen.code).toBe(0);
    expect(chosen.stdout).toContain("No API change");
  }, 60_000);

  it("refuses an oasdiff that reports another version with exit 2", async () => {
    const dir = tempDir();
    const fake = join(dir, "oasdiff");
    writeFileSync(fake, "#!/bin/sh\necho 'oasdiff version 1.37.0'\n", { mode: 0o755 });
    const result = await diff(["acme-v1.yaml", "T05.yaml"], runtimeOf({ LOCKSTEP_OASDIFF: fake }));
    expect(result.code).toBe(2);
    expect(result.stderr).toMatch(/refused \(version\)/);
  });

  describe("downloading from a release host", () => {
    let server: RecordingServer;
    beforeAll(async () => {
      server = await startRecordingServer({
        responder: (request) => (request.path.includes("/releases/download/") ? { status: 200, headers: { "content-type": "application/octet-stream" }, body: { base64: Buffer.from("not the pinned archive").toString("base64") } } : undefined),
      });
    });
    afterAll(async () => {
      await server.close();
    });

    it("refuses an archive whose sha256 is not the pinned one: exit 2, nothing unpacked", async () => {
      const result = await diff(["acme-v1.yaml", "T05.yaml"], runtimeOf({}, server.url));
      expect(result.code).toBe(2);
      expect(result.stderr).toMatch(/refused \(checksum\)/);
      expect(server.exchanges().length).toBeGreaterThan(0);
    });
  });

  it("names the removed field and the release per package in the terminal", async () => {
    const result = await diff(["acme-v1.yaml", "T05.yaml"]);
    expect(result.stdout).toMatch(/^FAILURE: /);
    expect(result.stdout).toContain("region");
    expect(result.stdout).toMatch(/CLI \(acme\) major/);
    expect(result.stdout).toContain("unproven: surface ledger not built yet");
  });
});

describe("lockstep regenerate", () => {
  it("lists the generated files per package that change", async () => {
    const run = capture();
    const code = await runRegenerate(["acme-v1.yaml", "T05.yaml"], run.io, runtimeOf(), options);
    expect(code).toBe(0);
    expect(run.out()).toMatch(/^REGENERATE\n/);
    expect(run.out()).toMatch(/~ sdk\//);
    expect(run.out()).toMatch(/cli:acme: \d+ files?/);
  }, 60_000);
});

describe("lockstep pr-check without GitHub", () => {
  it("fails at least 17 of the 18 labeled wire breaks", async () => {
    const labels = JSON.parse(readFileSync(resolve("bench/data/labels/wire/change-impact/singles.json"), "utf8")) as { cases: Array<{ id: string; bucket: string }> };
    const breaks = labels.cases.filter((row) => row.bucket === "break").map((row) => row.id);
    const failing: string[] = [];
    const runtime = runtimeOf();
    for (const id of breaks) {
      const run = capture();
      const code = await runPrCheck([join(SPECS, `${id}.yaml`), "--base-spec", join(SPECS, "acme-v1.yaml"), "--json"], run.io, runtime, { cwd: tempDir(), env: {} });
      const set = parseChangeSet(run.out());
      if (code === 1 && set.verdict.conclusion === "failure") failing.push(id);
    }
    console.log(`pr-check fails ${failing.length} of ${breaks.length} wire breaks; passes ${breaks.filter((id) => !failing.includes(id)).join(", ") || "none"}`);
    expect(breaks).toHaveLength(18);
    expect(failing.length).toBeGreaterThanOrEqual(17);
  }, 300_000);
});

describe("lockstep bump", () => {
  it("writes .lockstep/release.json once, and a rerun on the same pair writes nothing", async () => {
    const kit = tempDir();
    const runtime = runtimeOf();
    const argv = [join(SPECS, "T05.yaml"), "--base-spec", join(SPECS, "acme-v1.yaml"), "--kit", kit, "--write"];
    const first = capture();
    expect(await runBump(argv, first.io, runtime, { cwd: kit, env: {} })).toBe(0);
    expect(first.out()).toContain("Wrote ");
    expect(first.out()).toContain("run lockstep generate");
    const release = JSON.parse(readFileSync(join(kit, ".lockstep/release.json"), "utf8")) as { version: string; entries: Array<{ version: string; packages?: Record<string, string> }> };
    expect(release.entries).toHaveLength(1);
    expect(release.entries[0]!.packages).toBeDefined();
    const second = capture();
    expect(await runBump(argv, second.io, runtime, { cwd: kit, env: {} })).toBe(0);
    expect(second.out()).toContain("Already bumped");
  }, 60_000);

  it("needs a base", async () => {
    const run = capture();
    expect(await runBump([join(SPECS, "T05.yaml")], run.io, runtimeOf(), { cwd: tempDir(), env: {} })).toBe(2);
    expect(run.err()).toContain("--base");
  });

  // Ported from the deleted test/github-bump.test.ts ("lockstep bump"), onto release.json.
  type Entry = { version: string; head?: string };
  const entries = (kit: string): Entry[] => (JSON.parse(readFileSync(join(kit, ".lockstep/release.json"), "utf8")) as { entries: Entry[] }).entries;

  /** `lockstep generate <spec> --out <kit>` in process: the kit renders CHANGELOG.md and the manifest from release.json. */
  function generateInto(kit: string, spec: string, project: ProjectConfig | null = null): void {
    const inputs = resolveInputs(kit, { cwd: kit, project, specOverride: spec, sanitizeIds: true });
    const view = legacyApi(spec, { text: inputs.spec.text });
    writeKit(generateKit(graphOfView(view), inputs, { view }), kit);
  }

  it("prints the plan and writes nothing without --write", async () => {
    const kit = tempDir();
    const run = capture();
    expect(await runBump([join(SPECS, "T05.yaml"), "--base-spec", join(SPECS, "acme-v1.yaml"), "--kit", kit], run.io, runtimeOf(), { cwd: kit, env: {} })).toBe(0);
    expect(run.out()).toContain("kit: major 1.0.0 -> 2.0.0");
    expect(run.out()).toContain("Dry run: nothing written");
    expect(existsSync(join(kit, ".lockstep"))).toBe(false);
  }, 60_000);

  it("bumps once for one diff, however often it reruns after generate", async () => {
    const kit = tempDir();
    const runtime = runtimeOf();
    const argv = [join(SPECS, "T05.yaml"), "--base-spec", join(SPECS, "acme-v1.yaml"), "--kit", kit, "--write"];
    generateInto(kit, join(SPECS, "acme-v1.yaml"));
    const outputs: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      const run = capture();
      expect(await runBump(argv, run.io, runtime, { cwd: kit, env: {} }), run.err()).toBe(0);
      outputs.push(run.out());
      generateInto(kit, join(SPECS, "T05.yaml"));
    }
    for (const out of outputs) expect(out).toContain("kit: major 1.0.0 -> 2.0.0");
    expect(outputs[0]).toContain("Wrote 2.0.0");
    expect(outputs[1]).toContain("Already bumped");
    expect(outputs[2]).toContain("Already bumped");
    // One 2.0.0 entry above the 1.0.0 section the first generate wrote.
    expect(entries(kit).map((entry) => entry.version)).toEqual(["2.0.0", "1.0.0"]);
    const changelog = readFileSync(join(kit, "CHANGELOG.md"), "utf8");
    expect(changelog.match(/^## \[2\.0\.0\]/gm)).toHaveLength(1);
    expect(JSON.parse(readFileSync(join(kit, "release-manifest.json"), "utf8")).version).toBe("2.0.0");
  }, 120_000);

  it("re-bumps from the same base when the diff grows, and keeps one entry", async () => {
    const kit = tempDir();
    const runtime = runtimeOf();
    const bump = async (head: string) => {
      const run = capture();
      expect(await runBump([join(SPECS, head), "--base-spec", join(SPECS, "acme-v1.yaml"), "--kit", kit, "--write"], run.io, runtime, { cwd: kit, env: {} }), run.err()).toBe(0);
      generateInto(kit, join(SPECS, head));
      return run.out();
    };
    // First push on a pull request: only an added endpoint, a minor.
    expect(await bump("T02.yaml")).toContain("kit: minor 1.0.0 -> 1.1.0");
    // Second push on the same pull request: now breaking. Still measured from 1.0.0, not from 1.1.0.
    expect(await bump("T05.yaml")).toContain("kit: major 1.0.0 -> 2.0.0");
    expect(entries(kit).map((entry) => entry.version)).toEqual(["2.0.0"]);
    const changelog = readFileSync(join(kit, "CHANGELOG.md"), "utf8");
    expect(changelog).not.toContain("## [1.1.0]");
    expect(changelog.match(/^## \[2\.0\.0\]/gm)).toHaveLength(1);
    // Back to the first head: the same base again, so it is re-decided, not stacked.
    expect(await bump("T02.yaml")).toContain("kit: minor 1.0.0 -> 1.1.0");
    expect(entries(kit).map((entry) => entry.version)).toEqual(["1.1.0"]);
  }, 120_000);

  it("with --base, reads the version at the merge base, so a committed bump is not bumped again", async () => {
    const dir = tempDir();
    const git = (...args: string[]): string => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
    git("init", "-q", "-b", "main");
    const projectPath = join(dir, "lockstep.yaml");
    writeFileSync(projectPath, "name: Acme\napi:\n  spec: ./openapi.yaml\ngenerate:\n  out: ./kit\npublish:\n  version: 0.4.0\n");
    const spec = join(dir, "openapi.yaml");
    copyFileSync(join(SPECS, "acme-v1.yaml"), spec);
    git("add", ".");
    git("commit", "-q", "-m", "v1");
    git("checkout", "-q", "-b", "change");
    copyFileSync(join(SPECS, "T05.yaml"), spec);
    const runtime = runtimeOf();
    for (let push = 0; push < 2; push += 1) {
      const project = loadProjectFile(projectPath);
      const run = capture();
      expect(await runBump([spec, "--base", "main", "--write"], run.io, runtime, { cwd: dir, env: {}, project }), run.err()).toBe(0);
      expect(run.out()).toContain("kit: minor 0.4.0 -> 0.5.0");
      // The second push writes the same version again: the head kit now holds the first push's generate.
      expect(run.out()).toMatch(/(Wrote|Already bumped to) 0\.5\.0/);
      expect(run.out()).not.toContain("0.6.0");
      generateInto(join(dir, "kit"), spec, project);
      git("add", ".");
      git("commit", "-q", "-m", `push ${push}`);
    }
    expect(entries(join(dir, "kit")).map((entry) => entry.version)).toEqual(["0.5.0"]);
    expect(readFileSync(join(dir, "kit/CHANGELOG.md"), "utf8").match(/^## \[0\.5\.0\]/gm)).toHaveLength(1);
  }, 120_000);
});
