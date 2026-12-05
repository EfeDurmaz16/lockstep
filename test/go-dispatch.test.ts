import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { header } from "../src/wirekit/exchange.js";
import type { OpBinding } from "../src/wirekit/protocol.js";
import type { Script } from "../src/wirekit/script.js";
import { startRecordingServer } from "../src/wirekit/server.js";
import { startWorker } from "../src/wirekit/worker.js";
import { writeGenerated } from "../src/write.js";
import { generateSurfaces, parseOpenApi } from "./helpers/compat.js";

const fixture = (name: string): string => readFileSync(new URL(`./fixtures/parse-fidelity/${name}`, import.meta.url), "utf8");

const go = spawnSync("go", ["version"], { encoding: "utf8" }).status === 0;
if (!go) console.warn("go-dispatch: skipped, no go toolchain on PATH");

/**
 * Calls each operation once through the generated Go module (the wirekit Go host, real sockets) with no input but
 * an empty body, and returns the request each call sent. The bindings are the kit's surface-manifest.v2.json.
 */
async function goRequests(files: Record<string, string>, keys: readonly string[], script: Script) {
  const dir = mkdtempSync(join(tmpdir(), "go-dispatch-"));
  const cacheDir = mkdtempSync(join(tmpdir(), "go-dispatch-cache-"));
  writeGenerated(dir, files);
  const manifest = JSON.parse(files["surface-manifest.v2.json"] ?? "{}") as { operations: Array<{ key: string; go?: OpBinding }> };
  const bindings = Object.fromEntries(manifest.operations.filter((op) => keys.includes(op.key) && op.go).map((op) => [op.key, op.go!]));
  const server = await startRecordingServer();
  const worker = await startWorker(server, { target: "go", entry: join(dir, "go"), credentials: { apiKey: "k-1" }, bindings }, { callTimeoutMs: 60_000, cacheDir });
  try {
    const out = [];
    for (const key of keys) {
      const result = await worker.call(key, { body: {} }, "call", { script });
      expect(result.wire, key).toHaveLength(1);
      out.push(result.wire[0]!.request);
    }
    return out;
  } finally {
    await worker.close();
    await server.close();
    rmSync(dir, { recursive: true, force: true });
    rmSync(cacheDir, { recursive: true, force: true });
  }
}

describe.skipIf(!go)("Go surface sends the wire constants that select an operation", () => {
  it("sends ?beta=true on the beta twin and nothing extra on the GA operation", async () => {
    const files = generateSurfaces(parseOpenApi("anthropic.json", fixture("anthropic.json")), { sanitizeIds: true }).files;
    // The beta twin and the GA operation share the route; only the constant tells them apart.
    const script: Script = { steps: [{ match: { method: "POST", path: "/v1/messages" }, respond: [{ status: 200, body: { json: {} } }] }] };
    const [beta, ga] = await goRequests(files, ["POST /v1/messages#beta_messages_post", "POST /v1/messages#messages_post"], script);
    expect(new URLSearchParams(beta!.query).get("beta")).toBe("true");
    expect(new URLSearchParams(ga!.query).has("beta")).toBe(false);
  }, 240_000);

  it("sends a one-value required header as a header", async () => {
    const spec = JSON.stringify({
      openapi: "3.0.3",
      info: { title: "Target", version: "1" },
      paths: {
        "/": {
          post: {
            operationId: "ListTables",
            parameters: [{ name: "X-Amz-Target", in: "header", required: true, schema: { type: "string", enum: ["DynamoDB_20120810.ListTables"] } }],
            requestBody: { content: { "application/json": { schema: { type: "object", properties: { Limit: { type: "integer" } } } } } },
            responses: { 200: { description: "ok", content: { "application/json": { schema: { type: "object" } } } } },
          },
        },
      },
    });
    const files = generateSurfaces(parseOpenApi("target", spec), { sanitizeIds: true }).files;
    const script: Script = { steps: [{ match: { method: "POST", path: "/" }, respond: [{ status: 200, body: { json: {} } }] }] };
    const [request] = await goRequests(files, ["POST /"], script);
    expect(header(request!, "x-amz-target")).toBe("DynamoDB_20120810.ListTables");
  }, 240_000);
});
