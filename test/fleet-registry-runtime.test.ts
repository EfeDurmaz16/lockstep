// fleet's registry reads go through the run's RuntimeContext (review of 2026-11-25): before, every SDK built its own
// policy fetch and client with the default endpoints, so ctx.endpoints and the address rules did not apply, and two
// SDKs that name the same package asked twice. Real sockets: a recording server stands in for deps.dev and npm.
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fleetReport } from "../src/routes/command.js";
import type { RecordingServer } from "../src/wirekit/index.js";
import { loopbackContext, registryEndpoints, serve } from "./fixtures/org/scripts.js";

const F = resolve("test/fixtures/fleet");
const NOW = new Date("2026-11-18T12:00:00Z");
let server: RecordingServer;

beforeAll(async () => {
  server = await serve({
    steps: [{ match: { method: "GET", path: "/formo" }, respond: [{ status: 200, headers: { "content-type": "application/json" }, body: { json: { name: "formo", "dist-tags": { latest: "2.1.0" }, versions: { "2.1.0": {} }, time: { "2.1.0": "2026-10-01T00:00:00.000Z" } } } }] }],
    fallback: { status: 404, headers: { "content-type": "application/json" }, body: { json: { error: "not found" } } },
  });
});
afterAll(async () => {
  await server?.close();
});

describe("fleet registry reads", () => {
  it("use the run's endpoints and one client for the whole run", async () => {
    const runtime = loopbackContext(registryEndpoints(server.url), { now: () => NOW });
    const { report } = await fleetReport({ sources: [`a=${join(F, "node")}`, `b=${join(F, "node")}`], json: false, registry: true, runtime, now: NOW });
    const npm = server.exchanges().filter((exchange) => exchange.request.path === "/formo");
    expect(npm).toHaveLength(1);
    expect(JSON.stringify(report)).toContain("2.1.0");
  });
});
