// lockstep audit on the evidence engine: the configured clients run as subjects behind their
// adapters, against a live API on a real socket. The server's own record says what was sent.
// Toolchain test: needs a built dist (the TypeScript host) and uv (the Python client); without uv
// the Python assertions are skipped and the test says so.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { explainAudit, loadAuditConfig, runAudit, type AuditClient, type AuditConfig, type AuditRun } from "../src/audit.js";
import { isFinding } from "../src/findings/fingerprint.js";
import { fromAuditJson } from "../src/findings/legacy/index.js";
import type { Finding } from "../src/findings/types.js";
import type { RuntimeContext } from "../src/runtime/context.js";
import { explainCode } from "../src/verdict/explain.js";
import { header, startRecordingServer, type RecordingServer, type Respond, type WireRequest } from "../src/wirekit/index.js";
import { CANARY, HARBOR_TOKEN, auditRuntime, harborApi, methodsSeen, uv } from "./fixtures/audit-engine/support.js";
import { filesUnder, tempDir } from "./fixtures/targets/harness.js";

if (!uv) console.warn("audit-engine: no uv on PATH, the Python client is expected not to load and its assertions are skipped");

const HARBOR: AuditConfig = { ...loadAuditConfig(resolve("examples/harbor/audit.json")), includeGenerated: false, token: undefined };
/** The Harbor example clients return the body as it came; saying so lets the audit compare returned values. */
const KNOWN: AuditConfig = { ...HARBOR, clients: HARBOR.clients?.map((client): AuditClient => ({ ...client, capabilities: { responseMap: "identity", bodyComplete: true } })) };

const sdk = (run: AuditRun, subject: string): Finding[] => run.verdict.findings.filter((finding) => finding.subject === subject);
const gates = (run: AuditRun, finding: Finding): boolean => run.verdict.gating.includes(finding.fingerprint);
/** "expected X, observed Y" of a claim. */
function sides(finding: Finding): [string, string] | undefined {
  const found = /expected (.*), observed (.*?)\.?$/s.exec(finding.claim);
  return found ? [found[1]!, found[2]!] : undefined;
}

describe("audit of the hand-written Harbor clients, live", () => {
  let server: RecordingServer;
  let temp: ReturnType<typeof tempDir>;
  let runtime: RuntimeContext;
  beforeEach(async () => {
    server = await harborApi();
    temp = tempDir("audit-engine");
    runtime = auditRuntime(temp.dir);
    runtime.creds.add("LOCKSTEP_TOKEN", HARBOR_TOKEN, { from: "env" });
  });
  afterEach(async () => {
    await runtime.workspace.dispose();
    await server.close();
    temp.remove();
  });

  it("by default sends only GET, writes the folder, and files a client's defect under that client with blame sdk", async () => {
    const out = join(temp.dir, "out");
    const audit = await runAudit(HARBOR, { baseUrl: server.url, out }, runtime);

    // The server's own record: nothing but reads arrived, from the control and from each client.
    const seen = methodsSeen(server);
    expect(Object.keys(seen)).toEqual(["GET"]);
    expect(seen.GET).toBeGreaterThan(10);
    expect(audit.readOnly).toBe(true);
    expect(audit.verdict.tool).toBe("audit");
    expect(audit.verdict.run.requests.byMethod).toEqual({ GET: seen.GET });
    expect(audit.verdict.run.subjects.map((subject) => subject.id)).toEqual(["control", "published-ts", "published-py"]);

    // The folder.
    expect(readdirSync(out).sort()).toEqual([".lockstep-audit.json", "REPORT.md", "report.html", "report.json", "repro"]);
    const report = JSON.parse(readFileSync(join(out, "report.json"), "utf8")) as { schema: string; findings: unknown[]; clients: Array<{ id: string; version: string; latestRelease: string }> };
    expect(report.schema).toBe("lockstep.audit/v2");
    expect(report.findings.length).toBeGreaterThan(0);
    expect(report.findings.every(isFinding)).toBe(true);
    expect(fromAuditJson(report).map((finding) => finding.fingerprint)).toEqual(audit.verdict.findings.map((finding) => finding.fingerprint));
    expect(audit.verdict.findings.every((finding) => finding.tool === "audit" && finding.operationKey !== undefined)).toBe(true);

    // Row CS-07: no finding says it expected what it observed.
    for (const finding of [...audit.verdict.findings, ...audit.verdict.quarantined]) {
      const both = sides(finding);
      if (both) expect(both[0], finding.claim).not.toBe(both[1]);
    }

    // Row PA-09: the report names each audited version and says what is known about the latest release.
    const text = readFileSync(join(out, "REPORT.md"), "utf8");
    expect(text).toContain("Published TypeScript 0.1.0, ts, version 0.1.0");
    expect(text).toContain("Published Python 0.1.0, py, version 0.1.0");
    expect(text).toMatch(/whether this is the latest release is not known/);
    expect(report.clients.map((client) => [client.id, client.version])).toEqual([["published-ts", "0.1.0"], ["published-py", "0.1.0"]]);

    // Row PA-11: a page walk the client cannot be asked for is not compared, and is not a finding.
    expect(audit.notCompared.map((row) => row.subject)).toContain("published-ts");
    expect(text).toMatch(/published-ts: pagination not compared/);
    expect(audit.verdict.findings.filter((finding) => /pager|page walk|paginat/i.test(JSON.stringify(finding)) && (finding.severity === "high" || finding.severity === "critical") && !/cursor/.test(finding.claim))).toEqual([]);

    // The token is in no written file.
    for (const file of filesUnder(out)) expect(file.text, file.path).not.toContain(HARBOR_TOKEN);

    if (uv) {
      // The planted lie a read can reach on the wire: the Python client drops the cursor of listOrders.
      const cursor = sdk(audit, "sdk:published-py").find((finding) => finding.code === "LS-REQ-PARAM-MISSING");
      expect(cursor).toMatchObject({ blame: "sdk", operationKey: "GET /v1/orders" });
      expect(cursor!.claim).toMatch(/cursor/);
      expect(gates(audit, cursor!)).toBe(true);
      expect(sdk(audit, "sdk:published-ts").filter((finding) => gates(audit, finding))).toEqual([]);
      expect(existsSync(join(out, "repro", "audit.sh"))).toBe(true);
      expect(readdirSync(join(out, "repro")).some((name) => name.includes("ls-req-param-missing"))).toBe(true);
    }
  }, 120_000);

  it.skipIf(!uv)("with the clients' return shape declared, the lies in returned values are found too, each once, blamed on the Python client", async () => {
    const audit = await runAudit(KNOWN, { baseUrl: server.url }, runtime);
    expect(Object.keys(methodsSeen(server))).toEqual(["GET"]);
    const python = sdk(audit, "sdk:published-py").filter((finding) => gates(audit, finding));
    const email = python.filter((finding) => finding.operationKey === "GET /v1/customers/{id}" && /\/email/.test(finding.claim));
    const status = python.filter((finding) => finding.operationKey === "GET /v1/orders/{id}" && /\/status/.test(finding.claim));
    expect(email).toHaveLength(1);
    expect(email[0]).toMatchObject({ code: "LS-DEC-VALUE-CHANGED", blame: "sdk" });
    expect(status).toHaveLength(1);
    expect(status[0]).toMatchObject({ code: "LS-DEC-FIELD-DROPPED", blame: "sdk" });
    // The TypeScript client has none of them.
    expect(sdk(audit, "sdk:published-ts").filter((finding) => gates(audit, finding))).toEqual([]);
    expect(new Set(fingerprints(audit)).size).toBe(audit.verdict.findings.length);
  }, 120_000);

  it("one cause seen by the control and by every client, on several operations, is one finding blamed on the API (row DM-11)", async () => {
    await server.close();
    server = await harborApi({ toggles: ["rename"] });
    const audit = await runAudit(HARBOR, { baseUrl: server.url }, runtime);
    // The renamed field breaks one schema location. The control and both clients each saw it on two
    // operations (the list and the get); it is one finding, blamed on the API, and none on a client.
    const schema = audit.verdict.findings.filter((finding) => finding.code === "LS-RES-SCHEMA" && /property status/.test(finding.claim));
    expect(schema).toHaveLength(1);
    expect(schema[0]).toMatchObject({ blame: "api", subject: "api" });
    expect(schema[0]!.claim).toMatch(/on \d+ operations/);
    expect(audit.verdict.gating).toContain(schema[0]!.fingerprint);
    expect(audit.verdict.findings.filter((finding) => finding.blame === "sdk" && finding.code.startsWith("LS-RES-"))).toEqual([]);
    // The same holds for an answer every sender got: the undeclared 404 is one finding with each sender's exchange.
    const status = audit.verdict.findings.filter((finding) => finding.code === "LS-RES-STATUS-UNDECLARED" && finding.operationKey === "GET /v1/customers/{id}");
    expect(status).toHaveLength(1);
    expect(status[0]!.evidence.map((item) => item.source)).toEqual(expect.arrayContaining(uv ? ["control", "sdk:published-ts", "sdk:published-py"] : ["control", "sdk:published-ts"]));
    expect(new Set(fingerprints(audit)).size).toBe(audit.verdict.findings.length);
  }, 120_000);

  it("a list of hosts that does not name the target opens no write", async () => {
    const audit = await runAudit(HARBOR, { baseUrl: server.url, allowWrites: ["sandbox.example.test"] }, runtime);
    expect(audit.readOnly).toBe(true);
    expect(Object.keys(methodsSeen(server))).toEqual(["GET"]);
  }, 120_000);

  it("a client file that does not import is named, never counted as a pass, and the audit cannot judge when no client loaded", async () => {
    const first = HARBOR.clients![0]!;
    const broken: AuditConfig = {
      ...HARBOR,
      scenarios: undefined,
      clients: [
        { ...first, id: "missing-ts", label: "Missing", path: resolve("test/fixtures/audit-engine/things/missing.ts") },
        { ...first, id: "empty-ts", label: "Empty", path: resolve("test/fixtures/audit-engine/things/empty.ts") },
      ],
    };
    const out = join(temp.dir, "out");
    const audit = await runAudit(broken, { baseUrl: server.url, out }, runtime);
    expect(audit.clients.map((client) => client.detail)).toEqual([expect.stringMatching(/missing\.ts/), expect.stringMatching(/does not export class HarborClient/)]);
    expect(readFileSync(join(out, "REPORT.md"), "utf8")).toMatch(/Missing, ts, version 0\.1\.0;.*did not load/);
    expect(audit.clients.every((client) => !client.loaded)).toBe(true);
    expect(audit.verdict.result).toBe("cannot-judge");
    expect(audit.verdict.cannotJudge).toMatch(/no configured client could be loaded/);
  }, 120_000);

  it("audit --explain is the text lockstep explain prints for each code the run raised", async () => {
    const audit = await runAudit(HARBOR, { baseUrl: server.url }, runtime);
    const codes = [...new Set(audit.verdict.findings.map((finding) => finding.code))].sort();
    expect(codes.length).toBeGreaterThan(0);
    expect(explainAudit(audit)).toBe(codes.map((code) => explainCode(code)).join("\n"));
  }, 120_000);
});

function fingerprints(run: AuditRun): string[] {
  return run.verdict.findings.map((finding) => finding.fingerprint);
}

/* ------------------------------------------------------------------ writes */

const json = (status: number, value: unknown): Respond => ({ status, headers: { "content-type": "application/json" }, body: { json: value } });

interface ThingsApi {
  server: RecordingServer;
  things: Map<string, { id: string; name: string }>;
  seen(): string[];
  /** POST /things per user agent subject tag. */
  createsBy(): Record<string, number>;
}

async function thingsApi(): Promise<ThingsApi> {
  const things = new Map<string, { id: string; name: string }>([["thing_seed", { id: "thing_seed", name: "seeded before the run" }]]);
  let next = 1;
  const api: ThingsApi = {
    server: undefined as unknown as RecordingServer,
    things,
    seen: () => api.server.exchanges().map((exchange) => `${exchange.request.method} ${exchange.request.path}`),
    createsBy: () => {
      const out: Record<string, number> = {};
      for (const exchange of api.server.exchanges()) {
        if (exchange.request.method !== "POST") continue;
        const who = /subject ([^)]+)\)/.exec(header(exchange.request, "user-agent") ?? "")?.[1] ?? "?";
        out[who] = (out[who] ?? 0) + 1;
      }
      return out;
    },
  };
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
    if (one && request.method === "DELETE") return things.delete(one[1]!) ? { status: 204 } : json(404, { error: "no such thing" });
    return json(404, { error: "no route" });
  };
  api.server = await startRecordingServer({ responder });
  return api;
}

describe("audit with live.allowWrites, on an API with a delete", () => {
  const config = loadAuditConfig(resolve("test/fixtures/audit-engine/things/audit.json"));
  let api: ThingsApi;
  let temp: ReturnType<typeof tempDir>;
  let runtime: RuntimeContext;
  beforeEach(async () => {
    api = await thingsApi();
    temp = tempDir("audit-writes");
    runtime = auditRuntime(temp.dir);
    runtime.creds.add("THINGS_TOKEN", CANARY, { from: "env" });
  });
  afterEach(async () => {
    await runtime.workspace.dispose();
    await api.server.close();
    temp.remove();
  });

  it("each sender creates one thing per lifecycle, reads its own back, and everything the run created is removed", async () => {
    const out = join(temp.dir, "out");
    const audit = await runAudit(config, { baseUrl: api.server.url, out }, runtime);
    expect(audit.readOnly).toBe(false);
    const creates = api.createsBy();
    const expected = uv ? ["control", "things-py", "things-ts"] : ["control", "things-ts"];
    expect(Object.keys(creates).sort()).toEqual(expected);
    // One lifecycle in this spec, so one create per sender.
    for (const who of expected) expect(creates[who], who).toBe(1);
    // Nothing the run created is left, and the record that was there before is untouched.
    expect([...api.things.keys()]).toEqual(["thing_seed"]);
    expect(api.seen()).not.toContain("DELETE /things/thing_seed");
    expect(api.seen().filter((line) => line.startsWith("DELETE ")).length).toBe(expected.length);

    expect(audit.verdict.gating).toEqual([]);
    expect(audit.verdict.result).toBe("pass");
    for (const row of audit.verdict.operations) expect(row.status, row.operation).toBe("proven");
    expect(audit.clients.map((client) => [client.findingSubject, client.loaded])).toEqual([["sdk:npm:things-node", true], ["sdk:pypi:things_py", uv]]);

    // The clients were handed a placeholder: the server got the real token from every sender, and no file holds it.
    expect(api.server.exchanges().every((exchange) => header(exchange.request, "authorization") === `Bearer ${CANARY}`)).toBe(true);
    for (const file of filesUnder(out)) expect(file.text, file.path).not.toContain(CANARY);
    for (const file of filesUnder(audit.runDir)) expect(file.text, file.path).not.toContain(CANARY);
    const text = readFileSync(join(out, "REPORT.md"), "utf8");
    expect(text).toContain("version 1.2.0");
    expect(text).not.toContain("read-only");
  }, 120_000);

  it("what a scenario creates and does not remove is removed from the ledger afterwards, for the control and for every client", async () => {
    const audit = await runAudit({ ...config, scenarios: resolve("test/fixtures/audit-engine/things/create-only.yaml") }, { baseUrl: api.server.url }, runtime);
    const senders = uv ? 3 : 2;
    expect(api.seen().filter((line) => line === "POST /things")).toHaveLength(senders);
    expect(api.seen().filter((line) => line.startsWith("DELETE /things/thing_"))).toHaveLength(senders);
    expect([...api.things.keys()]).toEqual(["thing_seed"]);
    const report = JSON.parse(readFileSync(join(audit.runDir, "teardown.json"), "utf8")) as { removed: number; failed: unknown[]; skipped: number };
    expect(report).toEqual({ removed: senders, failed: [], skipped: 0 });
  }, 120_000);

  it("without the host in live.allowWrites the same config is read-only: 0 POST and 0 DELETE", async () => {
    const audit = await runAudit({ ...config, live: undefined }, { baseUrl: api.server.url }, runtime);
    expect(audit.readOnly).toBe(true);
    expect(new Set(api.seen().map((line) => line.split(" ")[0]))).toEqual(new Set(["GET"]));
    expect([...api.things.keys()]).toEqual(["thing_seed"]);
    const rows = Object.fromEntries(audit.verdict.operations.map((row) => [row.operation, row.status]));
    expect(rows["POST /things"]).toBe("not-provable");
    expect(rows["DELETE /things/{id}"]).toBe("not-provable");
    expect(rows["GET /things"]).toBe("proven");
  }, 120_000);

  it("with no base URL the clients run against the stand-in and nothing leaves this machine", async () => {
    const audit = await runAudit({ ...config, mode: "static" }, {}, runtime);
    expect(audit.target).toBe("stand-in");
    expect(api.server.exchanges()).toEqual([]);
    expect(audit.verdict.result).not.toBe("cannot-judge");
    expect(audit.verdict.run.subjects.map((subject) => subject.id)).toEqual(["control", "things-ts", "things-py"]);
    expect(audit.verdict.findings.filter((finding) => finding.blame === "sdk" && audit.verdict.gating.includes(finding.fingerprint))).toEqual([]);
  }, 120_000);
});
