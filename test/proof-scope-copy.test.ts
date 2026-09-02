import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { generateSurfaces } from "../src/generate.js";
import { parseGraphql } from "../src/graphql.js";
import { parseOpenApi } from "../src/parse.js";

const USER_DOCS = [
  "README.md",
  "docs/architecture.md",
  "docs/change-impact.md",
  "docs/ci.md",
  "docs/cli.md",
  "docs/generate.md",
  "docs/getting-started.md",
  "docs/install.md",
  "docs/limitations.md",
  "docs/verification.md",
];

describe("generated-kit proof scope copy", () => {
  it("keeps tracked user docs explicit about sampling and the MCP transport boundary", () => {
    const text = USER_DOCS.map((path) => readFileSync(resolve(path), "utf8")).join("\n");

    expect(text).not.toMatch(/proves? (?:the )?four (?:kit )?claims/i);
    expect(text).not.toContain("MCP server. Code mode");
    expect(text).not.toContain("code-mode MCP, docs");
    expect(text).not.toContain("is covered by `lockstep check`");
    expect(text).not.toContain("Verification is the proof");
    expect(text).not.toContain("Four claims:");
    expect(text).not.toContain("Prove claim one");
    expect(text).not.toContain("Surfaces agree with HTTP");
    expect(text).not.toContain("MCP tool, docs path");
    expect(text).not.toContain("Generated MCP defaults");
    expect(text).not.toContain("pass those claims");
    expect(text).not.toContain("four-claim harness");
    expect(text).not.toContain("GraphQL SDL is local input to `inspect` and `serve` only");
    expect(text).toContain("four sampled checks");
    expect(text).toContain("`mcp.ts` dispatch module");
    expect(text).toContain("no JSON-RPC transport or server entrypoint");
    expect(text).toContain("copies the selected input text to `openapi.yaml`");
    expect(text).toContain("A GraphQL kit currently needs its copied SDL renamed");
  });

  it("does not turn the generated README's sampled checks into a proof claim", () => {
    const spec = [
      "openapi: 3.0.3",
      "info: { title: Sample, version: '1' }",
      "paths:",
      "  /widgets:",
      "    get:",
      "      operationId: listWidgets",
      "      responses:",
      "        '200':",
      "          description: widgets",
      "          content:",
      "            application/json:",
      "              schema:",
      "                type: array",
      "                items: { type: string }",
      "",
    ].join("\n");
    const ir = parseOpenApi("sample", spec);
    const readme = generateSurfaces(ir, { specText: spec }).files["README.md"] ?? "";

    expect(readme).toContain("four sampled checks");
    expect(readme).toContain("sampled evidence about a fresh temporary regeneration, not the exact files in this folder");
    expect(readme).toContain("A fresh temporary generation represents both in `lockstep check`");
    expect(readme).toContain("`openapi.yaml` contains the selected input text");
    expect(readme).not.toContain("This kit ships proof");
    expect(readme).not.toContain("both pass `lockstep check`");
  });

  it("does not claim a generated GraphQL folder can regenerate from openapi.yaml", () => {
    const sdl = "type Query { ping: String! }\n";
    const ir = parseGraphql("schema.graphql", sdl);
    const readme = generateSurfaces(ir, { specText: sdl }).files["README.md"] ?? "";

    expect(readme).toContain("GraphQL SDL is currently copied to `openapi.yaml`. Rename it to `schema.graphql`");
    expect(readme).toContain("lockstep generate schema.graphql");
    expect(readme).not.toContain("`openapi.yaml` contains the selected input text");
  });
});
