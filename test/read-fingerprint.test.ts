import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { localRepoView } from "../src/org/repo-view.js";
import { detectGenerator, MARKERS, type GeneratorId } from "../src/read/dialects/fingerprint.js";
import { ORG_FIXTURES } from "./fixtures/org/scripts.js";

const tree = (name: string) => localRepoView(join(ORG_FIXTURES, "markers", name));

// One fixture tree per generator of the marker table. The marker texts are the ones read from public repositories
// on 2026-11-18 (named next to each rule in fingerprint.ts), except liblab, Sideko and Konfig, which stay "likely".
const EXPECTED: Record<string, { confidence: "certain" | "likely"; version?: string; marker: string }> = {
  stainless: { confidence: "certain", marker: ".stats.yml" },
  castiron: { confidence: "certain", marker: ".castiron.stats.yml" },
  fern: { confidence: "certain", version: "2.6.3", marker: ".fernignore" },
  speakeasy: { confidence: "certain", version: "1.620.0", marker: ".speakeasy/gen.lock" },
  "openapi-generator": { confidence: "certain", version: "7.7.0", marker: ".openapi-generator/VERSION" },
  "swagger-codegen": { confidence: "certain", version: "2.4.41", marker: ".swagger-codegen/VERSION" },
  kiota: { confidence: "certain", version: "1.31.1", marker: "src/acme/kiota-lock.json" },
  "box-codegen": { confidence: "certain", marker: ".codegen.json" },
  apimatic: { confidence: "certain", marker: ".codegenignore" },
  "hey-api": { confidence: "certain", marker: "openapi-ts.config.mjs" },
  "oapi-codegen": { confidence: "certain", marker: "internal/types/codegen_cfg.yaml" },
  autorest: { confidence: "likely", version: "3.9.0", marker: "src/acme/operations/accounts.py" },
  "go-swagger": { confidence: "likely", marker: "client/forms/accounts.go" },
  ogen: { confidence: "likely", marker: "api/accounts.go" },
  smithy: { confidence: "likely", marker: "src/commands/accounts.ts" },
  stone: { confidence: "likely", marker: "lib/accounts.js" },
  "in-house": { confidence: "likely", marker: "acme/accounts.py" },
  liblab: { confidence: "likely", marker: "src/services/accounts.ts" },
  sideko: { confidence: "likely", marker: "acme/resources/accounts.py" },
  konfig: { confidence: "likely", marker: "acme/api/accounts.py" },
};

describe("generator fingerprint", () => {
  it("has a fixture for every generator in the marker table", () => {
    const inTable = new Set<GeneratorId>(MARKERS.map((rule) => rule.generator));
    expect([...inTable].sort()).toEqual(Object.keys(EXPECTED).sort());
  });

  for (const [generator, expected] of Object.entries(EXPECTED)) {
    it(`recognizes ${generator}`, async () => {
      const found = await detectGenerator(tree(generator));
      expect(found.generator).toBe(generator);
      expect(found.confidence).toBe(expected.confidence);
      expect(found.version).toBe(expected.version);
      expect(found.markers.map((hit) => hit.path)).toContain(expected.marker);
      expect(found.also).toEqual([]);
      if (expected.confidence === "likely") expect(found.markers.length).toBeGreaterThanOrEqual(3);
    });
  }

  it("names the line of a content marker", async () => {
    const found = await detectGenerator(tree("stainless"));
    expect(found.markers).toContainEqual({ marker: ".stats.yml", path: ".stats.yml", line: 1, text: "configured_endpoints: 12" });
  });

  it("calls a hand-written repository none, and ignores a marker inside a test fixture folder", async () => {
    expect(await detectGenerator(tree("hand-written"))).toEqual({ generator: "none", confidence: "none", markers: [], also: [] });
  });

  it("stops reading source heads once no header rule can reach its three files (the answer is the same)", async () => {
    const counted = (view: ReturnType<typeof tree>) => {
      const read: string[] = [];
      return { read, view: { ...view, list: () => view.list(), link: (path: string, line?: number) => view.link(path, line), read: (path: string, options?: { maxBytes?: number }) => (read.push(path), view.read(path, options)) } };
    };
    // Two source files cannot hold three generated headers: neither is read.
    const hand = counted(tree("hand-written"));
    expect(await detectGenerator(hand.view)).toEqual({ generator: "none", confidence: "none", markers: [], also: [] });
    expect(hand.read.filter((path) => path.endsWith(".js"))).toEqual([]);
    // Three files that carry the header are all read, and the generator is still found.
    const swagger = counted(tree("go-swagger"));
    expect((await detectGenerator(swagger.view)).generator).toBe("go-swagger");
    expect(swagger.read.filter((path) => path.endsWith(".go")).length).toBe(3);
  });

  it("reports a second generator in another directory under also", async () => {
    const found = await detectGenerator(tree("two-generators"));
    expect(found).toMatchObject({ generator: "speakeasy", confidence: "certain", version: "1.600.0" });
    // The second generator keeps the confidence and the version its own markers give.
    expect(found.also).toEqual([{ generator: "openapi-generator", dir: "internal/openapi", confidence: "certain", version: "7.4.0", markers: [{ marker: ".openapi-generator/VERSION", path: "internal/openapi/.openapi-generator/VERSION" }] }]);
  });

  it("says unknown, not none, when the tree it was given is truncated and holds no marker", async () => {
    const view = tree("hand-written");
    const truncated = { ...view, truncated: true, list: () => view.list(), read: view.read, link: view.link };
    expect((await detectGenerator(truncated)).generator).toBe("unknown");
  });
});
