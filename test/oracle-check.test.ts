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

  it("fails loudly when the oracle is unreachable rather than passing green", async () => {
    const ir = parseOpenApi("parts", SPEC);
    await expect(runOracleCheck(ir, "http://127.0.0.1:1", { limit: 8 })).rejects.toThrow(/unreachable/);
  }, 20_000);

  it("points --emulate at --against when the emulate peer is not installed", async () => {
    await expect(withEmulator("github", async () => undefined)).rejects.toThrow(/not installed[\s\S]*--against/);
  });
});
