// The check command against a live URL. The "API" is the bench's independent Harbor script (read
// only here: bench owns it) on a kernel recording server in this process, so every request the
// command sends is counted on a real socket.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { HARBOR_TOKEN, harborApiScript } from "../bench/criteria/check-engine/harbor-api.js";
import type { TeardownReport } from "../src/targets/types.js";
import type { Verdict } from "../src/verdict/types.js";
import { header, startRecordingServer, type Exchange, type RecordingServer } from "../src/wirekit/index.js";
import { HARBOR, leftovers, lockstep, sandbox, type Sandbox } from "./fixtures/engine/cli.js";
import { filesUnder } from "./fixtures/targets/harness.js";

const READS = new Set(["GET", "HEAD"]);
const SUBJECTS = ["control", "ts", "python", "python-async", "go", "cli", "mcp"];
const env = { LOCKSTEP_TOKEN: HARBOR_TOKEN };
const methods = (exchanges: readonly Exchange[]): string[] => [...new Set(exchanges.map((exchange) => exchange.request.method))].sort();
const subjectOf = (exchange: Exchange): string => /subject ([^)]+)\)/.exec(header(exchange.request, "user-agent") ?? "")?.[1] ?? "?";

describe("lockstep check --base-url, on the independent Harbor API", () => {
  let server: RecordingServer;
  let box: Sandbox;
  beforeAll(async () => {
    server = await startRecordingServer({});
  });
  afterAll(() => server.close());
  beforeEach(() => {
    box = sandbox("live");
    server.reset();
  });
  afterEach(() => box.remove());

  it("exits 0 on a correct API and sends nothing but GET and HEAD", async () => {
    server.load(harborApiScript());
    const result = await lockstep(box, ["check", HARBOR, "--base-url", server.url, "--json"], { env, watch: true });
    const verdict = result.json<Verdict>();
    const seen = server.exchanges();
    expect(result.status).toBe(0);
    expect(verdict.result).toBe("pass");
    expect(verdict.gating).toEqual([]);
    expect(seen.length).toBeGreaterThan(20);
    expect(methods(seen).filter((method) => !READS.has(method))).toEqual([]);
    expect(verdict.run.requests.byMethod).toEqual({ GET: seen.length });
    // Every subject reached the API, each under its own user agent, all under one run tag.
    expect([...new Set(seen.map(subjectOf))].sort()).toEqual([...SUBJECTS].sort());
    expect(new Set(seen.map((exchange) => header(exchange.request, "x-lockstep-run"))).size).toBe(1);
    // The reads are proven; the writes are not, and the report says why.
    const read = verdict.operations.filter((row) => row.operation.startsWith("GET ") && row.operation !== "GET /v1/shipments/{id}");
    expect(read.filter((row) => row.status !== "proven").map((row) => row.operation)).toEqual([]);
    const writes = verdict.operations.filter((row) => !row.operation.startsWith("GET "));
    expect(writes.length).toBe(5);
    for (const row of writes) for (const cell of row.subjects) expect(cell.reason).toBe("write-blocked");
    // The API got the real token; no subject process ever held it, and it is in no line the command printed.
    expect(seen.filter((exchange) => header(exchange.request, "authorization") === `Bearer ${HARBOR_TOKEN}`).length).toBeGreaterThan(20);
    expect(result.children.length).toBeGreaterThan(2);
    expect(result.children.filter((line) => line.includes(HARBOR_TOKEN))).toEqual([]);
    expect(result.stdout.includes(HARBOR_TOKEN)).toBe(false);
    expect(leftovers(result)).toEqual([]);
  }, 300_000);

  it("exits 1 with LS-API-ROUTE-MISSING when the API does not serve a declared route", async () => {
    server.load(harborApiScript({ removeRoutes: ["GET /v1/orders/{id}/items"] }));
    const result = await lockstep(box, ["check", HARBOR, "--against", server.url, "--json"], { env });
    const verdict = result.json<Verdict>();
    expect(result.status).toBe(1);
    const failing = verdict.findings.filter((finding) => verdict.gating.includes(finding.fingerprint));
    expect(failing.map((finding) => [finding.code, finding.blame, finding.operationKey])).toEqual([["LS-API-ROUTE-MISSING", "api", "GET /v1/orders/{id}/items"]]);
    expect(failing[0]!.evidence.some((item) => item.class === "executed-wire" && /-> HTTP 404/.test(item.excerpt ?? ""))).toBe(true);
    expect(methods(server.exchanges()).filter((method) => !READS.has(method))).toEqual([]);
  }, 300_000);

  it("with --allow-writes, each subject creates exactly one customer and reads it back", async () => {
    server.load(harborApiScript());
    const runDir = join(box.dir, "run");
    const result = await lockstep(box, ["check", HARBOR, "--base-url", server.url, "--allow-writes", "127.0.0.1", "--record", runDir, "--json"], { env });
    const verdict = result.json<Verdict>();
    const seen = server.exchanges();
    const creates = seen.filter((exchange) => exchange.request.method === "POST" && exchange.request.path === "/v1/customers");
    expect(creates.map(subjectOf).sort()).toEqual([...SUBJECTS].sort());
    for (const subject of SUBJECTS) {
      expect(seen.some((exchange) => exchange.request.method === "GET" && exchange.request.path === "/v1/customers/cus_101" && subjectOf(exchange) === subject), `${subject} reads cus_101 back`).toBe(true);
    }
    expect(verdict.operations.find((row) => row.operation === "POST /v1/customers")?.status).toBe("proven");
    // Harbor declares no delete, so nothing can be removed: the ledger names what stays and no DELETE is sent.
    expect(seen.filter((exchange) => exchange.request.method === "DELETE")).toEqual([]);
    const teardown = JSON.parse(readFileSync(join(runDir, "teardown.json"), "utf8")) as TeardownReport;
    expect(teardown).toEqual({ removed: 0, failed: [], skipped: teardown.skipped });
    expect(teardown.skipped).toBeGreaterThanOrEqual(SUBJECTS.length);
    expect(verdict.notes.some((note) => /no delete operation in the spec and stay on the target/.test(note))).toBe(true);
    // The run directory holds shapes, not values, and never the token.
    const files = filesUnder(runDir);
    expect(files.filter((file) => file.text.includes(HARBOR_TOKEN)).map((file) => file.path)).toEqual([]);
    expect(readFileSync(join(runDir, "exchanges.ndjson"), "utf8").includes("c1@example.com")).toBe(false);
    expect(existsSync(join(runDir, "ledger.ndjson"))).toBe(true);
  }, 300_000);

  it("exits 1 when the API now requires a field the spec does not declare", async () => {
    server.load(harborApiScript({ requireOnCreate: "tax_id" }));
    const result = await lockstep(box, ["check", HARBOR, "--base-url", server.url, "--allow-writes", "127.0.0.1", "--json"], { env });
    const verdict = result.json<Verdict>();
    expect(result.status).toBe(1);
    const failing = verdict.findings.filter((finding) => verdict.gating.includes(finding.fingerprint));
    expect(failing.map((finding) => finding.code)).toContain("LS-API-REJECTS-VALID");
    expect(failing.every((finding) => finding.blame === "api")).toBe(true);
  }, 300_000);

  it("exits 2 when the spec declares a credential and none is set", async () => {
    server.load(harborApiScript());
    const result = await lockstep(box, ["check", HARBOR, "--base-url", server.url]);
    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/lockstep check cannot judge: .*LOCKSTEP_TOKEN/);
    expect(server.exchanges()).toEqual([]);
  }, 60_000);

  it("exits 2 when nothing answers at the URL", async () => {
    const dead = await startRecordingServer({});
    const url = dead.url;
    await dead.close();
    const result = await lockstep(box, ["check", HARBOR, "--base-url", url, "--subject", "control", "--json"], { env });
    expect(result.status).toBe(2);
    expect(result.json<Verdict>().cannotJudge).toMatch(/unreachable/);
  }, 120_000);
});
