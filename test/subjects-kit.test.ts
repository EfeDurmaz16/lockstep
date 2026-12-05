// Generated kits as subjects: every surface is loaded from surface-manifest.v2.json onto one
// long-lived wirekit worker and makes real calls over a real socket to a recording server.
// Toolchain tests: the Python subjects need uv and the Go subject needs go; a machine without one
// skips those assertions and says so.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openContract } from "../src/contract/doc.js";
import { createRuntimeContext, type RuntimeContext } from "../src/runtime/context.js";
import { generateTempKit, kitSubjects } from "../src/subjects/kit.js";
import type { KitSubject, KitSubjectId, SubjectDeps } from "../src/subjects/types.js";
import { readSurfaceManifest } from "../src/surface/manifest.js";
import { header } from "../src/wirekit/exchange.js";
import type { Script } from "../src/wirekit/script.js";
import { sessionDouble, type SessionDouble } from "./support/session-double.js";

const HARBOR = resolve("examples/harbor/openapi.yaml");
const GET_CUSTOMER = "GET /v1/customers/{id}";
const customer = { id: "cus_1", email: "ada@example.com", name: "Ada", phone: null, created_at: "2026-11-18T00:00:00Z" };
const getCustomer: Script = { steps: [{ match: { method: "GET", path: "/v1/customers/cus_1" }, respond: [{ status: 200, body: { json: customer } }] }] };
const ALL: readonly KitSubjectId[] = ["ts", "python", "python-async", "go", "cli", "mcp"];

const whichOf = (tool: string): string | undefined => {
  const found = spawnSync("which", [tool], { encoding: "utf8" });
  return found.status === 0 ? found.stdout.trim() : undefined;
};
const uv = whichOf("uv");
const go = whichOf("go");
if (!uv) console.warn("subjects-kit: no uv on PATH, the Python subjects are expected to report toolchain-missing");
if (!go) console.warn("subjects-kit: no go on PATH, the Go subject is expected to report toolchain-missing");
const expectRuns = (id: KitSubjectId): boolean => (id === "go" ? Boolean(go) : id === "python" || id === "python-async" ? Boolean(uv) : true);

/** Direct children of this process: each wirekit host is one. (uv's interpreter and the CLI a host runs are grandchildren.) */
function childPids(): number[] {
  const ps = spawnSync("ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8" });
  return ps.stdout
    .split("\n")
    .map((line) => line.trim().split(/\s+/).map(Number))
    // ps is itself a child of this process while it runs.
    .filter(([pid, ppid]) => ppid === process.pid && Number.isInteger(pid) && pid !== ps.pid)
    .map(([pid]) => pid!)
    .sort((a, b) => a - b);
}

const scratch = mkdtempSync(join(tmpdir(), "subjects-kit-"));
const contract = openContract(HARBOR);
let runtime: RuntimeContext;
let kitDir: string;
const sessions: SessionDouble[] = [];

async function depsFor(ids: readonly KitSubjectId[], name: string, withRuntime: (id: KitSubjectId) => RuntimeContext = () => runtime): Promise<(id: string) => SubjectDeps> {
  const made = new Map<string, SubjectDeps>();
  for (const id of ids) {
    const session = await sessionDouble(id);
    sessions.push(session);
    made.set(id, { contract, session, runtime: withRuntime(id), scratch: join(scratch, name, id), goCacheDir: join(scratch, "go-cache"), credential: `canary-${id}` });
  }
  return (id) => made.get(id)!;
}

beforeAll(async () => {
  runtime = createRuntimeContext({ cwd: scratch, processEnv: process.env, cacheDir: join(scratch, "cache") });
  const kit = await generateTempKit(contract, join(scratch, "empty-project"), { maxOmitted: "10%" }, runtime);
  if (!("kitDir" in kit)) throw new Error(`Harbor kit was refused: ${kit.refused}`);
  kitDir = kit.kitDir;
}, 120_000);

afterAll(async () => {
  for (const session of sessions) await session.close().catch(() => undefined);
  await runtime?.workspace.dispose();
  rmSync(scratch, { recursive: true, force: true });
});

describe("generateTempKit", () => {
  it("writes the Harbor kit with its surface manifest into workspace scratch", () => {
    expect(kitDir.startsWith(join(runtime.workspace.root, "scratch"))).toBe(true);
    const { manifest, source } = readSurfaceManifest(kitDir);
    expect(source).toBe("v2");
    expect(manifest.operations.map((row) => row.key)).toEqual([...contract.keys()].sort());
    expect(Object.keys(manifest.packages).sort()).toEqual(["cli", "go", "mcp", "python", "ts"]);
  });

  it("refuses before generating when the omitted operations exceed maxOmitted, and leaves nothing behind", async () => {
    const own = createRuntimeContext({ cwd: scratch, processEnv: process.env, cacheDir: join(scratch, "cache-refusal") });
    const omitted = openContract(resolve("test/fixtures/subjects/omitted.yaml"));
    expect(omitted.graph.operations.size).toBe(1);
    expect(omitted.graph.diagnostics.filter((row) => row.severity === "operation")).toHaveLength(2);

    const refused = await generateTempKit(omitted, scratch, { maxOmitted: "1" }, own);
    expect(refused).toEqual({ refused: "2 of 3 declared operations are omitted, above --max-omitted 1; no kit was generated" });
    // Refused before anything was planned or written: the workspace never made a scratch dir.
    expect(existsSync(join(own.workspace.root, "scratch"))).toBe(false);
    expect(await generateTempKit(omitted, scratch, { maxOmitted: "10%" }, own)).toHaveProperty("refused");

    const allowed = await generateTempKit(omitted, scratch, { maxOmitted: "2" }, own);
    expect(allowed).toHaveProperty("kitDir");
    const dir = (allowed as { kitDir: string }).kitDir;
    expect(readSurfaceManifest(dir).manifest.operations.map((row) => row.key)).toEqual(["GET /things"]);
    await own.workspace.dispose();
    expect(existsSync(dir)).toBe(false);
    expect(existsSync(join(own.workspace.root, "scratch")) ? readdirSync(join(own.workspace.root, "scratch")) : []).toEqual([]);
  }, 120_000);

  it("throws on a threshold that is not a count or a share", async () => {
    await expect(generateTempKit(contract, scratch, { maxOmitted: "some" }, runtime)).rejects.toThrow(/--max-omitted/);
  });
});

describe("kitSubjects on the generated Harbor kit", () => {
  let subjects: KitSubject[];
  let before: number[];
  let started: number[];
  let deps: (id: string) => SubjectDeps;
  const byId = (id: KitSubjectId): KitSubject => subjects.find((subject) => subject.spec.id === id)!;

  beforeAll(async () => {
    deps = await depsFor(ALL, "six");
    before = childPids();
    subjects = await kitSubjects(kitDir, "generated", ALL, deps);
    started = childPids().filter((pid) => !before.includes(pid));
  }, 400_000);

  afterAll(async () => {
    for (const subject of subjects ?? []) await subject.close();
  });

  it("loads all six subjects from the manifest with the design's finding subjects and blame", () => {
    expect(subjects.map((subject) => subject.spec.id)).toEqual([...ALL]);
    expect(Object.fromEntries(subjects.map((subject) => [subject.spec.id, [subject.spec.findingSubject, subject.spec.blame, subject.spec.target]]))).toEqual({
      ts: ["sdk:typescript", "sdk", "ts"],
      python: ["sdk:python", "sdk", "python"],
      "python-async": ["sdk:python", "sdk", "python-async"],
      go: ["sdk:go", "sdk", "go"],
      cli: ["kit:cli", "cli", "cli"],
      mcp: ["kit:mcp-server", "mcp", "mcp"],
    });
    for (const subject of subjects) {
      expect(subject.spec.source).toBe("generated");
      expect(subject.spec.root).toBe(kitDir);
      // Harbor's project file sets no idempotency block: the key is the caller's.
      expect(subject.spec.idempotency).toBe("never");
      if (!expectRuns(subject.spec.id as KitSubjectId)) continue;
      expect(subject.loadFailure(), subject.spec.id).toBeUndefined();
      expect([...subject.bound()].sort(), subject.spec.id).toEqual([...contract.keys()].sort());
      expect(subject.unbound().size, subject.spec.id).toBe(0);
      expect(subject.spec.capabilities.modes, subject.spec.id).toContain("call");
    }
  });

  for (const id of ALL) {
    it(`${id}: one scripted call goes through the session and is recorded with its method and path`, async () => {
      const subject = byId(id);
      const result = await subject.invoke({ callId: `call-${id}`, operationKey: GET_CUSTOMER, input: { path: { id: "cus_1" }, query: {}, headers: {}, cookies: {} }, mode: "call", script: getCustomer });
      if (!expectRuns(id)) {
        expect(result).toMatchObject({ kind: "not-provable", reason: "toolchain-missing" });
        return;
      }
      expect(result.kind).toBe("ran");
      if (result.kind !== "ran") return;
      expect(result.outcome.kind).toBe("value");
      if (result.outcome.kind === "value") expect(result.outcome.value).toMatchObject({ id: "cus_1", email: "ada@example.com" });
      expect(result.records).toHaveLength(1);
      const record = result.records[0]!;
      expect(record).toMatchObject({ subject: id, callId: `call-${id}`, admitted: true });
      expect(record.exchange.request.method).toBe("GET");
      expect(record.exchange.request.path).toBe("/v1/customers/cus_1");
      expect(record.exchange.window).toBe(`call-${id}`);
      expect(record.exchange.response?.status).toBe(200);
      // The subject was configured with its own token, through the env name the manifest gives.
      expect(header(record.exchange.request, "authorization")).toBe(`Bearer canary-${id}`);
      // The request arrived at this subject's own session and at no other.
      const session = deps(id).session as SessionDouble;
      expect(session.records().map((row) => row.callId)).toContain(`call-${id}`);
      expect(result.ms).toBeGreaterThanOrEqual(0);
    }, 120_000);
  }

  it("keeps one host process per subject for the whole run, Python sync and async on one", async () => {
    const hosts = (["ts", "cli", "mcp"] as const).length + (uv ? 1 : 0) + (go ? 1 : 0);
    expect(started).toHaveLength(hosts);
    // Sync and async again, interleaved: each call lands on its own session, and no host is started or replaced.
    if (uv) {
      for (const [round, id] of (["python", "python-async", "python", "python-async"] as const).entries()) {
        const result = await byId(id).invoke({ callId: `again-${round}`, operationKey: GET_CUSTOMER, input: { path: { id: "cus_1" }, query: {}, headers: {}, cookies: {} }, mode: "call", script: getCustomer });
        expect(result.kind).toBe("ran");
        if (result.kind === "ran") expect(result.records.map((row) => [row.subject, row.callId, header(row.exchange.request, "authorization")])).toEqual([[id, `again-${round}`, `Bearer canary-${id}`]]);
      }
    }
    for (const id of ["ts", "cli", "mcp"] as const) {
      const result = await byId(id).invoke({ callId: `again-${id}`, operationKey: GET_CUSTOMER, input: { path: { id: "cus_1" }, query: {}, headers: {}, cookies: {} }, mode: "call", script: getCustomer });
      expect(result.kind).toBe("ran");
    }
    expect(childPids().filter((pid) => !before.includes(pid))).toEqual(started);
  }, 120_000);

  it("answers not-provable, without a request, for an operation the kit has no binding for and for a mode it has no form of", async () => {
    const ts = byId("ts");
    const session = deps("ts").session as SessionDouble;
    const seen = session.records().length;
    expect(await ts.invoke({ callId: "nope", operationKey: "GET /v1/nothing", input: { path: {}, query: {}, headers: {}, cookies: {} }, mode: "call" })).toMatchObject({ kind: "not-provable", reason: "no-binding" });
    expect(await ts.invoke({ callId: "pager", operationKey: GET_CUSTOMER, input: { path: { id: "cus_1" }, query: {}, headers: {}, cookies: {} }, mode: "iterate" })).toMatchObject({ kind: "not-provable", reason: "unsupported-mode" });
    // A kit holds its credential in the loaded client: a call that must go out without one is not sent.
    expect(await ts.invoke({ callId: "bare", operationKey: GET_CUSTOMER, input: { path: { id: "cus_1" }, query: {}, headers: {}, cookies: {} }, mode: "call", auth: false })).toMatchObject({ kind: "not-provable", reason: "unsupported-mode" });
    expect(session.records()).toHaveLength(seen);
  });

  it("reports an SDK error as an outcome with the exchange that caused it", async () => {
    const notFound: Script = { steps: [{ match: { method: "GET", path: "/v1/customers/cus_404" }, respond: [{ status: 404, body: { json: { error: "no such customer" } } }] }] };
    const result = await byId("ts").invoke({ callId: "missing", operationKey: GET_CUSTOMER, input: { path: { id: "cus_404" }, query: {}, headers: {}, cookies: {} }, mode: "call", script: notFound });
    expect(result).toMatchObject({ kind: "ran", outcome: { kind: "error", error: { isSdkError: true, status: 404 } } });
    if (result.kind === "ran") expect(result.records.map((row) => row.exchange.response?.status)).toEqual([404]);
  });
});

describe("kitSubjects when a subject cannot start", () => {
  it("reports toolchain-missing for every Go operation when go is not on that subject's PATH, and runs the other five", async () => {
    // A PATH that holds uv and nothing else, for the Go subject's runtime only.
    const bin = join(scratch, "bin-without-go");
    mkdirSync(bin, { recursive: true });
    if (uv) symlinkSync(uv, join(bin, "uv"));
    const withoutGo = createRuntimeContext({ cwd: scratch, processEnv: { ...process.env, PATH: bin }, cacheDir: join(scratch, "cache") });
    expect(withoutGo.spawn.which("go")).toBeUndefined();
    const deps = await depsFor(ALL, "no-go", (id) => (id === "go" ? withoutGo : runtime));
    const subjects = await kitSubjects(kitDir, "generated", ALL, deps);
    try {
      const goSubject = subjects.find((subject) => subject.spec.id === "go")!;
      expect(goSubject.loadFailure()).toEqual({ subject: "go", reason: "toolchain-missing", detail: "go is not on the PATH Lockstep gives child processes" });
      expect(goSubject.bound().size).toBe(0);
      expect([...goSubject.unbound().keys()].sort()).toEqual([...contract.keys()].sort());
      expect([...new Set([...goSubject.unbound().values()].map((row) => row.reason))]).toEqual(["toolchain-missing"]);
      expect(await goSubject.invoke({ callId: "go-1", operationKey: GET_CUSTOMER, input: { path: { id: "cus_1" }, query: {}, headers: {}, cookies: {} }, mode: "call", script: getCustomer })).toMatchObject({ kind: "not-provable", reason: "toolchain-missing" });
      expect((deps("go").session as SessionDouble).records()).toEqual([]);
      for (const subject of subjects) {
        const id = subject.spec.id as KitSubjectId;
        if (id === "go" || !expectRuns(id)) continue;
        const result = await subject.invoke({ callId: `five-${id}`, operationKey: GET_CUSTOMER, input: { path: { id: "cus_1" }, query: {}, headers: {}, cookies: {} }, mode: "call", script: getCustomer });
        expect(result.kind, id).toBe("ran");
        if (result.kind === "ran") expect(result.records.map((row) => `${row.exchange.request.method} ${row.exchange.request.path}`), id).toEqual(["GET /v1/customers/cus_1"]);
      }
    } finally {
      for (const subject of subjects) await subject.close();
    }
  }, 240_000);

  it("gives load-failed, not a crash, for a kit whose TypeScript client does not load", async () => {
    const broken = join(scratch, "broken-kit");
    cpSync(kitDir, broken, { recursive: true });
    const entry = join(broken, readSurfaceManifest(broken).manifest.packages.ts!.entry);
    writeFileSync(entry, `${readFileSync(entry, "utf8")}\nexport const = this is not JavaScript;\n`);
    const deps = await depsFor(["ts", "cli"], "broken");
    const subjects = await kitSubjects(broken, "committed", ["ts", "cli"], deps);
    try {
      const [ts, cli] = subjects as [KitSubject, KitSubject];
      expect(ts.spec.source).toBe("committed");
      expect(ts.loadFailure()).toMatchObject({ subject: "ts", reason: "load-failed" });
      expect(ts.loadFailure()!.detail.length).toBeGreaterThan(0);
      expect(ts.bound().size).toBe(0);
      expect([...new Set([...ts.unbound().values()].map((row) => row.reason))]).toEqual(["load-failed"]);
      expect(await ts.invoke({ callId: "b-1", operationKey: GET_CUSTOMER, input: { path: { id: "cus_1" }, query: {}, headers: {}, cookies: {} }, mode: "call", script: getCustomer })).toMatchObject({ kind: "not-provable", reason: "load-failed" });
      // The contract CLI (campaign 2 PR 7) is the kit runtime over the kit table with a bridge on the kit's own TS
      // client, which loads on the first call (help and completion never read it). So the subject starts, and a call
      // fails with the client's load error as its outcome, sends nothing, and does not crash.
      expect(cli.loadFailure()).toBeUndefined();
      const viaCli = await cli.invoke({ callId: "b-2", operationKey: GET_CUSTOMER, input: { path: { id: "cus_1" }, query: {}, headers: {}, cookies: {} }, mode: "call", script: getCustomer });
      expect(viaCli).toMatchObject({ kind: "ran", outcome: { kind: "error" }, records: [] });
      if (viaCli.kind === "ran" && viaCli.outcome.kind === "error") expect(viaCli.outcome.error.message).toContain("Unexpected token");
      expect((deps("cli").session as SessionDouble).records()).toEqual([]);
    } finally {
      for (const subject of subjects) await subject.close();
    }
  }, 120_000);

  it("gives load-failed for every subject of a folder with no surface manifest", async () => {
    const empty = join(scratch, "not-a-kit");
    mkdirSync(empty, { recursive: true });
    const deps = await depsFor(["ts", "python"], "not-a-kit");
    const subjects = await kitSubjects(empty, "committed", ["ts", "python"], deps);
    expect(subjects.map((subject) => subject.loadFailure()?.reason)).toEqual(["load-failed", "load-failed"]);
    expect(subjects[0]!.loadFailure()!.detail).toContain("surface manifest");
    for (const subject of subjects) await subject.close();
  });

  it("reads idempotency from the kit's own project file", async () => {
    const minting = join(scratch, "minting-kit");
    cpSync(kitDir, minting, { recursive: true });
    const project = join(minting, "lockstep.yaml");
    writeFileSync(project, `${readFileSync(project, "utf8")}\nidempotency:\n  mint: when-declared\n`);
    const deps = await depsFor(["cli"], "minting");
    const [cli] = await kitSubjects(minting, "committed", ["cli"], deps);
    expect(cli!.spec.idempotency).toBe("when-declared");
    await cli!.close();
  }, 60_000);
});
