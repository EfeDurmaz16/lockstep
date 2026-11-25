import { createServer, type ServerResponse } from "node:http";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { generateSurfaces } from "./helpers/compat.js";
import { asyncClientClassName, clientClassName } from "../src/legacy-emit/plan.js";
import { parseGraphql } from "../src/graphql.js";
import { compare, runHttp, runPython, runTs } from "./helpers/legacy/harness.js";
import { executeScenario } from "./helpers/legacy/scenario.js";
import { writeGenerated } from "../src/write.js";
import { pythonEntryInDir } from "../src/py-sdk/entry.js";

type APIResponse<T> = { data: T; response: Response; requestId?: string };
type APIPromise<T = unknown> = Promise<T> & {
  withResponse(): Promise<APIResponse<T>>;
  asResponse(): Promise<Response>;
};
type GraphqlClient = {
  raw: { issuePriorityValues(): APIPromise };
};
type GraphqlRuntime = {
  Client: new (options: { baseUrl: string; token: string; maxRetries: number }) => GraphqlClient;
  GraphqlError: abstract new (...args: never[]) => Error;
};

async function loadRuntime(): Promise<GraphqlRuntime> {
  const schemaPath = resolve("examples/linear/schema.graphql");
  const ir = parseGraphql(schemaPath, readFileSync(schemaPath, "utf8"));
  const dir = mkdtempSync(join(tmpdir(), "lockstep-ts-graphql-transport-"));
  writeGenerated(dir, generateSurfaces(ir, { sanitizeIds: true }).files);
  const js = ts.transpileModule(readFileSync(join(dir, "sdk.ts"), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    fileName: "sdk.ts",
  }).outputText;
  const output = join(dir, "sdk.mjs");
  writeFileSync(output, js);
  const mod = await import(pathToFileURL(output).href) as Record<string, unknown>;
  return {
    Client: mod[clientClassName(ir)] as GraphqlRuntime["Client"],
    GraphqlError: mod.GraphqlError as GraphqlRuntime["GraphqlError"],
  };
}

async function listen(
  handler: (response: ServerResponse) => void,
): Promise<{ url: string; close(): Promise<void> }> {
  const server = createServer((_request, response) => handler(response));
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("expected TCP address");
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((done) => {
      server.close(() => done());
      server.closeAllConnections();
    }),
  };
}

function graphqlFailure(response: ServerResponse, status: number, contentType: string): void {
  response.writeHead(status, { "content-type": contentType, "x-request-id": `gql-${status}` });
  response.end(JSON.stringify({
    data: { issuePriorityValues: [{ priority: 1, label: "Urgent" }] },
    errors: [{ message: "partial failure" }],
  }));
}

function graphqlEnvelope(response: ServerResponse, status: number, body?: unknown): void {
  response.writeHead(status, { "content-type": "application/json", "x-request-id": `gql-${status}` });
  response.end(body === undefined ? undefined : JSON.stringify(body));
}

async function rejection(promise: Promise<unknown>): Promise<Error & Record<string, unknown>> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof Error) return error as Error & Record<string, unknown>;
    throw new Error("generated client rejected with a non-Error value");
  }
  throw new Error("expected generated GraphQL call to reject");
}

describe("generated TypeScript GraphQL transport", () => {
  it("keeps conformance red when HTTP and every generated SDK reject the same GraphQL error envelope", async () => {
    const schemaPath = resolve("examples/linear/schema.graphql");
    const ir = parseGraphql(schemaPath, readFileSync(schemaPath, "utf8"));
    const operation = ir.resources.flatMap((resource) => resource.operations)
      .find((candidate) => candidate.graphql?.field === "issuePriorityValues");
    expect(operation).toBeDefined();
    const dir = mkdtempSync(join(tmpdir(), "lockstep-graphql-all-fail-"));
    writeGenerated(dir, generateSurfaces(ir, { sanitizeIds: true }).files);
    const server = await listen((response) => graphqlFailure(response, 200, "application/json"));
    try {
      const steps = [{ name: "priority-values", operationId: operation!.id, args: {} }];
      const options = { baseUrl: server.url, token: "fixture-token" };
      const http = await runHttp(ir, steps, options);
      const ts = await runTs(join(dir, "sdk.ts"), clientClassName(ir), ir, steps, options);
      const py = await runPython(pythonEntryInDir(dir), clientClassName(ir), ir, steps, options);
      const pyAsync = await runPython(pythonEntryInDir(dir), asyncClientClassName(ir), ir, steps, options);
      expect([...http, ...ts, ...py, ...pyAsync]).toEqual([
        expect.objectContaining({ surface: "http", ok: false, status: 200, failureKind: "graphql" }),
        expect.objectContaining({ surface: "ts", ok: false, status: 200 }),
        expect.objectContaining({ surface: "py", ok: false, status: 200 }),
        expect.objectContaining({ surface: "py", ok: false, status: 200 }),
      ]);
      const report = compare(http, [...ts, ...py, ...pyAsync], ir.schemas);
      expect(report.ok).toBe(false);
      expect(report.mismatches).toEqual([
        expect.objectContaining({
          surface: "http",
          label: "oracle",
          cause: "HTTP oracle failed unexpectedly: GraphQL response contained 1 error",
        }),
      ]);
    } finally {
      await server.close();
    }
  }, 40_000);

  it.each([
    { status: 200, contentType: "application/json" },
    { status: 500, contentType: "application/json" },
    { status: 200, contentType: "text/event-stream" },
  ])("marks GraphQL errors as HTTP-oracle failures at status $status with $contentType and preserves partial data", async ({ status, contentType }) => {
    const schemaPath = resolve("examples/linear/schema.graphql");
    const ir = parseGraphql(schemaPath, readFileSync(schemaPath, "utf8"));
    const operation = ir.resources.flatMap((resource) => resource.operations)
      .find((candidate) => candidate.graphql?.field === "issuePriorityValues");
    expect(operation).toBeDefined();
    let hits = 0;
    const server = await listen((response) => {
      hits += 1;
      graphqlFailure(response, status, contentType);
    });
    try {
      const [observation] = await runHttp(ir, [{
        name: "priority-values",
        operationId: operation!.id,
        args: {},
      }], server.url);
      expect(observation).toMatchObject({
        surface: "http",
        ok: false,
        status,
        error: "GraphQL response contained 1 error",
        value: [{ priority: 1, label: "Urgent" }],
        response: {
          status,
          body: {
            data: { issuePriorityValues: [{ priority: 1, label: "Urgent" }] },
            errors: [{ message: "partial failure" }],
          },
        },
      });
      expect(hits).toBe(1);
      const report = compare([observation!], [{
        surface: "ts",
        step: "priority-values",
        operationId: operation!.id,
        ok: true,
        status,
        value: { issuePriorityValues: [{ priority: 1, label: "Urgent" }] },
      }], ir.schemas);
      expect(report.ok).toBe(false);
      expect(report.mismatches[0]?.cause).toContain("HTTP failed while ts succeeded: GraphQL response contained 1 error");
    } finally {
      await server.close();
    }
  });

  it.each([
    { name: "a 500 without an errors array", status: 500, body: { message: "internal" } },
    { name: "a 200 that omits the selected field", status: 200, body: { data: {} } },
  ])("reports the reader message instead of an error count for $name", async ({ status, body }) => {
    const schemaPath = resolve("examples/linear/schema.graphql");
    const ir = parseGraphql(schemaPath, readFileSync(schemaPath, "utf8"));
    const operation = ir.resources.flatMap((resource) => resource.operations)
      .find((candidate) => candidate.graphql?.field === "issuePriorityValues");
    expect(operation).toBeDefined();
    const server = await listen((response) => graphqlEnvelope(response, status, body));
    try {
      const [observation] = await runHttp(ir, [{
        name: "priority-values",
        operationId: operation!.id,
        args: {},
      }], server.url);
      expect(observation).toMatchObject({
        ok: false,
        status,
        failureKind: "graphql",
        error: 'GraphQL response carried neither data for "issuePriorityValues" nor an error',
        response: { body },
      });
      expect(observation).toHaveProperty("value", undefined);
    } finally {
      await server.close();
    }
  });

  it("captures from partial data on an error envelope with the shape a success uses", async () => {
    const schemaPath = resolve("examples/linear/schema.graphql");
    const ir = parseGraphql(schemaPath, readFileSync(schemaPath, "utf8"));
    const operations = ir.resources.flatMap((resource) => resource.operations);
    const list = operations.find((candidate) => candidate.graphql?.field === "issuePriorityValues");
    const byId = operations.find((candidate) => candidate.graphql?.field === "issue");
    expect(list).toBeDefined();
    expect(byId).toBeDefined();
    const server = await listen((response) => graphqlEnvelope(response, 200, {
      data: { issuePriorityValues: [{ priority: 1, label: "Urgent" }] },
      errors: [{ message: "partial failure" }],
    }));
    try {
      const run = await executeScenario(ir, {
        name: "capture-partial",
        steps: [
          { name: "priority-values", operation: list!.id, capture: { label: "$.0.label" } },
          { name: "issue", operation: byId!.id, args: { id: "$label" } },
        ],
      }, { baseUrl: server.url, token: "fixture-token" }, []);
      expect(run.report.mismatches.map((mismatch) => mismatch.step)).toEqual(["priority-values", "issue"]);
      expect(run.steps[1]?.args).toEqual({ id: "Urgent" });
    } finally {
      await server.close();
    }
  });

  it("marks an errors-only GraphQL envelope as a failure without inventing partial data", async () => {
    const schemaPath = resolve("examples/linear/schema.graphql");
    const ir = parseGraphql(schemaPath, readFileSync(schemaPath, "utf8"));
    const operation = ir.resources.flatMap((resource) => resource.operations)
      .find((candidate) => candidate.graphql?.field === "issuePriorityValues");
    expect(operation).toBeDefined();
    const server = await listen((response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ errors: [{ message: "execution refused" }] }));
    });
    try {
      const [observation] = await runHttp(ir, [{
        name: "priority-values",
        operationId: operation!.id,
        args: {},
      }], server.url);
      expect(observation).toMatchObject({
        ok: false,
        status: 200,
        error: "GraphQL response contained 1 error",
        response: { body: { errors: [{ message: "execution refused" }] } },
      });
      expect(observation).toHaveProperty("value", undefined);
    } finally {
      await server.close();
    }
  });

  it.each([
    { status: 200, contentType: "application/json" },
    { status: 200, contentType: "text/plain" },
    { status: 500, contentType: "application/json" },
  ])("rejects GraphQL errors on ordinary, withResponse, and asResponse surfaces for HTTP $status with $contentType without retrying", async ({ status, contentType }) => {
    const runtime = await loadRuntime();
    let hits = 0;
    const server = await listen((response) => {
      hits += 1;
      graphqlFailure(response, status, contentType);
    });
    try {
      const client = new runtime.Client({ baseUrl: server.url, token: "token", maxRetries: 2 });
      const calls = [
        () => client.raw.issuePriorityValues(),
        () => client.raw.issuePriorityValues().withResponse(),
        () => client.raw.issuePriorityValues().asResponse(),
      ];
      for (const call of calls) {
        const error = await rejection(call());
        expect(error).toBeInstanceOf(runtime.GraphqlError);
        expect(error).toMatchObject({
          status,
          requestId: `gql-${status}`,
          partialData: { issuePriorityValues: [{ priority: 1, label: "Urgent" }] },
          errors: [{ message: "partial failure" }],
        });
      }
      expect(hits).toBe(3);
    } finally {
      await server.close();
    }
  });

  it.each([
    { name: "an empty data object", status: 200, body: { data: {} } },
    { name: "null data", status: 200, body: { data: null } },
    { name: "missing data", status: 200, body: {} },
    { name: "a 204 response", status: 204, body: undefined },
  ])("rejects $name on ordinary, withResponse, and asResponse surfaces", async ({ status, body }) => {
    const runtime = await loadRuntime();
    let hits = 0;
    const server = await listen((response) => {
      hits += 1;
      graphqlEnvelope(response, status, body);
    });
    try {
      const client = new runtime.Client({ baseUrl: server.url, token: "token", maxRetries: 0 });
      const calls = [
        () => client.raw.issuePriorityValues(),
        () => client.raw.issuePriorityValues().withResponse(),
        () => client.raw.issuePriorityValues().asResponse(),
      ];
      for (const call of calls) {
        const error = await rejection(call());
        expect(error).toBeInstanceOf(runtime.GraphqlError);
        expect(error).toMatchObject({ status });
      }
      expect(hits).toBe(3);
    } finally {
      await server.close();
    }
  });

  it("returns an explicitly selected null when the envelope carries no errors", async () => {
    const runtime = await loadRuntime();
    const server = await listen((response) => graphqlEnvelope(response, 200, {
      data: { issuePriorityValues: null },
    }));
    try {
      const client = new runtime.Client({ baseUrl: server.url, token: "token", maxRetries: 0 });
      await expect(client.raw.issuePriorityValues()).resolves.toBeNull();
    } finally {
      await server.close();
    }
  });

  it("returns one readable raw response after a valid GraphQL envelope passes validation", async () => {
    const runtime = await loadRuntime();
    let hits = 0;
    const envelope = { data: { issuePriorityValues: [{ priority: 1, label: "Urgent" }] } };
    const server = await listen((response) => {
      hits += 1;
      response.writeHead(200, { "content-type": "application/json", "x-request-id": "gql-valid" });
      response.end(JSON.stringify(envelope));
    });
    try {
      const client = new runtime.Client({ baseUrl: server.url, token: "token", maxRetries: 0 });
      const response = await client.raw.issuePriorityValues().asResponse();
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(envelope);
      expect(hits).toBe(1);
    } finally {
      await server.close();
    }
  });
});
