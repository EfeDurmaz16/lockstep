// A spec that declares no security scheme (design-pr3 4.12, decision 3): every surface reads the kit's one
// credential name from the environment and sends it as `Authorization: Bearer` when it is set, and calls
// without it when it is not. Each surface runs through wirekit over a real socket to the recording server.
// Run `pnpm build` first (the ts, cli and mcp hosts are compiled entries).
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { generateSurfaces, parseOpenApi } from "./helpers/compat.js";
import { commandOnPath } from "../src/python-floor.js";
import { surfaceManifestFromKit } from "../src/commands/surface-manifest.js";
import { bindingsFor, loadSpecFor, type SurfaceManifestV2 } from "../src/surface/manifest.js";
import { header, startRecordingServer, type LoadSpec, type RecordingServer, type Script, type WorkerTarget } from "../src/wirekit/index.js";
import { startWorker } from "../src/wirekit/worker.js";
import { writeGenerated } from "../src/write.js";

const SPEC = {
  openapi: "3.0.3",
  info: { title: "Openly API", version: "1.0.0" },
  servers: [{ url: "https://openly.example.com" }],
  paths: {
    "/widgets/{id}": {
      get: {
        operationId: "getWidget",
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
        responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object", properties: { id: { type: "string" } } } } } } },
      },
    },
  },
};
const KEY = "GET /widgets/{id}";
const CREDENTIAL = "OPENLY_API_KEY";
const widget = { id: "w_1" };
const script: Script = { steps: [{ match: { method: "GET", path: "/widgets/w_1" }, respond: [{ status: 200, body: { json: widget } }] }] };

const uv = commandOnPath("uv", process.env.PATH);
const go = spawnSync("go", ["version"], { encoding: "utf8" }).status === 0;

describe("a spec with no security scheme: every surface sends the one credential as a bearer when it is set", () => {
  let dir: string;
  let manifest: SurfaceManifestV2;
  let server: RecordingServer;
  let cache: string;

  beforeAll(async () => {
    const text = JSON.stringify(SPEC);
    const specDir = mkdtempSync(join(tmpdir(), "auth-fallback-spec-"));
    const path = join(specDir, "openapi.json");
    writeFileSync(path, text);
    const ir = parseOpenApi(path, text);
    const files = generateSurfaces(ir, { sanitizeIds: true, specText: text }).files;
    dir = mkdtempSync(join(tmpdir(), "auth-fallback-"));
    writeGenerated(dir, files);
    manifest = surfaceManifestFromKit(ir, files, "code");
    rmSync(specDir, { recursive: true, force: true });
    server = await startRecordingServer();
    cache = mkdtempSync(join(tmpdir(), "auth-fallback-cache-"));
  });
  afterAll(async () => {
    await server?.close();
    for (const path of [dir, cache]) if (path) rmSync(path, { recursive: true, force: true });
  });

  it("names the one credential on every surface and in the README", () => {
    for (const surface of ["ts", "python", "go", "cli", "mcp"] as const) expect(manifest.env[surface]?.credential, surface).toBe(CREDENTIAL);
    expect(readFileSync(join(dir, "README.md"), "utf8")).toContain(CREDENTIAL);
  });

  const targets: Array<{ target: WorkerTarget; skip?: boolean }> = [
    { target: "ts" },
    { target: "python", skip: !uv },
    { target: "go", skip: !go },
    { target: "cli" },
    { target: "mcp" },
  ];
  for (const { target, skip } of targets) {
    it.skipIf(Boolean(skip))(`${target}: ${CREDENTIAL} reaches the wire as a bearer, and an unset one sends nothing`, async () => {
      const base = { ...loadSpecFor(manifest, target, dir), credentials: {}, bindings: bindingsFor(manifest, target) };
      const set: LoadSpec = { ...base, env: { [CREDENTIAL]: `canary-${target}` } };
      const worker = await startWorker(server, set, { callTimeoutMs: 60_000, cacheDir: cache });
      try {
        const sent = await worker.call(KEY, { path: { id: "w_1" } }, "call", { script });
        expect(sent.outcome).toEqual({ kind: "value", value: widget });
        expect(sent.wire).toHaveLength(1);
        expect(header(sent.wire[0]!.request, "authorization")).toBe(`Bearer canary-${target}`);
        await worker.load({ ...base, env: { [CREDENTIAL]: null } });
        const open = await worker.call(KEY, { path: { id: "w_1" } }, "call", { script });
        expect(open.outcome).toEqual({ kind: "value", value: widget });
        expect(header(open.wire[0]!.request, "authorization")).toBeUndefined();
      } finally {
        await worker.close();
      }
    }, 180_000);
  }
});
