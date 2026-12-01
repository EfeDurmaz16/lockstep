// The flags of `lockstep check`: what is refused, what changes the run, and what is written.
// The built CLI runs in a child process; a live target is a recording server in this process.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { HARBOR_TOKEN, harborApiScript } from "../bench/criteria/check-engine/harbor-api.js";
import { formatCaseFile, parseCaseFile } from "../src/cases/derive.js";
import { CHECK_FLAGS } from "../src/commands/index.js";
import type { Verdict } from "../src/verdict/types.js";
import { startRecordingServer, type RecordingServer } from "../src/wirekit/index.js";
import { HARBOR, REPO, leftovers, lockstep, sandbox, type Sandbox } from "./fixtures/engine/cli.js";

const GRAPHQL = join(REPO, "examples", "linear", "schema.graphql");
const OMITTED = join(REPO, "test", "fixtures", "subjects", "omitted.yaml");

let box: Sandbox;
beforeEach(() => {
  box = sandbox("flags");
});
afterEach(() => box.remove());

describe("check: a flag is never ignored", () => {
  it.each([
    [["--ir", "graph.ndjson", "--base-url", "http://127.0.0.1:1"], /--ir was removed.*--kit <dir>/s],
    [["--no-sweep"], /--no-sweep was removed.*--limit/s],
    [["--require-oracle"], /--require-oracle was removed.*always judged/s],
    [["--header", "x-a: b"], /--header is not supported.*--token-env/s],
  ])("removed: %j exits 2 and names the replacement", async (flags, message) => {
    const result = await lockstep(box, ["check", HARBOR, ...flags]);
    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(message);
    expect(result.stdout).toBe("");
    expect(leftovers(result)).toEqual([]);
  });

  it("removed: --gen <dir>, the old pair with --ir, exits 2 and names --kit", async () => {
    const result = await lockstep(box, ["check", HARBOR, "--gen", box.dir]);
    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/--gen <dir> was removed: use --kit <dir>/);
  });

  it("--spec names the spec like the first argument, and two different specs are refused", async () => {
    const plan = await lockstep(box, ["check", "--spec", HARBOR, "--plan", "--subject", "control"]);
    expect(plan.status).toBe(0);
    expect(plan.stdout).toContain(`spec       ${HARBOR}`);
    const same = await lockstep(box, ["check", HARBOR, "--spec", HARBOR, "--plan", "--subject", "control"]);
    expect(same.status).toBe(0);
    const two = await lockstep(box, ["check", HARBOR, "--spec", OMITTED]);
    expect(two.status).toBe(2);
    expect(two.stderr).toMatch(/--spec .* and the spec argument .* name two specs; pass one of them/);
  });

  it.each([
    [["--published", "nowhere"], /--published nowhere: not npm:<name>, pypi:<name>, or a folder/],
    [["--published", "npm:resend", "--kit", "."], /--kit is about a Lockstep kit; --published compares published packages/],
    [["--published", "npm:resend", "--subject", "ts"], /--subject names kit surfaces; with --published the subjects are the packages/],
  ])("--published %j is refused with the reason, before anything is fetched", async (flags, message) => {
    const result = await lockstep(box, ["check", HARBOR, ...flags]);
    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(message);
    expect(leftovers(result)).toEqual([]);
  });

  it.each([
    [["--allow-writes", "127.0.0.1"], /--allow-writes is about a live target/],
    [["--rps", "5"], /--rps is about a live target/],
    [["--keep-values"], /--keep-values is about a live target/],
    [["--replay", "run", "--base-url", "http://127.0.0.1:1"], /each name the target; pass one/],
    [["--kit", ".", "--gen"], /--kit names a kit that exists and --gen generates one/],
    [["--update-baseline"], /--update-baseline needs --reason/],
    [["--reason", "because"], /--reason belongs to --update-baseline/],
    [["--seed", "abc"], /--seed takes a positive whole number/],
    [["--limit", "0"], /--limit takes a positive whole number/],
    [["--subject", "rust"], /--subject rust: not a subject of this build/],
    [["--kit", "nowhere"], /--kit nowhere: no surface-manifest\.v2\.json there/],
    [["--replay", "nowhere"], /--replay nowhere: no such run directory/],
    [["--scenarios", "nowhere.yaml"], /--scenarios nowhere\.yaml/],
    [["--cases", "nowhere.json"], /--cases nowhere\.json/],
    [["--max-omitted", "many"], /--max-omitted takes a count/],
    [["--frobnicate"], /unknown flag --frobnicate for check/],
    [["--limit"], /--limit requires a value/],
  ])("%j exits 2 and says why", async (flags, message) => {
    const result = await lockstep(box, ["check", HARBOR, ...flags]);
    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(message);
    expect(result.stdout).toBe("");
  });

  it("the flag list holds every flag the help text names, and no flag twice", () => {
    const names = CHECK_FLAGS.map((flag) => flag.name);
    expect(new Set(names).size).toBe(names.length);
    const help = readFileSync(join(REPO, "src", "help.ts"), "utf8");
    const usage = help.slice(help.indexOf("  check: `lockstep check [spec]"), help.indexOf("Calls every operation of the spec"));
    for (const flag of usage.match(/--[a-z-]+/g) ?? []) expect(names, flag).toContain(flag);
  });
});

describe("check: what it refuses to judge", () => {
  it("GraphQL exits 2 with 'REST judgments only'", async () => {
    const result = await lockstep(box, ["check", GRAPHQL]);
    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/lockstep check cannot judge: REST judgments only/);
  });

  it("more omitted operations than --max-omitted allows: exit 2 before anything is generated", async () => {
    const result = await lockstep(box, ["check", OMITTED, "--max-omitted", "1"]);
    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/2 of 3 declared operations are omitted, above --max-omitted 1; nothing was generated or sent/);
    expect(leftovers(result)).toEqual([]);
    expect(existsSync(join(result.cache, "scratch"))).toBe(false);
  });

  it("no spec at all exits 2", async () => {
    const result = await lockstep(box, ["check"]);
    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/Need an OpenAPI file/);
  });
});

describe("check: flags that change the run", () => {
  let server: RecordingServer;
  beforeAll(async () => {
    server = await startRecordingServer({});
  });
  afterAll(() => server.close());

  it("--plan prints what would be sent and sends nothing", async () => {
    server.reset();
    server.load(harborApiScript());
    const env = { LOCKSTEP_TOKEN: HARBOR_TOKEN };
    const text = await lockstep(box, ["check", HARBOR, "--base-url", server.url, "--plan"], { env });
    expect(text.status).toBe(0);
    expect(text.stdout).toMatch(/the plan \(nothing was sent\)/);
    expect(text.stdout).toMatch(/read-only: only GET and HEAD are sent/);
    expect(text.stdout).toMatch(/not planned \(write-blocked\): 6/);
    const json = await lockstep(box, ["check", HARBOR, "--base-url", server.url, "--allow-writes", "127.0.0.1", "--plan", "--json"], { env });
    const plan = json.json<{ schema: string; flows: Array<{ kind: string; steps: string[] }>; requestsPlanned: { read: number; write: number }; unplanned: unknown[] }>();
    expect(plan.schema).toBe("lockstep.check-plan/v1");
    expect(plan.flows.filter((flow) => flow.kind === "lifecycle").map((flow) => flow.steps[flow.steps.length > 1 && flow.steps[0]!.startsWith("GET") ? 1 : 0])).toContain("POST /v1/customers");
    expect(plan.requestsPlanned.write).toBeGreaterThan(0);
    expect(plan.unplanned).toEqual([]);
    expect(server.exchanges()).toEqual([]);
    expect(leftovers(json)).toEqual([]);
  }, 60_000);

  it("--subject control runs the control alone and counts it", async () => {
    const result = await lockstep(box, ["check", HARBOR, "--subject", "control", "--json"]);
    const verdict = result.json<Verdict>();
    expect(result.status).toBe(0);
    expect(verdict.run.subjects.map((subject) => subject.id)).toEqual(["control"]);
    expect(verdict.operations.every((row) => row.subjects.length === 1 && row.subjects[0]!.subject === "control" && row.status === "proven")).toBe(true);
    expect(leftovers(result)).toEqual([]);
  }, 60_000);

  it("--scenarios runs the flows of the file and nothing else", async () => {
    const file = join(box.dir, "one.yaml");
    writeFileSync(file, "name: Harbor\nscenarios:\n  - id: health-only\n    name: health-only\n    auth: false\n    steps:\n      - id: get-health\n        operation: getHealth\n        auth: false\n");
    const result = await lockstep(box, ["check", HARBOR, "--scenarios", file, "--subject", "ts", "--subject", "cli", "--json"]);
    const verdict = result.json<Verdict>();
    expect(result.status).toBe(0);
    expect(verdict.operations.filter((row) => row.status === "proven").map((row) => row.operation)).toEqual(["GET /v1/health"]);
    expect(verdict.operations.filter((row) => row.operation !== "GET /v1/health").every((row) => row.subjects.every((cell) => cell.status === "not-run"))).toBe(true);
    expect(verdict.run.subjects.map((subject) => subject.id)).toEqual(["control", "ts", "cli"]);
    const bad = join(box.dir, "bad.yaml");
    writeFileSync(bad, "name: Harbor\nscenarios:\n  - id: nope\n    name: nope\n    steps:\n      - id: s\n        operation: deleteEverything\n");
    const refused = await lockstep(box, ["check", HARBOR, "--scenarios", bad]);
    expect(refused.status).toBe(2);
    expect(refused.stderr).toMatch(/no scenario could be read.*unknown operation deleteEverything/);
  }, 120_000);

  it("--write-cases writes lockstep.cases.json, byte-stable, and --cases reads it back to the same run", async () => {
    const first = await lockstep(box, ["check", HARBOR, "--subject", "control", "--write-cases", "--json"]);
    const file = join(box.dir, "lockstep.cases.json");
    const text = readFileSync(file, "utf8");
    expect(formatCaseFile(parseCaseFile(text))).toBe(text);
    expect(parseCaseFile(text).cases.length).toBeGreaterThan(15);
    const again = await lockstep(box, ["check", HARBOR, "--subject", "control", "--cases", file, "--write-cases", "--json"]);
    expect(readFileSync(file, "utf8")).toBe(text);
    const a = first.json<Verdict>();
    const b = again.json<Verdict>();
    expect(b.operations).toEqual(a.operations);
    expect(b.findings).toEqual(a.findings);
  }, 120_000);

  it("--kit checks a kit as it is: one whose TypeScript no longer typechecks fails with LS-KIT-COMPILE", async () => {
    const kit = join(box.dir, "kit");
    const made = await lockstep(box, ["generate", HARBOR, "--out", kit]);
    expect(made.status, made.stderr).toBe(0);
    const clean = await lockstep(box, ["check", HARBOR, "--kit", kit, "--subject", "ts", "--json"]);
    const before = clean.json<Verdict>();
    expect(clean.status).toBe(0);
    expect(before.run.checks).toEqual({ typecheck: "clean" });
    expect(before.run.judge!.subjects.find((subject) => subject.id === "ts")).toMatchObject({ source: "committed", root: kit });
    writeFileSync(join(kit, "sdk.ts"), `${readFileSync(join(kit, "sdk.ts"), "utf8")}\nexport const lockstepPlantedTypeError: number = "not a number";\n`);
    const broken = await lockstep(box, ["check", HARBOR, "--kit", kit, "--subject", "ts", "--json"]);
    const after = broken.json<Verdict>();
    expect(broken.status).toBe(1);
    expect(after.run.checks).toEqual({ typecheck: "errors" });
    const failing = after.findings.filter((finding) => after.gating.includes(finding.fingerprint));
    expect(failing.map((finding) => [finding.code, finding.blame, finding.subject, finding.evidenceClass])).toEqual([["LS-KIT-COMPILE", "sdk", "sdk:typescript", "compiled"]]);
    expect(failing[0]!.evidence[0]!.excerpt).toMatch(/sdk\.ts:\d+ .*not assignable to type 'number'/);
    expect(failing[0]!.operationKey).toBeTruthy();
  }, 180_000);

  it("--limit sends fewer cases and fewer flows, and the report says what was not reached", async () => {
    const result = await lockstep(box, ["check", HARBOR, "--subject", "control", "--limit", "2", "--json"]);
    const verdict = result.json<Verdict>();
    expect(result.status).toBe(0);
    const proven = verdict.operations.filter((row) => row.status === "proven").length;
    expect(proven).toBeGreaterThan(0);
    expect(proven).toBeLessThan(12);
    expect(verdict.notes.join("\n")).toMatch(/not proven/);
  }, 60_000);

  it("check --legacy is refused by name: the engine used before is deleted", async () => {
    const result = await lockstep(box, ["check", HARBOR, "--legacy"]);
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toMatch(/check --legacy was removed/);
    expect(result.stderr).toMatch(/lockstep\.check\/v3/);
  }, 60_000);
});
