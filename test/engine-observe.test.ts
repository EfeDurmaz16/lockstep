// observeAgainst: the read-only pass diff --observe and docs-check will call. In process, with a
// runtime whose cache is a temp dir; the live API is the bench's independent Harbor script.
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { HARBOR_TOKEN, harborApiScript } from "../bench/criteria/check-engine/harbor-api.js";
import { openContract } from "../src/contract/doc.js";
import { observeAgainst } from "../src/engine/run.js";
import type { RuntimeContext } from "../src/runtime/context.js";
import { startRecordingServer, type RecordingServer } from "../src/wirekit/index.js";
import { tempDir, testRuntime } from "./fixtures/targets/harness.js";

const harbor = openContract("examples/harbor/openapi.yaml");

describe("observeAgainst", () => {
  let server: RecordingServer;
  let temp: ReturnType<typeof tempDir>;
  let runtime: RuntimeContext;
  beforeAll(async () => {
    server = await startRecordingServer({});
  });
  afterAll(() => server.close());
  beforeEach(() => {
    temp = tempDir("observe");
    runtime = testRuntime(temp.dir);
    runtime.creds.add("LOCKSTEP_TOKEN", HARBOR_TOKEN, { from: "env" });
    server.reset();
  });
  afterEach(async () => {
    await runtime.workspace.dispose();
    temp.remove();
  });

  it("on the stand-in: the control walks the reads and nothing is found", async () => {
    const verdict = await observeAgainst(harbor, { kind: "stand-in" }, runtime);
    expect(verdict.result).toBe("pass");
    expect(verdict.findings).toEqual([]);
    expect(verdict.run.subjects.map((subject) => subject.id)).toEqual(["control"]);
    expect(Object.keys(verdict.run.requests.byMethod)).toEqual(["GET"]);
    expect(verdict.operations.filter((row) => row.status === "proven").map((row) => row.operation)).toEqual(
      expect.arrayContaining(["GET /v1/customers", "GET /v1/customers/{id}", "GET /v1/orders", "GET /v1/orders/{id}", "GET /v1/orders/{id}/items"]),
    );
  });

  it("on a live API: only GET is sent, and an answer that breaks the spec is a finding blamed on the API", async () => {
    server.load(harborApiScript({ toggles: ["rename"] }));
    const verdict = await observeAgainst(harbor, { kind: "live", baseUrl: server.url, credential: "LOCKSTEP_TOKEN" }, runtime);
    const seen = server.exchanges();
    expect(seen.length).toBeGreaterThan(3);
    expect(new Set(seen.map((exchange) => exchange.request.method))).toEqual(new Set(["GET"]));
    expect(verdict.result).toBe("fail");
    expect(verdict.findings.length).toBeGreaterThan(0);
    expect(verdict.findings.every((finding) => finding.code.startsWith("LS-RES-") || finding.code.startsWith("LS-API-"))).toBe(true);
    const schema = verdict.findings.find((finding) => finding.code === "LS-RES-SCHEMA");
    expect(schema).toMatchObject({ blame: "api", subject: "api" });
    expect(schema!.claim).toMatch(/status/);
    expect(verdict.gating).toContain(schema!.fingerprint);
  });

  it("on a correct live API nothing is found, and the run leaves its scratch to dispose", async () => {
    server.load(harborApiScript());
    const verdict = await observeAgainst(harbor, { kind: "live", baseUrl: server.url, credential: "LOCKSTEP_TOKEN" }, runtime);
    expect(verdict.result).toBe("pass");
    expect(verdict.findings).toEqual([]);
    await runtime.workspace.dispose();
    const scratch = join(runtime.workspace.root, "scratch");
    expect(existsSync(scratch) ? readdirSync(scratch) : []).toEqual([]);
  });
});
