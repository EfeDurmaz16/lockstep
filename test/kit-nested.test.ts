// Nested-default kits (fix-review of PR 3): the inputs `lockstep generate` resolves for a folder with no project
// file and no lock (nested names with deprecated flat aliases, owner hints read), generated, written, strict-
// compiled, generated again and verified. One trap fixture per way a nested kit broke on a pinned real spec:
// OpenAI (a declared stream's namespace and its siblings' chain), Bajaj Allianz (an operation-id member and a
// nested root on the client), Square (a flat alias and a child namespace accessor), Adyen Management (an alias
// the second generate dropped), Whop and DigitalOcean (a pager over a row type that spans lines, and the Go
// example stub's route order), plus the three-deep mailroom trap. A generation that fails writes nothing.
//
// LOCKSTEP_NESTED_SPECS=<JSON file of id to spec path> (baseline/specs53.json) runs the same loop through the
// built CLI on real specs, one test per spec; LOCKSTEP_NESTED_SPEC=<id> picks one. It prints how many ran.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { BindError } from "../src/client/bind.js";
import type { ClientModel } from "../src/client/model.js";
import { runKitGates, tscErrors } from "../src/emit/gates.js";
import { createRuntimeContext } from "../src/runtime/index.js";
import { graphOfView, legacyApi } from "../src/graph/legacy.js";
import { generateKit, writeKit, type GeneratedKit } from "../src/kit/generate.js";
import { resolveInputs } from "../src/kit/inputs.js";
import { verifyKit } from "../src/kit/verify.js";
import { listAll, MODERN, startKit } from "./fixtures/kit-mcp/client.js";

const FIXTURES = [
  "test/fixtures/nested-kits/stream-chain.yaml",
  "test/fixtures/nested-kits/root-id-collision.yaml",
  "test/fixtures/nested-kits/alias-accessor.yaml",
  "test/fixtures/nested-kits/alias-fixed-point.yaml",
  "test/fixtures/traps-pr3/nested-resources.yaml",
  "test/fixtures/nested-kits/multiline-pager.yaml",
  "test/fixtures/nested-kits/go-stub-routes.yaml",
  // The owner-hint slices, read with owner hints on as the product inputs read them.
  "test/fixtures/hints/openai-slice.json",
  "test/fixtures/hints/polar-slice.json",
  "test/fixtures/hints/cloudflare-slice.json",
] as const;
const CLI = resolve("dist/src/cli.js");
const dirs: string[] = [];

function scratch(name: string): string {
  const dir = mkdtempSync(join(tmpdir(), `lockstep-kit-nested-${name}-`));
  dirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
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
  if (existsSync(dir)) walk(dir);
  return out;
}

/** One `lockstep generate <spec> --out <kit>` with no project file: resolveInputs reads the kit's own lock. */
function generateInto(kit: string, spec: string): { kit: GeneratedKit; written: string[] } {
  const text = readFileSync(spec, "utf8");
  const view = legacyApi(spec, { text });
  const inputs = resolveInputs(kit, { cwd: kit, project: null, specOverride: spec, specText: text });
  const generated = generateKit(graphOfView(view), inputs, { view });
  return { kit: generated, written: writeKit(generated, kit).written };
}

function operation(model: ClientModel, key: string) {
  const found = model.operations.get(key as never);
  if (!found) throw new Error(`no operation ${key}`);
  return found;
}

describe("a nested kit from the product inputs", () => {
  for (const spec of FIXTURES) {
    it(`${spec}: strict-compiles, regenerates unchanged and verifies`, async () => {
      const kit = scratch("fixture");
      const first = generateInto(kit, spec);
      // The nesting traps must nest; the pager trap is too small to (the planner's flat fallback).
      if (/nested-kits\/(stream|root|alias)|nested-resources/.test(spec)) expect(first.kit.model.style.nesting).toBe("nested");
      // generate's TypeScript gate: the kit's own strict tsc and the kit surfaces' compile.
      const compile = await runKitGates(kit, first.kit.model.identity, { level: "offline", spawn: createRuntimeContext().spawn, targets: ["ts"] });
      expect(tscErrors(compile).map((error) => `${error.file}: ${error.message}`)).toEqual([]);
      expect(compile.map((outcome) => [outcome.id, outcome.ok, outcome.skipped])).toEqual([["tsc-strict", true, undefined], ["kit-surfaces", true, undefined]]);
      const before = tree(kit);
      const second = generateInto(kit, spec);
      expect(second.written).toEqual([]);
      expect(tree(kit)).toEqual(before);
      const report = verifyKit({ kitDir: kit, cwd: kit, specOverride: spec });
      expect(report.rows).toEqual([]);
      expect(report.ok).toBe(true);
    });
  }

  // The legacy server's chain and flat-namespace selectors (`--toolsets chat.completions`, `chatCompletions`) went
  // with dist/mcp-server.mjs: a contract tool's toolset is the first segment of its resource (design-pr7 section
  // 6), so the top resource selects the nested chain and any other selector is refused with the toolsets that exist.
  it("lists a nested resource's tools under its top resource's toolset (OpenAI)", async () => {
    const kit = scratch("toolsets");
    const { kit: generated } = generateInto(kit, FIXTURES[0]);
    const bin = join(kit, "bin", readdirSync(join(kit, "bin")).find((entry) => entry.endsWith("-mcp.mjs"))!);
    const expected = ["GET /chat/completions", "POST /chat/completions", "GET /chat/completions/{completion_id}"].map((key) => operation(generated.model, key).names.mcp!.path.at(-1)!).sort();
    const env = { HOME: join(kit, "home") };
    const client = await startKit(bin, { version: MODERN, args: ["--toolsets", "chat"], env });
    try {
      const names = (await listAll(client)).map((tool) => String(tool.name)).sort();
      expect(names.filter((name) => expected.includes(name))).toEqual(expected);
    } finally {
      await client.close();
    }
    for (const selector of ["chat.completions", "chatCompletions"]) {
      const run = spawnSync(process.execPath, [bin, "--toolsets", selector], { encoding: "utf8", input: "", env: { PATH: process.env.PATH ?? "", ...env }, timeout: 20_000 });
      expect(run.status, run.stderr).not.toBe(0);
      const failed = JSON.parse(run.stderr.trim().split("\n").at(-1)!) as { event: string; reason: string; message: string };
      expect(failed).toMatchObject({ event: "start-failed", reason: "usage" });
      expect(failed.message).toContain(`the toolset "${selector}" has no tools`);
      expect(failed.message).toMatch(/the toolsets are .*\bchat\b/);
    }
  });

  it("reaches a declared stream through the chain its siblings use (OpenAI)", () => {
    const { kit } = generateInto(scratch("stream"), FIXTURES[0]);
    for (const key of ["GET /chat/completions", "POST /chat/completions", "GET /chat/completions/{completion_id}"]) {
      expect(operation(kit.model, key).resource).toEqual(["chat", "completions"]);
    }
    expect(operation(kit.model, "POST /chat/completions").names.ts!.path).toEqual(["chat", "completions", "create"]);
  });

  it("keeps an operation-id member off a nested root the client holds (Bajaj Allianz)", async () => {
    const kit = scratch("root");
    const { kit: generated } = generateInto(kit, FIXTURES[1]);
    // `client.cripc` is the nested root; no operation takes that name as a client-level member.
    expect([...generated.model.operations.values()].filter((row) => row.names.ts?.path.length === 1 && row.names.ts.path[0] === "cripc")).toEqual([]);
    const mod = (await import(pathToFileURL(join(kit, "sdk", "index.ts")).href)) as Record<string, unknown>;
    const Client = Object.entries(mod).find(([name, value]) => name.endsWith("Client") && typeof value === "function")![1] as new (options: Record<string, unknown>) => Record<string, unknown>;
    const root = new Client({ baseUrl: "http://127.0.0.1:9", apiKey: "k" }).cripc;
    expect(typeof root).toBe("object");
  });

  it("drops a flat alias a child namespace accessor already holds, on every target (Square)", () => {
    const { kit } = generateInto(scratch("alias"), FIXTURES[2]);
    const nested = operation(kit.model, "POST /v2/inventory/changes/batch-retrieve");
    expect(nested.names.ts!.path).toEqual(["inventory", "changes", "batchRetrieve"]);
    // inventory.batchRetrieveChanges is the accessor of POST /v2/inventory/batch-retrieve-changes's namespace.
    expect(operation(kit.model, "POST /v2/inventory/batch-retrieve-changes").names.ts!.path.slice(0, 2)).toEqual(["inventory", "batchRetrieveChanges"]);
    expect(nested.names.ts!.aliases).toBeUndefined();
    expect(nested.names.python!.aliases).toBeUndefined();
    // The CLI does not take the dropped `inventory batch-retrieve-changes` either. Under the standard tree (D6) it
    // keeps the flat `<group> <command>` the operation ran as before the tree, which no command or group owns.
    expect(nested.names.cli!.path).toEqual(["inventory", "changes", "batch-retrieve"]);
    expect(nested.names.cli!.aliases).toEqual([["inventory-changes", "batch-retrieve"]]);
  });

  it("plans the same aliases with and without the kit's own lock (Adyen Management)", () => {
    const kit = scratch("fixed");
    const first = generateInto(kit, FIXTURES[3]).kit.model;
    const second = generateInto(kit, FIXTURES[3]).kit.model;
    const aliases = (model: ClientModel) => [...model.operations.values()].map((row) => [row.key, row.names.ts?.aliases ?? null, row.names.python?.aliases ?? null]);
    expect(aliases(second)).toEqual(aliases(first));
    // A one-segment name is not nested, so it keeps no flat alias whatever the flat solve spells.
    const post = operation(first, "POST /companies/{companyId}/campaignManagement");
    expect(post.resource).toEqual(["companies"]);
    expect(post.names.ts!.aliases).toBeUndefined();
  });

  it.skipIf(spawnSync("go", ["version"]).status !== 0)("passes its own Go tests when a literal route sits beside a templated one (Whop)", () => {
    // The shared Go example stub that had to order /api_keys/permissions before /api_keys/{id} is gone with the
    // legacy emitter (d); each native resource test stubs its own route. The behavior that stays: the kit's Go
    // tests, permissions included, pass.
    const kit = scratch("go-stub");
    generateInto(kit, FIXTURES[6]);
    expect(existsSync(join(kit, "go", "lockstep_api_keys_permissions_test.go"))).toBe(true);
    const run = spawnSync("go", ["test", "./..."], { cwd: join(kit, "go"), encoding: "utf8" });
    expect(run.status, `${run.stdout}${run.stderr}`).toBe(0);
  }, 180_000);

  it("writes nothing when a generation fails after its first files render", () => {
    const kit = scratch("bind");
    const { kit: generated } = generateInto(kit, FIXTURES[0]);
    const before = tree(kit);
    // A kit whose groups render a few files and then fail the way bind does.
    const failing: GeneratedKit = {
      ...generated,
      files: function* () {
        let count = 0;
        for (const file of generated.files()) {
          yield { path: file.path, text: () => `${file.text()}\n// changed` };
          count += 1;
          if (count === 5) throw new BindError([{ target: "ts", key: "GET /x" as never, planned: "x get", kind: "missing" }]);
        }
      },
    };
    expect(() => writeKit(failing, kit)).toThrow(BindError);
    expect(tree(kit)).toEqual(before);
    const fresh = scratch("bind-empty");
    expect(() => writeKit(failing, fresh)).toThrow(BindError);
    expect(tree(fresh).size).toBe(0);
  });

  it("removes the ir.json an older kit's manifest lists, and keeps one the manifest does not know", () => {
    const kit = scratch("retired");
    generateInto(kit, FIXTURES[4]);
    const manifestPath = join(kit, "artifact-manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { files: Array<{ path: string; bytes: number; sha256: string }> };
    const stale = '{"name":"old"}\n';
    writeFileSync(join(kit, "ir.json"), stale);
    manifest.files = [...manifest.files, { path: "ir.json", bytes: Buffer.byteLength(stale), sha256: createHash("sha256").update(stale).digest("hex") }].sort((a, b) => (a.path < b.path ? -1 : 1));
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    generateInto(kit, FIXTURES[4]);
    expect(existsSync(join(kit, "ir.json"))).toBe(false);
    // An ir.json the folder's manifest does not list is the user's file, and stays.
    writeFileSync(join(kit, "ir.json"), stale);
    generateInto(kit, FIXTURES[4]);
    expect(readFileSync(join(kit, "ir.json"), "utf8")).toBe(stale);
  });
});

const listFile = process.env.LOCKSTEP_NESTED_SPECS;
const only = process.env.LOCKSTEP_NESTED_SPEC;
const corpus: Array<[string, string]> = listFile && existsSync(listFile)
  ? Object.entries(JSON.parse(readFileSync(listFile, "utf8")) as Record<string, string>).filter(([id, path]) => (!only || id === only) && existsSync(path))
  : [];

describe.runIf(corpus.length > 0)("real pinned specs through `lockstep generate` (opt-in)", () => {
  process.stdout.write(`kit-nested: ${corpus.length} pinned spec${corpus.length === 1 ? "" : "s"} from ${listFile}\n`);
  const cwd = scratch("cwd");
  for (const [id, spec] of corpus) {
    it(`${id}: generates, regenerates unchanged and verifies`, { timeout: 900_000 }, () => {
      const kit = join(scratch(id), "kit");
      mkdirSync(kit, { recursive: true });
      const run = (...args: string[]) => spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: "utf8", maxBuffer: 1 << 28 });
      const first = run("generate", spec, "--out", kit, "--skip-go-gate");
      // Exit 1 is a gate (the strict typecheck); 2 and up are refusals and crashes, BindError included.
      expect(first.status, first.stderr).toBeLessThan(2);
      const compile = /strict typecheck (clean|FAILED[^\n]*)/.exec(first.stdout)?.[1] ?? "not run";
      const second = run("generate", spec, "--out", kit, "--skip-go-gate");
      expect(second.status, second.stderr).toBe(first.status);
      const unchanged = /^wrote (\d+) files to .*\((\d+) unchanged\)/m.exec(second.stdout);
      expect(unchanged?.[1], second.stdout).toBe(unchanged?.[2]);
      const verify = run("verify", spec, "--out", kit);
      expect(verify.status, verify.stdout + verify.stderr).toBe(0);
      process.stdout.write(`kit-nested ${id}: ${compile}, second generate ${unchanged?.[1]} unchanged, verify ok\n`);
    });
  }
});
