import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { runHttp } from "../src/harness.js";
import { operationRef, operationsOf } from "../src/ir.js";
import { parseOpenApi } from "./helpers/compat.js";
import { startReferenceServer } from "../src/serve.js";
import { authClassDrift, formatTrust, runTrust, trustExitCode, trustGetCandidates, trustVerdict, writeTrustFolder } from "../src/trust.js";
import { formatHelp } from "../src/help.js";
import { defaultRegistryPath } from "../src/adapt.js";
import { liveHostReachable, warnOfflineSkip } from "./helpers/live-host.js";

const UNKNOWN_KEY = "syntactically_valid_unknown_test_key";
const NON_MANAGEMENT_KEY = "authenticated_non_management_test_key";
const MANAGEMENT_KEY = "authenticated_management_test_key";
const AMBIGUOUS_KEY = "authenticated_ambiguous_test_key";

type FixtureResponse = { status: number; body: unknown; raw?: boolean };

const insufficientResponses: Record<string, FixtureResponse> = {
  "/activity": {
    status: 403,
    body: { error: "Only management keys can fetch activity for an account" },
  },
  "/analytics/meta": {
    status: 403,
    body: { error: "Only management keys can access analytics" },
  },
  "/byok": { status: 401, body: "Invalid management key", raw: true },
  "/credits": { status: 200, body: { data: { total_credits: 0, total_usage: 0 } } },
  "/guardrails": { status: 401, body: { error: "Invalid management key" } },
  "/guardrails/assignments/keys": { status: 401, body: { error: "Invalid management key" } },
  "/guardrails/assignments/members": { status: 401, body: { error: "Invalid management key" } },
  "/keys": { status: 401, body: { error: "Invalid API key" } },
  "/observability/destinations": { status: 401, body: { error: "Invalid management key" } },
  "/organization/members": { status: 401, body: { error: "Unauthorized" } },
  "/scim/group-mappings": { status: 401, body: { error: "Invalid management key" } },
  "/scim/groups": { status: 401, body: { error: "Invalid management key" } },
  "/workspaces": { status: 401, body: { error: "Invalid management key" } },
};

const insufficientStatuses = Object.fromEntries(
  Object.entries(insufficientResponses).map(([path, response]) => [path, response.status]),
);

async function startOpenRouterAuthServer(): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    const recorded = insufficientResponses[path];
    if (req.method !== "GET" || !recorded) {
      res.statusCode = 404;
      res.end();
      return;
    }

    const authorization = req.headers.authorization;
    let response: FixtureResponse;
    if (authorization === `Bearer ${NON_MANAGEMENT_KEY}`) {
      response = recorded;
    } else if (authorization === `Bearer ${AMBIGUOUS_KEY}`) {
      response = path === "/credits"
        ? { status: 200, body: { data: { total_credits: 0, total_usage: 0 } } }
        : path === "/workspaces"
          ? { status: 200, body: { data: [] } }
          : recorded;
    } else if (authorization === `Bearer ${MANAGEMENT_KEY}`) {
      response = path === "/credits"
        ? { status: 200, body: { data: { total_credits: 100.5, total_usage: 25.75 } } }
        : { status: 200, body: { data: [] } };
    } else if (authorization === undefined) {
      response = { status: 401, body: { error: "Missing Authentication header" } };
    } else {
      response = { status: 401, body: { error: "Invalid API key" } };
    }

    res.statusCode = response.status;
    res.setHeader("content-type", response.raw ? "text/plain" : "application/json");
    res.end(response.raw ? String(response.body) : JSON.stringify(response.body));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => new Promise((done, fail) => {
      server.close((error) => (error ? fail(error) : done()));
      server.closeAllConnections();
    }),
  };
}

function openRouterAuthIr() {
  return parseOpenApi(
    "openrouter-management-auth",
    readFileSync(resolve("test/fixtures/openrouter-management-auth.yaml"), "utf8"),
  );
}

describe("lockstep trust", () => {
  it("refuses an incomplete IR before contacting live HTTP, unless the overlay waives it", async () => {
    const ir = parseOpenApi(
      "incomplete-trust",
      `openapi: 3.1.0
info: { title: Incomplete Trust, version: "1" }
paths:
  /widgets:
    get:
      operationId: listWidgets
      responses:
        "200": { description: widgets }
  /jobs:
    get:
      operationId: listJobs
      responses:
        "2XX": { description: jobs }
`,
    );
    let contacts = 0;
    const server = createServer((_req, res) => {
      contacts += 1;
      res.setHeader("content-type", "application/json");
      res.end("[]");
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no listen port");
    try {
      await expect(runTrust(ir, { baseUrl: `http://127.0.0.1:${address.port}` })).rejects.toThrow([
        "trust refuses an incomplete IR:",
        "- GET /jobs - success response range 2XX is not supported; exact success status required",
      ].join("\n"));
      expect(contacts).toBe(0);

      const waived = await runTrust(ir, {
        baseUrl: `http://127.0.0.1:${address.port}`,
        waiveOmissions: ["GET /jobs"],
      });
      expect(contacts).toBeGreaterThan(0);
      expect(waived.waivedOmissions).toEqual([
        "GET /jobs - success response range 2XX is not supported; exact success status required",
      ]);
      expect(formatTrust(waived)).toContain("waived GET /jobs");
      const out = mkdtempSync(join(tmpdir(), "lockstep-trust-waived-"));
      writeTrustFolder(out, waived);
      for (const file of ["VERDICT.md", "README.md", "report.html"]) {
        expect(readFileSync(join(out, file), "utf8")).toContain("GET /jobs - success response range 2XX");
      }
    } finally {
      await new Promise<void>((done) => server.close(() => done()));
    }
  });

  it("sends an operation-level query API key when the root is explicitly public", async () => {
    const token = "query_transport_test_key";
    const seen: string[] = [];
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      seen.push(url.searchParams.get("api_key") ?? "");
      const authorized = req.method === "GET" && url.pathname === "/widgets" && url.searchParams.get("api_key") === token;
      res.statusCode = authorized ? 200 : 401;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(authorized ? { ok: true } : { error: "unauthorized" }));
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const ir = parseOpenApi(
      "public-root-query-key",
      `openapi: 3.1.0
info: { title: Public Root Query Key, version: "1" }
servers: [{ url: ${baseUrl} }]
components:
  securitySchemes:
    QueryKey: { type: apiKey, in: query, name: api_key }
security: []
paths:
  /widgets:
    get:
      operationId: listWidgets
      security: [{ QueryKey: [] }]
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema:
                type: object
                required: [ok]
                properties: { ok: { type: boolean } }
`,
    );
    try {
      const report = await runTrust(ir, {
        baseUrl,
        token,
        registry: resolve("test/fixtures/no-openrouter-registry.json"),
      });

      expect(ir.authSchemes?.QueryKey).toEqual({ kind: "apiKey", in: "query", name: "api_key" });
      expect(operationsOf(ir)[0]?.authRequirements).toEqual([{ schemes: [{ name: "QueryKey", scopes: [] }] }]);
      expect(seen).toEqual([token]);
      expect(report.probed).toEqual([
        { operationId: "listWidgets", method: "GET", path: "/widgets", status: 200, ok: true },
      ]);
      expect(report.authClasses[0]).toMatchObject({ state: "insufficient" });
      expect(trustExitCode(report)).toBe(0);
    } finally {
      await new Promise<void>((done, fail) => {
        server.close((error) => (error ? fail(error) : done()));
        server.closeAllConnections();
      });
    }
  });

  it("fails closed when --limit 0 runs no live GET evidence", async () => {
    const ir = parseOpenApi(
      "zero-trust-coverage",
      `openapi: 3.1.0
info: { title: Zero Trust Coverage, version: "1" }
servers: [{ url: http://127.0.0.1:1 }]
paths:
  /widgets:
    get:
      operationId: listWidgets
      responses: { "200": { description: ok } }
`,
    );
    const report = await runTrust(ir, {
      baseUrl: ir.baseUrl,
      limit: 0,
      registry: resolve("test/fixtures/no-openrouter-registry.json"),
    });

    expect(report.coverage).toEqual({ probeable: 1, probed: 0, skipped: 1, limit: 0 });
    expect(report.verdict).toContain("No live GET evidence ran");
    expect(report.verdict).toContain("Do not treat this report as a verified claim");
    expect(report.verdict).not.toContain("Required fields held");
    expect(trustExitCode(report)).toBe(2);
  });

  it("fails closed when the spec exposes no probeable GET at all", async () => {
    const ir = parseOpenApi(
      "no-probeable-gets",
      `openapi: 3.1.0
info: { title: No Probeable GETs, version: "1" }
servers: [{ url: http://127.0.0.1:1 }]
paths:
  /users/{id}:
    get:
      operationId: getUser
      parameters: [{ name: id, in: path, required: true, schema: { type: string } }]
      responses: { "200": { description: ok } }
`,
    );
    const report = await runTrust(ir, {
      baseUrl: ir.baseUrl,
      registry: resolve("test/fixtures/no-openrouter-registry.json"),
    });

    expect(report.coverage).toMatchObject({ probeable: 0, probed: 0, skipped: 0 });
    expect(report.verdict).toContain("No live GET evidence ran");
    expect(report.verdict).toContain("The spec exposed no automatically probeable GET operations.");
    expect(report.verdict).not.toContain("All 0 probeable");
    expect(trustExitCode(report)).toBe(2);
  });

  it("fails closed when a selected GET receives no HTTP status", async () => {
    const server = createServer();
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await new Promise<void>((done, fail) => server.close((error) => (error ? fail(error) : done())));
    const ir = parseOpenApi(
      "unreachable-trust-endpoint",
      `openapi: 3.1.0
info: { title: Unreachable Trust Endpoint, version: "1" }
servers: [{ url: ${baseUrl} }]
paths:
  /widgets:
    get:
      operationId: listWidgets
      responses: { "200": { description: ok } }
`,
    );
    const report = await runTrust(ir, {
      baseUrl,
      limit: 1,
      registry: resolve("test/fixtures/no-openrouter-registry.json"),
    });

    expect(report.coverage).toEqual({ probeable: 1, probed: 1, skipped: 0, limit: 1 });
    expect(report.probed).toEqual([
      { operationId: "listWidgets", method: "GET", path: "/widgets", status: undefined, ok: false },
    ]);
    expect(report.verdict).toContain("Live GET failed on 1 path (failed)");
    expect(trustExitCode(report)).toBe(2);
  });

  it("keeps live evidence when one probe fails before HTTP and another answers", () => {
    const answered = { operationId: "one", method: "GET", path: "/one", status: 200, ok: true };
    const unreachable = { operationId: "two", method: "GET", path: "/two", ok: false };
    const coverage = { probeable: 2, probed: 2, skipped: 0, limit: 8 };

    expect(trustExitCode({ findings: [], coverage, probed: [answered, unreachable] })).toBe(0);
    expect(trustExitCode({ findings: [], coverage, probed: [unreachable, unreachable] })).toBe(2);
  });

  it("counts only GETs that need no invented identifier or required input", () => {
    const ir = parseOpenApi(
      "probeable-gets",
      `openapi: 3.1.0
info: { title: Probeable GETs, version: "1" }
paths:
  /ready:
    get:
      operationId: ready
      responses: { "200": { description: ok } }
  /widgets:
    get:
      operationId: listWidgets
      parameters:
        - { in: query, name: limit, required: false, schema: { type: integer } }
      responses: { "200": { description: ok } }
  /widgets/search:
    get:
      operationId: searchWidgets
      parameters:
        - { in: query, name: owner, required: true, schema: { type: string } }
      responses: { "200": { description: ok } }
  /widgets/{id}:
    get:
      operationId: getWidget
      parameters:
        - { in: path, name: id, required: true, schema: { type: string } }
      responses: { "200": { description: ok } }
`,
    );

    expect(trustGetCandidates(ir).map((step) => step.operationId)).toEqual(["ready", "listWidgets"]);
  });

  it("counts a required inferred API-key header as supplied by LOCKSTEP_TOKEN", () => {
    const ir = parseOpenApi(
      "inferred-key",
      `openapi: 3.1.0
info: { title: Inferred Key, version: "1" }
paths:
  /alpha:
    get:
      operationId: alpha
      parameters:
        - { in: header, name: X-API-Key, required: true, schema: { type: string } }
      responses: { "200": { description: ok } }
  /beta:
    get:
      operationId: beta
      parameters:
        - { in: header, name: X-API-Key, required: true, schema: { type: string } }
      responses: { "200": { description: ok } }
`,
    );

    expect(ir.authScheme).toEqual({ kind: "apiKey", in: "header", name: "X-API-Key" });
    expect(trustGetCandidates(ir).map((step) => step.operationId)).toEqual(["alpha", "beta"]);
  });

  it("does not cast auth votes with a token transport that cannot satisfy the operation security", () => {
    const ir = parseOpenApi(
      "mixed-security",
      `openapi: 3.1.0
info: { title: Mixed Security, version: "1" }
components:
  securitySchemes:
    HeaderKey: { type: apiKey, in: header, name: X-API-Key }
    QueryKey: { type: apiKey, in: query, name: api_key }
security: [{ HeaderKey: [] }]
paths:
  /one: { get: { operationId: one, security: [{ HeaderKey: [], QueryKey: [] }], description: "Management key required.", responses: { "200": { description: ok } } } }
  /two: { get: { operationId: two, security: [{ HeaderKey: [], QueryKey: [] }], description: "Management key required.", responses: { "200": { description: ok } } } }
  /three: { get: { operationId: three, security: [{ HeaderKey: [], QueryKey: [] }], description: "Management key required.", responses: { "200": { description: ok } } } }
  /four: { get: { operationId: four, security: [{ HeaderKey: [], QueryKey: [] }], description: "Management key required.", responses: { "200": { description: ok } } } }
`,
    );
    const probes = operationsOf(ir).map((op, index) => ({
      operationId: operationRef(ir, op),
      method: "GET",
      path: op.path,
      status: index === 0 ? 200 : 401,
      ok: index === 0,
    }));

    expect(authClassDrift(probes, ir)).toEqual([]);
  });

  it.each([
    "Only token counts are included.",
    "Only active roles are returned.",
    "Only API keys with usage are included.",
    "Only active API keys can be returned.",
    "Only tokens may be listed.",
    "Tokens required to appear in this list.",
    "Keys required by the workspace are listed.",
    "Returns the number of tokens required for this prompt.",
    "API keys required by the integration are listed.",
    "Credentials required to connect are returned.",
    "Requires a token to be redeemed.",
    "Permissions must contain labels.",
    "Clients must use pagination.",
    "The response must provide metadata.",
  ])("does not mistake resource prose for a credential requirement: %s", (description) => {
    const ir = parseOpenApi(
      "resource-prose",
      `openapi: 3.1.0
info: { title: Resource Prose, version: "1" }
components:
  securitySchemes:
    bearer: { type: http, scheme: bearer }
security: [{ bearer: [] }]
paths:
  /qualified: { get: { operationId: qualified, description: "${description}", responses: { "200": { description: ok } } } }
  /two: { get: { operationId: two, responses: { "200": { description: ok } } } }
  /three: { get: { operationId: three, responses: { "200": { description: ok } } } }
  /four: { get: { operationId: four, responses: { "200": { description: ok } } } }
  /five: { get: { operationId: five, responses: { "200": { description: ok } } } }
`,
    );
    const probes = operationsOf(ir).map((op) => ({
      operationId: operationRef(ir, op),
      method: "GET",
      path: op.path,
      status: op.id === "qualified" ? 200 : 401,
      ok: op.id === "qualified",
    }));

    expect(authClassDrift(probes, ir)).toHaveLength(1);
  });

  it.each([
    "Admin role required.",
    "Requires billing:read scope.",
    "Only management keys can access this operation.",
    "Clients must use an access token.",
    "Credentials required.",
    "An API key is required to access this endpoint.",
    "Authentication required for this endpoint.",
  ])(
    "keeps an explicit authorization qualifier out of an ordinary bearer class: %s",
    (qualifier) => {
      const ir = parseOpenApi(
        "authorization-qualifier",
        `openapi: 3.1.0
info: { title: Authorization Qualifier, version: "1" }
components:
  securitySchemes:
    bearer: { type: http, scheme: bearer }
security: [{ bearer: [] }]
paths:
  /one: { get: { operationId: one, responses: { "200": { description: ok } } } }
  /two: { get: { operationId: two, responses: { "200": { description: ok } } } }
  /three: { get: { operationId: three, responses: { "200": { description: ok } } } }
  /four: { get: { operationId: four, responses: { "200": { description: ok } } } }
  /qualified: { get: { operationId: qualified, description: "${qualifier}", responses: { "200": { description: ok } } } }
`,
      );
      const probes = operationsOf(ir).map((op) => ({
        operationId: operationRef(ir, op),
        method: "GET",
        path: op.path,
        status: op.id === "qualified" ? 401 : 200,
        ok: op.id !== "qualified",
      }));

      expect(authClassDrift(probes, ir)).toEqual([]);
    },
  );

  it("anchors a declared-public class to its declaration instead of the minority rule", () => {
    const ir = parseOpenApi(
      "declared-public",
      `openapi: 3.1.0
info: { title: Declared Public, version: "1" }
security: []
paths:
  /one: { get: { operationId: one, responses: { "200": { description: ok } } } }
  /two: { get: { operationId: two, responses: { "200": { description: ok } } } }
  /three: { get: { operationId: three, responses: { "200": { description: ok } } } }
  /four: { get: { operationId: four, responses: { "200": { description: ok } } } }
`,
    );
    const accepted = new Set(["one"]);
    const probes = operationsOf(ir).map((op) => ({
      operationId: operationRef(ir, op),
      method: "GET",
      path: op.path,
      status: accepted.has(op.id) ? 200 : 401,
      ok: accepted.has(op.id),
    }));
    const refusedRefs = operationsOf(ir)
      .filter((op) => !accepted.has(op.id))
      .map((op) => operationRef(ir, op))
      .sort();
    const findings = authClassDrift(probes, ir);

    expect(findings).toHaveLength(3);
    expect(findings.every((finding) => finding.severity === "high")).toBe(true);
    expect(findings.map((finding) => finding.step).sort()).toEqual(refusedRefs);
    expect(findings.every((finding) => finding.cause.includes("declares no auth requirement"))).toBe(true);
  });

  it("does not count a followed login redirect as auth acceptance", async () => {
    const server = createServer((req, res) => {
      const path = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
      if (path === "/login") {
        res.statusCode = 200;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ login: true }));
        return;
      }
      if (path === "/four") {
        res.statusCode = 302;
        res.setHeader("location", "/login");
        res.end();
        return;
      }
      res.statusCode = 401;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ error: "unauthorized" }));
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const ir = parseOpenApi(
      "login-redirect",
      `openapi: 3.1.0
info: { title: Login Redirect, version: "1" }
servers: [{ url: ${baseUrl} }]
components:
  securitySchemes:
    bearer: { type: http, scheme: bearer }
security: [{ bearer: [] }]
paths:
  /one: { get: { operationId: one, responses: { "200": { description: ok } } } }
  /two: { get: { operationId: two, responses: { "200": { description: ok } } } }
  /three: { get: { operationId: three, responses: { "200": { description: ok } } } }
  /four: { get: { operationId: four, responses: { "200": { description: ok } } } }
`,
    );
    try {
      const report = await runTrust(ir, {
        baseUrl,
        token: UNKNOWN_KEY,
        registry: resolve("test/fixtures/no-openrouter-registry.json"),
      });
      const four = report.probed.find((probe) => probe.path === "/four");

      expect(four).toMatchObject({ status: 200, redirected: true });
      expect(report.findings).toEqual([]);
      expect(report.authClasses).toHaveLength(1);
      expect(report.authClasses[0]).toMatchObject({ state: "insufficient" });
      expect(report.authClasses[0]?.nonVoting).toContain(four?.operationId);
    } finally {
      await new Promise<void>((done, fail) => {
        server.close((error) => (error ? fail(error) : done()));
        server.closeAllConnections();
      });
    }
  });

  it("keeps a decode failure when a 2xx claims JSON but does not parse", async () => {
    const server = createServer((req, res) => {
      const path = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
      const bad = path === "/bad";
      res.statusCode = bad ? 200 : 401;
      res.setHeader("content-type", bad ? "application/json" : "text/plain");
      res.end(bad ? "{ not json" : "Invalid key");
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const ir = parseOpenApi(
      "malformed-json-success",
      `openapi: 3.1.0
info: { title: Malformed Json Success, version: "1" }
servers: [{ url: ${baseUrl} }]
paths:
  /bad: { get: { operationId: bad, responses: { "200": { description: ok } } } }
  /refused: { get: { operationId: refused, responses: { "200": { description: ok } } } }
`,
    );
    try {
      const http = await runHttp(ir, trustGetCandidates(ir), { baseUrl });
      const bad = http.find((row) => row.request?.url.endsWith("/bad"));
      const refused = http.find((row) => row.request?.url.endsWith("/refused"));

      expect(bad?.ok).toBe(false);
      expect(bad?.status).toBeUndefined();
      expect(bad?.error).toBeTruthy();
      expect(refused).toMatchObject({ status: 401, ok: false, value: "Invalid key" });
    } finally {
      await new Promise<void>((done, fail) => {
        server.close((error) => (error ? fail(error) : done()));
        server.closeAllConnections();
      });
    }
  });

  it("finds the one accepted response in a management-key refusal class", async () => {
    const ir = openRouterAuthIr();
    const server = await startOpenRouterAuthServer();
    try {
      const report = await runTrust(ir, {
        baseUrl: server.url,
        token: NON_MANAGEMENT_KEY,
        limit: 40,
        registry: resolve("test/fixtures/no-openrouter-registry.json"),
      });
      const statuses = Object.fromEntries(report.probed.map((probe) => [probe.path, probe.status]));

      expect(report.coverage).toEqual({ probeable: 13, probed: 13, skipped: 0, limit: 40 });
      expect(report.probed).toHaveLength(13);
      expect(Object.keys(statuses).sort()).toEqual(Object.keys(insufficientStatuses).sort());
      expect(statuses).toEqual(insufficientStatuses);
      expect(report.findings).toHaveLength(1);
      expect(report.authClasses).toHaveLength(1);
      expect(report.authClasses[0]).toMatchObject({ state: "drift" });
      const finding = report.findings[0];
      expect(finding).toMatchObject({ kind: "auth-class", severity: "critical", step: "getCredits" });
      if (!finding || finding.kind !== "auth-class") throw new Error("expected one auth-class finding");
      expect(finding.class.operationIds).toHaveLength(13);
      expect(finding.conforming).toHaveLength(12);
      expect(finding.outlier).toMatchObject({
        operationId: "getCredits",
        path: "/credits",
        status: 200,
        ok: true,
      });
    } finally {
      await server.close();
    }
  });

  it("names partial coverage on every report surface when --limit lowers the default", async () => {
    const ir = openRouterAuthIr();
    const server = await startOpenRouterAuthServer();
    const out = mkdtempSync(join(tmpdir(), "lockstep-trust-coverage-"));
    try {
      const report = await runTrust(ir, {
        baseUrl: server.url,
        token: UNKNOWN_KEY,
        limit: 2,
        registry: resolve("test/fixtures/no-openrouter-registry.json"),
      });
      writeTrustFolder(out, report, UNKNOWN_KEY);

      expect(report.coverage).toEqual({ probeable: 13, probed: 2, skipped: 11, limit: 2 });
      expect(formatTrust(report)).toContain("GET not probed 11");
      expect(report.lines).toContain("GET not probed 11");
      for (const file of ["VERDICT.md", "README.md", "spec-wire.md", "auth-class.md", "surface-lag.md"]) {
        expect(readFileSync(join(out, file), "utf8"), file).toContain("GET not probed: 11");
      }
      expect(readFileSync(join(out, "report.html"), "utf8")).toContain("GET not probed: 11");
      expect(JSON.parse(readFileSync(join(out, "report.json"), "utf8")).coverage).toEqual(report.coverage);
    } finally {
      await server.close();
    }
  });

  it.each([
    { state: "missing", token: undefined },
    { state: "syntactically valid but unknown", token: UNKNOWN_KEY },
  ])("reports no auth-class finding when $state credentials refuse all thirteen operations", async ({ token }) => {
    const ir = openRouterAuthIr();
    const server = await startOpenRouterAuthServer();
    try {
      const report = await runTrust(ir, {
        baseUrl: server.url,
        token,
        limit: 13,
        registry: resolve("test/fixtures/no-openrouter-registry.json"),
      });

      expect(report.coverage).toEqual({ probeable: 13, probed: 13, skipped: 0, limit: 13 });
      expect(report.probed).toHaveLength(13);
      expect(report.probed.every((probe) => probe.status === 401 && !probe.ok)).toBe(true);
      expect(report.findings).toEqual([]);
      expect(report.authClasses).toHaveLength(1);
      expect(report.authClasses[0]).toMatchObject({ state: "uniform" });
      // Every probe refused: auth is uniform, but no response was compared with the spec.
      expect(trustExitCode(report)).toBe(2);
    } finally {
      await server.close();
    }
  });

  it("reports no auth-class finding when a management key is accepted consistently", async () => {
    const ir = openRouterAuthIr();
    const server = await startOpenRouterAuthServer();
    try {
      const report = await runTrust(ir, {
        baseUrl: server.url,
        token: MANAGEMENT_KEY,
        limit: 13,
        registry: resolve("test/fixtures/no-openrouter-registry.json"),
      });

      expect(report.probed).toHaveLength(13);
      expect(report.probed.every((probe) => probe.status === 200 && probe.ok)).toBe(true);
      expect(report.findings).toEqual([]);
      expect(report.authClasses).toHaveLength(1);
      expect(report.authClasses[0]).toMatchObject({ state: "uniform" });
    } finally {
      await server.close();
    }
  });

  it("reports a split auth class as ambiguous without making a green claim", async () => {
    const ir = openRouterAuthIr();
    const server = await startOpenRouterAuthServer();
    const out = mkdtempSync(join(tmpdir(), "lockstep-trust-ambiguous-"));
    try {
      const report = await runTrust(ir, {
        baseUrl: server.url,
        token: AMBIGUOUS_KEY,
        limit: 13,
        registry: resolve("test/fixtures/no-openrouter-registry.json"),
      });
      writeTrustFolder(out, report, AMBIGUOUS_KEY);
      const authReport = readFileSync(join(out, "auth-class.md"), "utf8");

      expect(report.findings).toEqual([]);
      expect(report.authClasses).toHaveLength(1);
      expect(report.authClasses[0]).toMatchObject({ state: "ambiguous" });
      expect(report.verdict).toContain("1 ambiguous");
      expect(authReport).toContain("1 ambiguous");
      expect(authReport).not.toContain("No operation disagreed");
      expect(readFileSync(join(out, "report.html"), "utf8")).toContain("1 ambiguous");
    } finally {
      await server.close();
    }
  });

  it("writes a Polar slice folder against a real HTTP server", async () => {
    const ir = parseOpenApi("polar-slice", readFileSync(resolve("test/fixtures/polar-slice.yaml"), "utf8"));
    const server = await startReferenceServer(ir);
    const out = mkdtempSync(join(tmpdir(), "lockstep-trust-polar-"));
    try {
      const report = await runTrust(ir, { baseUrl: server.url, token: server.token, limit: 4 });
      writeTrustFolder(out, report, server.token);
      expect(report.probed.length).toBeGreaterThan(0);
      expect(report.probed.every((row) => row.ok)).toBe(true);
      expect(report.findings).toEqual([]);
      expect(report.surfaceLag.some((lag) => lag.package.includes("polar"))).toBe(true);
      expect(readFileSync(join(out, "VERDICT.md"), "utf8")).toContain("Published client coverage lags the spec");
      expect(readFileSync(join(out, "surface-lag.md"), "utf8")).toMatch(/covers \d+ of \d+/);
      expect(readFileSync(join(out, "README.md"), "utf8")).toContain("integrator");
      expect(readFileSync(join(out, "report.html"), "utf8")).toContain("INTEGRATOR TRUST");
      expect(readFileSync(join(out, "report.json"), "utf8")).not.toContain(server.token);
    } finally {
      await server.close();
    }
  });

  it("writes a PokeAPI folder from live GET", async ({ skip }) => {
    if (!(await liveHostReachable("pokeapi.co"))) {
      warnOfflineSkip("pokeapi.co", "paginate walk; trust live GET");
      skip();
    }
    const ir = parseOpenApi("pokeapi", readFileSync(resolve("test/fixtures/pokeapi-slice.yaml"), "utf8"));
    const out = mkdtempSync(join(tmpdir(), "lockstep-trust-poke-"));
    const report = await runTrust(ir, { baseUrl: ir.baseUrl, limit: 2 });
    writeTrustFolder(out, report);
    expect(report.coverage).toEqual({ probeable: 1, probed: 1, skipped: 0, limit: 2 });
    expect(report.probed.length).toBe(1);
    expect(report.probed.every((row) => row.ok && row.status === 200)).toBe(true);
    expect(report.findings.filter((item) => item.severity !== "informational")).toEqual([]);
    expect(readFileSync(join(out, "VERDICT.md"), "utf8")).toContain("Required fields held");
    expect(readFileSync(join(out, "spec-wire.md"), "utf8")).toContain("Spec vs wire");
  });

  it("shows trust in default help", () => {
    expect(formatHelp()).toContain("trust [spec]");
    expect(formatHelp()).toContain("--registry");
    expect(formatHelp("trust")).toContain("GET only");
    expect(formatHelp("trust")).toContain("--registry");
  });

  it("uses --registry for surface lag instead of the default adapter registry", async () => {
    const ir = parseOpenApi("c10-scratch", readFileSync(resolve("test/fixtures/c10-scratch.yaml"), "utf8"));
    const server = await startReferenceServer(ir);
    const dir = mkdtempSync(join(tmpdir(), "lockstep-trust-registry-"));
    const registry = join(dir, "registry.json");
    writeFileSync(
      registry,
      `${JSON.stringify({
        version: 1,
        updated: "2026-08-23",
        packages: {
          "@tmp/scratch-sdk": {
            package: "@tmp/scratch-sdk",
            language: "ts",
            mappings: [
              {
                operationId: "listWidgets",
                method: "GET",
                path: "/c10/widgets",
                target: "widgets.list",
                confidence: "high",
                pathParams: [],
              },
            ],
          },
        },
      })}\n`,
    );
    try {
      expect(registry).not.toBe(defaultRegistryPath());
      const withRegistry = await runTrust(ir, { baseUrl: server.url, token: server.token, registry });
      expect(withRegistry.surfaceLag.map((lag) => lag.package)).toContain("@tmp/scratch-sdk");
      const house = await runTrust(ir, { baseUrl: server.url, token: server.token });
      expect(house.surfaceLag.map((lag) => lag.package)).not.toContain("@tmp/scratch-sdk");
    } finally {
      await server.close();
    }
  });

  it("probes GET routes whose operation ids collide", async () => {
    const ir = parseOpenApi(
      "duplicate-get-ids",
      `openapi: 3.0.3
info: { title: Duplicate Get Ids, version: "1" }
paths:
  /alpha:
    get:
      operationId: get
      responses:
        "200":
          description: alpha
          content:
            application/json:
              schema: { type: object }
  /beta:
    get:
      operationId: get
      responses:
        "200":
          description: beta
          content:
            application/json:
              schema: { type: object }
`,
    );
    const server = await startReferenceServer(ir);
    try {
      const report = await runTrust(ir, { baseUrl: server.url, limit: 2 });
      expect(report.probed).toHaveLength(2);
      expect(report.probed.map((row) => row.path)).toEqual(["/alpha", "/beta"]);
      expect(report.probed.every((row) => row.ok)).toBe(true);
    } finally {
      await server.close();
    }
  });

  it("labels a 402 failed GET as payment required, not auth or missing", () => {
    const payment = trustVerdict({
      findings: [],
      surfaceLag: [],
      coverage: { probeable: 1, probed: 1, skipped: 0, limit: 1 },
      authClasses: [],
      probed: [{ operationId: "getQuote", method: "GET", path: "/quote/{symbol}", status: 402, ok: false }],
    });
    expect(payment).not.toMatch(/auth or missing/i);
    expect(payment).toMatch(/402|payment/i);
    const auth = trustVerdict({
      findings: [],
      surfaceLag: [],
      coverage: { probeable: 1, probed: 1, skipped: 0, limit: 1 },
      authClasses: [],
      probed: [{ operationId: "listWidgets", method: "GET", path: "/c10/widgets", status: 401, ok: false }],
    });
    expect(auth).toMatch(/auth/i);
  });
});
