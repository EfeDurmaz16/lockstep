// The PR gate checker (bench/gates/check.ts, cli.ts): rows run their scorer over offline replays made
// through a stand-in lockstep build (a node script that prints the report recorded next to each
// snapshot), exit codes follow met, not met and cannot run, sample-facts is the same for the same
// seed, and the version 2 FR-01 and FR-08 criteria go red on their fixtures.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterAll, describe, expect, it } from "vitest";
import { checkGates, formatGateResult, gateExit, judge, sampleFacts, type GateFile, type GateInputs } from "../gates/check.js";
import { main } from "../gates/cli.js";
import { benchEnv } from "../core/paths.js";
import { selftest } from "../core/selftest.js";
import { writeLock } from "../truth/lock.js";

const root = mkdtempSync(join(tmpdir(), "org-gates-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const SHA = "0".repeat(40);
const envelope = (id: string, tool = "org") => ({ schema: "bench.labels/v1", id, level: "wire", tool, source: "test", provenance: "planted", labeledBy: "test", labeledAt: "2026-11-18" });

function write(path: string, body: string | Uint8Array): void {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, body);
}

/** Labels: three orgs, one source each; acme is buyer, globex well-known, initech buyer and held out. */
function labels(dir: string): string {
  const source = (repo: string) => ({ labels: ["x"], repo, sha: SHA, dir: "", kind: "sdk", language: "python", provenance: "first-party", family: "", regrade: false });
  write(
    join(dir, "wire/org/inventory.json"),
    JSON.stringify({
      ...envelope("wire/org/inventory"),
      orgs: [
        { org: "acme", stratum: "buyer", heldOut: false, logins: ["acme"], sources: [source("acme/acme-python")] },
        { org: "globex", stratum: "well-known", heldOut: false, logins: ["globex"], sources: [source("globex/globex-py")] },
        { org: "initech", stratum: "buyer", heldOut: true, logins: ["initech"], sources: [source("initech/initech-py")] },
      ],
    }),
  );
  write(join(dir, "wire/org/registry.json"), JSON.stringify({ ...envelope("wire/org/registry"), packages: [] }));
  write(join(dir, "wire/org/jotform-probe.json"), JSON.stringify({ ...envelope("wire/org/jotform-probe"), baseUrl: "https://api.jotform.com", answer: { replacement: "Label feature endpoints" }, routes: [] }));
  write(join(dir, "wire/fleet/known-drift.json"), JSON.stringify({ ...envelope("wire/fleet/known-drift", "fleet"), items: [] }));
  writeLock(dir);
  return dir;
}

const report = (org: string, repos: string[], facts: unknown[] = []) =>
  JSON.stringify({
    schema: "lockstep.org-facts/v1",
    inventory: { org, apis: [{ id: "", specs: [], surfaces: repos.map((repo) => ({ id: repo, kind: "sdk", language: "python", repo: { owner: repo.split("/")[0], name: repo.split("/")[1], sha: SHA }, dir: "", provenance: "first-party" })) }], skipped: [], limits: { complete: true } },
    surfaces: repos,
    facts,
  });

/** A store whose replays answer with the given reports, through a stand-in build. */
function store(name: string, answers: Record<string, string>): { storeDir: string; lockstepCli: string } {
  const storeDir = join(root, name, "store");
  const entries = Object.keys(answers).map((org) => ({ org, file: `${org}.json.gz`, input: org, args: [], stratum: org === "globex" ? "well-known" : "buyer", heldOut: org === "initech", recordedAt: "2026-11-22T10:00:00.000Z", exit: 0, complete: true, wallMs: 2000 }));
  write(join(storeDir, "index.json"), JSON.stringify({ schema: "lockstep.org-store-index/v1", recordedWith: "test", recordedAt: "2026-11-22T10:00:00.000Z", entries }));
  for (const [org, stdout] of Object.entries(answers)) {
    write(join(storeDir, `${org}.json.gz`), gzipSync(JSON.stringify({ schema: "lockstep.fact-store/v1", entries: [] })));
    write(join(storeDir, `${org}.answer.json`), JSON.stringify({ exit: 0, stdout }));
  }
  const lockstepCli = join(root, name, "stand-in.mjs");
  write(
    lockstepCli,
    [
      `import { readFileSync } from "node:fs";`,
      `const args = process.argv.slice(2);`,
      `const snapshot = args[args.indexOf("--store") + 1];`,
      `const answer = JSON.parse(readFileSync(snapshot.replace(/\\.json\\.gz$/, ".answer.json"), "utf8"));`,
      `process.stdout.write(answer.stdout);`,
      `process.exit(answer.exit);`,
    ].join("\n"),
  );
  return { storeDir, lockstepCli };
}

const FILE: GateFile = {
  schema: "bench.gates/v1",
  pr: 99,
  rows: [
    { id: "T-01", dataset: "org/inventory", scorer: "discovery", metric: "found", op: ">=", value: 0.95, per: "stratum", today: "0", note: "" },
    { id: "T-08", dataset: "org/jotform-probe", scorer: "probe", metric: "routes", op: ">=", value: 1, today: "0", note: "" },
    { id: "T-12", dataset: "corpus/org-store", scorer: "crashes", metric: "crashes", op: "==", value: 0, today: "0", note: "" },
    { id: "T-14", dataset: "process", scorer: "founder", metric: "reports sent", op: ">=", value: 10, today: "0", note: "" },
  ],
};

function inputs(name: string, answers: Record<string, string>): GateInputs {
  const labelsDir = labels(join(root, name, "labels"));
  const dataDir = join(root, name, "data");
  mkdirSync(dataDir, { recursive: true });
  return { repoRoot: root, labelsDir, dataDir, concurrency: 2, ...store(name, answers) };
}

describe("checkGates", () => {
  it("exits 0 when every computed row is met; a founder row is reported, never computed", async () => {
    const results = await checkGates(FILE, ["T-01", "T-12", "T-14"], inputs("met", { acme: report("acme", ["acme/acme-python"]), globex: report("globex", ["globex/globex-py"]), initech: report("initech", ["initech/initech-py"]) }));
    expect(results.map((result) => result.status)).toEqual(["met", "met", "founder"]);
    expect(gateExit(results)).toBe(0);
    const lines = formatGateResult(results[0]!);
    expect(lines[0]).toMatch(/^T-01 discovery: measured 1\.000 \(3 of 3\) Wilson \[0\.\d{3}, 1\.000\], required >= 0\.95 on each stratum, n 3: met$/);
    expect(lines.some((text) => /\* held-out: 1 of 1/.test(text))).toBe(true);
    expect(formatGateResult(results[2]!)[0]).toContain("founder-run, not computed");
  });

  it("exits 1 when a row is not met, even when another cannot run", async () => {
    const results = await checkGates(FILE, ["T-01", "T-08"], inputs("missed", { acme: report("acme", ["acme/acme-python"]), globex: report("globex", []), initech: report("initech", ["initech/initech-py"]) }));
    expect(results.map((result) => result.status)).toEqual(["not-met", "cannot-run"]);
    expect(formatGateResult(results[0]!)[0]).toMatch(/NOT MET$/);
    expect(results[1]!.why).toContain("org-probe");
    expect(gateExit(results)).toBe(1);
  });

  it("exits 2 when a row cannot run and none is not met", async () => {
    const results = await checkGates(FILE, ["T-08", "T-14"], inputs("cannot", {}));
    expect(results.map((result) => result.status)).toEqual(["cannot-run", "founder"]);
    expect(gateExit(results)).toBe(2);
    await expect(checkGates(FILE, ["T-99"], inputs("unknown-row", {}))).rejects.toThrow(/no gate row T-99/);
  });

  it("a per-stratum row needs every stratum line, and an empty stratum is not met", () => {
    const row = FILE.rows[0]!;
    const lines = [
      { key: "buyer", successes: 19, n: 20, stratum: true as const },
      { key: "well-known", successes: 10, n: 10, stratum: true as const },
      { key: "held-out", successes: 0, n: 0, stratum: true as const },
    ];
    expect(judge(row, { value: 0.97, successes: 29, n: 30, unit: "proportion", lines, notes: [] })).toBe(false);
    expect(judge(row, { value: 0.97, successes: 30, n: 31, unit: "proportion", lines: [...lines.slice(0, 2), { key: "held-out", successes: 1, n: 1, stratum: true }], notes: [] })).toBe(true);
    expect(judge({ ...row, per: undefined }, { value: 0.9, successes: 9, n: 10, unit: "proportion", lines, notes: [] })).toBe(false);
  });
});

describe("sample-facts", () => {
  it("draws the same facts for the same seed and writes the seed", async () => {
    const fact = (fingerprint: string, kind: string) => ({ kind, shown: true, detail: { kind, registryLink: `https://example.test/${fingerprint}` }, finding: { fingerprint, claim: "c" } });
    const given = inputs("sample", {
      acme: report("acme", ["acme/acme-python"], Array.from({ length: 12 }, (_, at) => fact(`lsf_a${at}`, at % 3 ? "release-lag" : "api-version-lag"))),
      globex: report("globex", ["globex/globex-py"], Array.from({ length: 6 }, (_, at) => fact(`lsf_g${at}`, "release-lag"))),
    });
    const one = await sampleFacts(given, "42", 6);
    const two = await sampleFacts(given, "42", 6);
    expect(one.seed).toBe("42");
    expect(one.population).toBe(18);
    expect(one.facts).toHaveLength(6);
    expect(two).toEqual(one);
    expect(one.facts.every((row) => row.links[0]?.startsWith("https://example.test/lsf_"))).toBe(true);
  });
});

describe("the gate entry", () => {
  const io = () => {
    const out: string[] = [];
    const err: string[] = [];
    return { out, err, io: { out: (text: string) => void out.push(text), err: (text: string) => void err.push(text) } };
  };

  it("answers a usage error with exit 2 and the usage", async () => {
    const run = io();
    expect(await main(["gate"], run.io)).toBe(2);
    expect(run.err.join("")).toContain("gate needs --pr <n>");
    expect(await main(["sample-facts", "--seed", "1"], run.io)).toBe(2);
  });

  it("reads bench/data/gates/pr2.json: the founder row alone exits 0, install without --smoke cannot run", async () => {
    const founder = io();
    expect(await main(["gate", "--pr", "2", "--id", "G2-14"], founder.io)).toBe(0);
    expect(founder.out.join("")).toContain("G2-14 founder: founder-run");
    const install = io();
    expect(await main(["gate", "--pr", "2", "--id", "G2-13", "--json"], install.io)).toBe(2);
    expect(JSON.parse(install.out.join(""))).toMatchObject({ schema: "bench.gate-run/v1", pr: 2, exit: 2, rows: [{ id: "G2-13", status: "cannot-run" }] });
  });
});

describe("FR-01 and FR-08 version 2", () => {
  it("go red on each of their red fixtures", async () => {
    const result = await selftest(["fleet-report/FR-01", "fleet-report/FR-08"], benchEnv({ cacheDir: join(root, "cache") }), { greenCheck: false });
    expect(result.notRed).toEqual([]);
    expect(result.notApplied).toEqual([]);
    expect(result.fixtures).toBe(3);
    expect(result.rows.map((row) => `${row.criterion}/${row.fixture}: ${row.got}`)).toEqual(["fleet-report/FR-01/no-org-command: fail", "fleet-report/FR-01/empty-report: fail", "fleet-report/FR-08/no-manifest-unknown: fail"]);
  }, 120_000);
});
