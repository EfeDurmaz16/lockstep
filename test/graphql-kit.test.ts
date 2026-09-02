import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseGraphql } from "../src/graphql.js";
import { generateSurfaces } from "../src/generate.js";
import { runLocalCheck } from "../src/check.js";
import { writeGenerated } from "../src/write.js";
import { strictTypeErrors } from "../src/check.js";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SLICE = resolve("examples/linear/schema.graphql");

describe("a GraphQL schema compiles to a kit that proves the four claims", () => {
  it("analyzes GraphQL through the product CLI", () => {
    const result = spawnSync(process.execPath, [resolve("dist/src/cli.js"), "analyze", SLICE], { encoding: "utf8" });
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ openapi: "graphql", operations: 11, resources: 4 });
  });

  it("strict-compiles the generated surfaces", () => {
    const ir = parseGraphql(SLICE, readFileSync(SLICE, "utf8"));
    const files = generateSurfaces(ir, { sanitizeIds: true }).files;
    const dir = mkdtempSync(join(tmpdir(), "gqlkit-"));
    writeGenerated(dir, files);
    expect(strictTypeErrors(dir, ["sdk.ts", "cli.ts", "mcp.ts"])).toEqual([]);
    expect(files["sdk.ts"]).toContain("GRAPHQL_DOCUMENTS");
    expect(files["sdk.py"]).toContain("_GRAPHQL_DOCUMENTS");
  });

  it("passes the four claims against the GraphQL reference server", async () => {
    const ir = parseGraphql(SLICE, readFileSync(SLICE, "utf8"));
    const report = await runLocalCheck(ir, 6);
    const failed = report.claims.filter((claim) => !claim.ok).map((claim) => `${claim.id}: ${claim.detail}`);
    expect(failed).toEqual([]);
  }, 240_000);
});
