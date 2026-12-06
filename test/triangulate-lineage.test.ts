import { describe, expect, it } from "vitest";
import { lineageOf, type LineageFacts } from "../src/triangulate/index.js";

const SPEC = { digest: "sha256:abc", url: "https://example.com/openapi.json" };

describe("lineageOf: the rules of section 4.6, in order", () => {
  it("the spec is spec and the live API is api", () => {
    expect(lineageOf("spec", { built: {} })).toBe("spec");
    expect(lineageOf("api", { built: {}, spec: SPEC })).toBe("api");
  });

  it("a surface whose manifest names the spec's digest or URL is spec", () => {
    expect(lineageOf("sdk:node", { built: { "sdk:node": { fromSpec: SPEC.digest } }, spec: SPEC })).toBe("spec");
    expect(lineageOf("sdk:py", { built: { "sdk:py": { fromSpec: SPEC.url } }, spec: SPEC })).toBe("spec");
  });

  it("a surface whose manifest names another spec X is gen:X, shared by every surface built from X", () => {
    const facts: LineageFacts = { built: { "sdk:node": { fromSpec: "sha256:other" }, "sdk:py": { fromSpec: "sha256:other" } }, spec: SPEC };
    expect(lineageOf("sdk:node", facts)).toBe("gen:sha256:other");
    expect(lineageOf("sdk:py", facts)).toBe(lineageOf("sdk:node", facts));
  });

  it("with no spec given, a spec pointer is still another spec", () => {
    expect(lineageOf("sdk:node", { built: { "sdk:node": { fromSpec: "sha256:x" } } })).toBe("gen:sha256:x");
  });

  it("same generator, no spec pointer, equal route sets: one lineage; different route sets: two", () => {
    const facts: LineageFacts = {
      built: { "sdk:a": { generator: "stainless", routeSet: "r1" }, "sdk:b": { generator: "stainless", routeSet: "r1" }, "sdk:c": { generator: "stainless", routeSet: "r2" } },
    };
    expect(lineageOf("sdk:a", facts)).toBe("gen:stainless:r1");
    expect(lineageOf("sdk:b", facts)).toBe("gen:stainless:r1");
    expect(lineageOf("sdk:c", facts)).toBe("gen:stainless:r2");
  });

  // Changed at fix-review: B1 kept a generator without a route-set hash as its own voice, which let two Fern SDKs of
  // Square outvote the spec on three control cases (G9-05). Same generator and API version is now one voice.
  it("a generator with no route-set hash merges by generator and API version; hand-written is its own voice", () => {
    expect(lineageOf("sdk:a", { built: { "sdk:a": { generator: "speakeasy" } } })).toBe("gen:speakeasy");
    const facts: LineageFacts = { built: { "sdk:a": { generator: "fern" }, "sdk:b": { generator: "fern" }, "sdk:c": { generator: "fern", apiVersion: "v2" }, "sdk:d": { generator: "none (hand-written)" } } };
    expect(lineageOf("sdk:a", facts)).toBe(lineageOf("sdk:b", facts));
    expect(lineageOf("sdk:c", facts)).not.toBe(lineageOf("sdk:a", facts));
    expect(lineageOf("sdk:d", facts)).toBe("sdk:d");
  });

  it("docs: a generated reference page takes the advertised spec's lineage; any other page is docs", () => {
    const same: LineageFacts = { built: { docs: { fromSpec: SPEC.url } }, spec: SPEC };
    const other: LineageFacts = { built: { docs: { fromSpec: "https://example.com/old.json" } }, spec: SPEC };
    expect(lineageOf("docs", same, { docsPageGenerated: true })).toBe("spec");
    expect(lineageOf("docs", other, { docsPageGenerated: true })).toBe("gen:https://example.com/old.json");
    expect(lineageOf("docs", same)).toBe("docs");
    expect(lineageOf("docs", same, { docsPageGenerated: false })).toBe("docs");
    expect(lineageOf("docs", { built: {} }, { docsPageGenerated: true })).toBe("docs");
  });

  it("a CLI or MCP entry that delegates to a sibling SDK has the sibling's lineage", () => {
    const facts: LineageFacts = { built: { "sdk:node": { fromSpec: SPEC.digest }, "mcp:server": { delegatesTo: "sdk:node" }, "cli:tool": { delegatesTo: "sdk:hand" } }, spec: SPEC };
    expect(lineageOf("mcp:server", facts)).toBe("spec");
    expect(lineageOf("cli:tool", facts)).toBe("sdk:hand");
  });

  it("a delegation cycle ends instead of looping", () => {
    const facts: LineageFacts = { built: { "cli:a": { delegatesTo: "mcp:b" }, "mcp:b": { delegatesTo: "cli:a" } } };
    expect(typeof lineageOf("cli:a", facts)).toBe("string");
  });

  it("anything else is its own artifact id", () => {
    expect(lineageOf("sdk:resend-node", { built: {}, spec: SPEC })).toBe("sdk:resend-node");
    expect(lineageOf("cli:x", { built: {} })).toBe("cli:x");
  });
});
