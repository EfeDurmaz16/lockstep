// The scenario format on the evidence engine: readScenarioFile is its one reader, authored flows
// run through runCheck on the stand-in with the kit's own surfaces, and a configured published
// client is an adapter subject on a recording server. Toolchain test: the Python cases need uv.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { clientSubjects, type AuditClient } from "../src/audit.js";
import { openContract } from "../src/contract/doc.js";
import { readRunDir } from "../src/engine/evidence.js";
import { planCheck } from "../src/engine/plan.js";
import { runCheck } from "../src/engine/run.js";
import type { CallRow } from "../src/engine/types.js";
import { readScenarioFile } from "../src/flows/authored.js";
import { defaultRuntime } from "../src/runtime/bootstrap.js";
import { createRuntimeContext } from "../src/runtime/context.js";
import { parseScenarioDoc } from "../src/scenario.js";
import type { SubjectId } from "../src/subjects/types.js";
import type { Verdict } from "../src/verdict/types.js";
import { callOf, subjectsOnSessions } from "./support/subjects-on-sessions.js";

const HARBOR = resolve("examples/harbor/openapi.yaml");
const uv = spawnSync("which", ["uv"], { encoding: "utf8" }).status === 0;
if (!uv) console.warn("scenario: no uv on PATH, the Python subjects are expected to report toolchain-missing");

/** `lockstep check <spec> --scenarios <file> --subject ...` in process, on the stand-in, keeping the run's rows. */
async function checkScenarios(spec: string, scenarios: string, subjects: readonly SubjectId[]): Promise<{ verdict: Verdict; flowRows: CallRow[] }> {
  const cwd = mkdtempSync(join(tmpdir(), "lockstep-scenario-"));
  const runtime = defaultRuntime();
  try {
    const specPath = spec.includes("\n") ? join(cwd, "openapi.yaml") : spec;
    if (spec.includes("\n")) writeFileSync(specPath, spec);
    const file = join(cwd, "scenarios.yaml");
    writeFileSync(file, scenarios);
    const runDir = join(cwd, "run");
    const options = { spec: specPath, cwd, gen: true, subjects, scenarios: file, record: runDir };
    const plan = await planCheck(options, runtime);
    if ("cannotJudge" in plan) throw new Error(`cannot judge: ${plan.cannotJudge}`);
    const verdict = await runCheck(plan, options, runtime);
    const flowRows = readRunDir(runDir).rows.filter((row): row is CallRow => row.kind === "call" && row.phase === "flow");
    return { verdict, flowRows };
  } finally {
    await runtime.workspace.dispose().catch(() => undefined);
    rmSync(cwd, { recursive: true, force: true });
  }
}

const failures = (verdict: Verdict): string =>
  verdict.findings.filter((finding) => verdict.gating.includes(finding.fingerprint)).map((finding) => `${finding.code} ${finding.subject} ${finding.operationKey ?? ""}`).join("\n") || verdict.cannotJudge || "";

const valueOf = (row: CallRow | undefined): unknown => (row?.result.kind === "ran" && row.result.outcome.kind === "value" ? row.result.outcome.value : undefined);

describe("scenario language", () => {
  it("refuses stable ids that are not unique nonempty strings", () => {
    const numeric = readScenarioFile("scenarios:\n  - id: 1\n    name: numeric\n    steps: []\n");
    expect(numeric.flows).toEqual([]);
    expect(numeric.fatal).toEqual(["scenario numeric: id must be a nonempty string"]);
    const repeated = readScenarioFile("scenarios:\n  - name: repeat\n    steps:\n      - id: same\n        operation: getCustomer\n      - id: same\n        operation: getCustomer\n");
    expect(repeated.flows).toEqual([]);
    expect(repeated.fatal).toEqual(["scenario repeat: duplicate step id same"]);
    // The throwing face audit and diff read throws the same line.
    expect(() => parseScenarioDoc("scenarios:\n  - id: 1\n    name: numeric\n    steps: []\n")).toThrow(/id must be a nonempty string/);
  });
});

describe("authored scenarios run through check", () => {
  it("replays a create, read, update, read lifecycle through the TypeScript SDK with the captured id", async () => {
    const { verdict, flowRows } = await checkScenarios(HARBOR, `scenarios:
  - name: lifecycle
    steps:
      - name: create
        operation: createCustomer
        body: { email: created@example.com, name: Created }
        capture: { customer_id: $.id }
      - name: get created
        operation: getCustomer
        args: { id: $customer_id }
      - name: update
        operation: updateCustomer
        args: { id: $customer_id }
        body: { email: created@example.com, name: Updated }
      - name: get updated
        operation: getCustomer
        args: { id: $customer_id }
`, ["ts"]);
    expect(verdict.result, failures(verdict)).toBe("pass");
    expect(verdict.gating).toEqual([]);
    // NewCustomer requires email, so the update sends it: the stand-in judges the request body.
    const ts = flowRows.filter((row) => row.subject === "ts" && row.flow?.id === "lifecycle").sort((a, b) => a.flow!.step - b.flow!.step);
    expect(ts.map((row) => row.call.operationKey)).toEqual(["POST /v1/customers", "GET /v1/customers/{id}", "PATCH /v1/customers/{id}", "GET /v1/customers/{id}"]);
    const created = valueOf(ts[0]) as { id?: unknown } | undefined;
    expect(typeof created?.id).toBe("string");
    // Every later step was sent with the id the create answered, and the last read sees the update.
    for (const row of ts.slice(1)) expect(row.call.input.path).toEqual({ id: created!.id });
    expect(valueOf(ts[1])).toMatchObject({ id: created!.id, name: "Created" });
    expect(valueOf(ts[3])).toMatchObject({ id: created!.id, name: "Updated" });
  }, 180_000);

  it("runs a route-form reference through the generated Python SDK", async () => {
    // The stand-in holds no item until one is created, so the read takes the created id.
    const { verdict, flowRows } = await checkScenarios(`openapi: 3.0.3
info: { title: Route Form Python, version: "1" }
paths:
  /items:
    post:
      operationId: createItem
      requestBody:
        required: true
        content:
          application/json:
            schema: { type: object, required: [name], properties: { name: { type: string } } }
      responses:
        "201":
          description: created
          content:
            application/json:
              schema: { $ref: "#/components/schemas/Item" }
  /items/{item_id}:
    get:
      operationId: getItem
      parameters:
        - { in: path, name: item_id, required: true, schema: { type: string } }
      responses:
        "200":
          description: found
          content:
            application/json:
              schema: { $ref: "#/components/schemas/Item" }
components:
  schemas:
    Item:
      type: object
      required: [id, name]
      properties: { id: { type: string }, name: { type: string } }
`, `scenarios:
  - name: route ref
    steps:
      - name: create item
        operation: POST /items
        body: { name: first }
        capture: { item_id: $.id }
      - name: get item
        operation: GET /items/{item_id}
        args: { item_id: $item_id }
`, ["python"]);
    if (!uv) return;
    expect(verdict.result, failures(verdict)).toBe("pass");
    const rows = flowRows.filter((item) => item.subject === "python" && item.flow?.id === "route ref").sort((a, b) => a.flow!.step - b.flow!.step);
    expect(rows.map((row) => row.call.operationKey)).toEqual(["POST /items", "GET /items/{item_id}"]);
    const created = valueOf(rows[0]) as { id?: unknown } | undefined;
    expect(typeof created?.id).toBe("string");
    expect(rows[1]!.call.input.path).toEqual({ item_id: created!.id });
    expect(valueOf(rows[1])).toEqual({ id: created!.id, name: "first" });
  }, 180_000);
});

describe("a published Python client of an audit config", () => {
  it("loads local published Python modules from the attributed artifact root", async () => {
    const contract = openContract(HARBOR);
    const scratch = mkdtempSync(join(tmpdir(), "lockstep-local-python-"));
    const runtime = createRuntimeContext({ cwd: scratch, processEnv: process.env, cacheDir: join(scratch, "cache") });
    const artifact = join(scratch, "artifact");
    mkdirSync(join(artifact, "adapters"), { recursive: true });
    mkdirSync(join(artifact, "sdk"));
    // The adapter imports `sdk`, which only the artifact root holds; it makes a real call through it.
    writeFileSync(join(artifact, "sdk", "__init__.py"), `import json, urllib.request

def get(base_url, path, token):
    request = urllib.request.Request(base_url + path, headers={"Authorization": "Bearer " + token})
    with urllib.request.urlopen(request) as response:
        return json.loads(response.read())
`);
    const adapter = join(artifact, "adapters", "python.py");
    writeFileSync(adapter, `from sdk import get

class PublishedClient:
    def __init__(self, base_url, token=None):
        self.base_url = base_url
        self.token = token
    def getCustomer(self, id):
        return get(self.base_url, "/v1/customers/" + id, self.token)
`);
    const client: AuditClient = { id: "local-python", label: "local Python", language: "py", path: adapter, className: "PublishedClient", kind: "published", provenance: { ecosystem: "local", artifact } };
    const clients = clientSubjects([client], {}, runtime);
    const bench = await subjectsOnSessions(["local-python"], (deps) => clients.extra!.start(deps), { contract, runtime, scratch, credential: "lsph_local" });
    try {
      const subject = bench.subject("local-python");
      if (!uv) {
        expect(subject.loadFailure()?.reason).toBe("toolchain-missing");
        return;
      }
      expect(subject.loadFailure()).toBeUndefined();
      const customer = { id: "cus_1", email: "ada@example.com", name: "Ada", phone: null, created_at: "2026-11-18T00:00:00Z" };
      const got = await subject.invoke(callOf("local", "GET /v1/customers/{id}", { steps: [{ match: { method: "GET", path: "/v1/customers/cus_1" }, respond: [{ status: 200, body: { json: customer } }] }] }, { path: { id: "cus_1" } }));
      expect(got.kind).toBe("ran");
      if (got.kind !== "ran") return;
      expect(got.outcome).toEqual({ kind: "value", value: customer });
      expect(got.records.map((record) => [record.exchange.request.method, record.exchange.request.path])).toEqual([["GET", "/v1/customers/cus_1"]]);
    } finally {
      await bench.close();
      clients.cleanup();
      await runtime.workspace.dispose();
      rmSync(scratch, { recursive: true, force: true });
    }
  }, 120_000);
});
