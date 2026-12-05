// The contract docs renderer (design-pr7 4.10, 5.11, 5.13, stage d1): the README order, the fence lint over every
// document it writes, the recorded outputs, the install plan, the paging sentences, llms.txt and the skills, and
// its account for bind.
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { bind } from "../src/client/bind.js";
import * as moved from "../src/llms-txt.js";
import { minimalId } from "../src/surfaces/docs/pages.js";
import { exampleIdOf, type RecordingFile } from "../src/examples/types.js";
import { contractRenderer, renderDocs } from "../src/surfaces/docs/render.js";
import { fencesOf, FenceLintError, identityEnvNames, lintFences, type LintFacts } from "../src/surfaces/docs/lint.js";
import { exampleFence, quotedProse, staticFence } from "../src/surfaces/docs/include.js";
import { parseLlmsTxt } from "../src/surfaces/docs/llms.js";
import { validateSkill } from "../src/surfaces/docs/skills.js";
import { pagingSentences } from "../src/surfaces/docs/reference.js";
import { clientConfigs, installLines, installPlan } from "../src/surfaces/mcp/install.js";
import type { ExampleSet } from "../src/examples/render.js";
import type { SurfaceContext } from "../src/surfaces/registry.js";
import { contractDigest } from "../src/graph/hash.js";
import { exampleFixture } from "./fixtures/examples/context.js";

const ROOT = resolve(".");
const HARBOR = join(ROOT, "examples/harbor/openapi.yaml");
const KINDS = join(ROOT, "test/fixtures/examples/kinds.yaml");
const harbor = exampleFixture(HARBOR);
const kinds = exampleFixture(KINDS);

function filesOf(fixture: typeof harbor): Map<string, string> {
  return new Map(renderDocs(fixture.ctx).files.map((file) => [file.path, file.text()]));
}
const harborFiles = filesOf(harbor);
const kindsFiles = filesOf(kinds);

describe("the documents", () => {
  it("writes the README, the reference pages, AGENTS, MAINTAINING, api.md, llms, skills, the overlay and the examples", () => {
    const paths = [...harborFiles.keys()];
    for (const path of ["README.md", "AGENTS.md", "MAINTAINING.md", "api.md", "llms.txt", "llms-full.txt", "openapi.overlay.yaml", "examples/catalog.yaml", "examples/ts/_adapter.ts", "examples/python/_adapter.py", "examples/go/go.mod", "reference/orders.md", "reference/orders-items.md"]) {
      expect(paths, path).toContain(path);
    }
    expect(paths.filter((path) => /^skills\/[^/]+\/SKILL\.md$/.test(path)).length).toBe(5);
    // CLI.md and MCP.md are the CLI and MCP groups' (stages c1, m1); CHANGELOG.md and MIGRATION.md keep their writer.
    for (const path of ["CLI.md", "MCP.md", "CHANGELOG.md", "MIGRATION.md"]) expect(paths).not.toContain(path);
  });

  it("puts Install first and the spec's own prose under Overview, after every section the kit writes", () => {
    for (const files of [harborFiles, kindsFiles]) {
      const readme = files.get("README.md")!;
      const headings = [...readme.matchAll(/^## (.+)$/gm)].map((match) => match[1]);
      expect(headings).toEqual(["Install", "Quickstart", "Authentication", "Usage", "CLI", "AI agents", "Overview", "Versioning", "Requirements", "Contributing"]);
    }
    const description = harbor.graph.api.description!.trim();
    const readme = harborFiles.get("README.md")!;
    // The floors are the ones the manifests declare, and the generator is named once, under Contributing.
    expect(readme).toContain(`Node.js 22.12 or later`);
    expect(readme).toContain(`Python ${harbor.inputs.options.pythonFloor} or later`);
    expect(readme).not.toMatch(/lockstep (parity|generate)/);
    expect(readme.indexOf(description)).toBeGreaterThan(readme.indexOf("## Overview"));
    expect(readme.indexOf("## Install")).toBeLessThan(readme.indexOf(description));
  });

  it("holds no fence that is not an include of a tested example or a checked static block, the spec's own fences included", () => {
    for (const [fixture, files] of [[harbor, harborFiles], [kinds, kindsFiles]] as const) {
      const install = installPlan(fixture.model.identity, fixture.inputs.options.registries);
      const facts: LintFacts = { examples: fixture.examples, install, clients: clientConfigs(fixture.model.identity, install), identity: fixture.table.identity, envNames: identityEnvNames(fixture.table.identity, fixture.table.context) };
      expect(lintFences(files, facts)).toEqual([]);
      let fences = 0;
      for (const [path, text] of files) if (path.endsWith(".md") || path.endsWith("llms-full.txt")) fences += fencesOf(text).length;
      expect(fences).toBeGreaterThan(20);
    }
    // The kinds spec's description holds a bash fence: it is quoted as indented code, never as a fence of the kit.
    expect(kindsFiles.get("README.md")).toContain("    curl https://example.test/not-an-include");
    expect(fencesOf(kindsFiles.get("README.md")!).some((fence) => fence.body.includes("not-an-include"))).toBe(false);
  });

  it("names, in each paging sentence, only the pagers the model planned", () => {
    const list = harbor.model.operations.get("GET /v1/orders")!;
    const symbols = list.page!.symbols;
    expect(pagingSentences(list, "harbor")).toEqual([
      `In TypeScript, \`client.${symbols.ts!.path.join(".")}()\` walks every page.`,
      `In Python, \`client.${symbols.python!.path.join(".")}()\` walks every page.`,
      `In Go, \`client.${symbols.go!.path.join(".")}()\` walks every page.`,
      `On the command line, \`harbor ${symbols.cli!.path.join(" ")}\` fetches every page.`,
    ]);
    expect(pagingSentences(harbor.model.operations.get("GET /v1/orders/{id}")!, "harbor")).toEqual([]);
  });

  it("accounts for one reference section per operation the docs keep, and binds", () => {
    const renderer = contractRenderer();
    [...renderer.files(harbor.ctx)];
    const emitted = renderer.emitted(harbor.ctx);
    expect(emitted.operations.length).toBe([...harbor.model.operations.values()].filter((contract) => contract.names.docs).length);
    expect(() => bind(harbor.model, [emitted])).not.toThrow();
    // The kinds spec's text/plain body is omitted by the docs target: no section, and bind expects none.
    const kindsRenderer = contractRenderer();
    [...kindsRenderer.files(kinds.ctx)];
    const kindsEmitted = kindsRenderer.emitted(kinds.ctx);
    expect(kindsEmitted.operations.map((symbol) => symbol.key)).not.toContain("POST /render");
    expect(() => bind(kinds.model, [kindsEmitted])).not.toThrow();
  });

  it("writes an llms.txt that follows the convention and skills that validate", () => {
    expect(parseLlmsTxt(harborFiles.get("llms.txt")!).errors).toEqual([]);
    for (const [path, text] of harborFiles) {
      const skill = /^skills\/([^/]+)\/SKILL\.md$/.exec(path);
      if (skill) expect(validateSkill(text, skill[1]!), path).toEqual([]);
    }
    // src/llms-txt.ts re-exports the moved functions until stage x1-switch-cut deletes it.
    expect(moved.parseLlmsTxt).toBe(parseLlmsTxt);
    expect(moved.validateSkill).toBe(validateSkill);
  });

  it("cannot be handed a surface context without the example set", () => {
    // SurfaceContext.examples is required, so documents with no examples cannot be rendered: tsc enforces it here.
    const { examples: _examples, ...bare } = harbor.ctx;
    // @ts-expect-error a context without the generation's example set is not a SurfaceContext
    const missing: SurfaceContext = bare;
    expect(missing.examples).toBeUndefined();
  });
});

describe("recorded outputs", () => {
  const golden = harbor.model.operations.get(harbor.model.goldenPath[0]!)!;
  const id = minimalId(golden);
  const recording = (contract: string): RecordingFile => ({
    schema: "lockstep.recordings/1",
    graph: harbor.model.graph,
    entries: { [id]: { example: id, contract: contract as never, request: { method: "GET", path: golden.route.path, query: "" }, status: 200, result: { data: [{ id: "cus_1" }] } } },
  });

  it("prints the quickstart's recorded output while the recording matches the operation's contract", () => {
    const current = exampleFixture(HARBOR, { recordings: recording(contractDigest(harbor.index, { operation: golden.key })) });
    const readme = filesOf(current).get("README.md")!;
    expect(readme).toContain(`<!-- static: output ${id} -->\n\`\`\`json\n${JSON.stringify({ data: [{ id: "cus_1" }] }, null, 2)}\n\`\`\``);
    expect(current.examples.staleRecordings()).toBe(0);
  });

  it("prints no output for a stale recording, and counts it", () => {
    const stale = exampleFixture(HARBOR, { recordings: recording("sha256:an-older-contract") });
    const files = filesOf(stale);
    expect(files.get("README.md")).not.toContain("<!-- static: output");
    expect(stale.examples.staleRecordings()).toBe(1);
    expect(files.get("examples/recordings.json")).toBeDefined();
  });

  it("fails the generation when a document's fence does not hold what its marker claims", () => {
    // A recording that changes between the render and the lint: the output fence is no longer the recording.
    let calls = 0;
    const current = exampleFixture(HARBOR, { recordings: recording(contractDigest(harbor.index, { operation: golden.key })) });
    const drifting: ExampleSet = { ...current.examples, recording: (example) => {
      const found = current.examples.recording(example);
      calls += 1;
      return found && calls > 1 ? { ...found, result: { data: [] } } : found;
    } };
    expect(() => renderDocs({ ...current.ctx, examples: drifting })).toThrow(FenceLintError);
  });
});

describe("the fence lint", () => {
  const facts: LintFacts = { examples: harbor.examples, install: installPlan(harbor.model.identity, harbor.inputs.options.registries), identity: harbor.table.identity, envNames: identityEnvNames(harbor.table.identity, harbor.table.context) };
  const listId = exampleIdOf(harbor.model.operations.get("GET /v1/customers")!, "minimal");
  const problems = (text: string) => lintFences(new Map([["DOC.md", text]]), facts).map((problem) => problem.problem);

  it("passes includes and checked static blocks", () => {
    const doc = [
      exampleFence(harbor.examples, listId, "ts")!,
      exampleFence(harbor.examples, listId, "mcp")!,
      staticFence("install", "bash", "npm install\nnpm run build"),
      staticFence("env", "bash", `export ${harbor.model.identity.credentialEnv}="x"`),
      staticFence("mcp-config", "json", JSON.stringify({ mcpServers: { harbor: { command: "node", args: [`bin/${harbor.model.identity.bins.mcp}.mjs`], env: { [harbor.model.identity.credentialEnv]: "x" } } } })),
    ].join("\n\n");
    expect(problems(doc)).toEqual([]);
  });

  it("names each kind of problem", () => {
    expect(problems("```bash\nls\n```")).toEqual(["not-an-include"]);
    expect(problems("```\nbare\n```")).toEqual(["not-an-include"]);
    expect(problems(`<!-- example: ${listId} ts -->\n\`\`\`ts\nconst result = await client.other();\n\`\`\``)).toEqual(["text-differs"]);
    expect(problems("<!-- example: nope#minimal ts -->\n```ts\nx\n```")).toEqual(["unknown-example"]);
    expect(problems(`<!-- static: output ${listId} -->\n\`\`\`json\n{}\n\`\`\``)).toEqual(["stale-output"]);
    expect(problems("<!-- static: banner -->\n```\nx\n```")).toEqual(["unknown-static-kind"]);
    expect(problems('<!-- static: env -->\n```bash\nexport OTHER_TOKEN="x"\n```')).toEqual(["env-not-in-identity"]);
    expect(problems("<!-- static: install -->\n```bash\nnpx -y harbor harbor-mcp\n```")).toEqual(["install-not-planned"]);
    expect(problems('<!-- static: mcp-config -->\n```json\n{"command": "other"}\n```')).toEqual(["mcp-config-invalid"]);
  });

  it("quotes the spec's own code as indented text, which is not a fence", () => {
    expect(quotedProse("Intro.\n\n```js\nrun()\n```\n\nAfter.")).toBe("Intro.\n\n    run()\n\nAfter.");
  });
});

describe("the install plan (decision D9)", () => {
  it("prints from-source lines only until the project declares its npm name", () => {
    const plan = installPlan(harbor.model.identity, { npm: false, pypi: false });
    expect(plan).toMatchObject({ publishable: false, command: [], packages: [], fromSource: ["npm install", "npm run build", `node bin/${harbor.model.identity.bins.mcp}.mjs`] });
    expect(harborFiles.get("README.md")).not.toMatch(/npx|npm install harbor|pip install harbor/);
  });

  it("prints the owner's own names once declared, and the README's install fences hold only planned lines", () => {
    const published = exampleFixture(HARBOR, { registries: { npm: true, pypi: true } });
    const plan = installPlan(published.model.identity, { npm: true, pypi: true });
    const { npm, pypi } = published.model.identity.packages;
    expect(plan.command).toEqual(["npx", "-y", "-p", npm, published.model.identity.bins.mcp]);
    expect(plan.packages).toEqual([`npm install ${npm}`, `pip install ${pypi}`]);
    const readme = filesOf(published).get("README.md")!;
    // The package lines and the MCP start line, each from the plan; the Claude Code line is a list item, not a fence.
    const allowed = installLines(plan);
    const installs = fencesOf(readme).filter((fence) => fence.marker === "<!-- static: install -->");
    expect(installs.length).toBe(2);
    const claude = clientConfigs(published.model.identity, plan).claudeCode;
    expect(claude).toContain(`claude mcp add --transport stdio --env ${published.model.identity.credentialEnv}=`);
    expect(readme).toContain(`- Claude Code: \`${claude}\``);
    for (const fence of installs) for (const line of fence.body.split("\n")) expect(allowed.has(line), line).toBe(true);
  });
});
