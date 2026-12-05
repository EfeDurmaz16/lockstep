import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { ERROR_KINDS, errorKindOfStatus, kitConstants, loadContract, loadRuntimeVersion, parseContract, SDK_TARGETS } from "../src/emit/contract.js";
import { LOG_ENV_SUFFIX } from "../src/client/transport.js";
import { planClient, clientConfigOf } from "../src/client/plan.js";
import { openApi } from "../src/graph/lower.js";

const ROOT = join(import.meta.dirname, "..");
const raw = (): Record<string, unknown> => JSON.parse(readFileSync(join(ROOT, "runtime/contract.json"), "utf8")) as Record<string, unknown>;

describe("runtime/contract.json", () => {
  test("the file parses and holds the design's values", () => {
    const contract = loadContract(ROOT);
    expect(contract.schema).toBe("lockstep.runtime-contract/v1");
    expect(contract.retry).toMatchObject({ maxRetries: 2, initialDelayMs: 500, maxDelayMs: 8000, jitter: 0.25, statuses: [408, 409, 429], minServerStatus: 500, retryAfterCapMs: 60000, attemptHeader: "x-retry-count", maxTotalDelayMs: 120000, budget: { windowMs: 10000, maxRetries: 20 } });
    expect(contract.timeouts.requestMs).toBe(60000);
    expect(contract.idempotency).toEqual({ keyPrefix: "<slug>-retry-", unsafeMethods: ["POST", "PATCH"] });
    expect(contract.requestIdHeaders[0]).toBe("x-request-id");
    expect(contract.webhooks.toleranceS).toBe(300);
    expect(loadRuntimeVersion(ROOT)).toBe("1.0.0");
  });

  test("every ErrorKind has a name in each of the three targets, and no target uses a name twice", () => {
    const contract = loadContract(ROOT);
    expect(Object.keys(contract.errors.names).sort()).toEqual([...ERROR_KINDS].sort());
    for (const target of SDK_TARGETS) {
      const names = ERROR_KINDS.map((kind) => contract.errors.names[kind][target]);
      expect(names.every((name) => typeof name === "string" && name.length > 0)).toBe(true);
      expect(new Set(names).size).toBe(names.length);
    }
  });

  test("statuses are unique HTTP statuses, each maps to a distinct kind, and unlisted statuses fall to server or api", () => {
    const contract = loadContract(ROOT);
    const statuses = Object.keys(contract.errors.byStatus);
    expect(statuses.every((status) => /^[1-5]\d\d$/.test(status))).toBe(true);
    const kinds = Object.values(contract.errors.byStatus);
    expect(new Set(kinds).size).toBe(kinds.length);
    expect(errorKindOfStatus(contract, 404)).toBe("not-found");
    expect(errorKindOfStatus(contract, 503)).toBe("server");
    expect(errorKindOfStatus(contract, 418)).toBe("api");
  });

  test("the redaction patterns compile and the log suffix matches the planner's", () => {
    const contract = loadContract(ROOT);
    expect(() => new RegExp(contract.redact.queryNamePattern)).not.toThrow();
    expect(() => new RegExp(contract.redact.bodyKeyPattern)).not.toThrow();
    expect(new RegExp(contract.redact.queryNamePattern).test("api_key")).toBe(true);
    expect(contract.env.logSuffix).toBe(LOG_ENV_SUFFIX);
  });

  test("a schema mismatch, an unknown key, a duplicate name or an unknown kind throws", () => {
    expect(() => parseContract({ ...raw(), schema: "v0" })).toThrow(/schema/);
    expect(() => parseContract({ ...raw(), extra: 1 })).toThrow(/unknown extra/);
    const names = (raw().errors as { names: Record<string, Record<string, string>> }).names;
    const duplicate = { ...raw(), errors: { ...(raw().errors as object), names: { ...names, conflict: { ...names.conflict, go: "IsNotFound" } } } };
    expect(() => parseContract(duplicate)).toThrow(/both IsNotFound/);
    const badKind = { ...raw(), errors: { ...(raw().errors as object), byStatus: { "418": "teapot" } } };
    expect(() => parseContract(badKind)).toThrow(/not an error kind/);
  });
});

describe("kitConstants", () => {
  test("Harbor: identity, env names, the contract defaults first and the slug in the key prefix", () => {
    const spec = join(ROOT, "examples/harbor/openapi.yaml");
    const graph = openApi(spec, { text: readFileSync(spec, "utf8") }).graph;
    const model = planClient(graph, clientConfigOf(undefined));
    const contract = loadContract(ROOT);
    const constants = kitConstants(model, contract, "go", "1.0.0");
    expect(constants.slug).toBe(model.identity.slug);
    expect(constants.credentialEnv).toBe(model.identity.credentialEnv);
    expect(constants.userAgent).toBe(model.identity.userAgent.go);
    expect(constants.baseUrl).toBe(graph.api.baseUrl);
    expect(constants.requestIdHeaders.slice(0, contract.requestIdHeaders.length)).toEqual([...contract.requestIdHeaders]);
    expect(constants.contract.idempotency.keyPrefix).toBe(`${model.identity.slug}-retry-`);
    expect(constants.platformHeaderPrefix).toBe(`x-${model.identity.slug}-client-`);
    expect(constants.streamDialect).toEqual(contract.streamDialects.default);
    expect(constants.logEnv).toBe(`${model.identity.envPrefix}_LOG`);
    expect(constants.authSchemes.length).toBeGreaterThan(0);
    // Harbor's root security is bearer: an operation whose descriptor carries no auth sends it.
    expect(constants.defaultAuth).toEqual([["bearer"]]);
  });

  test("defaultAuth is [] when the API declares no scheme", () => {
    const text = `openapi: 3.1.0
info: { title: Open, version: "1" }
servers: [{ url: https://open.example.com }]
paths:
  /ping:
    get:
      operationId: ping
      responses: { "200": { description: ok } }
`;
    const model = planClient(openApi("open.yaml", { text }).graph, clientConfigOf(undefined));
    expect(kitConstants(model, loadContract(ROOT), "ts", "1.0.0").defaultAuth).toEqual([]);
  });
});
