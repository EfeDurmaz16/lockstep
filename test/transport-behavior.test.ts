import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { generateSurfaces, parseOpenApi } from "./helpers/compat.js";
import { clientClassName } from "../src/legacy-emit/plan.js";
import { runHttp } from "../src/harness.js";
import { writeGenerated } from "../src/write.js";

const authFixture = JSON.parse(readFileSync(resolve("test/fixtures/auth-authority.openapi.json"), "utf8")) as Record<string, unknown>;
const paths = authFixture.paths as Record<string, unknown>;
paths["/and"] = {
  get: {
    operationId: "getAnd",
    security: [{ CookieKey: [], HeaderKey: [] }],
    responses: { "200": { description: "ok" } },
  },
};
paths["/write"] = {
  post: {
    operationId: "createWrite",
    security: [{ BearerAuth: [] }],
    requestBody: {
      required: true,
      content: {
        "application/json": {
          schema: {
            type: "object",
            required: ["value"],
            properties: { value: { type: "string" } },
          },
        },
      },
    },
    responses: { "200": { description: "ok" } },
  },
};

async function listen(
  handler: (request: IncomingMessage, response: ServerResponse) => void,
): Promise<{ url: string; close(): Promise<void> }> {
  const server = createServer(handler);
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

function json(response: ServerResponse, status = 200, body: unknown = { ok: true }): void {
  response.writeHead(status, { "content-type": "application/json", "x-request-id": "req_transport" });
  response.end(JSON.stringify(body));
}

/*
 * design-pr6 6.8: the legacy "generated TypeScript transport behavior" block pinned the single-file TypeScript
 * transport (sdk.ts compiled alone, client.raw, auth providers, injected Transport). Native kits vendor the
 * runtime, and each behavior is now proven over real sockets by the frozen vectors in three languages:
 *   APIPromise accessors and asResponse (a) options/request-id-on-result, retry/raw-mode-retries-too, runtime/ts/test/transport.test.ts
 *   invalid-JSON 200 (a) decode/malformed-json-is-decode
 *   sole asResponse body ownership (b, removed by design 6.7: asResponse returns a fresh copy)
 *   attempt timeout over a delayed body, ordinary and withResponse (a) timeout/every-attempt-times-out, timeout/per-attempt-timeout-then-retry-succeeds
 *   caller cancellation through body consumption (a) timeout/caller-abort-not-retried
 *   typed error metadata and redaction (a) errors/status-*, errors/credential-not-in-message, pure/redact-*
 *   concurrent request ids (a) options/no-shared-last-response-under-concurrency
 *   injected fetch or Transport exactly once (b, removed: the native client takes one fetch option)
 *   inherited, AND, query, public and OR auth (a) auth/and-requirement-sends-both, auth/or-picks-first-satisfied-alternative,
 *     auth/or-falls-to-next-alternative, auth/api-key-query-placement, auth/operation-without-security-sends-nothing, auth/per-operation-scheme
 *   optional auth (a) auth/operation-without-security-sends-nothing, auth/option-beats-env
 *   compatibility token (b, removed: no token option on native clients, D1-D12 CHANGELOG)
 *   missing credentials and provider failures (a) auth/missing-credential-fails-at-construction, auth/and-requirement-missing-partner-fails-before-send; providers (b, removed)
 *   pending auth provider bounded by abort and timeout (b, removed with providers)
 *   replay-safe timeout retried, caller abort never (a) timeout/per-attempt-timeout-then-retry-succeeds, timeout/caller-abort-not-retried
 *   fresh provider credential per retry (b, removed with providers)
 *   constructor headers over generated auth (a) options/default-headers-sent
 *   error classes (a) errors/*, timeout/*, retry/connection-reset-then-200
 *   transport that never settles (a) timeout/every-attempt-times-out
 *   408 and 409 retried (a) retry/get-408-retried, retry/get-409-retried
 *   one-second base with twenty-percent jitter (b, the contract is 500 ms and 0.25: pure/backoff-*, retry/backoff-within-bounds)
 *   connection failure retried (a) retry/connection-reset-then-200
 *   maxElapsedTime (b, replaced by the contract's retry budget: retry/budget-caps-retries; retry.maxTotalDelayMs has no vector yet)
 *   write retried only with the caller key (a) idempotency/caller-key-wins, idempotency/unkeyed-post-sent-once
 *   redirects (a) security/same-origin-redirect-followed-with-auth, security/cross-origin-redirect-drops-credentials, security/cross-origin-redirect-refused-for-json
 */

describe("harness named credentials", () => {
  it("sends distinct per-scheme credentials for AND requirements and keeps the token fallback", async () => {
    const ir = parseOpenApi("auth-authority.openapi.json", JSON.stringify(authFixture));
    const seen: Array<{ path: string; apiKey?: string; cookie?: string }> = [];
    const server = await listen((request, response) => {
      const url = new URL(request.url ?? "/", "http://local");
      seen.push({
        path: url.pathname + url.search,
        apiKey: request.headers["x-api-key"] as string | undefined,
        cookie: request.headers.cookie,
        ...(request.headers.authorization ? { authorization: request.headers.authorization } : {}),
      });
      json(response);
    });
    try {
      const observations = await runHttp(ir, [
        { name: "and", operationId: "getAnd", args: {} },
        { name: "query", operationId: "getQuery", args: {} },
        // security [{}, { BasicAuth: [] }]: the SDK sends a configured credential, so the baseline must too.
        { name: "optional", operationId: "getOptional", args: {} },
      ], {
        baseUrl: server.url,
        token: "legacy-token",
        credentials: { CookieKey: "cookie-secret", HeaderKey: "header-secret" },
      });
      expect(seen).toEqual([
        { path: "/and", apiKey: "header-secret", cookie: "session=cookie-secret" },
        { path: "/query?api_key=legacy-token", apiKey: undefined, cookie: undefined },
        { path: "/optional", apiKey: undefined, cookie: undefined, authorization: `Basic ${Buffer.from("legacy-token:").toString("base64")}` },
      ]);
      expect(observations.every((row) => row.status === 200)).toBe(true);
      // Named credentials are secrets: none may survive into the recorded traces.
      const trace = JSON.stringify(observations);
      expect(trace).not.toContain("cookie-secret");
      expect(trace).not.toContain("header-secret");
      expect(trace).not.toContain("legacy-token");
    } finally {
      await server.close();
    }
  });
});

describe("declared scheme named kind", () => {
  it("treats a keyed auth map as a map, redacts every scheme, and documents each credential env", async () => {
    const spec = JSON.stringify({
      openapi: "3.1.0",
      info: { title: "Kind", version: "1" },
      servers: [{ url: "https://k.example" }],
      security: [{ kind: [], other: [] }],
      paths: {
        "/things": {
          get: { operationId: "listThings", responses: { "200": { description: "ok" } } },
        },
      },
      components: {
        securitySchemes: {
          kind: { type: "apiKey", in: "header", name: "X-Kind" },
          other: { type: "apiKey", in: "header", name: "X-Other" },
        },
      },
    });
    const ir = parseOpenApi("kind.json", spec);
    const files = generateSurfaces(ir).files;
    // Every declared scheme is in the kit constants the runtimes redact from, not only the legacy projection.
    expect(files["sdk/core/constants.ts"]).toContain('{ id: "kind", placement: { header: "X-Kind" }, env: "KIND_API_KEY" }');
    expect(files["sdk/core/constants.ts"]).toContain('{ id: "other", placement: { header: "X-Other" }, env: "KIND_OTHER" }');
    const pyConstants = Object.entries(files).find(([path]) => path.endsWith("/_runtime/_constants.py"))?.[1] ?? "";
    expect(pyConstants).toContain('"placement": {"header": "X-Other"}');
    // The code-mode skill (emitted for large APIs) points at the AUTH_SCHEMES table in
    // mcp.ts. Kit docs carry no LOCKSTEP_ names. The table names the kit's own variables
    // (design-pr3 decision 3): the one credential name for the primary scheme, and an
    // own name for the scheme sent beside it in the AND requirement.
    const wideSpec = JSON.parse(spec) as { paths: Record<string, unknown> };
    for (let index = 1; index <= 17; index += 1) {
      wideSpec.paths[`/res${index}`] = {
        get: { operationId: `listRes${index}`, tags: [`res${index}`], responses: { "200": { description: "ok" } } },
      };
    }
    const wideFiles = generateSurfaces(parseOpenApi("kind-wide.json", JSON.stringify(wideSpec))).files;
    const skill = wideFiles["skills/kind-code-mode/SKILL.md"] ?? "";
    expect(skill).toContain("environment variables named in the `AUTH_SCHEMES` table in `mcp.ts`");
    expect(skill).not.toContain("LOCKSTEP_TOKEN");
    const table = /^const AUTH_SCHEMES: [^=]+= (\{.*\});$/m.exec(wideFiles["mcp.ts"] ?? "")?.[1] ?? "{}";
    const envs = Object.fromEntries(Object.entries(JSON.parse(table) as Record<string, { env: string }>).map(([name, row]) => [name, row.env]));
    expect(envs).toEqual({ kind: "KIND_API_KEY", other: "KIND_OTHER" });

    const dir = mkdtempSync(join(tmpdir(), "lockstep-kind-"));
    writeGenerated(dir, files);
    const mod = await import(pathToFileURL(join(dir, "dist/sdk/index.mjs")).href) as Record<string, unknown>;
    const Client = mod[clientClassName(ir)] as new (options: Record<string, unknown>) => { things: { list(): Promise<unknown> } };

    const seen: Array<{ kind?: string; other?: string }> = [];
    const server = await listen((request, response) => {
      seen.push({
        kind: request.headers["x-kind"] as string | undefined,
        other: request.headers["x-other"] as string | undefined,
      });
      json(response);
    });
    try {
      // A scheme named kind is a key of the native credentials map by scheme id, not a single credential.
      const client = new Client({ baseUrl: server.url, maxRetries: 0, credentials: { kind: "kind-secret", other: "other-secret" } });
      await client.things.list();
      expect(seen).toEqual([{ kind: "kind-secret", other: "other-secret" }]);
    } finally {
      await server.close();
    }
  });
});
