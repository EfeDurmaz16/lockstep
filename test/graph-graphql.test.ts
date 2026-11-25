// GraphQL enters the graph (design-pr3 G4.2, cut C3): parseGraphql's IR goes through graphFromLegacyIr, and
// the legacy view of that graph is the IR the GraphQL front end built. Checked byte for byte (the view's JSON,
// which is what a kit's ir.json holds) and in ref-normal form in both legacy modes, on the Linear SDL and the
// SDL fixtures the GraphQL tests use. legacyApi, openApi and the commands' parseApiSource read SDL this way.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { graphFromLegacyIr, graphqlGraphOf } from "../src/graph/from-legacy.js";
import { legacyApi, legacyOrigin, resolveForCompare, toLegacyIr } from "../src/graph/legacy.js";
import { openApi } from "../src/graph/lower.js";
import { parseGraphql } from "../src/graphql.js";
import type { ApiIR } from "../src/ir.js";
import { loadApi } from "../src/source/load.js";
import { parseApiSource } from "../src/commands/shared.js";

const LINEAR = resolve("examples/linear/schema.graphql");

/** The SDL the GraphQL tests generate from, plus a union whose members are selected output types. */
const FIXTURES: Array<{ id: string; path: string; text: string }> = [
  { id: "linear", path: LINEAR, text: readFileSync(LINEAR, "utf8") },
  { id: "ping", path: "ping-api.graphql", text: "type Query { ping: String! }\n" },
  { id: "widget", path: "schema.graphql", text: "type Query {\n  widget(id: ID!): Widget\n}\n\ntype Widget {\n  id: ID!\n}\n" },
  {
    id: "dup-field",
    path: "dup.graphql",
    text: `schema { query: Query mutation: Mutation }
type Query { review(id: ID!): User }
type Mutation { review(input: ReviewInput!): TeamPayload }
input ReviewInput { teamId: ID! score: Int }
type User { id: ID! name: String }
type TeamPayload { success: Boolean team: Team }
type Team { id: ID! }
`,
  },
  {
    id: "union-search",
    path: "search.graphql",
    text: `"""A search API."""
type Query {
  "Find people and teams. Second line of prose."
  search(term: String!, first: Int, after: String): SearchConnection!
  person(id: ID!): Person @deprecated(reason: "use search")
  status: Status
}
type SearchConnection { nodes: [SearchHit!]! pageInfo: PageInfo! }
type PageInfo { endCursor: String hasNextPage: Boolean! }
union SearchHit = Person | Team
type Person { id: ID! name: String! status: Status }
type Team { id: ID! members: [Person!]! }
enum Status { ACTIVE ARCHIVED }
`,
  },
];

function graphOfIr(path: string, text: string, ir: ApiIR) {
  const doc = loadApi(path, { text });
  return graphFromLegacyIr(ir, { dialect: doc.dialect, digest: doc.digest, inputBytes: doc.inputBytes, files: doc.files });
}

describe("GraphQL through the graph", () => {
  for (const fixture of FIXTURES) {
    it(`${fixture.id}: toLegacyIr(graphFromLegacyIr(ir)) is the IR, byte for byte and after resolveForCompare`, () => {
      const ir = parseGraphql(fixture.path, fixture.text);
      expect(ir.resources.length).toBeGreaterThan(0);
      const graph = graphOfIr(fixture.path, fixture.text, ir);
      const view = toLegacyIr(graph);
      expect(legacyOrigin(view)?.mode).toBe("by-reference");
      expect(JSON.stringify(view, null, 2)).toBe(JSON.stringify(ir, null, 2));
      for (const mode of ["resolved", "by-reference"] as const) {
        const a = resolveForCompare(ir);
        const b = resolveForCompare(toLegacyIr(graph, { mode }));
        expect(JSON.parse(JSON.stringify(b.api))).toEqual(JSON.parse(JSON.stringify(a.api)));
        expect(JSON.parse(JSON.stringify(b.named))).toEqual(JSON.parse(JSON.stringify(a.named)));
      }
    });
  }

  it("the union fixture exercises pagination, deprecation, an enum and a union", () => {
    const fixture = FIXTURES.find((entry) => entry.id === "union-search")!;
    const ir = parseGraphql(fixture.path, fixture.text);
    const ops = ir.resources.flatMap((resource) => resource.operations);
    expect(ops.find((op) => op.id === "search")?.pagination).toMatchObject({ style: "cursor", param: "after", limitParam: "first" });
    expect(ops.find((op) => op.id === "person")?.deprecated).toBe(true);
    expect(ir.schemas.SearchHit?.kind).toBe("union");
    expect(ir.schemas.Status).toMatchObject({ kind: "string", enum: ["ACTIVE", "ARCHIVED"] });
  });

  it("legacyApi, openApi and parseApiSource read SDL into a view with a graph behind it", () => {
    const text = readFileSync(LINEAR, "utf8");
    const ir = parseGraphql(LINEAR, text);
    const viaLegacy = legacyApi(LINEAR, { text });
    expect(JSON.stringify(viaLegacy)).toBe(JSON.stringify(ir));
    expect(legacyOrigin(viaLegacy)?.graph.source.dialect).toBe("graphql");
    // No document: the side projections read raw OpenAPI nodes, and SDL has none.
    expect(legacyOrigin(viaLegacy)?.doc).toBeUndefined();

    const { graph, index } = openApi(LINEAR, { text });
    expect(graph.source.dialect).toBe("graphql");
    expect([...graph.operations.keys()]).toEqual([...legacyOrigin(viaLegacy)!.graph.operations.keys()]);
    expect(index.op([...graph.operations.keys()][0]!).route).toEqual({ method: "post", path: "/graphql" });

    const viaCommands = parseApiSource(LINEAR, text, { graphqlName: "Linear Renamed" });
    expect(viaCommands.name).toBe("Linear Renamed");
    expect(JSON.stringify({ ...viaCommands, name: ir.name })).toBe(JSON.stringify(ir));
    expect(legacyOrigin(viaCommands)?.graph.api.title).toBe("Linear Renamed");
  });

  it("graphqlGraphOf refuses a document that is not SDL", () => {
    const doc = loadApi("api.yaml", { text: "openapi: 3.0.0\ninfo: { title: t, version: '1' }\npaths: {}\n" });
    expect(() => graphqlGraphOf(doc)).toThrow("graphqlGraphOf reads GraphQL SDL");
  });
});
