import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { answerKeyFromManifest, answerKeysOf, generatorFromFingerprint, generatorOf } from "../src/read/inputs.js";
import type { GeneratorFingerprint, Manifest } from "../src/read/pr2-seam.js";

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
      kind: "endpoint-table",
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

describe("the adapters on a local folder", () => {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-inputs-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("read a folder as hand-written and with no key until PR 2's readers are merged, and never throw", async () => {
    writeFileSync(join(dir, ".stats.yml"), "configured_endpoints: 3\n");
    expect(await generatorOf(dir)).toBeUndefined();
    expect(await answerKeysOf(dir, undefined)).toEqual([]);
    expect(await generatorOf(join(dir, "missing"))).toBeUndefined();
    expect(await answerKeysOf(join(dir, "missing"), { name: "stainless", evidence: [] })).toEqual([]);
  });
});
