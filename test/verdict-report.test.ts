import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { PrecisionTable } from "../src/findings/precision.js";
import { EXCHANGES_FILE, exchangeLine } from "../src/targets/replay.js";
import { READ_ONLY_POLICY } from "../src/targets/policy.js";
import type { EvidenceRecord, TeardownReport } from "../src/targets/types.js";
import { buildCoverage } from "../src/verdict/coverage.js";
import { buildAccessReport, esc, renderAccessHtml, renderAccessText, TEARDOWN_FILE } from "../src/verdict/report.js";
import { buildVerdict } from "../src/verdict/verdict.js";
import { finding, KEYS, manifest, notProvable, plan, PROVEN, ran, retyped, SIX, TODAY } from "./fixtures/verdict/support.js";

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});
function runDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-verdict-report-"));
  dirs.push(dir);
  return dir;
}

function record(startedMs: number, durationMs: number): EvidenceRecord {
  return {
    exchange: { seq: 0, attempt: 0, stepIndex: -2, request: { method: "GET", path: "/v1/orders", query: "", headers: [], bodyBase64: "", bodyBytes: 0 }, clientAborted: false, startedMs, durationMs },
    subject: "ts",
    callId: "call-0",
    admitted: true,
  } as unknown as EvidenceRecord;
}

const HOSTILE = '<img src=x onerror=alert(1)> see https://evil.example.test/x?a="b"&c=\'d\'';
const hostile = finding({
  claim: "Request body lacks a field <b>total</b>.",
  evidence: [{ class: "executed-wire", source: "sdk:python", exchange: 3, excerpt: HOSTILE }],
  repro: { command: "lockstep replay 'POST /orders#required-only' --subject python", curl: 'curl -X POST "$LOCKSTEP_BASE_ORIGIN"/v1/orders -H "authorization: Bearer $LOCKSTEP_TOKEN"' },
});
const PRECISION: PrecisionTable = {
  schema: "lockstep.precision/v1",
  corpusHash: "x",
  date: TODAY,
  cells: [{ kind: "body-field-dropped", evidenceClass: "executed-wire", n: 10, defect: 9, trueNotDefect: 1, false: 0, lowerBound: 0.5961 }],
};

function verdict(live = true) {
  const five = SIX.filter((id) => id !== "go");
  const calls = [...KEYS.flatMap((key) => five.map((id) => ran(id, key, PROVEN))), ...KEYS.map((key) => notProvable("go", key, "toolchain-missing"))];
  const thePlan = plan();
  return buildVerdict({
    plan: thePlan,
    findings: [hostile, retyped(KEYS[0]!, "control"), retyped(KEYS[1]!, "control"), finding({ blame: "input", severity: "info" })],
    coverage: buildCoverage(thePlan, calls),
    manifest: manifest(live ? { target: { kind: "live", host: "api.example.test", policy: { ...READ_ONLY_POLICY, runTag: "run-1" } }, requests: { sent: 40, refused: 7, byMethod: { GET: 38, HEAD: 2 } } } : {}),
    baseline: { schema: "lockstep.baseline/v1", entries: [] },
    today: TODAY,
    tool: "audit",
  });
}

function liveReport() {
  const dir = runDir();
  writeFileSync(join(dir, EXCHANGES_FILE), exchangeLine(record(1_500, 20)) + exchangeLine(record(250, 10)) + exchangeLine(record(61_000, 500)));
  const cleanup: TeardownReport = {
    removed: 2,
    skipped: 1,
    failed: [{ entry: { subject: "ts", flow: "f1", created: "POST /orders", resource: "orders", id: "ord_<9>", createdSeq: 4 }, status: 500, detail: "the API answered 500" }],
  };
  writeFileSync(join(dir, TEARDOWN_FILE), JSON.stringify(cleanup));
  return buildAccessReport(verdict(), dir, { spec: "openapi/orders.yaml", precision: PRECISION, exported: { [hostile.fingerprint]: [{ kind: "pytest", path: "tests/test_ls.py", text: "", runWith: "uv run pytest -q tests/test_ls.py" }] } });
}

describe("buildAccessReport", () => {
  it("groups findings by the blamed artifact, with the precision cell when one exists", () => {
    const report = liveReport();
    expect(report.schema).toBe("lockstep.access-report/v1");
    expect(report.byBlame.map((group) => [group.blame, group.subject, group.findings.length])).toEqual([["sdk", "sdk:python", 1], ["api", "api", 1]]);
    expect(report.byBlame[0]!.findings[0]!.precision).toEqual(PRECISION.cells[0]);
    expect(report.byBlame[0]!.findings[0]!.exported).toHaveLength(1);
    expect(report.byBlame[1]!.findings[0]!.precision).toBeUndefined();
    expect(report.quarantined).toBe(1);
    expect(report.result).toBe("fail");
  });

  it("carries scope, requests by method and the times of the first and last request", () => {
    const report = liveReport();
    expect(report.scope).toMatchObject({ spec: "openapi/orders.yaml", target: "live api.example.test" });
    expect(report.scope.policy?.mode).toBe("read-only");
    expect(report.scope.subjects).toHaveLength(6);
    expect(report.requests).toEqual({ sent: 40, refused: 7, byMethod: { GET: 38, HEAD: 2 }, firstAt: "2026-11-25T10:00:00.250Z", lastAt: "2026-11-25T10:01:01.500Z" });
    expect(report.generatedAt).toBe("2026-11-25T10:00:00.000Z");
  });

  it("lists every pair that was not proven with its reason, and the cleanup when the run left one", () => {
    const report = liveReport();
    expect(report.notProven).toHaveLength(6);
    expect(report.notProven[0]).toEqual({ operation: KEYS[0], subject: "go", reason: "toolchain-missing" });
    expect(report.cleanup).toMatchObject({ removed: 2, skipped: 1 });
  });

  it("a run directory with no recording and no cleanup file gives the run's start and no cleanup", () => {
    const report = buildAccessReport(verdict(false), runDir(), { precision: PRECISION });
    expect(report.requests.firstAt).toBe("2026-11-25T10:00:00.000Z");
    expect(report.cleanup).toBeUndefined();
    expect(report.scope.policy).toBeUndefined();
    expect(report.scope.spec).toBe(report.scope.contract);
  });

  it("refuses a cleanup file of another shape", () => {
    const dir = runDir();
    writeFileSync(join(dir, TEARDOWN_FILE), "{}");
    expect(() => buildAccessReport(verdict(), dir, { precision: PRECISION })).toThrow(/teardown/);
  });

  it("the default precision table is the one shipped with the build", () => {
    expect(() => buildAccessReport(verdict(), runDir())).not.toThrow();
  });
});

describe("renderAccessHtml", () => {
  const html = renderAccessHtml(liveReport());

  it("is one static file: no script, no link, no remote asset", () => {
    expect(html.startsWith("<!doctype html>")).toBe(true);
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/<(link|img|iframe|object|embed|video|audio|source|form|a)\b/i);
    expect(html).not.toMatch(/<[^>]*\s(src|href|srcset|action)\s*=/i);
    expect(html).not.toMatch(/@import|url\(/i);
    expect(html).not.toMatch(/\son[a-z]+\s*=\s*["']/i);
  });

  it("holds http:// or https:// only inside escaped evidence text", () => {
    const withoutQuoted = html.replace(/<pre class="q">[\s\S]*?<\/pre>/g, "");
    expect(withoutQuoted).not.toMatch(/https?:\/\//);
    expect(html).toContain("https://evil.example.test/x");
  });

  it("escapes what a finding carries", () => {
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).toContain("a=&quot;b&quot;&amp;c=&#39;d&#39;");
    expect(html).toContain("&lt;b&gt;total&lt;/b&gt;");
    expect(html).toContain("ord_&lt;9&gt;");
    expect(esc(`<>&"'`)).toBe("&lt;&gt;&amp;&quot;&#39;");
  });

  it("reads at phone width with plain CSS", () => {
    expect(html).toContain('<meta name="viewport" content="width=device-width, initial-scale=1">');
    expect(html).toMatch(/@media \(max-width:30rem\)/);
    expect(html).toContain("overflow-wrap:anywhere");
    expect(html).not.toMatch(/<table/);
  });

  it("holds no em dash and no token", () => {
    expect(html).not.toContain(String.fromCharCode(0x2014));
    expect(html).toContain("$LOCKSTEP_TOKEN");
  });

  it("is the same for the same report", () => {
    expect(renderAccessHtml(liveReport())).toBe(html);
  });
});

describe("renderAccessText", () => {
  const report = liveReport();
  const text = renderAccessText(report);
  const html = renderAccessHtml(report);

  it("has the same sections as the HTML, in the same order", () => {
    const inHtml = [...html.matchAll(/<h2>([^<]+)<\/h2>/g)].map((match) => match[1]);
    const inText = [...text.matchAll(/\n([A-Z][A-Za-z ]+)\n-+\n/g)].map((match) => match[1]);
    expect(inHtml).toEqual(["Scope", "Requests", "Coverage", "Findings", "Not proven", "Cleanup"]);
    expect(inText).toEqual(inHtml);
  });

  it("prints the findings by blamed artifact with evidence, repro, precision and the exported test", () => {
    expect(text).toContain("An SDK (sdk:python): 1 finding");
    expect(text).toContain("The API (api): 1 finding");
    expect(text).toContain(`evidence (executed-wire, sdk:python, exchange 3): ${HOSTILE}`);
    expect(text).toContain("repro: lockstep replay 'POST /orders#required-only' --subject python");
    expect(text).toContain("measured precision of this kind (body-field-dropped, executed-wire): 9 real of 10 labeled, lower bound 0.60");
    expect(text).toContain("test (pytest): tests/test_ls.py, run with: uv run pytest -q tests/test_ls.py");
    expect(text).toMatch(/on 2 operations\n/);
  });

  it("prints requests sent and refused by method, what was not proven, and the cleanup", () => {
    expect(text).toContain("Sent: 40. Refused before sending: 7.");
    expect(text).toContain("By method: GET 38, HEAD 2");
    expect(text).toContain("Mode: read-only (GET and HEAD)");
    expect(text).toContain("toolchain-missing: 6 operation and subject pairs (go)");
    expect(text).toContain("Removed: 2. Skipped: 1. Failed: 1.");
    expect(text).toContain("still there: orders ord_<9> (created by POST /orders, subject ts), HTTP 500: the API answered 500");
    expect(text).toContain("0 of 6 operations proven on every subject; provability index 0.00");
    expect(text).not.toMatch(/\bverified\b|\b100\s?%/i);
    expect(text).not.toContain(String.fromCharCode(0x2014));
  });

  it("a clean run with no cleanup has no cleanup section and says nothing was left unproven", () => {
    const thePlan = plan();
    const calls = KEYS.flatMap((key) => SIX.flatMap((id) => [ran(id, key, PROVEN), ran(id, key, PROVEN)]));
    const clean = buildVerdict({ plan: thePlan, findings: [], coverage: buildCoverage(thePlan, calls), manifest: manifest(), baseline: { schema: "lockstep.baseline/v1", entries: [] }, today: TODAY });
    const cleanReport = buildAccessReport(clean, runDir(), { precision: PRECISION });
    const cleanText = renderAccessText(cleanReport);
    expect(cleanText).toContain("Result: Pass. 0 findings fail the run.");
    expect(cleanText).toContain("Every operation was proven on every subject.");
    expect(cleanText).not.toContain("Cleanup");
    expect(renderAccessHtml(cleanReport)).not.toContain("<h2>Cleanup</h2>");
  });
});
