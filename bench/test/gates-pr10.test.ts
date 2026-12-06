// The PR 10 gate scorers (bench/gates/pr10.ts): every row of bench/data/gates/pr10.json has a scorer; on a build
// that writes no report.json the judged rows cannot run and say so while the evidence row still measures the view;
// on a build that writes one, precision, false headlines, determinism, evidence and the unjudged share are read
// from it; five-orgs.json counts as labels; the spec side's evidence opens at the spec file's own path; the
// unlabeled rule of FR-02 version 2 holds; path holes are normalized without eating JSON braces.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dataPath, repoRoot } from "../core/paths.js";
import { checkGates, SCORERS, type GateFile, type GateInputs, type GateRow } from "../gates/check.js";
import { subjectMapper } from "../truth/tools/fleet-json.js";
import { claimOf, evidenceGaps, knownDriftStrict, mentions, precisionLines, precisionReading, type JudgedReportDoc, type ShownClaim } from "../truth/tools/org-judged.js";

const root = mkdtempSync(join(tmpdir(), "gates-pr10-"));
const savedCache = process.env.BENCH_CACHE;
const SHA = "a".repeat(40);
const REPO = "harbor-labs/harbor-python";
const source = join(root, "cache", "sources", `${REPO.replace("/", "_")}@${SHA}`);

function write(path: string, body: string): void {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, body);
}

const ops = Array.from({ length: 30 }, (_, index) => `GET /loyalty/${index}/{id}`);
const kernel = (operationKey: string, index: number) => ({
  code: "LS-FLEET-MISSING-IN-SDK",
  tool: "fleet",
  kind: "missing-in-sdk",
  claim: `python lacks ${operationKey}`,
  blame: "sdk",
  subject: "local/python",
  operationKey,
  evidence: [{ class: "static-lexical", source: "sdk:python", file: "client.py", line: 1 }],
  evidenceClass: "static-lexical",
  severity: "high",
  confidence: "high",
  fingerprint: `fp-${index}`,
});
const report = {
  schema: "lockstep.org-report/v2",
  digest: "d1",
  score: { value: 0.5 },
  findings: ops.map((operation, index) => ({ finding: kernel(operation, index), kind: "endpoint-missing-in-sdk", surface: "sdk:python", basis: "finding", disposition: "shown", shownSeverity: "high" })),
  notJudged: [],
};

/** A stand-in build: `fleet` prints a view; with a report it also writes report.json into --out. */
function standInCli(name: string, withReport: boolean, body: unknown = report): string {
  const path = join(root, name, "cli.cjs");
  const row = withReport
    ? { id: "F1", kind: "missing-in-sdk", severity: "high", title: "GET /loyalty/{} is missing in python", disposition: "shown", operations: ["GET /loyalty/{}"], surfaces: ["sdk:python"], evidence: [{ surface: "sdk:python", file: "client.py", line: 1 }], blame: "sdk", fingerprint: "fp-view" }
    : { id: "F1", kind: "missing-in-sdk", severity: "medium", title: "GET /loyalty/{} is missing in python", operations: ["GET /loyalty/{}"], surfaces: ["sdk:python"], evidence: [{ surface: "sdk:python", file: "client.py", line: 1 }] };
  write(
    path,
    `const { mkdirSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const args = process.argv.slice(2);
if (args[0] !== "fleet") { process.stderr.write("unknown command " + args[0] + "\\n"); process.exit(2); }
const src = args.find((arg) => arg.startsWith("python=")).slice("python=".length);
const out = args[args.indexOf("--out") + 1];
process.stdout.write(JSON.stringify({ schema: "lockstep.fleet/v1", surfaces: [{ id: "sdk:python", label: "python", source: src, judged: true }], findings: [${JSON.stringify(row)}] }));
${withReport ? `mkdirSync(out, { recursive: true }); writeFileSync(join(out, "report.json"), ${JSON.stringify(JSON.stringify(body))});` : ""}
process.exit(1);
`,
  );
  return path;
}

function inputs(lockstepCli: string): GateInputs {
  const dataDir = join(root, "data");
  return { repoRoot: root, lockstepCli, storeDir: join(root, "store"), labelsDir: join(dataDir, "labels"), dataDir };
}

const gateRow = (id: string, scorer: string, op: GateRow["op"], value: number, per?: "stratum"): GateRow => ({ id, dataset: "d", scorer, metric: "m", op, value, ...(per ? { per } : {}), today: "", note: "" });
const ROWS: GateRow[] = [
  gateRow("G10-01", "judged-precision-high", ">=", 0.95, "stratum"),
  gateRow("G10-02", "judged-precision", ">=", 0.9, "stratum"),
  gateRow("G10-05", "false-headlines", "<=", 0, "stratum"),
  gateRow("G10-13", "judged-determinism", "==", 0),
  gateRow("G10-14", "judged-evidence", ">=", 1),
  gateRow("G10-19", "unjudged-share", "<=", 0.1),
];

beforeAll(() => {
  process.env.BENCH_CACHE = join(root, "cache");
  write(join(source, ".bench-source.json"), JSON.stringify({ repo: REPO, sha: SHA }));
  write(join(source, "client.py"), 'requests.get("/loyalty/1")\n');
  // Two orgs on the same pinned source, one per stratum: every per-stratum row needs both.
  const pinned = (org: string, stratum: string) => ({ org, stratum, heldOut: false, sources: [{ label: "python", repo: REPO, sha: SHA }] });
  write(join(root, "data", "corpus", "fleets.lock.json"), JSON.stringify({ orgs: [pinned("harbor", "buyer"), pinned("harbor-two", "well-known")] }));
  write(
    join(root, "data", "labels", "wire", "fleet", "judged", "endpoint-missing-in-sdk.json"),
    JSON.stringify({
      schema: "bench.labels/v1",
      id: "wire/fleet/judged/endpoint-missing-in-sdk",
      cases: ["harbor", "harbor-two"].flatMap((org) =>
        ops.map((operation, index) => ({ id: `${org}/F${index}`, org, input: { kind: "org", ref: `x ${org}` }, expect: [], judged: [{ match: { kind: "missing-in-sdk", subject: REPO, operationKey: operation.replace("{id}", "{}") }, class: index === 0 ? "false" : "defect", kind: "missing-in-sdk", evidenceClass: "static-lexical" }] })),
      ),
    }),
  );
});
afterAll(() => {
  if (savedCache === undefined) delete process.env.BENCH_CACHE;
  else process.env.BENCH_CACHE = savedCache;
  rmSync(root, { recursive: true, force: true });
});

describe("PR 10 gate scorers", () => {
  it("registers a scorer for every row of bench/data/gates/pr10.json", () => {
    const file = JSON.parse(readFileSync(dataPath("gates/pr10.json", repoRoot()), "utf8")) as GateFile;
    expect(file.rows.filter((row) => row.scorer !== "founder" && !SCORERS[row.scorer]).map((row) => row.scorer)).toEqual([]);
  });

  it("on a build with no report.json, cannot run the judged rows but measures the view's evidence", async () => {
    const rows = [...ROWS, gateRow("G10-09", "failing-test-proved", ">=", 0.8), gateRow("G10-11", "fix-cells", ">=", 7)];
    write(join(root, "data", "labels", "wire", "drift-matrix", "fix-cells.json"), JSON.stringify({ cells: [{ id: "spec-vs-api", todayFix: "No" }] }));
    const results = await checkGates({ schema: "bench.gates/v1", pr: 10, rows }, "all", inputs(standInCli("old", false)));
    const byId = new Map(results.map((result) => [result.row.id, result]));
    for (const id of ["G10-01", "G10-02", "G10-05", "G10-13", "G10-19"]) {
      expect(byId.get(id)!.status).toBe("cannot-run");
      expect(byId.get(id)!.why).toContain("report.json is absent");
    }
    expect(byId.get("G10-14")!.status).toBe("not-met");
    expect(byId.get("G10-14")!.measure).toMatchObject({ successes: 0, n: 2 });
    expect(byId.get("G10-09")!.why).toContain("not measured: proofs run once on the quiet machine");
    expect(byId.get("G10-11")!.why).toContain("no fix command");
  });

  it("on a build that writes report.json, reads precision, headlines, determinism, evidence and the unjudged share", async () => {
    const results = await checkGates({ schema: "bench.gates/v1", pr: 10, rows: ROWS }, "all", inputs(standInCli("new", true)));
    expect(results.map((result) => [result.row.id, result.status])).toEqual(ROWS.map((row) => [row.id, "met"]));
    expect(results.find((result) => result.row.id === "G10-02")!.measure).toMatchObject({ successes: 58, n: 60 });
  });

  it("cannot score the none-of-the-shown rows (G10-04, G10-05, G10-06-contradicted) when no finding-basis row is shown (review T4)", async () => {
    const quiet = { ...report, findings: report.findings.map((row) => ({ ...row, disposition: "hidden", hiddenBecause: "kind-not-reliable" })) };
    const judged = join(root, "data", "labels", "wire", "fleet", "judged");
    const five = join(judged, "five-orgs.json");
    const artifacts = join(judged, "known-drift-artifacts.json");
    const known = join(root, "data", "labels", "wire", "fleet", "known-drift.json");
    write(five, JSON.stringify({ schema: "bench.labels/v1", id: "wire/fleet/judged/five-orgs", cases: [{ id: "five/1", org: "harbor", input: { kind: "org", ref: "x harbor" }, expect: [], judged: [{ match: { kind: "missing-in-sdk", subject: REPO, operationKey: "GET /loyalty/0/{}" }, class: "true-not-defect", kind: "missing-in-sdk", evidenceClass: "static-lexical" }] }] }));
    write(artifacts, JSON.stringify({ items: [{ id: "kd-1", artifact: { role: "sdk", surface: REPO } }] }));
    write(known, JSON.stringify({ items: [{ id: "kd-1", org: "harbor", operation: "GET /loyalty/0/{id}" }] }));
    const rows = [gateRow("G10-04", "by-design-shown", "==", 0), gateRow("G10-05", "false-headlines", "<=", 0, "stratum"), gateRow("G10-06-contradicted", "known-drift-strict-contradicted", "==", 0)];
    try {
      const results = await checkGates({ schema: "bench.gates/v1", pr: 10, rows }, "all", inputs(standInCli("quiet", true, quiet)));
      for (const result of results) {
        expect(result.status, result.row.id).toBe("cannot-run");
        expect(result.why).toMatch(/shows a finding-basis finding/);
      }
      // The same rows score on a build that shows findings.
      const shown = await checkGates({ schema: "bench.gates/v1", pr: 10, rows }, "all", inputs(standInCli("loud", true)));
      expect(shown.map((result) => result.status)).not.toContain("cannot-run");
    } finally {
      for (const file of [five, artifacts, known]) rmSync(file, { force: true });
    }
  });

  it("counts an omission fact as typed, never as known drift shown right (review T4)", () => {
    const stale = { role: "sdk", surface: REPO };
    const row = (extra: object) => ({ finding: { ...kernel("GET /loyalty/0/{id}", 0) }, kind: "endpoint-missing-in-sdk", surface: "sdk:python", basis: "finding", disposition: "fact", staleArtifact: stale, ...extra });
    const items = [{ id: "kd-1", org: "harbor", operation: "GET /loyalty/0/{id}" }];
    const artifacts = new Map([["kd-1", { id: "kd-1", artifact: stale }]]);
    const score = (rows: object[]) => knownDriftStrict(items, artifacts, new Map([["harbor", { ...report, findings: rows } as unknown as JudgedReportDoc]]), () => (subject: string) => subject);
    expect(score([row({ omission: { reason: "absent-in-all-siblings" } })])).toMatchObject({ shownRight: [], typed: ["kd-1"] });
    expect(score([row({})])).toMatchObject({ shownRight: ["kd-1"] });
  });

  it("reads five-orgs.json as labels too, so its orgs are measured", async () => {
    const lockPath = join(root, "data", "corpus", "fleets.lock.json");
    const lock = readFileSync(lockPath, "utf8");
    const five = join(root, "data", "labels", "wire", "fleet", "judged", "five-orgs.json");
    const orgs = (JSON.parse(lock) as { orgs: unknown[] }).orgs;
    write(lockPath, JSON.stringify({ orgs: [...orgs, { org: "harbor-five", stratum: "well-known", heldOut: false, sources: [{ label: "python", repo: REPO, sha: SHA }] }] }));
    write(five, JSON.stringify({ schema: "bench.labels/v1", id: "wire/fleet/judged/five-orgs", cases: [{ id: "five/1", org: "harbor-five", input: { kind: "org", ref: "x harbor-five" }, expect: [], judged: [{ match: { kind: "missing-in-sdk", subject: REPO, operationKey: "GET /loyalty/0/{}" }, class: "defect", kind: "missing-in-sdk", evidenceClass: "static-lexical" }] }] }));
    try {
      const [result] = await checkGates({ schema: "bench.gates/v1", pr: 10, rows: [gateRow("G10-13", "judged-determinism", "==", 0)] }, "all", inputs(standInCli("five", true)));
      expect(result!.measure).toMatchObject({ value: 0, n: 3 });
    } finally {
      rmSync(five);
      write(lockPath, lock);
    }
  });

  it("counts unlabeled shown findings as not defect only above 10 percent of shown", () => {
    const claim = (ruling: ShownClaim["ruling"]): ShownClaim => ({ org: "o", stratum: "buyer", heldOut: false, judgedKind: "endpoint-missing-in-sdk", claim: {} as ShownClaim["claim"], ...(ruling ? { ruling } : {}), row: {} as ShownClaim["row"] });
    const labeled = [claim("false"), ...Array.from({ length: 29 }, () => claim("defect"))];
    const four = precisionLines([...labeled, ...Array.from({ length: 4 }, () => claim(undefined))], () => "buyer", ["buyer"]);
    expect(four[0]).toMatchObject({ judged: 34, defect: 29, unlabeledCounted: true });
    expect(precisionReading(four, "s").status).toBe("fail");
    const three = precisionLines([...labeled, ...Array.from({ length: 3 }, () => claim(undefined))], () => "buyer", ["buyer"]);
    expect(three[0]).toMatchObject({ judged: 30, defect: 29, unlabeledCounted: false });
    expect(precisionReading(three, "s").status).toBe("pass");
  });

  it("opens the spec side's evidence at the spec file's own path and refuses a file outside a side's tree", () => {
    const specFile = join(root, "evidence", "openapi.yaml");
    write(specFile, "paths:\n  /loyalty/{id}:\n    get: {}\n");
    write(join(root, "evidence", "elsewhere.yaml"), "paths:\n  /loyalty/{id}:\n");
    const row = (specEvidence: string) => ({ id: "F1", disposition: "shown", operations: ["GET /loyalty/{}"], surfaces: ["sdk:python", "spec"], evidence: [{ surface: "sdk:python", file: "client.py", line: 1 }, { surface: "spec", file: specEvidence, line: 2 }], blame: "sdk", fingerprint: "fp" });
    write(join(source, "client.py"), 'client.get("/loyalty/" + id)\n');
    const rootOf = (side: string): string | undefined => (side === "spec" ? specFile : side === "sdk:python" ? source : undefined);
    expect(evidenceGaps({ findings: [row(specFile)] }, rootOf).gaps).toEqual([]);
    expect(evidenceGaps({ findings: [row(join(root, "evidence", "elsewhere.yaml"))] }, rootOf).gaps).toEqual([{ row: "F1", why: "spec: no evidence whose file and line carry the route" }]);
  });

  it("keys a local/<label> finding by its pinned repository and finds an operation inside a row's JSON", () => {
    const pinned = { org: "harbor", sources: [{ label: "python", repo: REPO, sha: SHA }] };
    const map = subjectMapper({ surfaces: [{ id: "sdk:python", label: "python", source: source }] }, pinned);
    expect(claimOf(kernel("GET /loyalty/1/{id}", 0) as never, map).subject).toBe(REPO);
    expect(claimOf(kernel("GET /loyalty/1/{id}", 0) as never, map).operationKey).toBe("GET /loyalty/1/{}");
    expect(mentions({ finding: { kind: "missing-in-sdk", operationKey: "GET /loyalty/1/{loyaltyId}" } }, "GET /loyalty/1/{id}")).toBe(true);
  });
});
