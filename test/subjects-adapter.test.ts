// A configured client as a subject: a client class file loaded on one wirekit worker through a
// written adapter module, making real calls over a real socket to a recording server.
// Toolchain test: the TypeScript host needs a built dist, the Python client needs uv.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { openContract } from "../src/contract/doc.js";
import { createRuntimeContext } from "../src/runtime/context.js";
import { PAGINATION_NOT_COMPARED, PROBE_KEY, adapterSubject, classClientRef, type ClassClient } from "../src/subjects/adapter.js";
import type { KitSubject, SubjectCall } from "../src/subjects/types.js";
import { header } from "../src/wirekit/exchange.js";
import type { Script } from "../src/wirekit/script.js";
import { sessionDouble, type SessionDouble } from "./support/session-double.js";

const uv = spawnSync("which", ["uv"], { encoding: "utf8" }).status === 0;
if (!uv) console.warn("subjects-adapter: no uv on PATH, the Python client is expected to report toolchain-missing");

const contract = openContract(resolve("examples/harbor/openapi.yaml"));
const scratch = mkdtempSync(join(tmpdir(), "subjects-adapter-"));
const runtime = createRuntimeContext({ cwd: scratch, processEnv: { PATH: process.env.PATH, HOME: process.env.HOME }, cacheDir: join(scratch, "cache") });
const TS_DIR = resolve("examples/harbor/clients/typescript");
const HARBOR_TS: ClassClient = { id: "published-ts", language: "ts", path: join(TS_DIR, "sdk.ts"), className: "HarborClient", version: "0.1.0" };
const HARBOR_PY: ClassClient = { id: "published-py", language: "py", path: resolve("examples/harbor/clients/python/sdk.py"), className: "HarborClient", version: "0.1.0" };

const customer = { id: "cus_1", email: "ada@example.com", name: "Ada", phone: null, created_at: "2026-11-18T00:00:00Z" };
const GET_CUSTOMER = "GET /v1/customers/{id}";
const answers: Script = {
  steps: [
    { match: { method: "GET", path: "/v1/customers/cus_1" }, respond: [{ status: 200, body: { json: customer } }] },
    { match: { method: "POST", path: "/v1/customers" }, respond: [{ status: 201, body: { json: customer } }] },
    { match: { method: "GET", path: "/v1/orders" }, respond: [{ status: 200, body: { json: { data: [], has_more: false, next_cursor: null } } }] },
  ],
};
const call = (operationKey: string, input: Partial<SubjectCall["input"]> = {}, extra: Partial<SubjectCall> = {}): SubjectCall => ({
  callId: `call-${operationKey}`, operationKey, input: { path: {}, query: {}, headers: {}, cookies: {}, ...input }, mode: "call", script: answers, ...extra,
});

const sessions: SessionDouble[] = [];
const subjects: KitSubject[] = [];
async function load(client: ClassClient, credential?: string): Promise<{ subject: KitSubject; session: SessionDouble }> {
  const session = await sessionDouble(client.id);
  sessions.push(session);
  const subject = await adapterSubject(classClientRef(client, contract, scratch), { contract, session, runtime, scratch, goCacheDir: join(scratch, "go"), ...(credential ? { credential } : {}) });
  subjects.push(subject);
  return { subject, session };
}

afterAll(async () => {
  for (const subject of subjects) await subject.close();
  for (const session of sessions) await session.close();
  rmSync(scratch, { recursive: true, force: true });
});

describe("a TypeScript client class as a subject", () => {
  it("loads, says which operations it reaches, and is named as the report will name it", async () => {
    const { subject } = await load(HARBOR_TS);
    expect(subject.loadFailure()).toBeUndefined();
    expect([...subject.bound()].sort()).toEqual([...contract.keys()].sort());
    expect(subject.bound().has(PROBE_KEY)).toBe(false);
    expect(subject.unbound().size).toBe(0);
    expect(subject.spec).toMatchObject({
      id: "published-ts", target: "ts", source: "published", findingSubject: "sdk:published-ts", blame: "sdk", version: "0.1.0", idempotency: "never",
      capabilities: { pager: "unknown", responseMap: "unknown", bodyComplete: false },
    });
  });

  it("makes the call the client makes, with the placeholder it was handed and nothing else as its credential", async () => {
    const { subject } = await load(HARBOR_TS, "lsph_placeholder_1");
    const got = await subject.invoke(call(GET_CUSTOMER, { path: { id: "cus_1" } }));
    expect(got.kind).toBe("ran");
    if (got.kind !== "ran") return;
    expect(got.outcome).toEqual({ kind: "value", value: customer });
    expect(got.records).toHaveLength(1);
    expect(got.records[0]!.exchange.request).toMatchObject({ method: "GET", path: "/v1/customers/cus_1" });
    expect(header(got.records[0]!.exchange.request, "authorization")).toBe("Bearer lsph_placeholder_1");

    const created = await subject.invoke(call("POST /v1/customers", { body: { email: "ada@example.com", name: "Ada" } }));
    expect(created.kind === "ran" && created.records[0]!.exchange.request.method).toBe("POST");
    expect(created.kind === "ran" && JSON.parse(Buffer.from(created.records[0]!.exchange.request.bodyBase64, "base64").toString("utf8"))).toEqual({ email: "ada@example.com", name: "Ada" });
  });

  it("does not compare a page walk the client names no pager for, and sends nothing for it", async () => {
    const { subject, session } = await load(HARBOR_TS);
    const walk = await subject.invoke(call("GET /v1/orders", {}, { mode: "iterate" }));
    expect(walk).toMatchObject({ kind: "not-provable", reason: "unsupported-mode" });
    expect(walk.kind === "not-provable" && walk.detail.startsWith(PAGINATION_NOT_COMPARED)).toBe(true);
    const noCredential = await subject.invoke(call(GET_CUSTOMER, { path: { id: "cus_1" } }, { auth: false }));
    expect(noCredential).toMatchObject({ kind: "not-provable", reason: "unsupported-mode" });
    expect(session.records()).toEqual([]);
  });

  it("takes capabilities from the client file's own export, and the config's word over it", async () => {
    const dir = mkdtempSync(join(scratch, "caps-"));
    writeFileSync(join(dir, "client.mjs"), `export const capabilities = { responseMap: "identity", bodyComplete: true, pager: "walks", nonsense: 1 };\nexport class HarborClient { constructor(o) { this.o = o; } async getHealth() { return (await fetch(this.o.baseUrl + "/v1/health")).json(); } }\n`);
    const own = await load({ id: "caps-own", language: "ts", path: join(dir, "client.mjs"), className: "HarborClient" });
    expect(own.subject.spec.capabilities).toMatchObject({ responseMap: "identity", bodyComplete: true, pager: "walks" });
    // A client that has one method reaches one operation; the rest are no-binding, not failures.
    expect([...own.subject.bound()]).toEqual(["GET /v1/health"]);
    expect(own.subject.unbound().get(GET_CUSTOMER)).toMatchObject({ reason: "no-binding" });
    expect(await own.subject.invoke(call(GET_CUSTOMER, { path: { id: "cus_1" } }))).toMatchObject({ kind: "not-provable", reason: "no-binding" });
    const config = await load({ id: "caps-config", language: "ts", path: join(dir, "client.mjs"), className: "HarborClient", capabilities: { responseMap: "key-normalized" } });
    expect(config.subject.spec.capabilities).toMatchObject({ responseMap: "key-normalized", bodyComplete: true, pager: "walks" });
  });

  it("a client file that does not import, or exports no class, is a subject that did not load, with the host's words", async () => {
    const missing = await load({ ...HARBOR_TS, id: "missing", path: join(scratch, "nowhere.ts") });
    expect(missing.subject.loadFailure()).toMatchObject({ subject: "missing", reason: "load-failed" });
    expect(missing.subject.loadFailure()!.detail).toMatch(/nowhere\.ts/);
    expect(missing.subject.bound().size).toBe(0);
    expect(missing.subject.unbound().size).toBe(contract.keys().length);
    expect(await missing.subject.invoke(call(GET_CUSTOMER, { path: { id: "cus_1" } }))).toMatchObject({ kind: "not-provable", reason: "load-failed" });
    const dir = mkdtempSync(join(scratch, "empty-"));
    writeFileSync(join(dir, "client.mjs"), "export const nothing = 1;\n");
    const empty = await load({ id: "empty", language: "ts", path: join(dir, "client.mjs"), className: "HarborClient" });
    expect(empty.subject.loadFailure()!.detail).toMatch(/does not export class HarborClient/);
  });

  it("leaves no transpiled copy next to the client's source once it is closed", async () => {
    // Other test files load the same client at the same time; the copies of this process carry its pid.
    const mine = (): string[] => readdirSync(TS_DIR).filter((name) => name.startsWith(`.lockstep-sdk-${process.pid}-`));
    const { subject } = await load(HARBOR_TS);
    expect(mine().length).toBeGreaterThan(0);
    await subject.close();
    for (const other of subjects) await other.close();
    expect(mine()).toEqual([]);
  });
});

describe("a Python client class as a subject", () => {
  it.skipIf(!uv)("loads on the Python host, calls positionally as the client is written, and returns what the client returned", async () => {
    const { subject } = await load(HARBOR_PY, "lsph_placeholder_2");
    expect(subject.loadFailure()).toBeUndefined();
    expect([...subject.bound()].sort()).toEqual([...contract.keys()].sort());
    expect(subject.spec).toMatchObject({ target: "python", findingSubject: "sdk:published-py", blame: "sdk" });
    const got = await subject.invoke(call(GET_CUSTOMER, { path: { id: "cus_1" } }));
    expect(got.kind).toBe("ran");
    if (got.kind !== "ran") return;
    // The planted lie of this client: it nulls the email. The subject reports what the client returned.
    expect(got.outcome).toEqual({ kind: "value", value: { ...customer, email: null } });
    expect(header(got.records[0]!.exchange.request, "authorization")).toBe("Bearer lsph_placeholder_2");
    const listed = await subject.invoke(call("GET /v1/orders", { query: { limit: 2, cursor: "c_2" } }));
    // Its other planted lie on a read: the cursor is dropped.
    expect(listed.kind === "ran" && listed.records[0]!.exchange.request.query).toBe("limit=2");
  }, 60_000);

  it.skipIf(uv)("without uv it is a subject that did not start: toolchain-missing for every operation", async () => {
    const { subject } = await load(HARBOR_PY);
    expect(subject.loadFailure()).toMatchObject({ reason: "toolchain-missing" });
    expect(await subject.invoke(call(GET_CUSTOMER, { path: { id: "cus_1" } }))).toMatchObject({ kind: "not-provable", reason: "toolchain-missing" });
  });
});
