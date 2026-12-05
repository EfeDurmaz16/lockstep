// The emitted SDKs and published client classes judged by the evidence engine, with real calls over
// real sockets. Toolchain test: the Python subjects need uv.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { openContract } from "../src/contract/doc.js";
import { operationForRef, operationRef } from "../src/ir.js";
import { createRuntimeContext } from "../src/runtime/context.js";
import { adapterSubject, classClientRef, type ClassClient } from "../src/subjects/adapter.js";
import type { KitSubject, SubjectCall } from "../src/subjects/types.js";
import type { Script } from "../src/wirekit/script.js";
import { parseOpenApi } from "./helpers/compat.js";
import { editKit, engineCheck, kitFilesEnding } from "./helpers/engine-check.js";
import { judgeRun } from "./support/kit-calls.js";
import { sessionDouble, type SessionDouble } from "./support/session-double.js";

const uv = spawnSync("which", ["uv"], { encoding: "utf8" }).status === 0;
if (!uv) console.warn("conformance: no uv on PATH, the Python subjects are expected to report toolchain-missing");

const WIDGET = resolve("examples/widget/openapi.yaml");
const HARBOR = resolve("examples/harbor/openapi.yaml");
const harbor = openContract(HARBOR);
const scratch = mkdtempSync(join(tmpdir(), "conformance-"));
const runtime = createRuntimeContext({ cwd: scratch, processEnv: { PATH: process.env.PATH, HOME: process.env.HOME }, cacheDir: join(scratch, "cache") });
const sessions: SessionDouble[] = [];
const subjects: KitSubject[] = [];

afterAll(async () => {
  for (const subject of subjects) await subject.close();
  for (const session of sessions) await session.close();
  await runtime.workspace.dispose().catch(() => undefined);
  rmSync(scratch, { recursive: true, force: true });
});

async function published(client: ClassClient): Promise<KitSubject> {
  const session = await sessionDouble(client.id);
  sessions.push(session);
  const subject = await adapterSubject(classClientRef(client, harbor, scratch), { contract: harbor, session, runtime, scratch, goCacheDir: join(scratch, "go") });
  subjects.push(subject);
  return subject;
}

const customer = { id: "cus_1", email: "ada@example.com", name: "Ada", phone: null, created_at: "2026-11-18T00:00:00Z" };
const getCustomer: SubjectCall = {
  callId: "get-customer",
  operationKey: "GET /v1/customers/{id}",
  input: { path: { id: "cus_1" }, query: {}, headers: {}, cookies: {} },
  mode: "call",
  script: { steps: [{ match: { method: "GET", path: "/v1/customers/cus_1" }, respond: [{ status: 200, body: { json: customer } }] }] } satisfies Script,
};

describe("conformance harness", () => {
  it("rejects a reference that is both an operation id and another route", () => {
    const ir = parseOpenApi(
      "reference-collision",
      `openapi: 3.0.3
info: { title: Reference Collision, version: "1" }
paths:
  /jobs:
    post:
      operationId: GET /users/{id}
      responses: { "200": { description: ok } }
  /users/{id}:
    get:
      operationId: getUser
      parameters:
        - { in: path, name: id, required: true, schema: { type: string } }
      responses: { "200": { description: ok } }
`,
    );
    expect(() => operationForRef(ir, "GET /users/{id}")).toThrow(/ambiguous operation/);
  });

  it("round-trips canonical refs through an id-route collision cycle", () => {
    const ir = parseOpenApi(
      "reference-cycle",
      `openapi: 3.0.3
info: { title: Reference Cycle, version: "1" }
paths:
  /a:
    get:
      operationId: GET /b
      responses: { "200": { description: a } }
  /b:
    get:
      operationId: GET /a
      responses: { "200": { description: b } }
  /c:
    get:
      operationId: route:GET /a
      responses: { "200": { description: c } }
  /d:
    get:
      operationId: route:GET /a
      responses: { "200": { description: d } }
`,
    );
    for (const op of ir.resources.flatMap((resource) => resource.operations)) {
      expect(operationForRef(ir, operationRef(ir, op))).toBe(op);
    }
  });

  it("resolves canonical refs in linear time after indexing an API", () => {
    const paths = Object.fromEntries(
      Array.from({ length: 400 }, (_, index) => [
        `/items/${index}`,
        {
          get: {
            operationId: `getItem${index}`,
            responses: { "200": { description: "ok" } },
          },
        },
      ]),
    );
    const ir = parseOpenApi(
      "many-operations",
      JSON.stringify({ openapi: "3.0.3", info: { title: "Many Operations", version: "1" }, paths }),
    );
    const operations = ir.resources.flatMap((resource) => resource.operations);
    const started = performance.now();
    for (const op of operations) expect(operationForRef(ir, operationRef(ir, op))).toBe(op);
    expect(performance.now() - started).toBeLessThan(500);
  });

  it("passes when both SDKs agree with HTTP, then catches a Python email lie", async () => {
    const subjectsOf = { subjects: ["ts", "python"] as const };
    const clean = await engineCheck(WIDGET, subjectsOf);
    expect(clean.failures).toEqual([]);
    expect(clean.ok).toBe(true);

    // The lie of `generate --python-lie`, planted in the kit's Python package: getUser hands back a null email. The
    // native package names the operation by its descriptor constant, whose key is the route.
    const getUser = /(_OP_[A-Z0-9_]+): OperationDescriptor = \{\s*"id": "[^"]+",\s*"key": "GET \/users\/\{id\}"/;
    const dirty = await engineCheck(WIDGET, {
      ...subjectsOf,
      edit: (kit) => {
        const files = kitFilesEnding(kit, ".py").filter((name) => name.startsWith("src/") && getUser.test(readFileSync(join(kit, name), "utf8")));
        expect(files).toContain("src/widget/resources/users.py");
        for (const name of files) {
          editKit(kit, name, (text) => {
            const id = getUser.exec(text)![1]!;
            return text.replace(new RegExp(`^( +)return (await )?self\\._client\\.call\\(\\n(\\s+${id},[\\s\\S]*?\\n\\1\\))\\n`, "gm"), '$1_result = $2self._client.call(\n$3\n$1object.__setattr__(_result, "email", None)\n$1return _result\n');
          });
        }
      },
    });
    expect(dirty.ok).toBe(false);
    expect(dirty.failures).toContain("LS-DEC-VALUE-CHANGED sdk:python GET /users/{id}");
    expect(dirty.failures.filter((line) => !line.includes(" sdk:python "))).toEqual([]);
    const email = dirty.gating.find((finding) => finding.code === "LS-DEC-VALUE-CHANGED");
    expect(email?.anchors?.join(" ") ?? email?.claim).toMatch(/email/);
  }, 240_000);

  it("falls back to the only client class a published file exports when the configured name is wrong", async () => {
    const wrongName = { className: "CustomerClient", version: "0.1.0" };
    const ts = await published({ id: "fallback-ts", language: "ts", path: resolve("examples/harbor/clients/typescript/sdk.ts"), ...wrongName });
    const py = await published({ id: "fallback-py", language: "py", path: resolve("examples/harbor/clients/python/sdk.py"), ...wrongName });
    for (const subject of [ts, ...(uv ? [py] : [])]) {
      expect(subject.loadFailure(), subject.spec.id).toBeUndefined();
      const run = judgeRun(harbor, subject, getCustomer, await subject.invoke(getCustomer));
      expect(run.records, subject.spec.id).toHaveLength(1);
      expect(run.outcome?.kind === "value" ? run.outcome.value : undefined, subject.spec.id).toMatchObject({ id: "cus_1", name: "Ada" });
      if (subject === ts) expect(run.findings).toEqual([]);
      // The published Harbor Python client nulls the email on purpose (examples/harbor/clients/python/sdk.py):
      // that value shows the class the adapter fell back to is the one that ran.
      else expect(run.outcome).toMatchObject({ kind: "value", value: { email: null } });
    }
  }, 120_000);

  it("hands back a cyclic object a published Python client returns, cut, instead of failing the host", async () => {
    if (!uv) return;
    const dir = mkdtempSync(join(scratch, "cyclic-"));
    writeFileSync(join(dir, "cyclic.py"), [
      "class CyclicPublished:",
      "    def __init__(self, base_url, token=None, **kwargs):",
      "        self.base_url = base_url",
      "    def __getattr__(self, name):",
      "        def call(*args, **kwargs):",
      "            box = {\"email\": \"ada@example.com\"}",
      "            box[\"self\"] = box",
      "            return box",
      "        return call",
      "",
    ].join("\n"));
    const subject = await published({ id: "cyclic-py", language: "py", path: join(dir, "cyclic.py"), className: "CyclicPublished" });
    expect(subject.loadFailure()).toBeUndefined();
    const result = await subject.invoke(getCustomer);
    expect(result.kind).toBe("ran");
    if (result.kind !== "ran") return;
    expect(result.outcome.kind).toBe("value");
    expect(result.records).toEqual([]);
    const text = JSON.stringify(result.outcome.kind === "value" ? result.outcome.value : undefined);
    expect(text).toContain('"email":"ada@example.com"');
    expect(text).toContain("[too deep]");
  }, 120_000);
});
