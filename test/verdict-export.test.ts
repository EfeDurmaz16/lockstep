// exportFinding and check --record: a failing finding becomes a test in the subject's own
// language, which fails on the lying kit and passes on the fixed one.
// Toolchain test: a generated Harbor kit, vitest as a child process, uv for pytest, go for go test.
import { existsSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as check from "../src/commands/check.js";
import type { WireCase } from "../src/cases/types.js";
import { readRunDir } from "../src/engine/evidence.js";
import type { Finding } from "../src/findings/types.js";
import type { SubjectSpec } from "../src/subjects/types.js";
import type { EvidenceRecord } from "../src/targets/types.js";
import { EXPORTS_DIR, exportFinding, exportRun, goModFor, nativeKindOf } from "../src/verdict/export.js";
import type { ExportedTest, Verdict } from "../src/verdict/types.js";
import { REPO, fix, makeProjects, runCommand, sh, tool, type Projects } from "./fixtures/selftest/command.js";

const uv = tool("uv");
const go = tool("go");
if (!uv) console.warn("verdict-export: no uv on PATH, the exported pytest is written and not run");
if (!go) console.warn("verdict-export: no go on PATH, the exported go test is written and not run");

const ADD_ITEM = "POST /v1/orders/{id}/items";
let projects: Projects;
let listed: Array<Pick<ExportedTest, "kind" | "path" | "runWith">>;
let verdict: Verdict;
let specs: SubjectSpec[];
let cases: WireCase[];
let records: EvidenceRecord[];

/** The exported test of one kind for the call that adds an order item. */
const exportOf = (kind: ExportedTest["kind"]) => listed.find((test) => test.kind === kind && test.path.includes("post_v1_orders_id_items"))!;
/** vitest from this repo's own install, on the exported file alone (the exports folder is its root, so no config of the repo is read). */
const vitest = (path: string) => sh(`node ${JSON.stringify(join(REPO, "node_modules", "vitest", "vitest.mjs"))} run ${JSON.stringify(path)} --root ${JSON.stringify(dirname(path))}`, dirname(path));

beforeAll(async () => {
  projects = await makeProjects("export");
  const found = await runCommand("check", check, ["--kit", "kit", "--subject", "ts", "--subject", "python", "--subject", "go", "--subject", "cli", "--record", "run", "--json"], projects.lying, projects.cache);
  expect(found.code, found.stderr).toBe(1);
  const doc = found.json<Verdict & { exported?: typeof listed }>();
  verdict = doc;
  listed = doc.exported ?? [];
  const data = readRunDir(join(projects.lying, "run"));
  specs = data.manifest.judge!.subjects;
  cases = data.cases.cases;
  records = [...data.records.values()].flat();
}, 300_000);

afterAll(() => projects?.remove());

describe("check --record exports a test per failing finding", () => {
  it("lists them in the JSON and writes them under <run dir>/exports, outside the kit", () => {
    expect(listed.length).toBeGreaterThan(0);
    for (const test of listed) {
      expect(existsSync(test.path), test.path).toBe(true);
      expect(test.path.startsWith(join(realpathSync(projects.lying), "run", EXPORTS_DIR))).toBe(true);
      expect(test.path.includes(`${join(realpathSync(projects.lying), "kit")}/`)).toBe(false);
      expect(test.runWith.length).toBeGreaterThan(0);
    }
    expect(exportOf("vitest").path).toMatch(/\.test\.ts$/);
    expect(exportOf("pytest").path).toMatch(/\/test_[^/]+\.py$/);
    expect(exportOf("go-test").path).toMatch(/_test\.go$/);
    expect(existsSync(join(dirname(exportOf("go-test").path), "go.mod"))).toBe(true);
  });

  it("a subject with no injectable transport (the CLI) gets the curl file, with the expectation and what was observed", () => {
    const curl = listed.find((test) => test.kind === "curl" && test.path.endsWith("_cli.curl.sh") && test.path.includes("post_v1_orders_id_items"))!;
    expect(curl).toBeDefined();
    expect(listed.some((test) => test.kind !== "curl" && test.path.includes("_cli"))).toBe(false);
    const text = readFileSync(curl.path, "utf8");
    expect(text).toMatch(/# Expected, from the spec and the case's input:\n#   POST \/v1\/orders\/[^/\s]+\/items\n/);
    expect(text).toMatch(/# Observed from cli:\n#   POST \/v1\/orders\/[^/\s]+\/line-items\n/);
    expect(text).toMatch(/\ncurl -X POST "\$LOCKSTEP_BASE_ORIGIN"\/v1\/orders\/[^/\s]+\/items /);
    expect(text).toContain("$LOCKSTEP_TOKEN");
    expect(text).not.toContain("injectable transport");
  });

  it("the tests name the finding and its replay command, and hold no secret and no em dash", () => {
    for (const test of listed) {
      const text = readFileSync(test.path, "utf8");
      expect(text).toContain("Exported by lockstep check. Finding LS-REQ-ROUTE");
      expect(text).toContain("lockstep replay ");
      expect(text).not.toContain(String.fromCharCode(0x2014));
    }
  });

  it("the exported vitest fails on the lying kit", () => {
    const ran = vitest(exportOf("vitest").path);
    expect(ran.status, ran.output).toBe(1);
    expect(ran.output).toContain("line-items");
  }, 120_000);

  it.skipIf(!uv)("the exported pytest fails on the lying kit", () => {
    const ran = sh(exportOf("pytest").runWith, projects.lying);
    expect(ran.status, ran.output).toBe(1);
    expect(ran.output).toContain("line-items");
    expect(ran.output).toMatch(/1 failed/);
  }, 300_000);

  it.skipIf(!go)("the exported go test compiles and fails on the lying kit", () => {
    const ran = sh(exportOf("go-test").runWith, projects.lying, { GOFLAGS: "-mod=mod" });
    expect(ran.status, ran.output).toBe(1);
    expect(ran.output).toContain("--- FAIL: TestExportedFinding");
    expect(ran.output).toContain("line-items");
    expect(ran.output).not.toMatch(/\[build failed\]|cannot find|undefined:/);
  }, 300_000);
});

describe("exportFinding", () => {
  const finding = (): Finding => verdict.findings.find((one) => one.operationKey === ADD_ITEM && one.subject === "sdk:typescript")!;
  const wireCase = (): WireCase => cases.find((one) => one.id === `${ADD_ITEM}#required-only`)!;
  const spec = (id: string): SubjectSpec => specs.find((one) => one.id === id)!;
  const record = (id: string): EvidenceRecord => records.find((one) => one.subject === id && one.exchange.request.method === "POST" && one.exchange.request.path.endsWith("/line-items"))!;

  it("writes nothing itself, and gives the same text for the same input", () => {
    const dir = join(projects.root, "nowhere");
    const first = exportFinding(finding(), record("ts"), wireCase(), spec("ts"), "vitest", { dir })!;
    const second = exportFinding(finding(), record("ts"), wireCase(), spec("ts"), "vitest", { dir })!;
    expect(first).toEqual(second);
    expect(first.path.startsWith(dir)).toBe(true);
    expect(existsSync(dir)).toBe(false);
  });

  it("drives each SDK through the transport it lets a caller replace", () => {
    const dir = join(projects.lying, "run", EXPORTS_DIR);
    expect(exportFinding(finding(), record("ts"), wireCase(), spec("ts"), "vitest", { dir })!.text).toMatch(/new HarborClient\(\{[^}]*\bfetch\b/);
    expect(exportFinding(finding(), record("python"), wireCase(), spec("python"), "pytest", { dir })!.text).toMatch(/HarborClient\([^\n]*http_client=httpx\.Client\(transport=httpx\.MockTransport\(handler\)\)/);
    expect(exportFinding(finding(), record("go"), wireCase(), spec("go"), "go-test", { dir })!.text).toMatch(/harbor\.NewClient\([^\n]*harbor\.WithHTTPClient\(doer\)\)/);
    expect(goModFor(spec("go"), join(dir, "x"))).toMatch(/^module lockstep\.export\n[\s\S]*replace example\.com\/harbor => \.\.\/\.\.\/\.\.\/kit\/go\n$/);
  });

  it("is undefined for a kind that is not the subject's own language, for a subject with no transport to replace, and without a case", () => {
    expect(exportFinding(finding(), record("ts"), wireCase(), spec("ts"), "pytest")).toBeUndefined();
    expect(exportFinding(finding(), record("python"), wireCase(), spec("python"), "vitest")).toBeUndefined();
    for (const kind of ["vitest", "pytest", "go-test"] as const) expect(exportFinding(finding(), record("cli"), wireCase(), spec("cli"), kind)).toBeUndefined();
    expect(exportFinding(finding(), record("ts"), undefined, spec("ts"), "vitest")).toBeUndefined();
    expect(nativeKindOf(spec("cli"))).toBeUndefined();
    expect(nativeKindOf({ ...spec("ts"), source: "published" })).toBeUndefined();
    expect(exportFinding(finding(), record("ts"), wireCase(), { ...spec("ts"), source: "published" }, "vitest")).toBeUndefined();
  });

  it("curl is written for any subject, also without a case: the request as it was observed", () => {
    const made = exportFinding({ ...finding(), repro: {} }, record("cli"), undefined, spec("cli"), "curl")!;
    expect(made.kind).toBe("curl");
    expect(made.text).toContain("# The request as it was observed:");
    expect(made.text).toMatch(/\ncurl -X POST "\$LOCKSTEP_BASE_ORIGIN"\/v1\/orders\/[^/\s]+\/line-items /);
    expect(made.text).not.toContain("# Expected");
  });

  it("exportRun writes for findings that fail the run only: an advisory finding gets no file", () => {
    const dir = join(projects.root, "advisory-run");
    const calls = [{ subject: "ts", caseId: wireCase().id, callId: record("ts").callId }];
    const input = { subjects: specs, cases, records, calls };
    expect(exportRun(dir, { ...input, verdict: { findings: [finding()], gating: [] } })).toEqual({});
    expect(existsSync(dir)).toBe(false);
    const made = exportRun(dir, { ...input, verdict: { findings: [finding()], gating: [finding().fingerprint] } });
    expect(made[finding().fingerprint]!.map((test) => test.kind)).toEqual(["vitest", "curl"]);
    expect(readdirSync(join(dir, EXPORTS_DIR)).length).toBe(2);
  });

  it("a paged call has no test in a language (the script serves more than one request), only curl", () => {
    const pages = cases.find((one) => one.mode === "iterate")!;
    expect(pages).toBeDefined();
    expect(exportFinding(finding(), record("ts"), pages, spec("ts"), "vitest")).toBeUndefined();
    expect(exportFinding(finding(), record("ts"), pages, spec("ts"), "curl")).toBeDefined();
  });
});

describe("after the kit is fixed", () => {
  beforeAll(() => fix(projects));

  it("the exported files are still there (generate does not write under the run directory)", () => {
    expect(readdirSync(join(projects.lying, "run", EXPORTS_DIR)).length).toBeGreaterThan(0);
  });

  it("the exported vitest passes", () => {
    const ran = vitest(exportOf("vitest").path);
    expect(ran.status, ran.output).toBe(0);
  }, 120_000);

  it.skipIf(!uv)("the exported pytest passes", () => {
    const ran = sh(exportOf("pytest").runWith, projects.lying);
    expect(ran.status, ran.output).toBe(0);
    expect(ran.output).toMatch(/1 passed/);
  }, 300_000);

  it.skipIf(!go)("the exported go test passes", () => {
    const ran = sh(exportOf("go-test").runWith, projects.lying, { GOFLAGS: "-mod=mod" });
    expect(ran.status, ran.output).toBe(0);
  }, 300_000);

  it("every exported test of the run passes on the fixed kit, not only the one looked at above", () => {
    for (const test of listed.filter((one) => one.kind === "vitest")) {
      const ran = vitest(test.path);
      expect(ran.status, `${test.path}\n${ran.output}`).toBe(0);
    }
    if (uv) for (const test of listed.filter((one) => one.kind === "pytest")) {
      const ran = sh(test.runWith, projects.lying);
      expect(ran.status, `${test.path}\n${ran.output}`).toBe(0);
    }
  }, 300_000);
});
