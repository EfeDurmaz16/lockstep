import { mkdtempSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { runLocalCheck, strictTypeErrors } from "../src/check.js";
import { generateSurfaces } from "./helpers/compat.js";
import { parseGraphql } from "../src/graphql.js";
import { proposeScenarios, scenarioInputGaps } from "../src/propose.js";
import { loadProjectFile } from "../src/project.js";
import { writeGenerated } from "../src/write.js";
import { manifestOps, pyKit, recorder, tsKit } from "./helpers/kit-wire.js";

const SLICE = resolve("examples/linear/schema.graphql");

describe("a GraphQL schema compiles to a kit that proves the four claims", () => {
  it("analyzes GraphQL through the product CLI", () => {
    const result = spawnSync(process.execPath, [resolve("dist/src/cli.js"), "analyze", SLICE], { encoding: "utf8" });
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ openapi: "graphql", operations: 11, resources: 4 });
  });

  it("strict-compiles the generated surfaces", async () => {
    const ir = parseGraphql(SLICE, readFileSync(SLICE, "utf8"));
    const files = generateSurfaces(ir, { sanitizeIds: true }).files;
    const dir = mkdtempSync(join(tmpdir(), "gqlkit-"));
    writeGenerated(dir, files);
    expect(strictTypeErrors(dir, ["sdk.ts", "cli.ts", "mcp.ts"])).toEqual([]);
    // GraphQL has no pager yet: the issue labels connection is one call, not a pageable list, on every surface.
    const labels = manifestOps(files).find((op) => op.key === "POST /graphql#issueLabels")!;
    expect(labels.pageable).toBe(false);
    // Each SDK sends the operation's GraphQL document, not only its variables.
    const server = await recorder(() => ({ type: "application/json", body: JSON.stringify({ data: { issueLabels: { nodes: [] } } }) }));
    try {
      const Client = await tsKit(files);
      const client = new Client({ baseUrl: server.url, apiKey: "k-1", maxRetries: 0 }) as unknown as Record<string, Record<string, () => Promise<unknown>>>;
      await client[labels.ts.path[0]!]![labels.ts.path[1]!]!();
      const run = await pyKit(files, server.url, [`client.${labels.python.path.join(".")}()`]);
      expect(run.status, run.output).toBe(0);
      const documents = server.seen.map((row) => (JSON.parse(row.body) as { query?: string }).query ?? "");
      expect(documents).toHaveLength(2);
      for (const document of documents) expect(document).toMatch(/\bissueLabels\b[\s\S]*\{/);
    } finally {
      await server.close();
    }
  }, 60_000);

  it("passes the sampled checks against the GraphQL reference server", async () => {
    const ir = parseGraphql(SLICE, readFileSync(SLICE, "utf8"));
    const lifecycle = proposeScenarios(ir, 6).find((scenario) => scenario.name === "issue-lifecycle");
    expect(lifecycle?.steps[0]?.body).toEqual({ input: { teamId: "teamId_1" } });
    expect(lifecycle?.steps[2]?.body).toEqual({ id: "id_1", input: {} });
    expect(lifecycle?.needsHuman).toEqual(["body"]);
    expect(lifecycle ? scenarioInputGaps(ir, lifecycle) : []).toEqual([]);
    const report = await runLocalCheck(ir, 6);
    const failed = report.claims.filter((claim) => !claim.ok).map((claim) => `${claim.id}: ${claim.detail}`);
    expect(failed).toEqual([]);
  }, 240_000);

  it("preserves the SDL as the generated project's bare-command source", async () => {
    const sdl = "type Query { ping: String! }\n";
    // Not schema.graphql: SDL carries no title, so the IR name comes from the file
    // name, and the kit copy is always schema.graphql.
    const ir = parseGraphql("ping-api.graphql", sdl);
    const first = generateSurfaces(ir, { specText: sdl }).files;
    const dir = mkdtempSync(join(tmpdir(), "graphql-project-"));
    writeGenerated(dir, first);

    const project = loadProjectFile(join(dir, "lockstep.yaml"));
    expect(project.spec).toBe(join(dir, "schema.graphql"));
    expect(project.generateOut).toBe(dir);
    const copied = readFileSync(project.spec!, "utf8");
    // A bare regenerate from the kit folder must keep the API name, which only
    // lockstep.yaml still holds. This is what the CLI feeds back in.
    expect(parseGraphql(project.spec!, copied).name).not.toBe(ir.name);
    expect(project.name).toBe(ir.name);
    const loaded = parseGraphql(project.spec!, copied, { name: project.name });
    expect(loaded.name).toBe(ir.name);
    const again = generateSurfaces(loaded, { specText: copied }).files;
    expect(again["schema.graphql"]).toBe(copied);
    expect(again["lockstep.yaml"]).toBe(first["lockstep.yaml"]);

    const report = await runLocalCheck(loaded, { limit: 2, files: first });
    expect(report.ok, report.lines.join("\n")).toBe(true);
  }, 40_000);
});
