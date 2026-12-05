// The vectors runner end to end: the loader's rules, the schema file in step with src/vectors/types.ts, and
// runVectors against the legacy kits generated from the seed spec, through the kernel hosts, over real sockets
// to the recording server. A package root of its own keeps these tests off the catalog the vector authors write.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { defaultRuntime } from "../src/runtime/bootstrap.js";
import { loadVectors, vectorErrors, VectorLoadError } from "../src/vectors/load.js";
import { runPure } from "../src/vectors/pure.js";
import { callTimeoutMs, runVectors, substituteSecond } from "../src/vectors/run.js";
import { loadContract } from "../src/emit/contract.js";
import { credentialsFor, descriptorsLock } from "../src/vectors/subjects.js";
import type { Vector } from "../src/vectors/types.js";

const SEED_IDS = ["auth/seed-bearer-sent", "decode/seed-unknown-fields-kept", "errors/seed-404-not-found", "pagination/seed-cursor-two-pages", "retry/seed-get-503-503-200"];
const roots: string[] = [];

/** A package root with the contract, the seed spec, the five seed vectors and the extra vector files named. */
function vectorRoot(extra: Record<string, unknown> = {}): string {
  const repo = resolve(".");
  const root = mkdtempSync(join(tmpdir(), "vector-root-"));
  roots.push(root);
  mkdirSync(join(root, "runtime/vectors/specs"), { recursive: true });
  for (const file of ["contract.json", "VERSION"]) symlinkSync(join(repo, "runtime", file), join(root, "runtime", file));
  symlinkSync(join(repo, "runtime/vectors/specs/seed.yaml"), join(root, "runtime/vectors/specs/seed.yaml"));
  symlinkSync(join(repo, "runtime/vectors/seed"), join(root, "runtime/vectors/seed"));
  for (const [path, value] of Object.entries(extra)) {
    const file = join(root, "runtime/vectors", path);
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
  }
  return root;
}

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const seedVector = (): Vector => JSON.parse(readFileSync("runtime/vectors/seed/retry-get-503-503-200.json", "utf8")) as Vector;

describe("loadVectors", () => {
  it("loads the seed vectors sorted by id, and every vector in the repo", () => {
    expect(loadVectors(vectorRoot()).map((vector) => vector.id)).toEqual(SEED_IDS);
    const all = loadVectors(resolve("."));
    expect(new Set(all.map((vector) => vector.id)).size).toBe(all.length);
    expect(all.map((vector) => vector.id)).toEqual(expect.arrayContaining(SEED_IDS));
  });

  it("reads one vector, an array or { vectors } per file, and filters by area and id", () => {
    const one = { ...seedVector(), id: "retry/one" };
    const root = vectorRoot({ "extra/one.json": one, "extra/many.json": [{ ...one, id: "retry/two" }], "extra/wrapped.json": { vectors: [{ ...one, id: "errors/three", area: "errors" }] } });
    expect(loadVectors(root, { areas: ["retry"] }).map((vector) => vector.id)).toEqual(["retry/one", "retry/seed-get-503-503-200", "retry/two"]);
    expect(loadVectors(root, { ids: ["errors/three"] }).map((vector) => vector.id)).toEqual(["errors/three"]);
    expect(() => loadVectors(root, { ids: ["retry/none"] })).toThrow("no vector with id retry/none");
  });

  it("refuses a duplicate id, a missing spec, a wrong area and an unknown field, naming the file", () => {
    const base = seedVector();
    const root = vectorRoot({
      "bad/dup.json": base,
      "bad/spec.json": { ...base, id: "retry/no-spec", spec: "absent" },
      "bad/area.json": { ...base, id: "errors/wrong-area" },
      "bad/field.json": { ...base, id: "retry/field", expected: {} },
    });
    let message = "";
    try {
      loadVectors(root);
    } catch (error) {
      expect(error).toBeInstanceOf(VectorLoadError);
      message = (error as Error).message;
    }
    expect(message).toContain("runtime/vectors/seed/retry-get-503-503-200.json: retry/seed-get-503-503-200 is also defined in runtime/vectors/bad/dup.json");
    expect(message).toContain("runtime/vectors/bad/spec.json: retry/no-spec: no fixture spec absent under runtime/vectors/specs");
    expect(message).toContain("errors/wrong-area: id must start with its area retry/");
    expect(message).toContain("retry/field: expected is not a vector field");
  });

  it("checks the script and the expectation shape", () => {
    const base = seedVector();
    expect(vectorErrors(base)).toEqual([]);
    expect(vectorErrors({ ...base, script: { steps: [{ match: {}, respond: [] }] } }).join("\n")).toContain("script");
    expect(vectorErrors({ ...base, expect: { error: { kind: "teapot" } } }).join("\n")).toContain("expect.error.kind must be one of");
    expect(vectorErrors({ ...base, expect: { requests: [{ headers: { Authorization: "x" } }] } }).join("\n")).toContain("names must be lower case");
    expect(vectorErrors({ ...base, targets: ["rust"] }).join("\n")).toContain("targets must list some of");
  });
});

describe("runtime/vectors/schema.json", () => {
  it("is what scripts/pr6/vectors-schema.mjs writes from src/vectors/types.ts", () => {
    const run = spawnSync(process.execPath, ["scripts/pr6/vectors-schema.mjs", "--check"], { encoding: "utf8" });
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    const schema = JSON.parse(readFileSync("runtime/vectors/schema.json", "utf8")) as { $defs: Record<string, { required?: string[] }> };
    expect(schema.$defs.Vector?.required).toEqual(["id", "area", "title", "spec", "opKey", "call", "script", "expect"]);
    expect(schema.$defs.PureCase?.required).toEqual(["id", "kind", "input", "expect"]);
  });
});

describe("runner helpers", () => {
  it("spells neutral credentials per target and substitutes the second origin in every string", () => {
    expect(credentialsFor("python-async", { apiKey: "k", bearerToken: "t" })).toEqual({ api_key: "k", bearer_token: "t" });
    expect(credentialsFor("go", { apiKey: "k" })).toEqual({ apiKey: "k" });
    expect(substituteSecond({ steps: [{ respond: [{ headers: { location: "{{second}}/v1/x" } }] }] }, "http://127.0.0.1:9")).toEqual({ steps: [{ respond: [{ headers: { location: "http://127.0.0.1:9/v1/x" } }] }] });
  });

  it("gives a call more time than the contract's Retry-After cap, so a capped wait can land", () => {
    const contract = loadContract(resolve("."));
    expect(callTimeoutMs(contract)).toBeGreaterThan(contract.retry.retryAfterCapMs);
  });

  it("exports the seed spec's descriptors for all three SDK targets", () => {
    const lock = descriptorsLock(vectorRoot(), ["seed"]);
    expect(lock.schema).toBe("lockstep.descriptors/v1");
    expect(Object.keys(lock.specs.seed ?? {}).sort()).toEqual(["go", "python", "ts"]);
    expect(lock.specs.seed?.ts?.operations["GET /v1/items"]?.page?.step).toMatchObject({ kind: "cursor", param: { in: "query", name: "cursor" } });
    expect(lock.specs.seed?.go?.constants.slug).toBeTruthy();
  });
});

describe("runVectors on the legacy kits", () => {
  const cacheDir = mkdtempSync(join(tmpdir(), "vector-cache-"));
  roots.push(cacheDir);
  const spawn = defaultRuntime().spawn;

  it("runs the seed vectors on all four targets and fails a vector whose expectation the kit does not meet", async () => {
    const wrong = { ...seedVector(), id: "retry/seed-wrong-attempts", title: "Expects two attempts where the kit makes three.", expect: { attempts: 2 } };
    const root = vectorRoot({ "extra/wrong.json": wrong });
    const run = await runVectors({ subject: "kit", targets: ["ts", "python", "python-async", "go"], mint: ["never"], areas: ["retry"], cacheDir, packageRootDir: root, spawn });
    expect(run.hostErrors).toEqual([]);
    const rows = run.results.map((row) => `${row.id} ${row.target} ${row.status}${row.diffs.length ? ` ${row.diffs.join("; ")}` : ""}`);
    const go = spawn.which("go") ? "pass" : "skipped";
    const python = spawn.which("uv") ? "pass" : "skipped";
    expect(rows).toEqual([
      "retry/seed-get-503-503-200 ts pass",
      `retry/seed-get-503-503-200 python ${python}`,
      `retry/seed-get-503-503-200 python-async ${python}`,
      `retry/seed-get-503-503-200 go ${go}`,
      "retry/seed-wrong-attempts ts fail attempts: expected 2, got 3",
      ...(python === "pass" ? ["retry/seed-wrong-attempts python fail attempts: expected 2, got 3", "retry/seed-wrong-attempts python-async fail attempts: expected 2, got 3"] : ["retry/seed-wrong-attempts python skipped", "retry/seed-wrong-attempts python-async skipped"]),
      go === "pass" ? "retry/seed-wrong-attempts go fail attempts: expected 2, got 3" : "retry/seed-wrong-attempts go skipped",
    ]);
    expect(run.totals.ts).toEqual({ pass: 1, fail: 1, skipped: 0 });
  }, 300_000);

  it("runs every seed vector on TypeScript in both mint modes, sharing one kit folder when the bytes match", async () => {
    const run = await runVectors({ subject: "kit", targets: ["ts"], mint: ["never", "when-declared"], cacheDir, packageRootDir: vectorRoot(), spawn });
    expect(run.results.filter((row) => row.status !== "pass").map((row) => `${row.id} ${row.mint}: ${row.diffs.join("; ")}`)).toEqual([]);
    expect(run.results).toHaveLength(SEED_IDS.length * 2);
  }, 120_000);

  it("skips the pure cases with the reason when there are none or a runtime has no pure entry", async () => {
    const none = await runPure({ targets: ["ts"], packageRootDir: vectorRoot(), spawn });
    expect(none.map((row) => [row.id, row.status, row.why])).toEqual([["pure/ts", "skipped", "no pure case files under runtime/vectors/pure"]]);
    const root = vectorRoot({ "pure/query.json": [] });
    const missing = await runPure({ targets: ["ts", "go"], packageRootDir: root, spawn });
    expect(missing.map((row) => [row.id, row.status, row.why])).toEqual([
      ["pure/ts", "skipped", "the ts pure entry runtime/ts/test/pure-vectors.test.ts is not built yet"],
      ["pure/go", "skipped", "the go pure entry runtime/go/internal/runtime/pure_vectors_test.go is not built yet"],
    ]);
  });

  it("skips a runtime subject whose host is not built, with the reason", async () => {
    const run = await runVectors({ subject: "runtime", targets: ["ts", "go"], mint: ["never"], ids: ["retry/seed-get-503-503-200"], cacheDir, packageRootDir: vectorRoot(), spawn });
    expect(run.results.map((row) => [row.target, row.status, row.why])).toEqual([
      ["ts", "skipped", "the ts runtime host runtime/ts/test/vector-host.ts is not built yet: ts skipped"],
      ["go", "skipped", expect.stringMatching(/go runtime host runtime\/go\/cmd\/vectorhost is not built yet|go is not on the PATH/)],
    ]);
  });

  it("runs the seed vectors on the three runtime hosts in this repo, and their pure entries", async () => {
    const root = resolve(".");
    const targets = ["ts", "python", "python-async", "go"] as const;
    const run = await runVectors({ subject: "runtime", targets: [...targets], mint: ["never"], ids: SEED_IDS, cacheDir, packageRootDir: root, spawn });
    expect(run.hostErrors).toEqual([]);
    const toolchain = { ts: true, python: Boolean(spawn.which("uv")), "python-async": Boolean(spawn.which("uv")), go: Boolean(spawn.which("go")) };
    for (const target of targets) {
      const rows = run.results.filter((row) => row.target === target);
      expect(rows).toHaveLength(SEED_IDS.length);
      const expected = toolchain[target] ? "pass" : "skipped";
      expect(rows.filter((row) => row.status !== expected).map((row) => `${row.id}: ${row.diffs.join("; ")}`)).toEqual([]);
    }
    const pure = await runPure({ targets: ["ts", "python", "go"], packageRootDir: root, spawn });
    expect(pure.map((row) => [row.id, row.status])).toEqual([
      ["pure/ts", "pass"],
      ["pure/python", toolchain.python ? "pass" : "skipped"],
      ["pure/go", toolchain.go ? "pass" : "skipped"],
    ]);
  }, 300_000);
});
