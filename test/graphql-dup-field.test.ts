import { writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseGraphql } from "../src/graphql.js";
import { viewKit } from "./helpers/kit-gen.js";
import { strictTypeErrors } from "../src/typecheck.js";
import { writeGenerated } from "../src/write.js";
import { tableRows } from "./helpers/cli-surface.js";

// Query.review and Mutation.review are legal SDL (separate root namespaces).
// Every naming path must use the type-graph resource, or both ops collapse
// into one hoisted Root type and the MCP catalog points at client.root.*.
const SDL = `schema { query: Query mutation: Mutation }
type Query { review(id: ID!): User }
type Mutation { review(input: ReviewInput!): TeamPayload }
input ReviewInput { teamId: ID! score: Int }
type User { id: ID! name: String }
type TeamPayload { success: Boolean team: Team }
type Team { id: ID! }
`;

describe("same-named fields on different resources stay distinct", () => {
  it("hoists one body type per resource and names real catalog accessors", () => {
    const dir = mkdtempSync(join(tmpdir(), "dup-"));
    const path = join(dir, "dup.graphql");
    writeFileSync(path, SDL);
    const files = viewKit(parseGraphql(path, SDL), { sanitizeIds: true }).files;
    // Each review lands on its own resource with its own params type; nothing collapses into a root resource.
    const manifest = JSON.parse(files["surface-manifest.v2.json"] ?? "{}") as { operations: { key: string; ts?: { path: string[] } }[] };
    const paths = manifest.operations.map((row) => row.ts?.path.join(".")).sort();
    expect(paths).toEqual(["teams.review", "users.review"]);
    const kit = mkdtempSync(join(tmpdir(), "dup-kit-"));
    writeGenerated(kit, files);
    writeFileSync(join(kit, "probe.ts"), `import type { TeamsReviewParams, UsersReviewParams } from "./sdk.ts";
export type Both = [TeamsReviewParams, UsersReviewParams];
// @ts-expect-error no params type for a root resource
export type Root = import("./sdk.ts").RootReviewParams;
`);
    expect(strictTypeErrors(kit, ["probe.ts"])).toEqual([]);
    // The MCP server lists its tools from the kit table: each review is its own resource's tool and toolset.
    const tools = tableRows(files).map((row) => [row.mcp.toolset, row.cli.path.join(" ")]).sort();
    expect(tools).toEqual([["teams", "teams review"], ["users", "users review"]]);
  });
});
