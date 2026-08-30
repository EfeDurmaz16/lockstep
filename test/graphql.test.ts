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
import { rootFieldOf, startReferenceServer } from "../src/serve.js";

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

describe("the oracle: one POST endpoint over real HTTP", () => {
  const post = async (url: string, body: unknown, token?: string) =>
    fetch(`${url}/graphql`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
    });

  it("answers every operation on one route, dispatching on the document", async () => {
    const server = await startReferenceServer(ir);
    try {
      const list = await post(server.url, { query: operation("issues").graphql!.document, variables: { first: 2 } }, server.token);
      expect(list.status).toBe(200);
      const page = (await list.json()) as { data: { issues: { nodes: { id: string }[]; pageInfo: { endCursor: string; hasNextPage: boolean } } } };
      expect(page.data.issues.nodes).toHaveLength(2);
      expect(page.data.issues.pageInfo.hasNextPage).toBe(true);

      // The same route and the same verb reach a different operation, because the body changed.
      const one = await post(
        server.url,
        { query: operation("issue").graphql!.document, variables: { id: page.data.issues.nodes[0]!.id } },
        server.token,
      );
      const got = (await one.json()) as { data: { issue: { id: string; title: string } } };
      expect(got.data.issue.id).toBe(page.data.issues.nodes[0]!.id);
      expect(typeof got.data.issue.title).toBe("string");
    } finally {
      await server.close();
    }
  });

  it("walks a connection by cursor and stops on hasNextPage", async () => {
    const server = await startReferenceServer(ir);
    try {
      const document = operation("issues").graphql!.document;
      const seen: string[] = [];
      let after: string | undefined;
      let pages = 0;
      for (; pages < 6; pages += 1) {
        const response = await post(server.url, { query: document, variables: { first: 2, after } }, server.token);
        const body = (await response.json()) as {
          data: { issues: { nodes: { id: string }[]; pageInfo: { endCursor: string; hasNextPage: boolean } } };
        };
        seen.push(...body.data.issues.nodes.map((node) => node.id));
        if (!body.data.issues.pageInfo.hasNextPage) break;
        after = body.data.issues.pageInfo.endCursor;
      }
      expect(seen).toEqual([...new Set(seen)]);
      expect(seen).toHaveLength(5);
      expect(pages).toBe(2);
    } finally {
      await server.close();
    }
  });

  it("round trips a mutation through the payload wrapper", async () => {
    const server = await startReferenceServer(ir);
    try {
      const created = await post(
        server.url,
        {
          query: operation("issueCreate").graphql!.document,
          variables: { input: { teamId: "team_1", title: "Compile GraphQL" } },
        },
        server.token,
      );
      const payload = (await created.json()) as { data: { issueCreate: { success: boolean; issue: { id: string } } } };
      expect(payload.data.issueCreate.success).toBe(true);
      const id = payload.data.issueCreate.issue.id;

      const fetched = await post(server.url, { query: operation("issue").graphql!.document, variables: { id } }, server.token);
      const body = (await fetched.json()) as { data: { issue: { id: string; title: string } } };
      expect(body.data.issue.id).toBe(id);
      expect(body.data.issue.title).toBe("Compile GraphQL");
    } finally {
      await server.close();
    }
  });

  it("answers a bad request the way a GraphQL server does", async () => {
    const server = await startReferenceServer(ir);
    try {
      const unknown = await post(server.url, { query: "query { ghost { id } }" }, server.token);
      expect(unknown.status).toBe(200);
      expect((await unknown.json()) as { errors: { message: string }[] }).toEqual({
        errors: [{ message: 'Cannot query field "ghost" on type "Query".' }],
      });

      const missing = await post(
        server.url,
        { query: operation("issue").graphql!.document, variables: { id: "issue_404" } },
        server.token,
      );
      expect(missing.status).toBe(200);
      const body = (await missing.json()) as { data: { issue: null }; errors: { message: string }[] };
      expect(body.data.issue).toBeNull();
      expect(body.errors[0]!.message).toContain("not found");

      expect((await post(server.url, { query: operation("issue").graphql!.document })).status).toBe(401);
      expect((await post(server.url, { notAQuery: true }, server.token)).status).toBe(400);
      expect((await fetch(`${server.url}/graphql`, { headers: { authorization: `Bearer ${server.token}` } })).status).toBe(404);
    } finally {
      await server.close();
    }
  });

  it("reads the dispatch key out of a document the client reformatted", () => {
    expect(rootFieldOf("query issues($first: Int) { issues(first: $first) { nodes { id } } }")).toBe("issues");
    expect(rootFieldOf("{issue(id:\"x\"){id}}")).toBe("issue");
    expect(rootFieldOf("query Q($f: IssueFilter = {id: {eq: \"1\"}}) { issues { nodes { id } } }")).toBe("issues");
    expect(rootFieldOf("not a document")).toBeUndefined();
  });
});

describe("the response rule: errors are the verdict, data or no data", () => {
  const post = async (server: { url: string; token: string }, body: unknown) =>
    (
      await fetch(`${server.url}/graphql`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${server.token}` },
        body: JSON.stringify(body),
      })
    ).json();

  it("fails a call whose data arrived, because a field under it complained", async () => {
    const server = await startReferenceServer(ir);
    try {
      server.armFieldError("issue", "state");
      const body = await post(server, { query: operation("issue").graphql!.document, variables: { id: "issue_1" } });

      // The shape that separates the candidates: usable data next to a complaint.
      const shown = (body as { data: { issue: { id: string; title: string; state: null } } }).data.issue;
      expect(shown.id).toBe("issue_1");
      expect(typeof shown.title).toBe("string");
      expect(shown.state).toBeNull();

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
    } finally {
      await server.close();
    }
  });

  it("cannot tell a failed nullable field from an empty one by reading data", async () => {
    const server = await startReferenceServer(ir);
    try {
      const request = { query: operation("issue").graphql!.document, variables: { id: "issue_1" } };
      const clean = (await post(server, request)) as { data: unknown; errors?: unknown };
      server.armFieldError("issue", "assignee");
      const failed = (await post(server, request)) as { data: unknown; errors?: unknown };

      // Byte for byte the same data. `assignee` reads null either way, so a rule that
      // asks the data whether the call worked gets the same answer from both.
      expect(failed.data).toEqual(clean.data);
      expect(clean.errors).toBeUndefined();
      expect(failed.errors).toBeDefined();

      expect(readGraphqlResponse(clean, "issue")).toBeTruthy();
      expect(() => readGraphqlResponse(failed, "issue")).toThrow(GraphqlError);
    } finally {
      await server.close();
    }
  });

  it("fails a call the server refused to execute, which carries no data at all", async () => {
    const server = await startReferenceServer(ir);
    try {
      const body = await post(server, { query: "query { ghost { id } }" });
      expect(body).not.toHaveProperty("data");
      expect(() => readGraphqlResponse(body, "ghost")).toThrow(GraphqlError);
    } finally {
      await server.close();
    }
  });

  it("fails a call whose field came back null with an error beside it", async () => {
    const server = await startReferenceServer(ir);
    try {
      const body = await post(server, { query: operation("issue").graphql!.document, variables: { id: "issue_404" } });
      expect(() => readGraphqlResponse(body, "issue")).toThrow(/not found/);
    } finally {
      await server.close();
    }
  });

  it("unwraps the field when nothing complained", async () => {
    const server = await startReferenceServer(ir);
    try {
      const body = await post(server, { query: operation("issue").graphql!.document, variables: { id: "issue_2" } });
      const issue = readGraphqlResponse(body, "issue") as { id: string; title: string };
      expect(issue.id).toBe("issue_2");
      expect(typeof issue.title).toBe("string");
    } finally {
      await server.close();
    }
  });

  it("returns a null field that nobody complained about, and fails a field that never arrived", () => {
    expect(readGraphqlResponse({ data: { issue: null } }, "issue")).toBeNull();
    expect(() => readGraphqlResponse({ data: {} }, "issue")).toThrow(GraphqlError);
    expect(() => readGraphqlResponse("not a response", "issue")).toThrow(GraphqlError);
  });
});
