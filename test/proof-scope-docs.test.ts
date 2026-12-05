import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { viewKit } from "./helpers/kit-gen.js";
import { parseGraphql } from "../src/graphql.js";
import { formatHelp } from "../src/help.js";

interface PackageManifest {
  files: string[];
}

const PACKAGE = JSON.parse(readFileSync(resolve("package.json"), "utf8")) as PackageManifest;
const SHIPPED_DOCS = PACKAGE.files.filter((path) => path.endsWith(".md"));

function shippedText(path: string): string {
  return readFileSync(resolve(path), "utf8");
}

describe("shipped proof-scope documentation", () => {
  it("describes only the checks and artifacts the package implements", () => {
    const allDocs = SHIPPED_DOCS.map(shippedText).join("\n");
    const readme = shippedText("README.md");
    const generate = shippedText("docs/generate.md");
    const limitations = shippedText("docs/limitations.md");
    const verification = shippedText("docs/verification.md");
    const cli = shippedText("docs/cli.md");
    const changeImpact = shippedText("docs/change-impact.md");

    expect(allDocs).not.toMatch(/\bfour claims\b/i);
    expect(allDocs).not.toMatch(/\bone direct handler per operation\b/i);
    expect(allDocs).not.toMatch(/\bcapped at 15 catalog results\b/i);
    expect(generate).not.toMatch(/\|\s*`mcp\.ts`\s*\|\s*MCP server\b/i);
    // The check before the evidence engine is deleted: its wording may not come back.
    expect(allDocs).not.toMatch(/\bfour sampled checks\b/i);
    expect(allDocs).not.toContain("up to `--limit` (default 20)");
    expect(allDocs).not.toContain("check --legacy` runs");
    expect(readme).toContain("judges a kit against the spec on real HTTP");
    expect(readme).toContain("the working directory, or the folder at `generate.out`");
    expect(readme).toContain("An operation is proven only when every subject of the run is proven for it");
    expect(readme).toContain("That is not a published-client audit");
    expect(readme).toContain("copies the selected input text to `openapi.yaml` for OpenAPI or `schema.graphql` for GraphQL");
    // The code-mode `mcp.ts` module is gone (campaign 2 PR 7); generate.md names the files that replaced it.
    expect(generate).not.toContain("`mcp.ts`");
    expect(generate).toContain("`agent/cli.ts`, `agent/mcp-server.ts`");
    expect(generate).toContain("One tool per operation when the list fits the token budget, a fixed search, describe, read, write set when it does not");
    expect(limitations).toContain("no tool or command for an operation whose request body is raw text or bytes");
    expect(limitations).toContain("GraphQL SDL is local input to `inspect` and `generate`");
    expect(limitations).toContain("`lockstep check` and `lockstep serve` exit 2 on a GraphQL schema");
    expect(limitations).toContain("does not run the README examples of a kit");
    expect(limitations).toContain("a kit whose sources were edited and not rebuilt is judged as built");
    expect(limitations).toContain("preserves the SDL as `schema.graphql` and points the generated project at that copy");
    // check on the evidence engine: the scope the docs may claim is what the engine does.
    expect(verification).toContain("An operation is `proven` only when every subject of the run is proven for it");
    expect(verification).toContain("Read-only is the default: only GET and HEAD are sent");
    expect(verification).toContain("No subject process holds it");
    expect(verification).toContain("never fail a run");
    expect(verification).toContain("Schema tag `lockstep.check/v3`");
    expect(verification).not.toContain("generated reference server votes only");
    expect(cli).toContain("nothing answers at the URL, every answer is 401 or 403, or the spec declares a credential and none is set");
    expect(changeImpact).toContain("the MCP server's tool for the operation (listed under the TypeScript method name, not the tool name)");
    expect(changeImpact).not.toContain("mcp.ts");
  });

  it("keeps generated kit guidance and command help inside the implemented scope", () => {
    const source = shippedText("examples/linear/schema.graphql");
    const generated = viewKit(parseGraphql("examples/linear/schema.graphql", source), { specText: source }).files;
    const generatedReadme = generated["MAINTAINING.md"] ?? "";
    const checkHelp = formatHelp("check");
    const generateHelp = formatHelp("generate");

    // The contract MAINTAINING.md and AGENTS.md (design-pr7 5.11): commands sit in code spans, the only fence is install.
    expect(generatedReadme).toContain("Keep `schema.graphql`, the copy of the spec this kit was generated from, and `lockstep.yaml` in this folder");
    expect(generatedReadme).toContain("`lockstep generate` rewrites the generated files in place");
    expect(generatedReadme).not.toContain("`lockstep check schema.graphql`");
    expect(generatedReadme).not.toContain("restore `api.spec");
    expect(generated["AGENTS.md"]).toContain("change `schema.graphql` or `lockstep.yaml` and run `lockstep generate`");
    expect(generatedReadme).toContain("`lockstep check` sends the spec's cases");
    expect(generatedReadme).not.toContain("both pass `lockstep check`");
    expect(generated["schema.graphql"]).toBe(source.endsWith("\n") ? source : `${source}\n`);
    expect(generated["openapi.yaml"]).toBeUndefined();
    expect(checkHelp).toContain("only GET and HEAD are sent");
    expect(checkHelp).toContain("operations that could not be proven\nare listed, they do not fail it");
    expect(checkHelp).toContain("the spec is GraphQL: REST judgments only");
    expect(generateHelp).toContain("source copy at openapi.yaml or schema.graphql");
    // The help names the MCP server the kit ships, not the code-mode module (campaign 2 PR 7).
    expect(generateHelp).toContain("one tool per operation while the list fits 12,000\ntokens, else four search tools");
    expect(generateHelp).not.toContain("mcp.ts");
  });
});
