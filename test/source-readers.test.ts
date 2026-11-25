// The spec readers outside the compiler read documents through the loader (design-pr3 2.1, G4.12, AR-23):
// the raw oracle, the OpenAPI inventory, spec discovery and the stub marker parse with src/source and
// never with their own JSON or YAML call. The raw oracle still decides what the document means by itself.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { inventorySpec } from "../src/openapi-inventory.js";
import { loadRawSpec } from "../src/raw-oracle.js";
import { parseSpecText } from "../src/source/document.js";
import { loadApi } from "../src/source/load.js";
import { discoverSpec } from "../src/spec-discovery.js";
import { specTextIsStub } from "../src/stub.js";

const MULTIFILE = resolve("test/fixtures/multifile/openapi.yaml");
const ESCAPE = resolve("test/fixtures/multifile/escape.yaml");
const scratch = mkdtempSync(join(tmpdir(), "lockstep-source-readers-"));

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe("the raw oracle reads the document the loader reads", () => {
  it("gets the bundled document with the overlay applied, as loadApi builds it", () => {
    expect(loadRawSpec(MULTIFILE)).toEqual(loadApi(MULTIFILE).root);
    const overlay = { servers: ["https://api.example.test/v1"], operationIds: { "GET /widgets/{id}": "fetchWidget" } };
    const read = loadRawSpec(MULTIFILE, overlay) as { paths: Record<string, { get: { operationId: string } }> };
    expect(read).toEqual(loadApi(MULTIFILE, { overlay }).root);
    expect(read.paths["/widgets/{id}"]!.get.operationId).toBe("fetchWidget");
    // The sibling files were inlined: no relative $ref is left in the document the oracle judges.
    expect(JSON.stringify(read)).not.toContain("./schemas/widget.yaml");
  });

  it("bundles a URL spec only from the remote documents --fetch-refs read", () => {
    const text = readFileSync(MULTIFILE, "utf8");
    // A URL has no sibling files: nothing on disk is read next to it.
    const fromUrl = loadRawSpec("https://specs.example.test/openapi.yaml", undefined, undefined, text) as { paths: Record<string, unknown> };
    expect(JSON.stringify(fromUrl)).toContain("./schemas/widget.yaml");
    expect(fromUrl).toEqual(parseSpecText(text));
  });

  it("judges a document the loader refuses as written, and answers undefined for anything that is not OpenAPI", () => {
    // A ref that leaves the spec folder stays a ref; the oracle judges what the loader built.
    expect(loadRawSpec(ESCAPE)).toEqual(loadApi(ESCAPE).root);
    const listPaths = join(scratch, "list-paths.yaml");
    writeFileSync(listPaths, "openapi: 3.0.0\ninfo: { title: List, version: '1' }\npaths: []\n");
    expect(() => loadApi(listPaths)).toThrow(/paths must be an object/);
    expect(loadRawSpec(listPaths)).toEqual({ openapi: "3.0.0", info: { title: "List", version: "1" }, paths: [] });
    expect(loadRawSpec(resolve("package.json"))).toBeUndefined();
    expect(loadRawSpec(resolve("examples/linear/schema.graphql"))).toBeUndefined();
    const broken = join(scratch, "broken.yaml");
    writeFileSync(broken, "openapi: 3.0.0\npaths: [\n");
    expect(loadRawSpec(broken)).toBeUndefined();
  });
});

describe("the inventory counts the document as written", () => {
  it("parses with the loader's reader and does not bundle, so sibling-file refs stay refs", () => {
    const text = readFileSync(MULTIFILE, "utf8");
    const inventory = inventorySpec(text);
    expect(inventory.file_refs).toBe(2);
    expect(inventory.local_refs).toBe(0);
    expect(inventory.operations).toBe(1);
    // The same text as JSON counts the same.
    expect(inventorySpec(JSON.stringify(parseSpecText(text)))).toEqual(inventory);
  });
});

describe("discovery and the stub marker parse with the loader's reader", () => {
  it("reports the loader's parse error for a spec that does not parse", () => {
    const dir = mkdtempSync(join(scratch, "discover-"));
    const text = "openapi: 3.0.0\ninfo: { title: Broken, version: '1' }\npaths: [\n";
    writeFileSync(join(dir, "openapi.yaml"), text);
    const found = discoverSpec(dir);
    const candidate = found.broken.find((entry) => entry.path === join(dir, "openapi.yaml"));
    let message = "";
    try {
      parseSpecText(text);
    } catch (error) {
      message = (error as Error).message.split("\n")[0]!.trim().replace(/:$/, "");
    }
    expect(message).not.toBe("");
    expect(candidate?.parseError).toBe(message);
  });

  it("finds a JSON or YAML spec's title, operations and base URL", () => {
    const dir = mkdtempSync(join(scratch, "discover-"));
    writeFileSync(join(dir, "api.json"), JSON.stringify({ openapi: "3.1.0", info: { title: "Json Api", version: "1" }, servers: [{ url: "https://api.example.test/" }], paths: { "/a": { get: { responses: {} } } } }));
    const found = discoverSpec(dir);
    expect(found.chosen).toMatchObject({ title: "Json Api", operations: 1, baseUrl: "https://api.example.test" });
  });

  it("reads the stub marker from the parsed document, JSON or YAML, a byte order mark included", () => {
    expect(specTextIsStub('{"openapi":"3.0.0","info":{"title":"Customer API","x-lockstep-stub":true},"paths":{}}')).toBe("marker");
    expect(specTextIsStub("﻿openapi: 3.0.0\ninfo:\n  title: Customer API\n  x-lockstep-stub: true\npaths: {}\n")).toBe("marker");
    expect(specTextIsStub("openapi: 3.0.0\ninfo:\n  title: Real\n  description: 'x-lockstep-stub: true is how init marks a stub'\npaths: {}\n")).toBeUndefined();
  });
});

describe("no spec document is parsed outside the loader in these readers", () => {
  // The remaining parses in these files read other data, each named here (AR-23's list must stay empty).
  const allowed: Record<string, readonly string[]> = {
    "src/raw-oracle.ts": ["request.body", "package.json"],
    "src/openapi-inventory.ts": [],
    "src/spec-discovery.ts": [],
    "src/stub.ts": ["configPath.endsWith"],
    // The lock file itself is other data; the pinned spec bytes go through parseSpecTextStrict.
    "src/corpus-lock.ts": ["const raw = JSON.parse(text)"],
  };
  for (const [file, others] of Object.entries(allowed)) {
    it(`${file} calls no JSON or YAML parser on spec text`, () => {
      const text = readFileSync(resolve(file), "utf8");
      const calls = text.split("\n").filter((line) => /JSON\.parse\(|parseYaml\(|parseDocument\(/.test(line) && !line.trimStart().startsWith("*") && !line.trimStart().startsWith("//"));
      expect(calls.filter((line) => !others.some((other) => line.includes(other)))).toEqual([]);
      expect(calls).toHaveLength(others.length);
      expect(text).not.toMatch(/from "yaml"/);
    });
  }
});
