import { createServer, type ServerResponse } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { generateSurfaces } from "./helpers/compat.js";
import { clientClassName } from "../src/legacy-emit/plan.js";
import type { Contract } from "../src/contract/types.js";
import { parseGraphql } from "../src/graphql.js";
import { createRuntimeContext } from "../src/runtime/context.js";
import { kitSubjects } from "../src/subjects/kit.js";
import type { KitSubjectId } from "../src/subjects/types.js";
import type { Script } from "../src/wirekit/script.js";
import { writeGenerated } from "../src/write.js";
import { callOf, subjectsOnSessions, type SubjectsOnSessions } from "./support/subjects-on-sessions.js";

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

const SUBJECTS: readonly KitSubjectId[] = ["ts", "python", "python-async", "cli", "mcp"];
const PRIORITY_VALUES = "POST /graphql#issuePriorityValues";
const uv = spawnSync("which", ["uv"], { encoding: "utf8" }).status === 0;
if (!uv) console.warn("graphql-transport: no uv on PATH, the Python subjects are expected to report toolchain-missing");
const partial = { data: { issuePriorityValues: [{ priority: 1, label: "Urgent" }] }, errors: [{ message: "partial failure" }] };

// The Linear kit's surfaces as subjects, each on its own recording server. `check` refuses GraphQL
// SDL (exit 2), so the kit's GraphQL behavior is asked of the subjects directly. The engine's
// contract reads OpenAPI only; the subjects use it to rename stale keys and drop dispatch
// constants, neither of which a GraphQL kit has, so an empty one stands in.
describe("every surface of the generated GraphQL kit, over HTTP", () => {
  const scratch = mkdtempSync(join(tmpdir(), "lockstep-graphql-subjects-"));
  const runtime = createRuntimeContext({ cwd: scratch, processEnv: process.env, cacheDir: join(scratch, "cache") });
  const noContract = { keys: () => [], operation: () => undefined } as unknown as Contract;
  let bench: SubjectsOnSessions;
  let calls = 0;

  beforeAll(async () => {
    const schemaPath = resolve("examples/linear/schema.graphql");
    const ir = parseGraphql(schemaPath, readFileSync(schemaPath, "utf8"));
    const kitDir = join(scratch, "kit");
    writeGenerated(kitDir, generateSurfaces(ir, { sanitizeIds: true }).files);
    bench = await subjectsOnSessions(SUBJECTS, (deps) => kitSubjects(kitDir, "generated", SUBJECTS, deps), { contract: noContract, runtime, scratch, credential: "fixture-token" });
  }, 120_000);

  afterAll(async () => {
    await bench?.close();
    await runtime.workspace.dispose();
    rmSync(scratch, { recursive: true, force: true });
  });

  const answer = (status: number, body: unknown, contentType = "application/json"): Script => ({
    steps: [{ match: { method: "POST", path: "/graphql" }, respond: [{ status, headers: { "content-type": contentType, "x-request-id": `gql-${status}` }, body: body === undefined ? { empty: true } : { text: JSON.stringify(body) } }] }],
  });

  it.each([
    { name: "errors with partial data at 200", status: 200, body: partial, contentType: "application/json" },
    { name: "errors with partial data at 500", status: 500, body: partial, contentType: "application/json" },
    { name: "errors with partial data at 200 labelled text/event-stream", status: 200, body: partial, contentType: "text/event-stream" },
    { name: "an errors-only envelope", status: 200, body: { errors: [{ message: "execution refused" }] }, contentType: "application/json" },
  ])("each surface fails on $name, and retries only what the status allows", async ({ status, body, contentType }) => {
    for (const id of SUBJECTS) {
      const subject = bench.subject(id);
      if (!uv && (id === "python" || id === "python-async")) continue;
      expect(subject.loadFailure(), id).toBeUndefined();
      const got = await subject.invoke(callOf(`gql-${(calls += 1)}`, PRIORITY_VALUES, answer(status, body, contentType)));
      expect(got.kind, id).toBe("ran");
      if (got.kind !== "ran") continue;
      expect(got.outcome.kind, `${id}: ${JSON.stringify(got.outcome)}`).toBe("error");
      if (got.outcome.kind === "error") expect(got.outcome.error, id).toMatchObject({ isSdkError: true, status });
      // errors is never retried: a 200 is sent once. A 500 is a transport failure whose retries follow the status, as
      // any other call's do (CHANGELOG, GraphQL kits), so a safe query may be sent again; each attempt is the 500.
      const sent = got.records.map((record) => [record.exchange.request.method, record.exchange.request.path, record.exchange.response?.status]);
      if (status === 200) expect(sent, id).toEqual([["POST", "/graphql", status]]);
      else expect(sent.length > 0 && sent.every((row) => JSON.stringify(row) === JSON.stringify(["POST", "/graphql", status])), `${id}: ${JSON.stringify(sent)}`).toBe(true);
    }
  }, 120_000);

  it.each([
    { name: "a 200 that omits the selected field", status: 200, body: { data: {} } },
    { name: "a 200 with null data", status: 200, body: { data: null } },
    { name: "a 500 without an errors array", status: 500, body: { message: "internal" } },
  ])("each surface fails on $name", async ({ status, body }) => {
    for (const id of SUBJECTS) {
      if (!uv && (id === "python" || id === "python-async")) continue;
      const got = await bench.subject(id).invoke(callOf(`gql-${(calls += 1)}`, PRIORITY_VALUES, answer(status, body)));
      expect(got.kind, id).toBe("ran");
      if (got.kind !== "ran") continue;
      expect(got.outcome.kind, `${id}: ${JSON.stringify(got.outcome)}`).toBe("error");
      expect(got.records.length, id).toBeGreaterThan(0);
      expect(got.records.every((record) => record.exchange.request.path === "/graphql"), id).toBe(true);
    }
  }, 120_000);

  it("each surface returns the selected value of an envelope with no errors", async () => {
    for (const id of SUBJECTS) {
      if (!uv && (id === "python" || id === "python-async")) continue;
      const got = await bench.subject(id).invoke(callOf(`gql-${(calls += 1)}`, PRIORITY_VALUES, answer(200, { data: partial.data })));
      expect(got.kind, id).toBe("ran");
      if (got.kind !== "ran") continue;
      expect(got.outcome, id).toMatchObject({ kind: "value", value: [{ priority: 1, label: "Urgent" }] });
      expect(got.records, id).toHaveLength(1);
    }
  }, 120_000);
});

describe("generated TypeScript GraphQL transport", () => {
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
    { name: "an errors-only envelope", status: 200, body: { errors: [{ message: "execution refused" }] } },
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
        // A non-empty errors array is an ApiError on the native kit (CHANGELOG); an envelope with no data and no errors does not decode.
        expect(error).toBeInstanceOf(body && "errors" in body ? runtime.ApiError : runtime.ResponseDecodeError);
        expect(error).toMatchObject({ status });
        // No partial data is invented for an envelope that carried none.
        if (body && !("data" in body)) expect(error.partialData).toBeUndefined();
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
