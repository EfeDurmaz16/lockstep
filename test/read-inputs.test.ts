import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { answerKeyFromManifest, answerKeysOf, generatorFromFingerprint, generatorOf, inputsOf } from "../src/read/inputs.js";
import type { GeneratorFingerprint } from "../src/read/dialects/fingerprint.js";
import type { Manifest } from "../src/read/manifests/index.js";

function fingerprint(generator: GeneratorFingerprint["generator"], confidence: GeneratorFingerprint["confidence"], version?: string): GeneratorFingerprint {
  return {
    generator,
    confidence,
    ...(version ? { version } : {}),
    markers: [
      { marker: ".stats.yml", path: ".stats.yml", line: 1 },
      { marker: "header", path: "src/client.ts" },
    ],
    also: [],
  };
}

function manifest(kind: Manifest["kind"], fields: Partial<Manifest>): Manifest {
  return { kind, file: `${kind}.txt`, link: `https://github.com/o/r/blob/s/${kind}.txt`, at: {}, ...fields };
}

describe("generatorOf adapter", () => {
  it("maps PR 2's generator ids onto PR 4's, with version and marker evidence", () => {
    expect(generatorFromFingerprint(fingerprint("stainless", "certain", "0.1.0"))).toEqual({
      name: "stainless",
      version: "0.1.0",
      evidence: [
        { file: ".stats.yml", line: 1 },
        { file: "src/client.ts", line: 1 },
      ],
    });
    expect(generatorFromFingerprint(fingerprint("castiron", "likely"))?.name).toBe("castiron");
  });

  it("gives unknown for a generator PR 4 has no id for, and nothing when no generator was found", () => {
    for (const id of ["liblab", "sideko", "konfig", "smithy", "box-codegen", "in-house", "unknown"] as const) expect(generatorFromFingerprint(fingerprint(id, "likely"))?.name).toBe("unknown");
    expect(generatorFromFingerprint(fingerprint("none", "none"))).toBeUndefined();
    expect(generatorFromFingerprint(fingerprint("fern", "none"))).toBeUndefined();
  });
});

describe("answerKeysOf adapter", () => {
  it("turns manifest rows into answer-key rows: verbs upper case, unknown verbs dropped, duplicates once", () => {
    const key = answerKeyFromManifest(
      manifest("apimd", {
        operations: [
          { verb: "get", path: "/files", operationId: "listFiles" },
          { verb: "GET", path: "/files" },
          { verb: "post", path: "/files/{file_id}/content" },
          { verb: "trace", path: "/debug" },
          { verb: "get", path: " " },
        ],
      }),
    );
    expect(key).toEqual({
      kind: "method-reference",
      source: "apimd.txt",
      operations: [
        { verb: "GET", path: "/files", operationId: "listFiles" },
        { verb: "POST", path: "/files/{file_id}/content" },
      ],
    });
  });

  it("maps each manifest kind to an answer-key kind", () => {
    const row = { operations: [{ verb: "GET", path: "/x" }] };
    expect(answerKeyFromManifest(manifest("embedded-spec", row))?.kind).toBe("embedded-spec");
    expect(answerKeyFromManifest(manifest("apimd", row))?.kind).toBe("method-reference");
    expect(answerKeyFromManifest(manifest("readme-table", row))?.kind).toBe("endpoint-table");
    expect(answerKeyFromManifest(manifest("fern-reference", row))?.kind).toBe("method-reference");
    expect(answerKeyFromManifest(manifest("stats", row))?.kind).toBe("stats-file");
  });

  it("gives a stats-file key with a count for a manifest that states only an endpoint count", () => {
    expect(answerKeyFromManifest(manifest("stats", { endpointCount: 2832, specHash: "abc" }))).toEqual({ kind: "stats-file", source: "stats.txt", operations: [], count: 2832 });
  });

  it("counts a method list without verbs and paths, and gives no key for a manifest with neither", () => {
    expect(answerKeyFromManifest(manifest("fern-reference", { operations: [{ verb: "", path: "" }, { verb: "", path: "" }] }))).toEqual({ kind: "method-reference", source: "fern-reference.txt", operations: [], count: 2 });
    expect(answerKeyFromManifest(manifest("gen-lock", { specHash: "abc", generatorVersion: "2.4.9" }))).toBeUndefined();
  });
});

describe("the adapters on a local folder, through PR 2's detector and manifest readers", () => {
  const FIX = resolve("test/fixtures/read/inputs");
  const dir = mkdtempSync(join(tmpdir(), "lockstep-inputs-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("finds a generator header in a published build whose smallest files are re-export stubs and declarations", async () => {
    // openai 7.57.0 on npm: no .stats.yml, and every substantial .js file starts with the Castiron header, but the
    // files a header sample takes first (the smallest) are one-line re-exports and .d.ts files with no header.
    const build = mkdtempSync(join(tmpdir(), "lockstep-inputs-npm-"));
    try {
      writeFileSync(join(build, "package.json"), JSON.stringify({ name: "acme", main: "index.js" }));
      const header = '"use strict";\n// File generated from our OpenAPI spec by Castiron. See CONTRIBUTING.md for details.\n';
      for (const name of ["files", "models", "batches", "uploads"]) {
        writeFileSync(join(build, `${name}.js`), `${header}${"class X { list() { return this._client.getAPIList('/x'); } }\n".repeat(40)}`);
        writeFileSync(join(build, `${name}.d.ts`), "export declare class X {}\n");
        writeFileSync(join(build, `${name}-stub.js`), `export * from "./${name}.js";\n`);
      }
      const generator = await generatorOf(build);
      expect(generator?.name).toBe("castiron");
      expect((await inputsOf(build)).generator?.name).toBe("castiron");
    } finally {
      rmSync(build, { recursive: true, force: true });
    }
  });

  it("reads a Stainless .stats.yml as a count and api.md as rows", async () => {
    const generator = await generatorOf(join(FIX, "stainless"));
    expect(generator).toEqual({ name: "stainless", evidence: [{ file: ".stats.yml", line: 1 }] });
    expect(await answerKeysOf(join(FIX, "stainless"), generator)).toEqual([
      { kind: "stats-file", source: ".stats.yml", operations: [], count: 3 },
      {
        kind: "method-reference",
        source: "api.md",
        operations: [
          { verb: "GET", path: "/files", operationId: "files.list" },
          { verb: "POST", path: "/files", operationId: "files.create" },
          { verb: "GET", path: "/files/{file_id}/content", operationId: "files.content" },
        ],
      },
    ]);
  });

  it("reads Speakeasy's version from gen.lock, which states no operations, and the verb and path rows of its embedded spec", async () => {
    const generator = await generatorOf(join(FIX, "speakeasy"));
    expect(generator).toMatchObject({ name: "speakeasy", version: "1.456.1" });
    expect(generator!.evidence.map((ref) => ref.file)).toContain(".speakeasy/gen.lock");
    expect(await answerKeysOf(join(FIX, "speakeasy"), generator)).toEqual([
      {
        kind: "embedded-spec",
        source: ".speakeasy/out.openapi.yaml",
        operations: [
          { verb: "GET", path: "/notes" },
          { verb: "POST", path: "/notes" },
          { verb: "DELETE", path: "/notes/{id}" },
        ],
      },
    ]);
  });

  it("reads OpenAPI Generator's VERSION file and the README endpoint table", async () => {
    const generator = await generatorOf(join(FIX, "openapi-generator"));
    expect(generator).toEqual({ name: "openapi-generator", version: "7.10.0", evidence: [{ file: ".openapi-generator/VERSION", line: 1 }] });
    expect(await answerKeysOf(join(FIX, "openapi-generator"), generator)).toEqual([
      {
        kind: "endpoint-table",
        source: "README.md",
        operations: [
          { verb: "GET", path: "/notes", operationId: "NotesApi.list_notes" },
          { verb: "POST", path: "/notes", operationId: "NotesApi.create_note" },
          { verb: "DELETE", path: "/notes/{id}", operationId: "NotesApi.delete_note" },
        ],
      },
    ]);
  });

  it("reads Fern's reference.md as a method reference with the routes it states", async () => {
    const generator = await generatorOf(join(FIX, "fern"));
    expect(generator).toEqual({ name: "fern", evidence: [{ file: ".fernignore", line: 1 }] });
    expect(await answerKeysOf(join(FIX, "fern"), generator)).toEqual([
      {
        kind: "method-reference",
        source: "reference.md",
        operations: [
          { verb: "GET", path: "/v1/history", operationId: "history.list" },
          { verb: "GET", path: "/v1/history/{history_item_id}", operationId: "history.get" },
        ],
      },
    ]);
  });

  it("gives the same answer from inputsOf, over one listing", async () => {
    for (const name of ["stainless", "speakeasy", "openapi-generator", "fern", "hand-written"]) {
      const root = join(FIX, name);
      const generator = await generatorOf(root);
      expect(await inputsOf(root)).toEqual({ generator, answerKeys: await answerKeysOf(root, generator) });
    }
  });

  it("reads a hand-written folder as no generator and no key, detects for itself when handed no generator, and never throws", async () => {
    expect(await generatorOf(join(FIX, "hand-written"))).toBeUndefined();
    expect(await answerKeysOf(join(FIX, "hand-written"), undefined)).toEqual([]);
    expect(await answerKeysOf(join(FIX, "stainless"), undefined)).toHaveLength(2);
    // The marker names Stainless; a count that is not a number states no key.
    writeFileSync(join(dir, ".stats.yml"), "configured_endpoints: nope\n");
    const generator = await generatorOf(dir);
    expect(generator?.name).toBe("stainless");
    expect(await answerKeysOf(dir, generator)).toEqual([]);
    expect(await generatorOf(join(dir, "missing"))).toBeUndefined();
    expect(await answerKeysOf(join(dir, "missing"), { name: "stainless", evidence: [] })).toEqual([]);
    expect(await inputsOf(join(dir, "missing"))).toEqual({ generator: undefined, answerKeys: [] });
  });
});
