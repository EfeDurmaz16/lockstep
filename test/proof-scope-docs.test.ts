import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { generateSurfaces } from "../src/generate.js";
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
    expect(readme).toContain("four sampled checks");
    expect(readme).toContain("up to `--limit` (default 20)");
    expect(readme).toContain("regenerates fresh temporary surfaces");
    expect(readme).toContain("does not read the files under `generate.out` or the existing `lockstep.lock`");
    expect(readme).toContain("copies the selected input text to `openapi.yaml`, adding a final newline when needed");
    expect(generate).toContain("no JSON-RPC transport or server entrypoint");
    expect(generate).toContain("two tool definitions, `search` and `execute`, over the full catalog");
    expect(generate).toContain("through shared `callTool`, and refuses more than 15 modeled operations");
    expect(limitations).toContain("does not read `generate.out`, the existing `lockstep.lock`, `python.floor`, or generation style settings");
    expect(limitations).toContain("GraphQL SDL is local input to `inspect`, `generate`, `serve`, and the sampled local check");
    expect(limitations).toContain("next bare command misclassifies the SDL as OpenAPI");
    expect(verification).toContain("selected temporary CLI=SDK calls");
    expect(verification).toContain("generated reference server votes only");
    expect(verification).toContain("every parameter-free GET");
    expect(verification).toContain("every probe returns no HTTP status");
    expect(verification).toContain("individual transport errors are gaps");
    expect(verification).toContain("reachable oracle with zero covered operations is inconclusive");
    expect(cli).toContain("1 failed or inconclusive check");
    expect(changeImpact).toContain("code-mode `mcp.ts` catalog entry or classic tool definition");
  });

  it("keeps generated kit guidance and command help inside the implemented scope", () => {
    const source = shippedText("examples/linear/schema.graphql");
    const generated = generateSurfaces(parseGraphql("examples/linear/schema.graphql", source), { specText: source }).files;
    const generatedReadme = generated["README.md"] ?? "";
    const checkHelp = formatHelp("check");
    const generateHelp = formatHelp("generate");

    expect(generatedReadme).toContain("GraphQL SDL is currently copied to `openapi.yaml`");
    expect(generatedReadme).toContain("restore `api.spec: ./schema.graphql` after every generation");
    expect(generatedReadme).toContain("```bash\nlockstep generate schema.graphql\n```");
    expect(generatedReadme).toContain("`lockstep check schema.graphql`");
    expect(generatedReadme).not.toContain("```bash\nlockstep generate\n```");
    expect(generated["AGENTS.md"]).toContain("`lockstep generate schema.graphql`");
    expect(generated["AGENTS.md"]).toContain("Pass `schema.graphql` to generated commands and CI");
    expect(generatedReadme).toContain("A fresh temporary generation represents both in `lockstep check`");
    expect(generatedReadme).not.toContain("both pass `lockstep check`");
    expect(generated["openapi.yaml"]).toBe(source.endsWith("\n") ? source : `${source}\n`);
    expect(checkHelp).toContain("probes every parameter-free GET");
    expect(checkHelp).toContain("All candidates returning no HTTP status means");
    expect(checkHelp).toContain("Reachable zero coverage");
    expect(generateHelp).toContain("copied GraphQL SDL");
    expect(generateHelp).toContain("15 modeled operations");
  });
});
