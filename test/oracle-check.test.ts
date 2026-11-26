import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { EmulatorFixtureEvidence } from "../src/emulator-driver.js";
import { runOracleCheck, withEmulator } from "../src/oracle-check.js";
import { generateSurfaces, parseOpenApi } from "./helpers/compat.js";
import { startReferenceServer } from "../src/serve.js";
import { plantLie } from "./helpers/plant.js";

// Two GET lists, no auth, no pagination. The generated reference server seeds both
// deterministically, so a second reference server produces byte-identical bodies.
const SPEC = `openapi: 3.1.0
info: { title: Parts, version: "1" }
servers:
  - url: http://127.0.0.1
paths:
  /widgets:
    get:
      operationId: listWidgets
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema:
                type: object
                required: [items]
                properties:
                  items:
                    type: array
                    items:
                      type: object
                      required: [id, name]
                      properties:
                        id: { type: string }
                        name: { type: string }
  /gadgets:
    get:
      operationId: listGadgets
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema:
                type: object
                required: [items]
                properties:
                  items:
                    type: array
                    items:
                      type: object
                      required: [id, name]
                      properties:
                        id: { type: string }
                        name: { type: string }
`;

// A param-free list plus a GET-by-id on the same resource. Discovery probes the list,
// seeds an id from its first item, and probes the by-id read with that seeded id.
const SEED_SPEC = `openapi: 3.1.0
info: { title: Things, version: "1" }
servers:
  - url: http://127.0.0.1
paths:
  /things:
    get:
      operationId: listThings
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema:
                type: object
                required: [items]
                properties:
                  items:
                    type: array
                    items:
                      type: object
                      required: [id, name]
                      properties:
                        id: { type: string }
                        name: { type: string }
  /things/{id}:
    get:
      operationId: getThing
      parameters:
        - name: id
          in: path
          required: true
          schema: { type: string }
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema:
                type: object
                required: [id, name]
                properties:
                  id: { type: string }
                  name: { type: string }
`;

// No param-free collection exists to seed the only GET, so discovery has no candidate.
// Zero candidates must still be inconclusive rather than a vacuous green pass.
const BY_ID_ONLY_SPEC = `openapi: 3.1.0
info: { title: Thing, version: "1" }
servers:
  - url: http://127.0.0.1
paths:
  /things/{id}:
    get:
      operationId: getThing
      parameters:
        - name: id
          in: path
          required: true
          schema: { type: string }
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema:
                type: object
                required: [id, name]
                properties:
                  id: { type: string }
                  name: { type: string }
`;

const SINGULAR_SPEC = `openapi: 3.1.0
info: { title: Current User, version: "1" }
servers:
  - url: http://127.0.0.1
paths:
  /user:
    get:
      operationId: getCurrentUser
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema:
                type: object
                required: [id, name]
                properties:
                  id: { type: string }
                  name: { type: string }
`;

const EMULATOR_USERS_SPEC = `openapi: 3.1.0
info: { title: Emulator Users, version: "1" }
servers:
  - url: http://127.0.0.1
paths:
  /users:
    get:
      operationId: listUsers
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema:
                type: array
                items:
                  type: object
                  additionalProperties: true
`;

// The response shape declares a collection, but does not require its envelope field.
// An oracle that returns a differently named field must still be compared as a collection.
const OPTIONAL_COLLECTION_SPEC = `openapi: 3.1.0
info: { title: Optional Collection, version: "1" }
servers:
  - url: http://127.0.0.1
paths:
  /things:
    get:
      operationId: listThings
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema:
                type: object
                properties:
                  items:
                    type: array
                    items:
                      type: object
                      required: [id, name]
                      properties:
                        id: { type: string }
                        name: { type: string }
`;

function manyGetSpec(count: number): string {
  const paths = Object.fromEntries(
    Array.from({ length: count }, (_, index) => {
      const number = index + 1;
      return [
        `/reads/${number}`,
        {
          get: {
            operationId: `getRead${number}`,
            responses: {
              "200": {
                description: "ok",
                content: {
                  "application/json": {
                    schema: {
                      type: "object",
                      required: ["id", "name"],
                      properties: {
                        id: { type: "string" },
                        name: { type: "string" },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      ];
    }),
  );
  return JSON.stringify({
    openapi: "3.1.0",
    info: { title: "Many Reads", version: "1" },
    servers: [{ url: "http://127.0.0.1" }],
    paths,
  });
}

const servers: Server[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((done) => server.close(() => done()))));
});

function listen(handler: (path: string) => { status: number; body?: unknown }): Promise<string> {
  const server = createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    const { status, body } = handler(path);
    res.statusCode = status;
    if (body === undefined) {
      res.end();
      return;
    }
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(body));
  });
  servers.push(server);
  return new Promise((done) => server.listen(0, "127.0.0.1", () => done(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)));
}

// The generated reference server's own answers, captured off the wire. An oracle that
// replays these is independent code that happens to agree, so a single deliberate
// deviation is the only red.
async function captureReference(): Promise<{ widgets: Record<string, unknown>; gadgets: Record<string, unknown> }> {
  const ir = parseOpenApi("parts", SPEC);
  const ref = await startReferenceServer(ir);
  try {
    const widgets = (await (await fetch(`${ref.url}/widgets`)).json()) as Record<string, unknown>;
    const gadgets = (await (await fetch(`${ref.url}/gadgets`)).json()) as Record<string, unknown>;
    return { widgets, gadgets };
  } finally {
    await ref.close();
  }
}

function deviate(body: Record<string, unknown>): Record<string, unknown> {
  const copy = structuredClone(body);
  const items = copy.items as Array<Record<string, unknown>>;
  const first = items[0];
  if (!first) throw new Error("reference server returned no items to deviate");
  first.name = "DEVIATION-not-in-the-generated-server";
  return copy;
}

// Declared schemes with no security block authenticate the whole API, so an operation
// that must stay open needs the explicit `security: []` opt-out, not just silence.
function withBearerSecurity(spec: string, operationIds: string[], unsecured: string[] = []): string {
  let secured = spec;
  const insert = (operationId: string, block: string): void => {
    const marker = `      operationId: ${operationId}`;
    expect(secured).toContain(marker);
    secured = secured.replace(marker, `${block}\n${marker}`);
  };
  for (const operationId of operationIds) insert(operationId, "      security:\n        - bearerAuth: []");
  for (const operationId of unsecured) insert(operationId, "      security: []");
  return `${secured}\ncomponents:\n  securitySchemes:\n    bearerAuth:\n      type: http\n      scheme: bearer\n`;
}

describe("oracle conformance mode", () => {
  it("turns red when the oracle disagrees with the generated server on one operation", async () => {
    const ir = parseOpenApi("parts", SPEC);
    const { widgets, gadgets } = await captureReference();
    const oracleUrl = await listen((path) => {
      if (path === "/widgets") return { status: 200, body: widgets };
      if (path === "/gadgets") return { status: 200, body: deviate(gadgets) };
      return { status: 404, body: { error: "not_found" } };
    });

    const report = await runOracleCheck(ir, oracleUrl, { limit: 8 });

    expect(report.covered).toBe(2);
    expect(report.gaps).toHaveLength(0);
    expect(report.ok).toBe(false);
    const red = report.votes.filter((vote) => !vote.ok);
    expect(red).toHaveLength(1);
    expect(red[0]?.operationId).toContain("listGadgets");
    // The client read the oracle faithfully; the generated server is the one that disagrees.
    expect(red[0]?.attribution).toBe("reference-server");
    const green = report.votes.find((vote) => vote.operationId.includes("listWidgets"));
    expect(green?.ok).toBe(true);
  }, 40_000);

  it("reds both claims when one operation has independent client and reference defects", async () => {
    const ir = parseOpenApi("parts", SPEC);
    const { widgets } = await captureReference();
    const oracleUrl = await listen((path) => path === "/widgets"
      ? { status: 200, body: deviate(widgets) }
      : { status: 404, body: { error: "not_found" } });
    const files = generateSurfaces(ir, { sanitizeIds: true }).files;
    // The client defect: the native TypeScript descriptor of the widgets list sends another path.
    plantLie(files, "sdk/resources/", '"path":"/widgets"', '"path":"/wrong-client-path"');

    const report = await runOracleCheck(ir, oracleUrl, { limit: 2, files });

    expect(report.findings).toBe(2);
    expect(report.claims).toEqual([
      expect.objectContaining({ verified: true, ok: false }),
      expect.objectContaining({ verified: true, ok: false }),
    ]);
    expect(report.lines.join("\n")).toContain("Result: FAIL");
  }, 40_000);

  it("records auth-only reference abstentions without inventing data drift", async () => {
    const ir = parseOpenApi("secured-parts", withBearerSecurity(SPEC, ["listWidgets", "listGadgets"]));
    const { widgets, gadgets } = await captureReference();
    const oracleUrl = await listen((path) => {
      if (path === "/widgets") return { status: 200, body: widgets };
      if (path === "/gadgets") return { status: 200, body: gadgets };
      return { status: 404 };
    });

    const report = await runOracleCheck(ir, oracleUrl, { limit: 2 });

    expect(report.abstentions).toEqual([
      expect.objectContaining({ reason: "auth-gated", targetStatus: 200, referenceStatus: 401 }),
      expect.objectContaining({ reason: "auth-gated", targetStatus: 200, referenceStatus: 401 }),
    ]);
    expect(report.claims[1]).toEqual(expect.objectContaining({ verified: false, ok: false }));
    expect(report.claims[1]?.detail).toContain("2 auth-gated");
    expect(report.claims[1]?.detail).not.toContain("different data");
  }, 40_000);

  it("keeps compared reads and typed auth abstentions separate", async () => {
    const ir = parseOpenApi("mixed-parts", withBearerSecurity(SPEC, ["listGadgets"], ["listWidgets"]));
    const { widgets, gadgets } = await captureReference();
    const oracleUrl = await listen((path) => {
      if (path === "/widgets") return { status: 200, body: widgets };
      if (path === "/gadgets") return { status: 200, body: gadgets };
      return { status: 404 };
    });

    const report = await runOracleCheck(ir, oracleUrl, { limit: 2 });

    expect(report.abstentions).toEqual([
      expect.objectContaining({ operationId: expect.stringContaining("listGadgets"), reason: "auth-gated" }),
    ]);
    expect(report.claims[1]).toEqual(expect.objectContaining({ verified: true, ok: true }));
    expect(report.claims[1]?.detail).toContain("1 reference read");
    expect(report.claims[1]?.detail).toContain("1 abstained (1 auth-gated)");
  }, 40_000);

  it("records a 404 operation as an oracle gap and does not fail the run", async () => {
    const ir = parseOpenApi("parts", SPEC);
    const { widgets } = await captureReference();
    const oracleUrl = await listen((path) => {
      if (path === "/widgets") return { status: 200, body: widgets };
      // The independent oracle simply does not implement gadgets.
      return { status: 404, body: { error: "not_found" } };
    });

    const report = await runOracleCheck(ir, oracleUrl, { limit: 8 });

    expect(report.ok).toBe(true);
    expect(report.covered).toBe(1);
    expect(report.gaps).toHaveLength(1);
    expect(report.gaps[0]?.operationId).toContain("listGadgets");
    expect(report.gaps[0]?.status).toBe(404);
    // The covered operation still voted, and it was green.
    expect(report.votes.every((vote) => vote.ok)).toBe(true);
    expect(report.votes.some((vote) => vote.operationId.includes("listWidgets"))).toBe(true);
  }, 40_000);

  it("does not count an authentication failure as covered", async () => {
    const ir = parseOpenApi("current-user", SINGULAR_SPEC);
    const oracleUrl = await listen(() => ({ status: 401, body: { error: "unauthorized" } }));

    const report = await runOracleCheck(ir, oracleUrl, { limit: 8 });

    expect(report.covered).toBe(0);
    expect(report.gaps).toEqual([expect.objectContaining({ status: 401, reason: "HTTP 401" })]);
    expect(report.votes).toEqual([]);
    expect(report.inconclusive).toBe(true);
    expect(report.ok).toBe(false);
  });

  it("labels emulator compatibility without presenting the fixture as live truth", async () => {
    const ir = parseOpenApi("emulator-users", EMULATOR_USERS_SPEC);
    const report = await withEmulator("github", (oracleUrl, evidence) => runOracleCheck(ir, oracleUrl, {
      limit: 8,
      source: { kind: "emulator-fixture", service: "github", evidence },
    }));

    expect(report.covered).toBe(1);
    expect(report.ok).toBe(false);
    // Coverage was complete, so the run is not coverage-inconclusive. The reference claim
    // gathered no evidence, which is what keeps the verdict off green.
    expect(report.inconclusive).toBe(false);
    expect(report.source.kind).toBe("emulator-fixture");
    expect(report.votes).toEqual([expect.objectContaining({ ok: true })]);
    expect(report.claims[0]).toEqual(expect.objectContaining({ verified: true, ok: true }));
    expect(report.claims[1]).toEqual(expect.objectContaining({ verified: false, ok: false }));
    const output = report.lines.join("\n");
    expect(output).toContain("LOCKSTEP CHECK --emulate");
    expect(output).toContain("generated SDKs match the emulator fixture on covered GETs");
    expect(output).toContain("? generated reference-server reads match the emulator fixture where comparable");
    expect(output).toContain("1 collection, 0 singular, 0 seeded by id");
    expect(output).toContain("Result: INCONCLUSIVE");
    expect(output).toContain("not live vendor truth");
    expect(output).not.toContain("match the independent oracle");
  }, 40_000);

  it("does not claim reference equality for a singular param-free GET", async () => {
    const ir = parseOpenApi("current-user", SINGULAR_SPEC);
    const oracleUrl = await listen((path) => path === "/user"
      ? { status: 200, body: { id: "upstream-user", name: "Upstream" } }
      : { status: 404 });

    const report = await runOracleCheck(ir, oracleUrl, { limit: 8 });

    expect(report.covered).toBe(1);
    expect(report.claims[0]?.ok).toBe(true);
    expect(report.claims[1]?.ok).toBe(false);
    expect(report.ok).toBe(false);
    expect(report.votes).toEqual([expect.objectContaining({ ok: true })]);
    expect(report.claims[1]?.detail).toContain("no comparable generated-reference read");
    // Nothing disagreed, so this is unproven rather than broken, and the reason is printed.
    expect(report.findings).toBe(0);
    expect(report.lines.join("\n")).toContain("Result: INCONCLUSIVE");
    expect(report.lines.join("\n")).toContain("equality was not proven");
    expect(report.lines.join("\n")).toContain("0 collection, 1 singular, 0 seeded by id");
  }, 40_000);

  it("uses the authored collection shape when the oracle renames the envelope", async () => {
    const ir = parseOpenApi("optional-collection", OPTIONAL_COLLECTION_SPEC);
    const oracleUrl = await listen((path) => path === "/things"
      ? { status: 200, body: { data: [{ id: "upstream-1", name: "Upstream" }] } }
      : { status: 404 });

    const report = await runOracleCheck(ir, oracleUrl, { limit: 8 });

    expect(report.covered).toBe(1);
    expect(report.inconclusive).toBe(false);
    expect(report.claims[0]?.ok).toBe(true);
    expect(report.claims[1]?.ok).toBe(false);
    expect(report.ok).toBe(false);
    expect(report.votes).toEqual([
      expect.objectContaining({ ok: false, attribution: "reference-server" }),
    ]);
    expect(report.findings).toBe(1);
    expect(report.lines.join("\n")).toContain("Result: FAIL");
    expect(report.lines.join("\n")).toContain("1 collection, 0 singular, 0 seeded by id");
  }, 40_000);

  it("fails the reference claim when every declared collection comparison abstains", async () => {
    const ir = parseOpenApi("optional-collection", OPTIONAL_COLLECTION_SPEC);
    const oracleUrl = await listen((path) => path === "/things"
      ? { status: 200, body: { items: [] } }
      : { status: 404 });

    const report = await runOracleCheck(ir, oracleUrl, { limit: 8 });

    expect(report.covered).toBe(1);
    expect(report.inconclusive).toBe(false);
    expect(report.claims[0]?.ok).toBe(true);
    expect(report.claims[1]).toEqual(expect.objectContaining({ ok: false }));
    expect(report.claims[1]?.detail).toContain("no reference comparison");
    expect(report.ok).toBe(false);
    expect(report.findings).toBe(0);
    expect(report.lines.join("\n")).toContain("Result: INCONCLUSIVE");
  }, 40_000);

  it("caps discovery and voting at the requested operation limit", async () => {
    const ir = parseOpenApi("parts", SPEC);
    const { widgets, gadgets } = await captureReference();
    const requests: string[] = [];
    const oracleUrl = await listen((path) => {
      requests.push(path);
      if (path === "/widgets") return { status: 200, body: widgets };
      if (path === "/gadgets") return { status: 200, body: gadgets };
      return { status: 404 };
    });

    const report = await runOracleCheck(ir, oracleUrl, { limit: 1 });

    expect(report.covered).toBe(1);
    expect(report.votes).toHaveLength(1);
    expect(report.unprobed).toEqual([
      expect.objectContaining({ reason: "limit" }),
    ]);
    expect(report.inconclusive).toBe(true);
    expect(report.ok).toBe(false);
    expect(report.claims.every((claim) => !claim.ok)).toBe(true);
    const probed = new Set(requests.filter((path) => path === "/widgets" || path === "/gadgets"));
    expect(probed.size).toBe(1);
  }, 40_000);

  it("shares the operation limit with seeded by-id discovery", async () => {
    const ir = parseOpenApi("things", SEED_SPEC);
    const thing = { id: "t1", name: "widget" };
    const requests: string[] = [];
    const oracleUrl = await listen((path) => {
      requests.push(path);
      if (path === "/things") return { status: 200, body: { items: [thing] } };
      if (path === "/things/t1") return { status: 200, body: thing };
      return { status: 404 };
    });

    const report = await runOracleCheck(ir, oracleUrl, { limit: 1 });

    expect(report.covered).toBe(1);
    expect(report.votes).toHaveLength(1);
    expect(report.unprobed).toEqual([
      expect.objectContaining({ operationId: expect.stringContaining("getThing"), reason: "limit" }),
    ]);
    expect(report.inconclusive).toBe(true);
    expect(report.ok).toBe(false);
    expect(report.votes.some((vote) => vote.operationId.includes("getThing"))).toBe(false);
    expect(requests).toContain("/things");
    expect(requests).not.toContain("/things/t1");
  }, 40_000);

  it("accounts for every eligible GET omitted by the operation limit", async () => {
    const ir = parseOpenApi("many-reads", manyGetSpec(25));
    const requests: string[] = [];
    const oracleUrl = await listen((path) => {
      requests.push(path);
      const match = /^\/reads\/(\d+)$/.exec(path);
      return match
        ? { status: 200, body: { id: `read-${match[1]}`, name: `Read ${match[1]}` } }
        : { status: 404 };
    });

    const report = await runOracleCheck(ir, oracleUrl, { limit: 20 });

    const probed = new Set(requests.filter((path) => path.startsWith("/reads/")));
    expect(probed.size).toBe(20);
    expect(report.covered).toBe(20);
    expect(report.gaps).toHaveLength(0);
    expect(report.unprobed).toHaveLength(5);
    expect(report.unprobed.map((row) => row.operationId)).toEqual([
      expect.stringContaining("getRead21"),
      expect.stringContaining("getRead22"),
      expect.stringContaining("getRead23"),
      expect.stringContaining("getRead24"),
      expect.stringContaining("getRead25"),
    ]);
    expect(report.inconclusive).toBe(true);
    expect(report.ok).toBe(false);
    expect(report.claims.every((claim) => !claim.ok)).toBe(true);
    expect(report.lines.join("\n")).toContain("5 unprobed by limit");
    expect(report.lines.join("\n")).toContain("Result: INCONCLUSIVE");
  }, 60_000);

  it("rejects an invalid operation limit before contacting the oracle", async () => {
    const ir = parseOpenApi("parts", SPEC);
    await expect(runOracleCheck(ir, "http://127.0.0.1:1", { limit: 0 })).rejects.toThrow(/positive integer/);
    await expect(runOracleCheck(ir, "http://127.0.0.1:1", { limit: Number.NaN })).rejects.toThrow(/positive integer/);
  });

  it("fails loudly when the oracle is unreachable rather than passing green", async () => {
    const ir = parseOpenApi("parts", SPEC);
    await expect(runOracleCheck(ir, "http://127.0.0.1:1", { limit: 8 })).rejects.toThrow(/unreachable/);
  }, 20_000);

  it("redacts active-request URL diagnostics and rejects URL userinfo before I/O", async () => {
    const ir = parseOpenApi("parts", SPEC);
    const rawUrl = "http://127.0.0.1:1/botpa%74hSecret/v1?api_key=q%75erySecret&note=visibleSecret#privateSecret";
    let thrown = "";
    try {
      await runOracleCheck(ir, rawUrl, {
        limit: 8,
        token: "tokenSecret",
        headers: { Authorization: "Bearer headerSecret" },
      });
    } catch (error) {
      thrown = error instanceof Error ? error.message : String(error);
    }
    expect(thrown).toContain("is unreachable");
    expect(thrown).not.toMatch(/botpa%74hSecret|botpathSecret|q%75erySecret|querySecret|visibleSecret|privateSecret|tokenSecret|headerSecret/);

    const withUserinfo = "http://agent:se%63ret@127.0.0.1:1?api_key=querySecret#fragmentSecret";
    await expect(runOracleCheck(ir, withUserinfo, { limit: 8 })).rejects.toThrow(
      "oracle URL must not include userinfo; pass credentials with --token-env, --token-stdin or --header",
    );
    try {
      await runOracleCheck(ir, withUserinfo, { limit: 8 });
    } catch (error) {
      expect(String(error)).not.toMatch(/agent|se%63ret|secret|querySecret|fragmentSecret/);
    }
  }, 20_000);

  it("does not return a green pass when a reachable oracle shares zero covered operations", async () => {
    const ir = parseOpenApi("parts", SPEC);
    // Reachable (it answers every probe) but implements none of the spec: every read 404s.
    const oracleUrl = await listen(() => ({ status: 404, body: { error: "not_found" } }));

    const report = await runOracleCheck(ir, oracleUrl, { limit: 8 });

    // The old behavior was a vacuous green: covered 0, ok true, exit 0. It must now be loud.
    expect(report.covered).toBe(0);
    expect(report.inconclusive).toBe(true);
    expect(report.ok).toBe(false);
    expect(report.lines.join("\n")).toContain("INCONCLUSIVE");
    // No operation could be verified, so no claim may show a checkmark.
    expect(report.claims.every((claim) => !claim.ok)).toBe(true);
  }, 40_000);

  it("keeps short URL and header values out of the redact list so diagnostics stay readable", async () => {
    const ir = parseOpenApi("parts", SPEC);
    const base = await listen(() => ({ status: 404, body: { error: "not_found" } }));

    const report = await runOracleCheck(ir, `${base}/v1?v=1`, {
      limit: 8,
      headers: { "X-Design-Id": "ds", Authorization: "Bearer headerSecretValue" },
    });

    // "1", "ds" and "/v1" are not secrets: blanking them corrupts every status and count.
    expect(report.gaps.length).toBeGreaterThan(0);
    for (const gap of report.gaps) expect(gap.reason).toContain("HTTP 404");
    expect(JSON.stringify(report)).not.toContain("[REDACTED]");
    // Display-level redaction of the URL is unchanged.
    expect(report.oracleUrl).toContain("v=redacted");
    expect(report.oracleUrl).toContain("/redacted");
  }, 40_000);

  it("does not return a green pass when a by-id-only spec has no discovery candidates", async () => {
    const ir = parseOpenApi("thing", BY_ID_ONLY_SPEC);
    const report = await runOracleCheck(
      ir,
      "https://example.test/botpa%74h-value/v1?access_token=secret-value&note=visible-value#private-value",
      { limit: 8 },
    );

    expect(report.covered).toBe(0);
    expect(report.gaps).toHaveLength(0);
    expect(report.inconclusive).toBe(true);
    expect(report.ok).toBe(false);
    expect(report.lines.join("\n")).toContain("Result: INCONCLUSIVE");
    expect(report.lines.join("\n")).toContain("the oracle was not contacted");
    expect(report.lines.join("\n")).not.toContain("the oracle is reachable");
    expect(report.lines.join("\n")).toContain("Oracle not contacted:");
    expect(report.oracleUrl).toContain("/redacted");
    expect(report.oracleUrl).toContain("access_token=redacted");
    expect(report.oracleUrl).toContain("note=redacted");
    expect(JSON.stringify(report)).not.toMatch(/botpa%74h-value|botpath-value|secret-value|visible-value|private-value/);
    expect(report.claims.every((claim) => !claim.ok)).toBe(true);
  }, 40_000);

  it("does not contact the oracle when the IR omitted a declared operation", async () => {
    const ir = parseOpenApi("parts-with-range", `${SPEC}
  /jobs:
    post:
      operationId: createJob
      responses:
        "2XX": { description: accepted }
`);
    let requests = 0;
    const oracleUrl = await listen(() => {
      requests += 1;
      return { status: 500 };
    });

    const report = await runOracleCheck(ir, oracleUrl, { limit: 8 });

    expect(requests).toBe(0);
    expect(report.covered).toBe(0);
    expect(report.ok).toBe(false);
    expect(report.inconclusive).toBe(true);
    expect(report.claims.every((claim) => !claim.ok)).toBe(true);
    const output = report.lines.join("\n");
    expect(output).toContain("Oracle not contacted");
    expect(output).toContain("Sampled checks");
    expect(output).toContain("generated SDKs match the independent oracle on covered GETs");
    expect(output).not.toContain("\nClaims\n");
    expect(output).not.toContain("SDK equals the independent oracle");
    expect(output).toContain(
      "POST /jobs - success response range 2XX is not supported; exact success status required",
    );
  });

  it("returns a structured CLI omission report without starting an emulator fixture", () => {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-emulate-omitted-"));
    const spec = join(dir, "openapi.yaml");
    writeFileSync(spec, `${SPEC}
  /jobs:
    post:
      operationId: createJob
      responses:
        "2XX": { description: accepted }
`);
    try {
      const result = spawnSync(
        process.execPath,
        [join(process.cwd(), "dist/src/cli.js"), "check", spec, "--emulate", "github"],
        { cwd: dir, encoding: "utf8" },
      );
      expect(result.status).toBe(1);
      expect(result.stdout).toContain("LOCKSTEP CHECK --emulate");
      expect(result.stdout).toContain("Emulator fixture not started: github");
      expect(result.stdout).toContain("Result: INCONCLUSIVE");
      expect(result.stderr).not.toContain("oracle URL must use HTTP or HTTPS");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("contacts the oracle when the overlay waives the omission and names it as waived", async () => {
    const ir = parseOpenApi("parts-with-waived-range", `${SPEC}
  /jobs:
    post:
      operationId: createJob
      responses:
        "2XX": { description: accepted }
`);
    let requests = 0;
    // Every probe gaps out (404), so the discovery contacts the oracle without
    // standing client executions up; the waiver gate is what is under test.
    const oracleUrl = await listen(() => {
      requests += 1;
      return { status: 404 };
    });

    const report = await runOracleCheck(ir, oracleUrl, { limit: 8, waiveOmissions: ["POST /jobs"] });
    const text = report.lines.join("\n");

    expect(requests).toBeGreaterThan(0);
    expect(report.gaps.length).toBeGreaterThan(0);
    expect(report.waived).toEqual([
      "POST /jobs - success response range 2XX is not supported; exact success status required",
    ]);
    expect(text).not.toContain("Oracle not contacted");
    expect(text).toContain("1 omission waived by overlay waiveOmissions");
    expect(text).toContain("- waived POST /jobs - success response range 2XX is not supported");
  }, 40_000);

  it("broadens SDK coverage to a GET-by-id without inventing reference parity", async () => {
    const ir = parseOpenApi("things", SEED_SPEC);
    const thing = { id: "t1", name: "widget" };
    const oracleUrl = await listen((path) => {
      if (path === "/things") return { status: 200, body: { items: [thing] } };
      if (path === "/things/t1") return { status: 200, body: thing };
      // A by-id read with any other id would 404; discovery must use the seeded id t1.
      return { status: 404, body: { error: "not_found" } };
    });

    const report = await runOracleCheck(ir, oracleUrl, { limit: 8 });

    // Both reads prove the SDK against HTTP. The independent data stores have different
    // collection populations, so the separate reference claim stays unverified.
    expect(report.covered).toBe(2);
    expect(report.gaps).toHaveLength(0);
    expect(report.ok).toBe(false);
    // Coverage was complete, so nothing is coverage-inconclusive here.
    expect(report.inconclusive).toBe(false);
    expect(report.claims[0]).toEqual(expect.objectContaining({ verified: true, ok: true }));
    expect(report.claims[1]).toEqual(expect.objectContaining({ verified: false, ok: false }));
    expect(report.claims[1]?.detail).toContain("no reference comparison");
    const byId = report.votes.find((vote) => vote.operationId.includes("getThing"));
    expect(byId?.ok).toBe(true);
    const list = report.votes.find((vote) => vote.operationId.includes("listThings"));
    expect(list?.ok).toBe(true);
    const output = report.lines.join("\n");
    expect(output).toContain("generated SDKs match the independent oracle on covered GETs");
    expect(output).toContain("generated reference-server reads match the independent oracle where comparable");
    expect(output).not.toContain("SDK equals the independent oracle");
  }, 40_000);

  it("runs the pinned emulator peer on a selected loopback port independent of inherited URL settings", async () => {
    const previousBaseUrl = process.env.EMULATE_BASE_URL;
    const previousPortlessUrl = process.env.PORTLESS_URL;
    process.env.EMULATE_BASE_URL = "https://attacker.invalid/prefix";
    process.env.PORTLESS_URL = "https://attacker.invalid/portless";
    let url = "";
    let result: { status: number; evidence: EmulatorFixtureEvidence };
    try {
      result = await withEmulator("github", async (baseUrl, evidence) => {
        url = baseUrl;
        const response = await fetch(`${baseUrl}/users`);
        return { status: response.status, evidence };
      });
    } finally {
      if (previousBaseUrl === undefined) delete process.env.EMULATE_BASE_URL;
      else process.env.EMULATE_BASE_URL = previousBaseUrl;
      if (previousPortlessUrl === undefined) delete process.env.PORTLESS_URL;
      else process.env.PORTLESS_URL = previousPortlessUrl;
    }

    expect(result.status).toBe(200);
    expect(new URL(url).protocol).toBe("http:");
    expect(new URL(url).pathname).toBe("/");
    expect(new URL(url).port).toMatch(/^\d+$/);
    expect(new URL(url).port).not.toBe("0");
    expect(result.evidence).toEqual({
      kind: "emulator-fixture",
      package: "emulate",
      version: "0.10.0",
      service: "github",
      seedConfigSha256: "44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a",
      packageJsonSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      packageEntrySha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      packageDistSha256: "5375e02af7ae06d243650aa8d29eec11467e972bb845999a04681a6f25b68e3e",
      reset: true,
      bindAddress: "127.0.0.1",
      portPolicy: "loopback-selected-ephemeral",
    });
    await expect(fetch(`${url}/users`)).rejects.toThrow();
  }, 20_000);

  it("binds emulator evidence to the active URL, service, and object identity", async () => {
    const ir = parseOpenApi("emulator-users", EMULATOR_USERS_SPEC);
    let replay: { url: string; evidence: EmulatorFixtureEvidence } | undefined;
    await withEmulator("github", async (url, evidence) => {
      replay = { url, evidence };
      const source = { kind: "emulator-fixture" as const, service: "github", evidence };
      await expect(runOracleCheck(ir, url, { source: { kind: "emulator-fixture", service: "github" } }))
        .rejects.toThrow("require evidence from an active Lockstep session");
      await expect(runOracleCheck(ir, url, { source: { ...source, evidence: { ...evidence } } }))
        .rejects.toThrow("was not issued by an active Lockstep session");
      await expect(runOracleCheck(ir, `${url}/wrong`, { source }))
        .rejects.toThrow("does not match the active fixture URL");
      await expect(runOracleCheck(ir, url, { source: { ...source, service: "stripe" } }))
        .rejects.toThrow("does not match the active service");
    });
    expect(replay).toBeDefined();
    await expect(runOracleCheck(ir, replay!.url, {
      source: { kind: "emulator-fixture", service: "github", evidence: replay!.evidence },
    })).rejects.toThrow("was not issued by an active Lockstep session");
  }, 40_000);

  it("closes the loopback fixture when the caller fails", async () => {
    let url = "";
    await expect(withEmulator("github", async (baseUrl) => {
      url = baseUrl;
      expect((await fetch(`${baseUrl}/users`)).status).toBe(200);
      throw new Error("caller failed");
    })).rejects.toThrow("caller failed");
    await expect(fetch(`${url}/users`)).rejects.toThrow();
  }, 20_000);
});
