// Review finding R4 (rv-review): `lockstep fix report.json --repo <owner/name> --write` must not open a pull request
// in <owner/name> for a finding that is about another repository's SDK. The dashboard routes an approved fix to the
// finding's own repository (dashboard.ts targetRepo); lockstep fix sends every shown plan of every surface to the one
// --repo, so a report from `org --depth judged` over harbor-node and harbor-py puts the Python SDK's test into the
// Node SDK's repository.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runFix } from "../src/commands/fix.js";
import { toJudgedJson, type JudgedReport } from "../src/org/report/model.js";
import { createRuntimeContext, type RuntimeContext } from "../src/runtime/index.js";
import { harborReport } from "./fixtures/org-judged/report/harbor.js";
import { FakeGitHub } from "./helpers/github-fake.js";

const TOKEN = "lockstep-test-token-0123456789";
const NODE_REPO = "harbor-labs/harbor-node";
const PY_REPO = "harbor-labs/harbor-py";

let fake: FakeGitHub;
let dir: string;

beforeEach(async () => {
  fake = new FakeGitHub();
  await fake.start();
  fake.seedRepo(NODE_REPO, { "README.md": "node\n" });
  fake.seedRepo(PY_REPO, { "README.md": "py\n" });
  dir = mkdtempSync(join(tmpdir(), "lockstep-rv-fix-routing-"));
});
afterEach(async () => {
  await fake.stop();
  rmSync(dir, { recursive: true, force: true });
});

function runtime(): RuntimeContext {
  const ctx = createRuntimeContext({ processEnv: {}, cwd: dir, cacheDir: join(dir, "cache"), endpoints: { githubApi: fake.url }, now: () => new Date("2026-12-06T12:00:00Z") });
  ctx.creds.add("LOCKSTEP_GITHUB_TOKEN", TOKEN, { origins: [new URL(fake.url).origin], from: "env" });
  return ctx;
}

/** The main Harbor report as the org door would write it: node and python are two repositories, one shown finding on each. */
function orgDoorReport(): { report: JudgedReport; pyFingerprint: string; nodeFingerprint: string } {
  const base = harborReport();
  const shown = base.findings.filter((row) => row.disposition === "shown" && row.fix?.kind === "failingTest");
  const onPython = shown[1]!;
  const findings = base.findings.map((row) => {
    if (row === shown[0]) return { ...row, surface: NODE_REPO };
    if (row === onPython) return { ...row, surface: PY_REPO };
    return row;
  });
  const inventory = {
    ...base.facts.inventory,
    apis: base.facts.inventory.apis.map((family) => ({
      ...family,
      surfaces: family.surfaces.map((surface) =>
        surface.id === "local/node" ? { ...surface, id: NODE_REPO, repo: { ...surface.repo, owner: "harbor-labs", name: "harbor-node" } } : surface.id === "local/python" ? { ...surface, id: PY_REPO, repo: { ...surface.repo, owner: "harbor-labs", name: "harbor-py" } } : surface,
      ),
    })),
  };
  return { report: { ...base, findings, facts: { ...base.facts, inventory } }, pyFingerprint: onPython.finding.fingerprint, nodeFingerprint: shown[0]!.finding.fingerprint };
}

describe("lockstep fix --repo routing", () => {
  it("opens no pull request in the Node SDK's repository for a finding on the Python SDK", async () => {
    const { report, pyFingerprint } = orgDoorReport();
    const file = join(dir, "report.json");
    writeFileSync(file, toJudgedJson(report));
    let out = "";
    const code = await runFix([file, "--repo", NODE_REPO, "--write", "--out", "w"], runtime(), { out: (text) => (out += text), err: () => undefined });
    expect(code).toBe(0);
    const intoNode = fake.pulls(NODE_REPO).filter((pull) => (pull.body ?? "").includes(pyFingerprint));
    expect(intoNode, `pull requests in ${NODE_REPO} for the Python finding ${pyFingerprint}`).toEqual([]);
    expect(fake.pulls(PY_REPO)).toEqual([]);
  });

  it("still sends the finding on --repo's own surface, and names the skipped one with its repository", async () => {
    const { report, pyFingerprint, nodeFingerprint } = orgDoorReport();
    const file = join(dir, "report.json");
    writeFileSync(file, toJudgedJson(report));
    const code = await runFix([file, "--repo", NODE_REPO, "--write", "--out", "w"], runtime(), { out: () => undefined, err: () => undefined });
    expect(code).toBe(0);
    expect(fake.pulls(NODE_REPO).filter((pull) => (pull.body ?? "").includes(nodeFingerprint))).toHaveLength(1);
    const items = (JSON.parse(readFileSync(join(dir, "w/fix-report.json"), "utf8")) as { items: Array<{ fingerprint: string; applied?: { action: string; why?: string } }> }).items;
    const python = items.find((item) => item.fingerprint === pyFingerprint);
    expect(python?.applied).toEqual({ action: "skipped", why: expect.stringContaining(`is in ${PY_REPO}, not in --repo ${NODE_REPO}`) });
  });
});
