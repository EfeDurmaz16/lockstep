import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { ApiIR, Operation, Schema } from "../src/ir.js";
import {
  GraphqlError,
  blockStringValue,
  decamel,
  lexSdl,
  parseGraphql,
  parseSdl,
  pluralize,
  readGraphqlResponse,
} from "../src/graphql.js";
import { asObject, resolveSchema } from "../src/schema.js";
import { groupingKind } from "../src/shape.js";
import { rootFieldOf } from "../src/legacy-emit/reference-values.js";

const SLICE = resolve("examples/linear/schema.graphql");

let ir: ApiIR;
beforeAll(() => {
  ir = parseGraphql(SLICE, readFileSync(SLICE, "utf8"));
});

function operation(id: string): Operation {
  const found = ir.resources.flatMap((resource) => resource.operations).find((op) => op.id === id);
  if (!found) throw new Error(`no operation ${id} in [${ir.resources.flatMap((r) => r.operations).map((o) => o.id).join(", ")}]`);
  return found;
}

function object(schema: Schema): Extract<Schema, { kind: "object" }> {
  const found = asObject(schema, ir.schemas);
  if (!found) throw new Error(`not an object: ${JSON.stringify(schema)}`);
  return found;
}

/** The field names a document selects inside `name { ... }`, one level deep. */
function selectedFields(document: string, inside: string): string[] {
  const tokens = lexSdl(document);
  const start = tokens.findIndex((token, index) => {
    if (token.value !== inside) return false;
    const prior = tokens[index - 1]?.value;
    if (prior === "query" || prior === "mutation") return false;
    let at = index + 1;
    if (tokens[at]?.value === "(") {
      let depth = 0;
      do {
        if (tokens[at]?.value === "(") depth += 1;
        if (tokens[at]?.value === ")") depth -= 1;
        at += 1;
      } while (depth > 0 && at < tokens.length);
    }
    return tokens[at]?.value === "{";
  });
  if (start === -1) throw new Error(`no selection set for ${inside} in ${document}`);
  const names: string[] = [];
  let depth = 0;
  let parens = 0;
  let seen = false;
  for (let i = start + 1; i < tokens.length; i += 1) {
    const token = tokens[i]!;
    if (token.value === "(") parens += 1;
    if (token.value === ")") parens -= 1;
    if (parens > 0 || token.value === ")") continue;
    if (token.value === "{") {
      depth += 1;
      seen = true;
      continue;
    }
    if (token.value === "}") {
      depth -= 1;
      if (depth === 0) break;
      continue;
    }
    if (seen && depth === 1 && token.kind === "name") names.push(token.value);
  }
  return names;
}

describe("SDL reading", () => {
  it("reads the whole Linear slice without losing a definition", () => {
    const doc = parseSdl(readFileSync(SLICE, "utf8"));
    expect(doc.roots).toEqual({ query: "Query", mutation: "Mutation" });
    expect(doc.types.get("Issue")?.kind).toBe("object");
    expect(doc.types.get("Node")?.kind).toBe("interface");
    expect(doc.types.get("DateTime")?.kind).toBe("scalar");
    expect(doc.types.get("IssueCreateInput")?.kind).toBe("input");
    expect(doc.types.get("PaginationOrderBy")?.kind).toBe("enum");
    expect(doc.types.get("GuidanceRuleOriginWebhookPayload")?.kind).toBe("union");
    const issue = doc.types.get("Issue");
    if (issue?.kind !== "object") throw new Error("Issue is not an object type");
    expect(issue.interfaces).toEqual(["Node"]);
    expect(issue.fields.find((field) => field.name === "boardOrder")?.deprecated).toBe(true);
    expect(issue.fields.find((field) => field.name === "title")?.description).toBe(
      "The issue's title. This is the primary human-readable summary of the work item.",
    );
  });

  it("dedents a block string the way the spec says", () => {
    expect(blockStringValue("\n  first\n    second\n  ")).toBe("first\n  second");
  });

  it("keeps a comment out of the token stream", () => {
    const tokens = lexSdl("# type Ghost { id: ID! }\ntype Real { id: ID! }").map((token) => token.value);
    expect(tokens).toEqual(["type", "Real", "{", "id", ":", "ID", "!", "}"]);
  });
});

describe("SDL to ApiIR", () => {
  it("compiles every root field into an operation on one endpoint", () => {
    expect(ir.source.openapi).toBe("graphql");
    expect(ir.source.pathCount).toBe(1);
    expect(ir.source.operationCount).toBe(11);
    const paths = new Set(ir.resources.flatMap((resource) => resource.operations).map((op) => op.path));
    expect([...paths]).toEqual(["/graphql"]);
    const methods = new Set(ir.resources.flatMap((resource) => resource.operations).map((op) => op.method));
    expect([...methods]).toEqual(["post"]);
  });

  it("maps non-null, lists, and custom scalars onto the existing Schema type", () => {
    const issue = object({ kind: "ref", name: "Issue" });
    expect(issue.properties.id).toEqual({ kind: "string", nullable: false });
    expect(issue.properties.title).toEqual({ kind: "string", nullable: false });
    expect(issue.properties.description).toEqual({ kind: "string", nullable: true });
    expect(issue.properties.createdAt).toEqual({ kind: "string", format: "date-time", nullable: false });
    expect(issue.properties.dueDate).toEqual({ kind: "string", format: "TimelessDate", nullable: true });
    expect(issue.properties.priority).toEqual({ kind: "number", nullable: false });
    expect(issue.properties.trashed).toEqual({ kind: "boolean", nullable: true });
    expect(issue.properties.reactionData).toEqual({ kind: "any" });
    expect(issue.properties.labelIds).toEqual({
      kind: "array",
      items: { kind: "string", nullable: false },
      nullable: false,
    });
    // Every selected field is present on the wire, so every selected field is required.
    // Optionality in GraphQL is nullability, and the IR already carries that separately.
    expect(issue.required).toContain("description");
  });

  it("terminates a self-referential type by selecting the nested entity by id", () => {
    const issue = object({ kind: "ref", name: "Issue" });
    expect(issue.properties.parent).toEqual({
      kind: "object",
      properties: { id: { kind: "string", nullable: false } },
      required: ["id"],
      additional: false,
      nullable: true,
    });
    expect(issue.properties.state).toEqual({
      kind: "object",
      properties: { id: { kind: "string", nullable: false } },
      required: ["id"],
      additional: false,
      nullable: false,
    });
    // `children: IssueConnection` would reopen the cycle through a page of issues.
    expect(issue.properties.children).toBeUndefined();
  });

  it("forbids additional properties, because a response carries only what was asked for", () => {
    expect(object({ kind: "ref", name: "Issue" }).additional).toBe(false);
    expect(object({ kind: "ref", name: "IssueCreateInput" }).additional).toBe(false);
  });

  it("registers enums, inputs, and unions the schema declared", () => {
    expect(ir.schemas.PaginationOrderBy).toEqual({
      kind: "string",
      enum: ["createdAt", "updatedAt"],
      nullable: false,
    });
    const input = object({ kind: "ref", name: "IssueCreateInput" });
    expect(input.required).toEqual(["teamId"]);
    expect(input.properties.title).toEqual({ kind: "string", nullable: true });
    const union = ir.schemas.GuidanceRuleOriginWebhookPayload;
    expect(union).toEqual({
      kind: "union",
      variants: [
        { kind: "ref", name: "OrganizationOriginWebhookPayload" },
        { kind: "ref", name: "TeamOriginWebhookPayload" },
      ],
      nullable: false,
      discriminator: {
        property: "__typename",
        mapping: {
          OrganizationOriginWebhookPayload: "OrganizationOriginWebhookPayload",
          TeamOriginWebhookPayload: "TeamOriginWebhookPayload",
        },
      },
    });
  });

  it("turns field arguments into the request body and keeps non-null ones required", () => {
    expect(operation("issueCreate").body).toEqual({
      kind: "object",
      properties: { input: { kind: "ref", name: "IssueCreateInput" } },
      required: ["input"],
      additional: false,
      nullable: false,
    });
    // GraphQL has no requestBody.required flag. Lockstep derives it from the
    // same non-null-without-default variable rule that builds body.required.
    expect(operation("issueCreate").bodyRequired).toBe(true);
    const issues = object(operation("issues").body!);
    expect(issues.required).toEqual([]);
    expect(operation("issues").bodyRequired).toBe(false);
    expect(issues.properties.orderBy).toEqual({
      kind: "string",
      enum: ["createdAt", "updatedAt"],
      nullable: true,
    });
    expect(operation("viewer").body).toBeUndefined();
    expect(operation("viewer").bodyRequired).toBe(false);
  });

  it("keeps the document and the success schema produced by one walk", () => {
    const list = operation("issues");
    const nodes = resolveSchema(object(list.success).properties.nodes!, ir.schemas);
    if (nodes.kind !== "array") throw new Error("issues.nodes is not an array");
    const shaped = object(nodes.items);
    expect(selectedFields(list.graphql!.document, "nodes").sort()).toEqual(Object.keys(shaped.properties).sort());

    const get = operation("issue");
    expect(selectedFields(get.graphql!.document, "issue").sort()).toEqual(Object.keys(shaped.properties).sort());

    const create = operation("issueCreate");
    expect(selectedFields(create.graphql!.document, "issueCreate").sort()).toEqual(
      Object.keys(object(create.success).properties).sort(),
    );
  });

  it("declares the variables the document uses", () => {
    expect(operation("issueCreate").graphql!.document).toContain("mutation issueCreate($input: IssueCreateInput!)");
    expect(operation("issueCreate").graphql!.document).toContain("issueCreate(input: $input)");
    expect(operation("issues").graphql!.document).toContain("$sort: [IssueSortInput!]");
    expect(operation("viewer").graphql!.document).toBe("query viewer {\n  viewer {\n    active\n    admin\n    avatarUrl\n    createdAt\n    displayName\n    email\n    guest\n    id\n    name\n    updatedAt\n    url\n  }\n}");
  });

  it("reports the transport that HTTP alone cannot express", () => {
    expect(operation("issue").graphql).toMatchObject({ field: "issue" });
    expect(operation("issue").errorStatuses).toEqual([]);
    expect(operation("issue").successStatus).toBe(200);
  });
});

describe("naming from the type graph", () => {
  it("names a resource after the entity it returns, not after the field", () => {
    // `viewer` is the field name; `User` is the entity, and the resource follows the entity.
    expect(ir.resources.map((resource) => resource.name)).toEqual([
      "issue-labels",
      "issue-priority-values",
      "issues",
      "users",
    ]);
    expect(operation("viewer").name).toBe("users.get");
  });

  it("reads a connection through to its node type", () => {
    expect(operation("issues").kind).toBe("list");
    expect(operation("issues").name).toBe("issues.list");
    expect(operation("issueLabels").name).toBe("issue-labels.list");
  });

  it("reads a mutation payload through to the entity it wraps", () => {
    // issueCreate returns IssuePayload, which carries one Issue.
    expect(operation("issueCreate").name).toBe("issues.create");
    expect(operation("issueLabelCreate").name).toBe("issue-labels.create");
  });

  it("takes the verb from the shape pass, in either position", () => {
    expect(operation("issueCreate").kind).toBe("create");
    expect(operation("issueUpdate").kind).toBe("update");
    expect(operation("issueDelete").kind).toBe("delete");
    expect(operation("issueDelete").destructive).toBe(true);
    // Archive is not one of the five verbs, so it stays an action rather than being guessed.
    expect(operation("issueArchive").kind).toBe("action");
    expect(operation("issue").kind).toBe("get");
    expect(operation("issue").idempotent).toBe(true);
    expect(operation("issueCreate").idempotent).toBe(false);
  });

  it("splits a camel case type the way the shape pass splits a path", () => {
    expect(decamel("IssueLabel")).toEqual(["issue", "label"]);
    expect(decamel("attachmentLinkGitHubPR")).toEqual(["attachment", "link", "git", "hub", "pr"]);
    expect(pluralize("issue-label")).toBe("issue-labels");
    expect(pluralize("company")).toBe("companies");
    expect(pluralize("status")).toBe("statuses");
  });

  it("does not fall into one dumping-ground resource", () => {
    expect(groupingKind(ir)).toBe("good");
  });
});

describe("Relay pagination onto the existing Pagination type", () => {
  it("reads the cursor arguments and the connection payload", () => {
    expect(operation("issues").pagination).toEqual({
      style: "cursor",
      param: "after",
      limitParam: "first",
      itemsPath: "$.nodes",
      cursorPath: "$.pageInfo.endCursor",
    });
    expect(operation("issueLabels").pagination?.itemsPath).toBe("$.nodes");
  });

  it("leaves a plain list without pagination", () => {
    expect(operation("issuePriorityValues").kind).toBe("list");
    expect(operation("issuePriorityValues").pagination).toBeUndefined();
  });
});

// The four tests of the GraphQL reference server that stood here are gone with it (test/MIGRATION-pr5.md):
// the reference server is the stand-in, which reads OpenAPI and Swagger 2 and serves no GraphQL endpoint.
describe("the dispatch key of a GraphQL document", () => {
  it("reads the dispatch key out of a document the client reformatted", () => {
    expect(rootFieldOf("query issues($first: Int) { issues(first: $first) { nodes { id } } }")).toBe("issues");
    expect(rootFieldOf("{issue(id:\"x\"){id}}")).toBe("issue");
    expect(rootFieldOf("query Q($f: IssueFilter = {id: {eq: \"1\"}}) { issues { nodes { id } } }")).toBe("issues");
    expect(rootFieldOf("not a document")).toBeUndefined();
  });
});

describe("the response rule: errors are the verdict, data or no data", () => {
  // The bodies are the ones a GraphQL server answers with for each case, written out. They used to be
  // fetched from the GraphQL reference server, which the stand-in does not have.
  const issue = { id: "issue_1", title: "Fix the flaky login test", state: "open", assignee: null };

  it("fails a call whose data arrived, because a field under it complained", () => {
    // A resolver failure on a nullable field: the entity still resolves, the field is null, `errors` names its path.
    const body = { data: { issue: { ...issue, state: null } }, errors: [{ message: "resolver failed for state", path: ["issue", "state"] }] };

    let error: GraphqlError | undefined;
    try {
      readGraphqlResponse(body, "issue");
    } catch (thrown) {
      error = thrown as GraphqlError;
    }
    expect(error).toBeInstanceOf(GraphqlError);
    expect(error!.errors[0]!.path).toEqual(["issue", "state"]);
    // Nothing is discarded: the partial data rides on the failure.
    expect((error!.data as { issue: { id: string } }).issue.id).toBe("issue_1");
  });

  it("cannot tell a failed nullable field from an empty one by reading data", () => {
    const clean: { data: unknown; errors?: unknown } = { data: { issue } };
    const failed: { data: unknown; errors?: unknown } = { data: { issue }, errors: [{ message: "resolver failed for assignee", path: ["issue", "assignee"] }] };

    // Byte for byte the same data. `assignee` reads null either way, so a rule that
    // asks the data whether the call worked gets the same answer from both.
    expect(failed.data).toEqual(clean.data);
    expect(clean.errors).toBeUndefined();
    expect(failed.errors).toBeDefined();

    expect(readGraphqlResponse(clean, "issue")).toBeTruthy();
    expect(() => readGraphqlResponse(failed, "issue")).toThrow(GraphqlError);
  });

  it("fails a call the server refused to execute, which carries no data at all", () => {
    const body = { errors: [{ message: 'Cannot query field "ghost" on type "Query".' }] };
    expect(body).not.toHaveProperty("data");
    expect(() => readGraphqlResponse(body, "ghost")).toThrow(GraphqlError);
  });

  it("fails a call whose field came back null with an error beside it", () => {
    const body = { data: { issue: null }, errors: [{ message: "Entity not found: issue" }] };
    expect(() => readGraphqlResponse(body, "issue")).toThrow(/not found/);
  });

  it("unwraps the field when nothing complained", () => {
    const read = readGraphqlResponse({ data: { issue: { ...issue, id: "issue_2" } } }, "issue") as { id: string; title: string };
    expect(read.id).toBe("issue_2");
    expect(typeof read.title).toBe("string");
  });

  it("returns a null field that nobody complained about, and fails a field that never arrived", () => {
    expect(readGraphqlResponse({ data: { issue: null } }, "issue")).toBeNull();
    expect(() => readGraphqlResponse({ data: {} }, "issue")).toThrow(GraphqlError);
    expect(() => readGraphqlResponse("not a response", "issue")).toThrow(GraphqlError);
  });
});
