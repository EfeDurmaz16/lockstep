// The kit's README fences as a subject: each example runs once, in one call window, against a
// recording server on a real socket. The curl fences run the real curl; the Python fence needs uv.
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openContract } from "../src/contract/doc.js";
import { createRuntimeContext, type RuntimeContext } from "../src/runtime/context.js";
import { curlArgv, docsFences, docsSubject, fenceKey } from "../src/subjects/docs.js";
import { generateTempKit } from "../src/subjects/kit.js";
import type { DocsFence, DocsSubject, SubjectResult } from "../src/subjects/types.js";
import { bodyJson, header } from "../src/wirekit/exchange.js";
import type { Script } from "../src/wirekit/script.js";
import { sessionDouble, type SessionDouble } from "./support/session-double.js";

const has = (tool: string): boolean => spawnSync("which", [tool], { encoding: "utf8" }).status === 0;
const uv = has("uv");
const curl = has("curl");
if (!uv) console.warn("subjects-docs: no uv on PATH, the Python fence is expected to be toolchain-missing");
if (!curl) console.warn("subjects-docs: no curl on PATH, the curl fences are expected to be toolchain-missing");

const order = { id: "order_1", customer_id: "customer_id_1", status: "paid", total: 1, created_at: "created_at_1" };
const customer = { id: "cus_1", email: "ada@example.com", name: "Ada", phone: null, created_at: "2026-11-18T00:00:00Z" };
const script: Script = {
  steps: [
    { match: { method: "GET", path: "/v1/orders/order_1" }, respond: [{ status: 200, body: { json: order } }] },
    { match: { method: "POST", path: "/v1/orders" }, respond: [{ status: 201, body: { json: { ...order, id: "order_6", customer_id: "customer_1" } } }] },
    { match: { method: "GET", path: "/v1/customers/cus_1" }, respond: [{ status: 200, body: { json: customer } }] },
    { match: { method: "POST", path: "/v1/customers" }, respond: [{ status: 201, body: { json: { ...customer, id: "cus_2" } } }] },
  ],
};

const scratch = mkdtempSync(join(tmpdir(), "subjects-docs-"));
const contract = openContract(resolve("examples/harbor/openapi.yaml"));
let runtime: RuntimeContext;
let kitDir: string;
let readme: string[];
let session: SessionDouble;
let subject: DocsSubject;
let fences: DocsFence[];
let calls = 0;

const find = (lang: DocsFence["lang"], text: string): DocsFence => {
  const hit = fences.find((fence) => fence.lang === lang && fence.code.includes(text));
  if (!hit) throw new Error(`no ${lang} fence holds ${text}`);
  return hit;
};
const invoke = (fence: DocsFence): Promise<SubjectResult> => subject.invoke({ callId: `fence-${++calls}`, operationKey: fenceKey(fence), input: { path: {}, query: {}, headers: {}, cookies: {} }, mode: "call", script });

beforeAll(async () => {
  runtime = createRuntimeContext({ cwd: scratch, processEnv: process.env, cacheDir: join(scratch, "cache") });
  const kit = await generateTempKit(contract, join(scratch, "empty-project"), { maxOmitted: "10%" }, runtime);
  if (!("kitDir" in kit)) throw new Error(kit.refused);
  // The subject runs a fence as written only in a kit without examples/catalog.yaml: one generated before campaign 2
  // PR 7, whose README is the fixture (the Harbor README Lockstep wrote at 8418ff6d). A catalog kit's fences are
  // proven through parity instead (seam S5-3, test/parity-matrix.test.ts). The curl fences are appended: that
  // README has none.
  kitDir = join(scratch, "kit");
  cpSync(kit.kitDir, kitDir, { recursive: true });
  rmSync(join(kitDir, "examples", "catalog.yaml"));
  const text = `${readFileSync(resolve("test/fixtures/subjects/harbor-readme-v1.md"), "utf8")}${readFileSync(resolve("test/fixtures/subjects/curl-fences.md"), "utf8")}`;
  writeFileSync(join(kitDir, "README.md"), text);
  readme = text.split("\n");
  session = await sessionDouble("docs");
  subject = docsSubject(kitDir, { contract, session, runtime, scratch: join(scratch, "docs"), goCacheDir: join(scratch, "go-cache"), credential: "canary-docs" }, "committed");
  fences = subject.fences();
}, 120_000);

afterAll(async () => {
  await subject?.close();
  await session?.close();
  await runtime?.workspace.dispose();
  rmSync(scratch, { recursive: true, force: true });
});

describe("docsFences on the Harbor kit README", () => {
  it("finds every example with its file and the line its fence opens on", () => {
    expect(docsFences(kitDir)).toEqual(fences);
    expect(fences.length).toBeGreaterThanOrEqual(12);
    for (const fence of fences) {
      expect(fence.file).toBe("README.md");
      expect(readme[fence.line - 1], fenceKey(fence)).toMatch(/^```(ts|python|sh|bash)$/);
      expect(readme[fence.line], fenceKey(fence)).toBe(fence.code.split("\n")[0]);
    }
    expect(new Set(fences.map(fenceKey)).size).toBe(fences.length);
    expect([...new Set(fences.map((fence) => fence.lang))].sort()).toEqual(["python", "sh", "ts"]);
  });

  it("leaves out setup, install, export, output, Go and verbatim fences", () => {
    const code = fences.map((fence) => fence.code).join("\n");
    expect(code).not.toContain("npm install");
    expect(code).not.toContain("pip install");
    expect(code).not.toContain("export HARBOR_API_KEY");
    // The two fences marked setup are preludes, not examples.
    const setupLines = readme.flatMap((line, index) => (line.trim() === "<!-- setup -->" ? [index + 2] : []));
    expect(setupLines).toHaveLength(2);
    for (const line of setupLines) expect(fences.some((fence) => fence.line === line), `README.md:${line}`).toBe(false);
    expect(code).not.toContain("harbor.NewClient()");
    expect(fences.some((fence) => fence.code.trim().startsWith("{"))).toBe(false);
  });

  it("attaches the documented output that follows an example, across sibling languages", () => {
    const tsGet = find("ts", 'client.orders.get("order_1")');
    const pyGet = find("python", 'client.orders.get("order_1")');
    expect(tsGet.documentedOutput).toEqual(order);
    expect(pyGet.documentedOutput).toEqual(order);
    expect(find("sh", "harbor orders create").documentedOutput).toMatchObject({ id: "order_6" });
    expect(find("sh", "$HARBOR_BASE_URL/v1/customers/cus_1").documentedOutput).toEqual(customer);
    expect(find("sh", "elsewhere.example.com").documentedOutput).toBeUndefined();
  });
});

describe("docsSubject", () => {
  it("is the docs subject, with one bound key per runnable fence and a reason for the others", () => {
    expect(subject.spec).toMatchObject({ id: "docs", target: "docs", source: "committed", root: kitDir, findingSubject: "docs", blame: "docs", idempotency: "never" });
    expect(subject.spec.capabilities.modes).toEqual(["call"]);
    const unbound = subject.unbound();
    expect(unbound.get(fenceKey(find("sh", "wget")))).toEqual({ reason: "no-binding", detail: "the shell example does not start with curl or harbor" });
    expect(unbound.get(fenceKey(find("ts", "unrunnable")))).toEqual({ reason: "no-binding", detail: "the example is labeled unrunnable" });
    expect(subject.bound().size + unbound.size).toBe(fences.length);
    expect(subject.bound().has(fenceKey(find("ts", 'client.orders.get("order_1")')))).toBe(true);
  });

  it("a TypeScript fence produces one recorded request, with the setup fence's client", async () => {
    const result = await invoke(find("ts", 'client.orders.get("order_1")'));
    expect(result.kind).toBe("ran");
    if (result.kind !== "ran") return;
    expect(result.outcome).toEqual({ kind: "value", value: order });
    expect(result.records).toHaveLength(1);
    expect(result.records[0]).toMatchObject({ subject: "docs", admitted: true });
    expect(result.records[0]!.exchange.request.method).toBe("GET");
    expect(result.records[0]!.exchange.request.path).toBe("/v1/orders/order_1");
    expect(header(result.records[0]!.exchange.request, "authorization")).toBe("Bearer canary-docs");
  }, 120_000);

  it.skipIf(!curl)("a curl fence produces one recorded request", async () => {
    const result = await invoke(find("sh", "$HARBOR_BASE_URL/v1/customers/cus_1"));
    expect(result.kind).toBe("ran");
    if (result.kind !== "ran") return;
    expect(result.outcome).toEqual({ kind: "value", value: customer });
    expect(result.records.map((row) => `${row.exchange.request.method} ${row.exchange.request.path}`)).toEqual(["GET /v1/customers/cus_1"]);
    expect(header(result.records[0]!.exchange.request, "authorization")).toBe("Bearer canary-docs");
    expect(header(result.records[0]!.exchange.request, "user-agent")).toMatch(/^curl\//);
  }, 60_000);

  it.skipIf(!curl)("a curl fence that writes out the API's base URL is sent to the session instead", async () => {
    const result = await invoke(find("sh", "http://127.0.0.1:8788/v1/customers"));
    expect(result.kind).toBe("ran");
    if (result.kind !== "ran") return;
    expect(result.records.map((row) => `${row.exchange.request.method} ${row.exchange.request.path}`)).toEqual(["POST /v1/customers"]);
    expect(bodyJson(result.records[0]!.exchange.request)).toEqual({ ok: true, value: { email: "b@example.com", name: "B" } });
  }, 60_000);

  it("a CLI fence runs the kit's own command and produces one recorded request", async () => {
    const result = await invoke(find("sh", "harbor orders create"));
    expect(result.kind).toBe("ran");
    if (result.kind !== "ran") return;
    expect(result.outcome).toMatchObject({ kind: "value", value: { id: "order_6" } });
    expect(result.records.map((row) => `${row.exchange.request.method} ${row.exchange.request.path}`)).toEqual(["POST /v1/orders"]);
    expect(bodyJson(result.records[0]!.exchange.request)).toEqual({ ok: true, value: { customer_id: "customer_1" } });
  }, 60_000);

  it("a Python fence produces one recorded request, or says uv is missing", async () => {
    const result = await invoke(find("python", 'client.orders.get("order_1")'));
    if (!uv) {
      expect(result).toMatchObject({ kind: "not-provable", reason: "toolchain-missing" });
      return;
    }
    expect(result.kind).toBe("ran");
    if (result.kind !== "ran") return;
    expect(result.outcome).toEqual({ kind: "value", value: order });
    expect(result.records.map((row) => `${row.exchange.request.method} ${row.exchange.request.path}`)).toEqual(["GET /v1/orders/order_1"]);
  }, 120_000);

  it("never runs a curl fence that addresses another host or reads a file", async () => {
    const before = session.records().length;
    const elsewhere = await invoke(find("sh", "elsewhere.example.com"));
    expect(elsewhere).toMatchObject({ kind: "not-provable", reason: curl ? "no-binding" : "toolchain-missing" });
    if (curl && elsewhere.kind === "not-provable") expect(elsewhere.detail).toContain("https://elsewhere.example.com/v1/customers");
    const file = await invoke(find("sh", "@/etc/hosts"));
    expect(file).toMatchObject({ kind: "not-provable" });
    if (curl && file.kind === "not-provable") expect(file.detail).toContain("reads a file");
    expect(session.records()).toHaveLength(before);
  });

  it("a fence that sends no request is not-provable", async () => {
    const result = await invoke(find("ts", "JSON.stringify({ ok: true })"));
    expect(result).toMatchObject({ kind: "not-provable", reason: "no-binding" });
    if (result.kind === "not-provable") expect(result.detail).toMatch(/README\.md:\d+ sent no request/);
  }, 60_000);

  it("a fence that does not typecheck is load-failed and sends nothing", async () => {
    const before = session.records().length;
    const result = await invoke(find("ts", "client.orders.get(12345)"));
    expect(result).toMatchObject({ kind: "not-provable", reason: "load-failed" });
    if (result.kind === "not-provable") expect(result.detail).toContain("does not typecheck");
    expect(session.records()).toHaveLength(before);
  }, 60_000);

  it("refuses a key that is no fence, a fence it cannot run, and a mode other than call, without a request", async () => {
    const before = session.records().length;
    expect(await subject.invoke({ callId: "x", operationKey: "README.md:1", input: { path: {}, query: {}, headers: {}, cookies: {} }, mode: "call" })).toMatchObject({ kind: "not-provable", reason: "no-binding" });
    expect(await invoke(find("sh", "wget"))).toMatchObject({ kind: "not-provable", reason: "no-binding" });
    const tsGet = find("ts", 'client.orders.get("order_1")');
    expect(await subject.invoke({ callId: "y", operationKey: fenceKey(tsGet), input: { path: {}, query: {}, headers: {}, cookies: {} }, mode: "iterate" })).toMatchObject({ kind: "not-provable", reason: "unsupported-mode" });
    expect(session.records()).toHaveLength(before);
  });
});

describe("curlArgv", () => {
  const api = "https://api.example.com/v2";
  const session = "http://127.0.0.1:4010/v2";
  it("rewrites the API's base URL to the session and keeps the known options", () => {
    expect(curlArgv(["curl", "-s", "-X", "POST", "-H", "A: b", "--json", '{"a":1}', `${api}/things?x=1`], api, session)).toEqual({
      argv: ["--max-time", "20", "--max-redirs", "0", "--proto", "=http", "-s", "-X", "POST", "-H", "A: b", "--json", '{"a":1}', `${session}/things?x=1`],
    });
  });
  it("refuses another host, a host that only starts like the API's, a bare host, an unknown option and no URL", () => {
    expect(curlArgv(["curl", "https://api.example.com.evil.test/v2/things"], api, session)).toHaveProperty("refused");
    expect(curlArgv(["curl", "https://api.example.com/v2things"], api, session)).toHaveProperty("refused");
    expect(curlArgv(["curl", "api.example.com/v2/things"], api, session)).toHaveProperty("refused");
    expect(curlArgv(["curl", "-o", "/tmp/x", `${api}/things`], api, session)).toHaveProperty("refused");
    expect(curlArgv(["curl", "-K", "config", `${api}/things`], api, session)).toHaveProperty("refused");
    expect(curlArgv(["curl", "-s"], api, session)).toEqual({ refused: "the curl example names no URL" });
    expect(curlArgv(["curl", "--url", "https://other.test/"], api, session)).toHaveProperty("refused");
  });
});
