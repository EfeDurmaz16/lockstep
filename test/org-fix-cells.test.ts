// Gate G10-18 on our own fixtures: every generated test shape fails with LOCKSTEP-EXPECTED on the planted Harbor
// drift and passes once the planted line is reverted. Call tests for TypeScript, Python and Go; presence tests for
// TypeScript and Python (Go has none: cut X2). The SDKs are this repository's fixtures, run on this machine; the
// only network is the loopback server each test starts.
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ReadResult } from "../src/read/index.js";
import { expectationFor, planFix } from "../src/org/fix/plan.js";
import { EXPECTED_OUTPUT, NOT_SENT_MARKER } from "../src/org/fix/templates/marker.js";
import { testFor } from "../src/org/fix/test.js";
import type { JudgedFinding } from "../src/org/judged/types.js";
import { contextOf, FIX_FIXTURES, findingOn, HARBOR_REFERENCE, judgedOf, readFixture, surfaceOf } from "./fixtures/org-judged/fix/harness.js";

const TS = "harbor/sdk-node";
const PY = "harbor/sdk-python";
const surfaces = [surfaceOf(TS, "javascript", { system: "npm", name: "@harbor-fixture/sdk", version: "1.0.0" }), surfaceOf(PY, "python", { system: "pypi", name: "harbor-fixture-sdk", version: "1.0.0" })];

const hasPython = spawnSync("python3", ["--version"]).status === 0;
const hasGo = spawnSync("go", ["version"]).status === 0;

let scratch: string;
let reads: Record<string, ReadResult>;
let findings: Record<string, JudgedFinding[]>;

beforeAll(async () => {
  scratch = mkdtempSync(join(tmpdir(), "lockstep-fix-cells-"));
  reads = { [TS]: await readFixture(join(FIX_FIXTURES, "harbor-ts")), [PY]: await readFixture(join(FIX_FIXTURES, "harbor-py")) };
  findings = Object.fromEntries(Object.entries(reads).map(([id, read]) => [id, judgedOf(read, id)]));
}, 120_000);

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function testPlan(surface: string, operationKey: string, kind: JudgedFinding["kind"]): { file: string; text: string } {
  const made = planFix(findingOn(findings[surface]!, operationKey, kind), contextOf(surfaces, reads));
  if (made.kind !== "failingTest") throw new Error(`expected a failing test for ${operationKey}, got ${made.kind}`);
  return made;
}

interface Run { status: number | null; output: string }

function run(command: string, args: string[], cwd: string, env: Record<string, string> = {}): Run {
  const result = spawnSync(command, args, { cwd, encoding: "utf8", timeout: 120_000, env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", ...env } });
  return { status: result.status, output: `${result.stdout}\n${result.stderr}` };
}

function revert(file: string, from: string, to: string): void {
  const text = readFileSync(file, "utf8");
  expect(text, `the planted line of ${file}`).toContain(from);
  writeFileSync(file, text.replace(from, to));
}

/** Red with the expectation line on the plant, green after the revert. */
function redThenGreen(cell: string, runTest: () => Run, fix: () => void): void {
  const red = runTest();
  expect(red.status, `${cell} on the plant:\n${red.output}`).not.toBe(0);
  expect(red.output, `${cell} on the plant`).toMatch(EXPECTED_OUTPUT);
  expect(red.output).not.toContain(`${NOT_SENT_MARKER}:`);
  fix();
  const green = runTest();
  expect(green.status, `${cell} after the revert:\n${green.output}`).toBe(0);
}

const TS_SEND = `this._client._send("PUT", "/v1/shipments"`;
const TS_ITEMS = `  // REVERT: listItems(orderId) sends GET /v1/orders/{id}/items`;
const PY_SEND = `self._client._send("PUT", "/v1/shipments"`;
const PY_ITEMS = `    # REVERT: list_items(order_id) sends GET /v1/orders/{id}/items`;

describe("G10-18: each test shape goes red on the plant and green after the revert", () => {
  function tsCell(name: string, made: { file: string; text: string }, fix: (index: string) => void): void {
    const dir = join(scratch, name);
    const pkg = join(dir, "node_modules", "@harbor-fixture", "sdk");
    mkdirSync(pkg, { recursive: true });
    cpSync(join(FIX_FIXTURES, "harbor-ts"), pkg, { recursive: true });
    writeFileSync(join(dir, made.file), made.text);
    redThenGreen(name, () => run(process.execPath, ["--test", made.file], dir), () => fix(join(pkg, "index.js")));
  }

  function pyCell(name: string, made: { file: string; text: string }, fix: (client: string) => void): void {
    const dir = join(scratch, name);
    mkdirSync(dir, { recursive: true });
    cpSync(join(FIX_FIXTURES, "harbor-py", "harbor_sdk"), join(dir, "harbor_sdk"), { recursive: true });
    writeFileSync(join(dir, made.file), made.text);
    redThenGreen(name, () => run("python3", ["-m", "unittest", made.file], dir, { PYTHONDONTWRITEBYTECODE: "1" }), () => fix(join(dir, "harbor_sdk", "_client.py")));
  }

  it("TypeScript call test", () => {
    tsCell("ts-call", testPlan(TS, "POST /v1/shipments", "verb-or-path-differs"), (index) => revert(index, TS_SEND, `this._client._send("POST", "/v1/shipments"`));
  }, 60_000);

  it("TypeScript presence test", () => {
    const method = `  listItems(orderId) {\n    return this._client._send("GET", \`/v1/orders/\${encodeURIComponent(orderId)}/items\`, undefined);\n  }`;
    tsCell("ts-presence", testPlan(TS, "GET /v1/orders/{id}/items", "endpoint-missing-in-sdk"), (index) => revert(index, TS_ITEMS, method));
  }, 60_000);

  it.skipIf(!hasPython)("Python call test", () => {
    pyCell("py-call", testPlan(PY, "POST /v1/shipments", "verb-or-path-differs"), (client) => revert(client, PY_SEND, `self._client._send("POST", "/v1/shipments"`));
  }, 60_000);

  it.skipIf(!hasPython)("Python presence test", () => {
    const method = `    def list_items(self, order_id):\n        return self._client._send("GET", "/v1/orders/" + str(order_id) + "/items", None)`;
    pyCell("py-presence", testPlan(PY, "GET /v1/orders/{id}/items", "endpoint-missing-in-sdk"), (client) => revert(client, PY_ITEMS, method));
  }, 60_000);

  it.skipIf(!hasGo)("Go call test (hand-built input: the reader builds no Go client graph)", () => {
    const finding = findingOn(findings[TS]!, "POST /v1/shipments", "verb-or-path-differs");
    const made = testFor({
      language: "go",
      shape: "call",
      package: { system: "go", name: "harbor.test/sdk", version: "v1.0.0" },
      entry: { kind: "functions", exportName: "NewClient", ctor: [{ kind: "token" }, { kind: "options", keys: { baseUrl: "WithBaseURL" } }] },
      method: { callPath: "Shipments.Create", impl: "ShipmentsService.Create", params: [{ name: "ctx", optional: false, variadic: false, type: "context.Context" }, { name: "params", optional: false, variadic: false, type: "*ShipmentCreateParams" }], requests: [], unread: 0 },
      call: { path: ["Shipments", "Create"], style: "positional", names: { path: {}, query: {}, header: {}, body: {} } },
      expectation: expectationFor(finding.finding, HARBOR_REFERENCE)!,
      fingerprint: finding.finding.fingerprint,
    });
    expect(made?.runsWith).toBe("go test ./...");
    expect(made?.text).toContain('client := sdk.NewClient("test-token", sdk.WithBaseURL(server.URL))');
    expect(made?.text).toContain("client.Shipments.Create(ctx, &sdk.ShipmentCreateParams{})");
    const dir = join(scratch, "go-call");
    mkdirSync(join(dir, "lockstep"), { recursive: true });
    cpSync(join(FIX_FIXTURES, "harbor-go"), join(dir, "sdk"), { recursive: true });
    writeFileSync(join(dir, "go.mod"), "module lockstep.test/proof\n\ngo 1.21\n\nrequire harbor.test/sdk v1.0.0\n\nreplace harbor.test/sdk => ./sdk\n");
    writeFileSync(join(dir, "lockstep", made!.file), made!.text);
    const env = { GOPROXY: "off", GOTOOLCHAIN: "local", GOFLAGS: "", GOCACHE: process.env.GOCACHE ?? join(scratch, "gocache") };
    redThenGreen("go-call", () => run("go", ["test", "-mod=mod", "-count=1", "./..."], dir, env), () => revert(join(dir, "sdk", "client.go"), `s.client.send(ctx, "PUT", "/v1/shipments"`, `s.client.send(ctx, "POST", "/v1/shipments"`));
  }, 120_000);
});
