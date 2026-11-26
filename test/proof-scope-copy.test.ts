import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { generateSurfaces, parseOpenApi } from "./helpers/compat.js";
import { parseGraphql } from "../src/graphql.js";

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
    // The check before the evidence engine is deleted; the docs say what the engine does.
    expect(text).not.toContain("four sampled checks");
    expect(text).toContain("judges a kit against the spec on real HTTP");
    expect(text).toContain("does not run the README examples of a kit");
    expect(text).toContain("`mcp.ts` dispatch module");
    expect(text).toContain("no JSON-RPC transport or server entrypoint");
    expect(text).toContain("`openapi.yaml` for OpenAPI or `schema.graphql` for GraphQL");
    expect(text).not.toContain("GraphQL output is not a regeneration-ready kit project");
    expect(text).toContain("one tool definition and dispatch branch per modeled operation");
    expect(text).toContain("refuses more than 15 modeled operations");
    expect(text).not.toContain("one handler per operation");
  });

  it("keeps the repo house rules in step with the docs this PR rescopes", () => {
    const agents = readFileSync(resolve("AGENTS.md"), "utf8");

    expect(agents).not.toContain("stops before generation");
    expect(agents).not.toContain("must prove four claims");
    expect(agents).not.toContain("four sampled checks");
    expect(agents).toContain("runs on the evidence engine");
    expect(agents).toContain("An operation is proven only when every subject is proven on it");
    expect(agents).toContain("preserves the SDL as `schema.graphql`");
  });

  it("keeps the public site off the proof framing the tracked docs dropped", () => {
    const site = readFileSync(resolve("apps/web/index.html"), "utf8");

    expect(site).not.toMatch(/proves? (?:the )?four (?:kit )?claims/i);
    expect(site).toContain("samples four generated-kit checks against a reference server");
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
    const readme = generateSurfaces(ir, { specText: spec }).files["MAINTAINING.md"] ?? "";

    expect(readme).toContain("four sampled checks");
    expect(readme).toContain("sampled evidence about a fresh temporary regeneration, not the exact files in this folder");
    expect(readme).toContain("A fresh temporary generation represents both in `lockstep check`");
    expect(readme).toContain("When generation starts from an OpenAPI file");
    expect(readme).not.toContain("This kit ships proof");
    expect(readme).not.toContain("both pass `lockstep check`");
  });

  it("emits a GraphQL project that regenerates from the preserved SDL", () => {
    const sdl = "type Query { ping: String! }\n";
    const ir = parseGraphql("schema.graphql", sdl);
    const files = generateSurfaces(ir, { specText: sdl }).files;
    const readme = files["MAINTAINING.md"] ?? "";
    const agents = files["AGENTS.md"] ?? "";
    const project = files["lockstep.yaml"] ?? "";
    const workflow = files["ci/lockstep.yml"] ?? "";
    const packageJson = JSON.parse(files["package.json"] ?? "{}") as { files?: string[]; keywords?: string[] };

    expect(files["schema.graphql"]).toBe(sdl);
    expect(files["openapi.yaml"]).toBeUndefined();
    expect(project).toContain("spec: ./schema.graphql");
    expect(readme).toContain("Keep `schema.graphql` and `lockstep.yaml` in this folder");
    expect(readme).toContain("`schema.graphql` is a copy of that input SDL");
    expect(readme).toContain("lockstep generate");
    expect(agents).toContain("update `schema.graphql`, regenerate, check");
    expect(workflow).toMatch(/uses: EfeDurmaz16\/lockstep@[0-9a-f]{40} # lockstep-action/);
    expect(workflow).toContain('verify: "true"');
    expect(workflow).toContain('check: "true"');
    // The preserved SDL lives in the kit folder; the npm package ships the compiled allowlist only.
    expect(packageJson.keywords).toContain("graphql");
    expect(readme).not.toContain("When generation starts from an OpenAPI file");
  });

  it("describes classic MCP as one dispatch branch per modeled operation", () => {
    const spec = "openapi: 3.0.3\ninfo: { title: Classic, version: '1' }\npaths: {}\n";
    const ir = parseOpenApi("classic", spec);
    const files = generateSurfaces(ir, { mcpMode: "classic" }).files;

    expect(files["AGENTS.md"]).toContain("one tool definition and dispatch branch per modeled operation");
    expect(files["AGENTS.md"]).toContain("through shared `callTool`");
  });
});
