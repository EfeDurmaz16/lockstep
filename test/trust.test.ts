// lockstep trust on the evidence engine: a read-only pass over a live API on a real socket, the
// answers judged against the spec, plus the table of reviewed SDK mappings.
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadAuditConfig } from "../src/audit.js";
import { judgeEngine } from "../src/exit-policy.js";
import { isFinding } from "../src/findings/fingerprint.js";
import { fromTrustJson } from "../src/findings/legacy/index.js";
import { formatHelp } from "../src/help.js";
import type { RuntimeContext } from "../src/runtime/context.js";
import { DEFAULT_GET_LIMIT, authRefusalFailure, formatTrust, runTrust, trustJson, writeTrustFolder, type TrustOptions } from "../src/trust.js";
import type { RecordingServer } from "../src/wirekit/index.js";
import { HARBOR_TOKEN, auditRuntime, harborApi, methodsSeen } from "./fixtures/audit-engine/support.js";
import { filesUnder, tempDir } from "./fixtures/targets/harness.js";

const HARBOR = resolve("examples/harbor/openapi.yaml");

/** A project's reviewed mappings: one SDK that covers two operations, and one that covers none. */
function writeRegistry(root: string): void {
  mkdirSync(join(root, ".lockstep"), { recursive: true });
  const mapping = (operationId: string, method: string, path: string) => ({ operationId, method, path, target: `client.${operationId}`, confidence: "high" });
  writeFileSync(join(root, ".lockstep", "registry.json"), JSON.stringify({
    version: 2,
    updated: "2026-11-25",
    packages: {
      "ts:harbor-node@2.3.1": { package: "harbor-node", language: "ts", version: "2.3.1", mappings: [mapping("listCustomers", "get", "/v1/customers"), mapping("getCustomer", "get", "/v1/customers/{id}")] },
      "ts:harbor-opaque@0.9.0": { package: "harbor-opaque", language: "ts", version: "0.9.0", mappings: [] },
    },
  }));
}

describe("lockstep trust", () => {
  let server: RecordingServer;
  let temp: ReturnType<typeof tempDir>;
  let runtime: RuntimeContext;
  const options = (extra: Partial<TrustOptions> = {}): TrustOptions => ({ spec: HARBOR, baseUrl: server.url, cwd: temp.dir, projectRoot: temp.dir, credential: "LOCKSTEP_TOKEN", ...extra });
  beforeEach(async () => {
    server = await harborApi();
    temp = tempDir("trust");
    runtime = auditRuntime(temp.dir);
    runtime.creds.add("LOCKSTEP_TOKEN", HARBOR_TOKEN, { from: "env" });
  });
  afterEach(async () => {
    await runtime.workspace.dispose();
    await server.close();
    temp.remove();
  });

  it("sends only GET, judges the answers against the spec, and passes on an API that matches it", async () => {
    const run = await runTrust(options(), runtime);
    const seen = methodsSeen(server);
    expect(Object.keys(seen)).toEqual(["GET"]);
    expect(seen.GET).toBeGreaterThan(3);
    expect(run.verdict.tool).toBe("trust");
    expect(run.verdict.result).toBe("pass");
    expect(run.verdict.gating).toEqual([]);
    expect(run.verdict.run.target.policy).toMatchObject({ mode: "read-only", deletes: "never" });
    expect(run.verdict.run.subjects.map((subject) => subject.id)).toEqual(["control"]);
    expect(run.limit).toBe(DEFAULT_GET_LIMIT);
    expect(run.name).toBe("Harbor");
    expect(run.refused).toEqual([]);
    expect(judgeEngine("trust", run.verdict)).toEqual({ exit: 0 });
    const text = formatTrust(run);
    expect(text).toContain("LOCKSTEP TRUST");
    expect(text).toContain(`base ${server.url}`);
    expect(text).toMatch(/read-only: only GET and HEAD are sent\. Sent \d+ \(GET \d+\)/);
    expect(text).toContain("the answers that came back match the spec");
  }, 60_000);

  it("an answer that breaks the spec is a kernel finding blamed on the API, and the run fails", async () => {
    await server.close();
    server = await harborApi({ toggles: ["rename"] });
    const run = await runTrust(options(), runtime);
    expect(Object.keys(methodsSeen(server))).toEqual(["GET"]);
    expect(run.verdict.result).toBe("fail");
    const schema = run.verdict.findings.find((finding) => finding.code === "LS-RES-SCHEMA");
    expect(schema).toMatchObject({ tool: "trust", blame: "api", subject: "api" });
    expect(run.verdict.gating).toContain(schema!.fingerprint);
    expect(run.verdict.findings.every(isFinding)).toBe(true);
    expect(judgeEngine("trust", run.verdict)).toEqual({ exit: 1 });
    expect(formatTrust(run)).toMatch(/LS-RES-SCHEMA GET \/v1\/orders/);
    // The written report is read back as the same kernel findings.
    expect(fromTrustJson(trustJson(run)).map((finding) => finding.fingerprint)).toEqual(run.verdict.findings.map((finding) => finding.fingerprint));
  }, 60_000);

  it("prints every reviewed SDK of the project with its version, also one that covers no operation (row PA-10)", async () => {
    writeRegistry(temp.dir);
    const run = await runTrust(options(), runtime);
    expect(run.surfaceLag.map((lag) => [lag.package, lag.version, lag.mapping === "unavailable" ? -1 : lag.covered])).toEqual([["harbor-node", "2.3.1", 2], ["harbor-opaque", "0.9.0", 0]]);
    const text = formatTrust(run);
    expect(text).toContain("published client covers 2 of 12 operations (harbor-node ts 2.3.1)");
    expect(text).toContain("published client covers 0 of 12 operations (harbor-opaque ts 0.9.0)");
    const out = join(temp.dir, "trust-out");
    writeTrustFolder(out, run, runtime);
    expect(readdirSync(out).sort()).toEqual(["REPORT.md", "report.html", "report.json"]);
    const report = readFileSync(join(out, "REPORT.md"), "utf8");
    expect(report).toContain("harbor-opaque ts 0.9.0");
    expect(report).toContain("- POST /v1/shipments createShipment");
    expect((JSON.parse(readFileSync(join(out, "report.json"), "utf8")) as { schema: string; surfaceLag: unknown[] }).surfaceLag).toHaveLength(2);
    for (const file of filesUnder(out)) expect(file.text, file.path).not.toContain(HARBOR_TOKEN);
  }, 60_000);

  it("a registry named with --registry is read in place of the project's, and only its matching entries are rows", async () => {
    writeRegistry(temp.dir);
    const other = join(temp.dir, "other.json");
    writeFileSync(other, JSON.stringify({ version: 2, updated: "", packages: { "ts:elsewhere@1.0.0": { package: "elsewhere", language: "ts", version: "1.0.0", mappings: [{ operationId: "x", method: "get", path: "/nowhere", target: "x", confidence: "high" }] } } }));
    const run = await runTrust(options({ registry: other }), runtime);
    expect(run.surfaceLag).toEqual([]);
    expect(formatTrust(run)).toContain("No reviewed mapping of a published SDK matches this spec.");
  }, 60_000);

  it("--limit caps what is sent, must be a non-negative integer, and 0 cannot judge", async () => {
    await expect(runTrust(options({ limit: -1 }), runtime)).rejects.toThrow("trust --limit must be a non-negative integer");
    await expect(runTrust(options({ limit: 1.5 }), runtime)).rejects.toThrow("trust --limit must be a non-negative integer");
    const one = await runTrust(options({ limit: 1 }), runtime);
    const sentWithOne = methodsSeen(server).GET ?? 0;
    expect(sentWithOne).toBeGreaterThan(0);
    server.reset();
    const { harborApiScript } = await import("../bench/criteria/check-engine/harbor-api.js");
    server.load(harborApiScript());
    const many = await runTrust(options({ limit: 50 }), runtime);
    expect(methodsSeen(server).GET ?? 0).toBeGreaterThan(sentWithOne);
    expect(many.verdict.coverage.proven).toBeGreaterThanOrEqual(one.verdict.coverage.proven);
    server.reset();
    const none = await runTrust(options({ limit: 0 }), runtime);
    expect(server.exchanges()).toEqual([]);
    expect(none.verdict.result).toBe("cannot-judge");
    expect(judgeEngine("trust", none.verdict).exit).toBe(2);
  }, 120_000);

  it("with no token for an API that asks for one, nothing is sent and the run cannot judge", async () => {
    const run = await runTrust(options({ credential: undefined }), runtime);
    expect(server.exchanges()).toEqual([]);
    expect(run.verdict.result).toBe("cannot-judge");
    expect(run.verdict.cannotJudge).toMatch(/declares a credential and none is set/);
    const judgment = judgeEngine("trust", run.verdict);
    expect(judgment.exit).toBe(2);
    expect(judgment.cannotJudge!.next[0]).toMatch(/LOCKSTEP_TOKEN/);
  }, 60_000);

  it("a token the API refuses: the reads are 401, the run does not pass, and --fail-on-auth has its line", async () => {
    const wrong = auditRuntime(join(temp.dir, "wrong"));
    wrong.creds.add("LOCKSTEP_TOKEN", "not-the-harbor-token-0000", { from: "env" });
    const run = await runTrust(options(), wrong);
    expect(Object.keys(methodsSeen(server))).toEqual(["GET"]);
    // Harbor's health check needs no token and answers, so the engine does not call the whole target
    // unauthorized: the refused reads are findings (an undeclared 401) and listed as refusals.
    expect(run.verdict.result).not.toBe("pass");
    expect(run.refused.length).toBeGreaterThan(0);
    expect(formatTrust(run)).toMatch(/\d+ reads? (was|were) refused by the API with 401 or 403/);
    expect(run.refused[0]).toMatchObject({ method: "GET", status: 401 });
    expect(authRefusalFailure(run)).toMatch(/^trust --fail-on-auth: the API refused \d+ reads? with 401 or 403 \(first: GET \/v1\/\S+ answered 401\)/);
    expect(authRefusalFailure({ refused: [] })).toBeUndefined();
    const out = join(temp.dir, "refused-out");
    writeTrustFolder(out, run, wrong);
    for (const file of filesUnder(out)) expect(file.text, file.path).not.toContain("not-the-harbor-token-0000");
    await wrong.workspace.dispose();
  }, 60_000);

  it("a base URL nothing answers on cannot judge, with the reason", async () => {
    const url = server.url;
    await server.close();
    const run = await runTrust({ ...options(), baseUrl: url }, runtime);
    expect(run.verdict.result).toBe("cannot-judge");
    expect(run.verdict.cannotJudge).toMatch(/unreachable|cannot answer/);
    expect(judgeEngine("trust", run.verdict).cannotJudge!.next[0]).toMatch(/--base-url/);
    server = await harborApi();
  }, 60_000);

  it("the clients a project configures run beside the control, read-only, and are named with their versions", async () => {
    const config = loadAuditConfig(resolve("examples/harbor/audit.json"));
    const clients = config.clients!.filter((client) => client.language === "ts");
    const run = await runTrust(options({ clients }), runtime);
    expect(Object.keys(methodsSeen(server))).toEqual(["GET"]);
    expect(run.verdict.run.subjects.map((subject) => subject.id)).toEqual(["control", "published-ts"]);
    expect(run.clients).toEqual([expect.objectContaining({ id: "published-ts", version: "0.1.0", loaded: true, findingSubject: "sdk:published-ts" })]);
    expect(formatTrust(run)).toContain("Published TypeScript 0.1.0, ts, version 0.1.0");
    expect(run.verdict.findings.filter((finding) => finding.blame === "sdk" && run.verdict.gating.includes(finding.fingerprint))).toEqual([]);
  }, 60_000);
});

describe("trust help", () => {
  it("is listed with its flags", () => {
    const help = formatHelp("trust");
    for (const flag of ["--base-url", "--limit", "--out", "--registry", "--fail-on-auth"]) expect(help, flag).toContain(flag);
  });
});
