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

  it("does not compare a singular param-free GET against the generated server's seed", async () => {
    const ir = parseOpenApi("current-user", SINGULAR_SPEC);
    const oracleUrl = await listen((path) => path === "/user"
      ? { status: 200, body: { id: "upstream-user", name: "Upstream" } }
      : { status: 404 });

    const report = await runOracleCheck(ir, oracleUrl, { limit: 8 });

    expect(report.covered).toBe(1);
    expect(report.ok).toBe(true);
    expect(report.votes).toEqual([expect.objectContaining({ ok: true })]);
    expect(report.claims[1]?.detail).toBe("no collection reads to compare");
    expect(report.lines.join("\n")).toContain("0 collection, 1 singular, 0 seeded by id");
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
    expect(report.votes.some((vote) => vote.operationId.includes("getThing"))).toBe(false);
    expect(requests).toContain("/things");
    expect(requests).not.toContain("/things/t1");
  }, 40_000);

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
    expect(report.lines.join("\n")).toContain("Oracle not contacted");
    expect(report.lines.join("\n")).toContain(
      "POST /jobs - success response range 2XX is not supported; exact success status required",
    );
  });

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

    // Both the collection and the seeded by-id read are covered and the run is green.
    expect(report.covered).toBe(2);
    expect(report.gaps).toHaveLength(0);
    expect(report.ok).toBe(true);
    const byId = report.votes.find((vote) => vote.operationId.includes("getThing"));
    expect(byId?.ok).toBe(true);
    const list = report.votes.find((vote) => vote.operationId.includes("listThings"));
    expect(list?.ok).toBe(true);
  }, 40_000);

  it("points --emulate at --against when the emulate peer is not installed", async () => {
    await expect(withEmulator("github", async () => undefined)).rejects.toThrow(/not installed[\s\S]*--against/);
  });
});
