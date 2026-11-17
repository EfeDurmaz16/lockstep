// One test per finding of the adversarial review of adapt v2 (PR #96).
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { type Installer, runAdapt } from "../src/adapt/command.js";
import { prepareSandbox, SANDBOX_MARKER, SandboxRefusedError, sealSandbox } from "../src/adapt/sandbox.js";
import { parseOpenApi } from "../src/parse.js";

const FIX = resolve("test/fixtures/adapt-v2");
const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  scratch.push(dir);
  return dir;
}
function loadOpenApi(path: string) {
  return parseOpenApi(path, readFileSync(path, "utf8"));
}

describe("--sandbox never deletes a folder lockstep did not write", () => {
  it("refuses a non-empty --sandbox before installing, and keeps its files", async () => {
    const project = tempDir("lockstep-adapt-sandbox-");
    const precious = join(project, "precious");
    mkdirSync(precious);
    writeFileSync(join(precious, "data.txt"), "keep\n");
    const result = await runAdapt({
      ir: loadOpenApi(join(FIX, "notes.yaml")),
      positionals: ["npm:lockstep-definitely-not-a-package-zz9"],
      projectRoot: project,
      sandbox: precious,
    });
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toMatch(/sandbox is not empty/);
    expect(readFileSync(join(precious, "data.txt"), "utf8")).toBe("keep\n");
  });

  it("replaces only what its own marker lists, and refuses a folder where the user added files", () => {
    const dir = join(tempDir("lockstep-adapt-sandbox-"), "box");
    prepareSandbox(dir, false);
    mkdirSync(join(dir, "node_modules"));
    writeFileSync(join(dir, "package.json"), "{}\n");
    sealSandbox(dir);
    expect(JSON.parse(readFileSync(join(dir, SANDBOX_MARKER), "utf8")).entries.sort()).toEqual(["node_modules", "package.json"]);
    prepareSandbox(dir, false);
    expect(existsSync(join(dir, "node_modules"))).toBe(false);
    mkdirSync(join(dir, "node_modules"));
    sealSandbox(dir);
    writeFileSync(join(dir, "notes.md"), "mine\n");
    expect(() => prepareSandbox(dir, false)).toThrow(SandboxRefusedError);
    expect(existsSync(join(dir, "node_modules"))).toBe(true);
    expect(readFileSync(join(dir, "notes.md"), "utf8")).toBe("mine\n");
  });
});

describe("adapt exit codes", () => {
  const ir = loadOpenApi(join(FIX, "notes.yaml"));
  // Installs notes-js as the npm package, fails pip the way a broken wheel does.
  const install: Installer = (pkg, language, dir) => {
    if (language === "py") throw new Error("pip install failed: no matching wheel for this platform");
    cpSync(join(FIX, "notes-js"), join(dir, "node_modules", pkg), { recursive: true });
  };

  it("exits 1 when one requested SDK was adapted and another failed for a real reason", async () => {
    const result = await runAdapt({ ir, positionals: ["npm:notes-sdk-js", "pypi:notes-sdk-js"], projectRoot: tempDir("lockstep-adapt-exit-"), install });
    expect(result.runs.map((run) => run.surface.package)).toEqual(["notes-sdk-js"]);
    expect(result.stderr).toMatch(/pip install failed/);
    expect(result.exitCode).toBe(1);
  });

  it("exits 0 for a bare name that is only on one registry", async () => {
    const onlyNpm: Installer = (pkg, language, dir) => {
      if (language === "py") throw new Error("package is not on the registry. Use --from-dir with a local checkout.");
      install(pkg, language, dir);
    };
    const result = await runAdapt({ ir, positionals: ["notes-sdk-js"], projectRoot: tempDir("lockstep-adapt-exit-"), install: onlyNpm });
    expect(result.stdout).toMatch(/not on PyPI, skipped/);
    expect(result.exitCode).toBe(0);
  });
});

// jikanpy 4.3.2 (examples/jikan): anime() builds its URL in utils and sends through
// _get -> _request -> session.get(url). Nothing in that chain is a readable route, so v2
// called getAnime missing, picked AioJikan and wrote an adapter with no methods.
describe("an SDK the reader cannot see into is never reported as missing", () => {
  const ir = loadOpenApi(resolve("examples/jikan/openapi.yaml"));

  it("records a method that reaches a send through underscore helpers as unread, and maps it by name, low", async () => {
    const project = tempDir("lockstep-adapt-jikan-");
    const result = await runAdapt({ ir, positionals: ["jikanpy"], fromDir: join(FIX, "jikanpy", "jikanpy"), projectRoot: project });
    const run = result.runs[0]!;
    expect(run.surface.entry).toMatchObject({ kind: "class", exportName: "Jikan", keywords: { baseUrl: "selected_base" } });
    const row = run.mappings.find((mapping) => mapping.operationId === "getAnime")!;
    expect(row).toMatchObject({ target: "anime", evidence: "name", confidence: "low" });
    expect(row.reasons[0]).toMatch(/through Jikan\.anime -> Jikan\._get -> Jikan\._request/);
    expect(readFileSync(join(project, "adapters", "jikanpy_py.py"), "utf8")).toMatch(/def getAnime\(self, p_id[^\n]*\n[^\n]*\n\s+return self\._call\("anime", id=p_id\)/);
  });

  it("says it could not read the SDK and exits 1 instead of listing operations as missing", async () => {
    const result = await runAdapt({ ir, positionals: ["jikanpy"], fromDir: join(FIX, "jikanpy", "jikanpy"), projectRoot: tempDir("lockstep-adapt-jikan-") });
    expect(result.runs[0]!.coverage.readable).toMatchObject({ routed: 0, verdict: "unreadable" });
    expect(result.stdout).not.toMatch(/missing from the SDK/);
    expect(result.stdout).toMatch(/0 of 1 operations mapped by route/);
    expect(result.stderr).toMatch(/could not read this SDK/);
    expect(result.exitCode).toBe(1);
  });
});
