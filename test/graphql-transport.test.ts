import { createServer, type ServerResponse } from "node:http";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { generateSurfaces } from "./helpers/compat.js";
import { asyncClientClassName, clientClassName } from "../src/legacy-emit/plan.js";
import { parseGraphql } from "../src/graphql.js";
import { compare, runHttp, runPython, runTs } from "../src/harness.js";
import { executeScenario } from "../src/scenario.js";
import { writeGenerated } from "../src/write.js";
import { pythonEntryInDir } from "../src/emit/python/layout.js";

type APIPromise<T = unknown> = Promise<T> & {
  withResponse(): Promise<{ data: T; response: Response; requestId: string | null }>;
  asResponse(): Promise<Response>;
};
type GraphqlClient = {
  issue_priority_values: { issuePriorityValues(): APIPromise };
};
type ErrorClass = abstract new (...args: never[]) => Error;
type GraphqlRuntime = {
  Client: new (options: { baseUrl: string; apiKey: string; maxRetries: number }) => GraphqlClient;
  ApiError: ErrorClass;
  ResponseDecodeError: ErrorClass;
};

/*
 * design-pr6 6.8: the TypeScript cases below drove the old single-file client (client.raw, token:, GraphqlError
 * with partialData and errors, asResponse validated like a call). On the native kit (CHANGELOG: GraphQL kits
 * raise ApiError when errors is not empty):
 *   errors on 200 json and text/plain rejected, not retried (b, ApiError whose body is the envelope: partial data and errors)
 *   errors on a 500 (b: a non-2xx stays a transport failure and its retries follow the status, DECISIONS 2026-08-25;
 *     the error body still carries the envelope)
 *   empty, null, missing data and 204 rejected (b, ResponseDecodeError with the status)
 *   asResponse rejecting (b, removed: asResponse is the raw escape and returns the response unread)
 *   explicit null data[field] returned (b), raw response readable once (b)
 */
async function loadRuntime(): Promise<GraphqlRuntime> {
  const schemaPath = resolve("examples/linear/schema.graphql");
  const ir = parseGraphql(schemaPath, readFileSync(schemaPath, "utf8"));
  const dir = mkdtempSync(join(tmpdir(), "lockstep-ts-graphql-transport-"));
  writeGenerated(dir, generateSurfaces(ir, { sanitizeIds: true }).files);
  const mod = await import(pathToFileURL(join(dir, "dist/sdk/index.mjs")).href) as Record<string, unknown>;
  return {
    Client: mod[clientClassName(ir)] as GraphqlRuntime["Client"],
    ApiError: mod.ApiError as ErrorClass,
    ResponseDecodeError: mod.ResponseDecodeError as ErrorClass,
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
  ])("rejects GraphQL errors on ordinary and withResponse surfaces for HTTP $status with $contentType, carrying the envelope", async ({ status, contentType }) => {
    const runtime = await loadRuntime();
    let hits = 0;
    const server = await listen((response) => {
      hits += 1;
      graphqlFailure(response, status, contentType);
    });
    try {
      const maxRetries = 2;
      const client = new runtime.Client({ baseUrl: server.url, apiKey: "token", maxRetries });
      const calls = [
        () => client.issue_priority_values.issuePriorityValues(),
        () => client.issue_priority_values.issuePriorityValues().withResponse(),
      ];
      for (const call of calls) {
        const error = await rejection(call());
        expect(error).toBeInstanceOf(runtime.ApiError);
        expect(error).toMatchObject({
          status,
          requestId: `gql-${status}`,
          body: {
            data: { issuePriorityValues: [{ priority: 1, label: "Urgent" }] },
            errors: [{ message: "partial failure" }],
          },
        });
      }
      // A 200 is never retried; a 500 on a safe query follows the status like any other call.
      expect(hits).toBe(status === 200 ? 2 : 2 * (1 + maxRetries));
      // asResponse is the raw escape on a 2xx: the envelope is handed back unread.
      if (status === 200) expect((await client.issue_priority_values.issuePriorityValues().asResponse()).status).toBe(200);
    } finally {
      await server.close();
    }
  });

  it.each([
    { name: "an empty data object", status: 200, body: { data: {} } },
    { name: "null data", status: 200, body: { data: null } },
    { name: "missing data", status: 200, body: {} },
    { name: "a 204 response", status: 204, body: undefined },
  ])("rejects $name on ordinary and withResponse surfaces", async ({ status, body }) => {
    const runtime = await loadRuntime();
    let hits = 0;
    const server = await listen((response) => {
      hits += 1;
      graphqlEnvelope(response, status, body);
    });
    try {
      const client = new runtime.Client({ baseUrl: server.url, apiKey: "token", maxRetries: 0 });
      const calls = [
        () => client.issue_priority_values.issuePriorityValues(),
        () => client.issue_priority_values.issuePriorityValues().withResponse(),
      ];
      for (const call of calls) {
        const error = await rejection(call());
        expect(error).toBeInstanceOf(runtime.ResponseDecodeError);
        expect(error).toMatchObject({ status });
      }
      expect(hits).toBe(2);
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
      const client = new runtime.Client({ baseUrl: server.url, apiKey: "token", maxRetries: 0 });
      await expect(client.issue_priority_values.issuePriorityValues()).resolves.toBeNull();
    } finally {
      await server.close();
    }
  });

  it("returns one readable raw response after a valid GraphQL envelope", async () => {
    const runtime = await loadRuntime();
    let hits = 0;
    const envelope = { data: { issuePriorityValues: [{ priority: 1, label: "Urgent" }] } };
    const server = await listen((response) => {
      hits += 1;
      response.writeHead(200, { "content-type": "application/json", "x-request-id": "gql-valid" });
      response.end(JSON.stringify(envelope));
    });
    try {
      const client = new runtime.Client({ baseUrl: server.url, apiKey: "token", maxRetries: 0 });
      const response = await client.issue_priority_values.issuePriorityValues().asResponse();
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(envelope);
      expect(hits).toBe(1);
    } finally {
      await server.close();
    }
  });
});
