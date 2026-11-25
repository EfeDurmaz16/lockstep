import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { generateSurfaces } from "./helpers/compat.js";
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
    expect(readme).toContain("copies the selected input text to `openapi.yaml` for OpenAPI or `schema.graphql` for GraphQL");
    expect(generate).toContain("no JSON-RPC transport or server entrypoint");
    expect(generate).toContain("two tool definitions, `search` and `execute`, over the full catalog");
    expect(generate).toContain("through shared `callTool`, and refuses more than 15 modeled operations");
    expect(limitations).toContain("does not read `generate.out`, the existing `lockstep.lock`, `python.floor`, or generation style settings");
    expect(limitations).toContain("GraphQL SDL is local input to `inspect`, `generate`, `serve`, and the sampled local check");
    expect(limitations).toContain("preserves the SDL as `schema.graphql` and points the generated project at that copy");
    expect(verification).toContain("selected temporary CLI=SDK calls");
    expect(verification).toContain("generated reference server votes only");
    expect(verification).toContain("every parameter-free GET");
    expect(verification).toContain("every probe returns no HTTP status");
    expect(verification).toContain("individual transport errors are gaps");
    expect(verification).toContain("reachable oracle with zero covered operations is inconclusive");
    expect(cli).toContain("the comparison is INCONCLUSIVE: no covered operation");
    expect(changeImpact).toContain("code-mode `mcp.ts` catalog entry or classic tool definition");
  });

  it("keeps generated kit guidance and command help inside the implemented scope", () => {
    const source = shippedText("examples/linear/schema.graphql");
    const generated = generateSurfaces(parseGraphql("examples/linear/schema.graphql", source), { specText: source }).files;
    const generatedReadme = generated["MAINTAINING.md"] ?? "";
    const checkHelp = formatHelp("check");
    const generateHelp = formatHelp("generate");

    expect(generatedReadme).toContain("Keep `schema.graphql` and `lockstep.yaml` in this folder");
    expect(generatedReadme).toContain("`schema.graphql` is a copy of that input SDL");
    expect(generatedReadme).toContain("```bash\nlockstep generate\n```");
    expect(generatedReadme).not.toContain("`lockstep check schema.graphql`");
    expect(generatedReadme).not.toContain("restore `api.spec");
    expect(generated["AGENTS.md"]).toContain("- Regenerate: `lockstep generate`");
    expect(generated["AGENTS.md"]).toContain("update `schema.graphql`, regenerate, check");
    expect(generatedReadme).toContain("A fresh temporary generation represents both in `lockstep check`");
    expect(generatedReadme).not.toContain("both pass `lockstep check`");
    expect(generated["schema.graphql"]).toBe(source.endsWith("\n") ? source : `${source}\n`);
    expect(generated["openapi.yaml"]).toBeUndefined();
    expect(checkHelp).toContain("probes every parameter-free GET");
    expect(checkHelp).toContain("All candidates returning no HTTP status means");
    expect(checkHelp).toContain("Reachable zero coverage");
    expect(generateHelp).toContain("source copy at openapi.yaml or schema.graphql");
    expect(generateHelp).toContain("15 modeled operations");
  });
});
