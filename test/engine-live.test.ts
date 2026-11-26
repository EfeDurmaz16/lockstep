// A live target the run may write to: what it creates it removes, what it stores holds no secret
// and (unless asked) no value. The API is a small stateful responder on a kernel recording server
// in this process; the command is the built CLI in a child process.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openContract } from "../src/contract/doc.js";
import { rejudge } from "../src/engine/rejudge.js";
import type { TeardownReport } from "../src/targets/types.js";
import type { Verdict } from "../src/verdict/types.js";
import { header, startRecordingServer, type RecordingServer, type Respond, type WireRequest } from "../src/wirekit/index.js";
import { REPO, leftovers, lockstep, sandbox, type Sandbox } from "./fixtures/engine/cli.js";
import { CANARY, filesUnder } from "./fixtures/targets/harness.js";

const THINGS = join(REPO, "test", "fixtures", "engine", "things.yaml");
const json = (status: number, value: unknown): Respond => ({ status, headers: { "content-type": "application/json" }, body: { json: value } });

interface Api {
  server: RecordingServer;
  things: Map<string, { id: string; name: string }>;
  /** While true every DELETE is answered 500. */
  failDeletes: boolean;
  seen(): string[];
}

async function startApi(): Promise<Api> {
  const things = new Map<string, { id: string; name: string }>([["thing_seed", { id: "thing_seed", name: "seeded before the run" }]]);
  let next = 1;
  const api: Api = { server: undefined as unknown as RecordingServer, things, failDeletes: false, seen: () => api.server.exchanges().map((exchange) => `${exchange.request.method} ${exchange.request.path}`) };
  const responder = (request: WireRequest): Respond => {
    if (header(request, "authorization") !== `Bearer ${CANARY}`) return json(401, { error: "unauthorized" });
    const one = /^\/things\/([^/]+)$/.exec(request.path);
    if (request.path === "/things" && request.method === "GET") return json(200, [...things.values()]);
    if (request.path === "/things" && request.method === "POST") {
      const id = `thing_${next++}`;
      const name = String((JSON.parse(Buffer.from(request.bodyBase64, "base64").toString("utf8")) as { name?: unknown }).name);
      things.set(id, { id, name });
      return json(201, { id, name });
    }
    if (one && request.method === "GET") return things.has(one[1]!) ? json(200, things.get(one[1]!)) : json(404, { error: "no such thing" });
    if (one && request.method === "DELETE") {
      if (api.failDeletes) return json(500, { error: "try later" });
      return things.delete(one[1]!) ? { status: 204 } : json(404, { error: "no such thing" });
    }
    return json(404, { error: "no route" });
  };
  api.server = await startRecordingServer({ responder });
  return api;
}

describe("lockstep check --base-url --allow-writes, on an API with a delete", () => {
  let api: Api;
  let box: Sandbox;
  const env = { LOCKSTEP_TOKEN: CANARY };
  beforeEach(async () => {
    api = await startApi();
    box = sandbox("things");
  });
  afterEach(async () => {
    await api.server.close();
    box.remove();
  });
  const run = (extra: string[]) => lockstep(box, ["check", THINGS, "--base-url", api.server.url, "--subject", "control", "--json", ...extra], { env });

  it("read-only: the write and the delete are never sent, and the report says they were not proven", async () => {
    const result = await run([]);
    const verdict = result.json<Verdict>();
    expect(result.status).toBe(0);
    expect(new Set(api.seen().map((line) => line.split(" ")[0]))).toEqual(new Set(["GET"]));
    expect(verdict.operations.map((row) => [row.operation, row.status])).toEqual([
      ["GET /things", "proven"],
      ["POST /things", "not-provable"],
      ["GET /things/{id}", "proven"],
      ["DELETE /things/{id}", "not-provable"],
    ]);
    expect(api.things.size).toBe(1);
  }, 60_000);

  it("with writes allowed the run removes what it created and nothing else", async () => {
    const runDir = join(box.dir, "run");
    const result = await run(["--allow-writes", "127.0.0.1", "--record", runDir]);
    const verdict = result.json<Verdict>();
    expect(result.status).toBe(0);
    expect(verdict.gating).toEqual([]);
    expect(api.seen().filter((line) => line === "POST /things").length).toBeGreaterThan(0);
    // Everything the run created is gone; the record that was there before the run is untouched.
    expect([...api.things.keys()]).toEqual(["thing_seed"]);
    expect(api.seen()).not.toContain("DELETE /things/thing_seed");
    expect(verdict.operations.map((row) => row.status)).toEqual(["proven", "proven", "proven", "proven"]);
    expect(readFileSync(join(runDir, "ledger.ndjson"), "utf8")).toMatch(/"t":"created"/);
    expect(leftovers(result)).toEqual([]);

    // The API got the real token. No file of the run directory holds it, and neither does the output.
    expect(api.server.exchanges().every((exchange) => header(exchange.request, "authorization") === `Bearer ${CANARY}`)).toBe(true);
    expect(filesUnder(runDir).filter((file) => file.text.includes(CANARY)).map((file) => file.path)).toEqual([]);
    expect(result.stdout.includes(CANARY)).toBe(false);
    // Shapes and hashes, not values: the seeded record's name is in no stored exchange.
    const stored = readFileSync(join(runDir, "exchanges.ndjson"), "utf8");
    expect(stored.includes(Buffer.from("seeded before the run").toString("base64").slice(0, 16))).toBe(false);
    expect(Buffer.from(JSON.parse(stored.split("\n")[0]!).exchange.response.bodyBase64 as string, "base64").toString("utf8")).toMatch(/"lockstep":"body-not-kept","bytes":\d+,"sha256":"[0-9a-f]{64}","shape":/);
    expect(() => rejudge(runDir, openContract(THINGS))).toThrow(/holds shapes and hashes, not values/);
    // Nor can it be replayed: a shape is not an answer.
    const replayed = await lockstep(box, ["check", THINGS, "--replay", runDir, "--subject", "control"]);
    expect(replayed.status).toBe(2);
    expect(replayed.stderr).toMatch(/stored shapes and hashes of bodies, not values/);
  }, 60_000);

  it("--keep-values stores the bodies, and the directory can then be judged again", async () => {
    const runDir = join(box.dir, "run");
    const result = await run(["--allow-writes", "127.0.0.1", "--record", runDir, "--keep-values"]);
    const verdict = result.json<Verdict>();
    const stored = readFileSync(join(runDir, "exchanges.ndjson"), "utf8");
    expect(Buffer.from(JSON.parse(stored.split("\n")[0]!).exchange.response.bodyBase64 as string, "base64").toString("utf8")).toContain("seeded before the run");
    expect(filesUnder(runDir).filter((file) => file.text.includes(CANARY)).map((file) => file.path)).toEqual([]);
    const again = rejudge(runDir, openContract(THINGS));
    expect(JSON.stringify(again.findings)).toBe(JSON.stringify(verdict.findings));
    expect(JSON.stringify(again.operations)).toBe(JSON.stringify(verdict.operations));
  }, 60_000);

  it("a removal the API refuses is reported, and check --teardown removes it later from the ledger file", async () => {
    const runDir = join(box.dir, "run");
    api.failDeletes = true;
    const result = await run(["--allow-writes", "127.0.0.1", "--record", runDir]);
    const verdict = result.json<Verdict>();
    const left = [...api.things.keys()].filter((id) => id !== "thing_seed");
    expect(left.length).toBeGreaterThan(0);
    const first = JSON.parse(readFileSync(join(runDir, "teardown.json"), "utf8")) as TeardownReport;
    expect(first.removed).toBe(0);
    expect(first.failed.length).toBe(left.length);
    expect(verdict.notes.join("\n")).toMatch(/could not be removed; run check --teardown/);

    api.failDeletes = false;
    const later = await lockstep(box, ["check", THINGS, "--base-url", api.server.url, "--allow-writes", "127.0.0.1", "--teardown", runDir, "--json"], { env });
    expect(later.status).toBe(0);
    expect(later.json<TeardownReport>()).toMatchObject({ removed: left.length, failed: [] });
    expect([...api.things.keys()]).toEqual(["thing_seed"]);
    // Without a host to write to, teardown is refused before anything is sent.
    const refused = await lockstep(box, ["check", THINGS, "--base-url", api.server.url, "--teardown", runDir], { env });
    expect(refused.status).toBe(2);
    expect(refused.stderr).toMatch(/--teardown removes resources, which is a write/);
    expect(existsSync(join(runDir, "ledger.ndjson"))).toBe(true);
  }, 120_000);

  it("--no-tag sends no run header and leaves the user agent as the subject wrote it", async () => {
    await run(["--no-tag"]);
    const seen = api.server.exchanges();
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.filter((exchange) => header(exchange.request, "x-lockstep-run") !== undefined)).toEqual([]);
    expect(seen.filter((exchange) => /lockstep-check\//.test(header(exchange.request, "user-agent") ?? ""))).toEqual([]);
  }, 60_000);

  it("--max-requests is a hard budget: nothing is sent past it", async () => {
    const result = await run(["--max-requests", "2"]);
    expect(api.server.exchanges().length).toBeLessThanOrEqual(2);
    expect([0, 2]).toContain(result.status);
  }, 60_000);
});
