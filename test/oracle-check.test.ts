import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { runOracleCheck, withEmulator } from "../src/oracle-check.js";
import { parseOpenApi } from "../src/parse.js";
import { startReferenceServer } from "../src/serve.js";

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

  it("records a 404 operation as an emulator gap and does not fail the run", async () => {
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

  it("does not return a green pass when a by-id-only spec has no discovery candidates", async () => {
    const ir = parseOpenApi("thing", BY_ID_ONLY_SPEC);
    const report = await runOracleCheck(ir, "http://127.0.0.1:1", { limit: 8 });

    expect(report.covered).toBe(0);
    expect(report.gaps).toHaveLength(0);
    expect(report.inconclusive).toBe(true);
    expect(report.ok).toBe(false);
    expect(report.lines.join("\n")).toContain("Result: INCONCLUSIVE");
    expect(report.lines.join("\n")).toContain("the oracle was not contacted");
    expect(report.lines.join("\n")).not.toContain("the oracle is reachable");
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

  it("broadens coverage to a GET-by-id by seeding an id from a covered collection", async () => {
    const ir = parseOpenApi("things", SEED_SPEC);
    const thing = { id: "t1", name: "widget" };
    const oracleUrl = await listen((path) => {
      if (path === "/things") return { status: 200, body: { items: [thing] } };
      if (path === "/things/t1") return { status: 200, body: thing };
      // A by-id read with any other id would 404; discovery must use the seeded id t1.
      return { status: 404, body: { error: "not_found" } };
    });

    const report = await runOracleCheck(ir, oracleUrl, { limit: 8 });

    // Both reads are covered and the clients agree. The independent data stores have
    // different collection populations, so the reference equality claim stays unproven.
    expect(report.covered).toBe(2);
    expect(report.gaps).toHaveLength(0);
    expect(report.claims[0]?.ok).toBe(true);
    expect(report.claims[1]?.ok).toBe(false);
    expect(report.claims[1]?.detail).toContain("no reference comparison");
    expect(report.ok).toBe(false);
    const byId = report.votes.find((vote) => vote.operationId.includes("getThing"));
    expect(byId?.ok).toBe(true);
    const list = report.votes.find((vote) => vote.operationId.includes("listThings"));
    expect(list?.ok).toBe(true);
    const output = report.lines.join("\n");
    expect(output).toContain("generated SDKs match the independent oracle on covered GETs");
    expect(output).toContain("generated reference-server reads match the independent oracle where comparable");
    expect(output).not.toContain("SDK equals the independent oracle");
  }, 40_000);

  it("points --emulate at --against when the emulate peer is not installed", async () => {
    await expect(withEmulator("github", async () => undefined)).rejects.toThrow(/not installed[\s\S]*--against/);
  });
});
