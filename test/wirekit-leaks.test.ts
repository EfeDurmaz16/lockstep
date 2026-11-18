import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { commandOnPath } from "../src/python-floor.js";
import type { OpBinding } from "../src/wirekit/protocol.js";
import { startRecordingServer, type RecordingServer } from "../src/wirekit/server.js";
import { startWorker, type LoadSpec } from "../src/wirekit/worker.js";
import { GET_CUSTOMER, writeHarborKit } from "./helpers/wirekit-harbor.js";

// A host timeout must not leave the process that is stuck in the SDK call running. Before the
// fix only the direct child was killed: the CLI binary the cli host spawns per call, and the
// interpreter `uv run` starts, kept running as orphans (ppid 1), held the recorded request open
// (so closeWindow waited its 5 s grace) and survived worker.close(). Real sockets, a scripted hang.

const uv = commandOnPath("uv", process.env.PATH);
const CALL_TIMEOUT_MS = 2_500;
const noKw = { path: [], query: [], headers: [], cookies: [] };

let kit: ReturnType<typeof writeHarborKit>;
let server: RecordingServer;

beforeAll(async () => {
  kit = writeHarborKit();
  server = await startRecordingServer();
});
afterAll(async () => {
  await server?.close();
  kit?.cleanup();
});

/** Live processes whose command line names this test's kit dir or the given marker. */
function survivors(marker: string): string[] {
  const out = execFileSync("ps", ["-axo", "pid=,command="], { encoding: "utf8" });
  return out
    .split("\n")
    .filter((line) => line.includes(marker) && !line.includes("ps -axo"))
    .map((line) => line.trim());
}

async function settle(marker: string): Promise<string[]> {
  // SIGKILL is delivered at once; give the kernel a moment to reap.
  for (let attempt = 0; attempt < 10; attempt += 1) {
    if (survivors(marker).length === 0) return [];
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return survivors(marker);
}

const hang = { steps: [{ match: { method: "GET", path: "/v1/customers/cus_1" }, fault: { kind: "hang" as const, ms: 120_000 }, respond: [{ status: 200, body: { json: {} } }] }] };

const cases: Array<{ target: LoadSpec["target"]; skip: boolean; spec: () => LoadSpec; marker: () => string }> = [
  {
    target: "cli",
    skip: false,
    spec: () => ({
      target: "cli",
      entry: join(kit.dir, "bin/harbor.mjs"),
      credentials: { apiKey: "canary-1" },
      client: { options: { baseUrlEnv: "HARBOR_BASE_URL", credentialEnv: "HARBOR_API_KEY" } },
      bindings: { [GET_CUSTOMER]: { kind: "cli", argv: ["customers", "get"], positionals: ["id"], flags: {} } satisfies OpBinding },
    }),
    marker: () => kit.dir,
  },
  {
    target: "python",
    skip: !uv,
    spec: () => ({
      target: "python",
      entry: join(kit.dir, "src"),
      client: { module: "harbor" },
      credentials: { api_key: "canary-1" },
      bindings: { [GET_CUSTOMER]: { kind: "python", path: ["customers", "get"], kwargs: { ...noKw, path: [{ wire: "id", name: "id" }] } } satisfies OpBinding },
    }),
    marker: () => kit.dir,
  },
  {
    target: "ts",
    skip: false,
    spec: () => ({
      target: "ts",
      entry: join(kit.dir, "dist/sdk/index.mjs"),
      credentials: { apiKey: "canary-1" },
      bindings: { [GET_CUSTOMER]: { kind: "ts", path: ["customers", "get"], args: [{ slot: "path", name: "id" }] } satisfies OpBinding },
    }),
    marker: () => kit.dir,
  },
];

describe("wirekit host timeouts leave no process behind", () => {
  for (const item of cases) {
    it.skipIf(item.skip)(`${item.target}: a hung call returns within the call timeout plus 1.5 s, and nothing it started survives`, async () => {
      const scratch = join(kit.dir, `scratch-${item.target}`);
      mkdirSync(scratch, { recursive: true });
      const worker = await startWorker(server, item.spec(), { callTimeoutMs: CALL_TIMEOUT_MS, scratch });
      try {
        const started = Date.now();
        const result = await worker.call(GET_CUSTOMER, { path: { id: "cus_1" } }, "call", { script: hang });
        const elapsed = Date.now() - started;
        expect(result.outcome).toMatchObject({ kind: "error", error: { className: "HostTimeout", isSdkError: false } });
        // The killed client closed its socket, so the window closed without waiting its grace.
        expect(elapsed).toBeLessThan(CALL_TIMEOUT_MS + 1_500);
        expect(result.wire).toHaveLength(1);
        expect(result.wire[0]!.clientAborted).toBe(true);
        expect(await settle(item.marker())).toEqual([]);
      } finally {
        await worker.close();
      }
      expect(await settle(item.marker())).toEqual([]);
    }, 60_000);
  }

  it("refuses a load after close and leaves no host running", async () => {
    const spec = cases[2]!.spec();
    mkdirSync(join(kit.dir, "scratch-closed"), { recursive: true });
    const worker = await startWorker(server, spec, { callTimeoutMs: CALL_TIMEOUT_MS, scratch: join(kit.dir, "scratch-closed") });
    await worker.close();
    await expect(worker.load(spec)).rejects.toThrow(/worker is closed/);
    await worker.close();
    expect(await settle(join(kit.dir, "scratch-closed"))).toEqual([]);
  }, 60_000);
});
