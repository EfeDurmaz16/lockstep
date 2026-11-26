import { writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseGraphql } from "../src/graphql.js";
import { generateSurfaces } from "./helpers/compat.js";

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
    const files = generateSurfaces(parseGraphql(path, SDL), { sanitizeIds: true }).files;
    const sdk = files["sdk.ts"] ?? "";
    expect(sdk).toContain("TeamsReviewBody");
    expect(sdk).toContain("UsersReviewBody");
    expect(sdk).not.toContain("RootReviewBody");
    const mcp = files["mcp.ts"] ?? "";
    expect(mcp).not.toContain('"root"');
  });
});
