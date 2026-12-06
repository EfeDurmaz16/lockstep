// The release train (design-pr8 5.2, T1) over the labeled fleets: 20 single spec changes from the Acme base, on
// 3 fleets of 4 targets each (bench/data/labels/wire/train/fleets.json, read only), against the GitHub fake on a
// real loopback socket. Per generated target: exactly one open pull request whose level is the ChangeSet's
// decision for that target. Per hand-written target: one issue when a break reaches it, none for a safe change.
// No duplicates; a second run with the same spec sends 0 writes. The wire engine is the pinned oasdiff 1.38.0,
// replayed by test/helpers/oasdiff-stub.mjs through runtime.spawn.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { nextVersion } from "../src/change/decide.js";
import type { ChangeSet, Level } from "../src/change/model.js";
import { RELEASE_FILE } from "../src/kit/release.js";
import { verifyExitCode, verifyKit } from "../src/kit/verify.js";
import type { TrainManifest, TrainTarget } from "../src/train/manifest.js";
import { decisionOf, type TargetPlan } from "../src/train/plan.js";
import { FakeGitHub } from "./helpers/github-fake.js";
import { cleanup, kitOf, setOf, tempDir, trainRun, withSealedEdit } from "./helpers/train-fixture.js";

const LABELS = JSON.parse(readFileSync(resolve("bench/data/labels/wire/train/fleets.json"), "utf8")) as {
  changes: Array<{ id: string; bucket: string }>;
  fleets: Array<{ id: string; targets: Array<{ id: string; kind: "sdk"; language: "ts" | "python" | "go"; ownership: TrainTarget["ownership"]; repo: string; versionPolicy: TrainTarget["versionPolicy"]; version: string }> }>;
  expect: Array<{ fleet: string; target: string; change: string; action: string; level?: Level; to?: string }>;
};
/** The hand edit a generated-with-custom target carries: a file no single spec change touches. */
const EDITED = "ci/canonicalize-npm.mjs";

afterAll(cleanup);

function manifestOf(fleet: (typeof LABELS)["fleets"][number]): TrainManifest {
  return {
    schema: "lockstep.train/v1",
    path: "/dev/null/train.yml",
    targets: fleet.targets.map((target) => ({ id: target.id, kind: target.kind, language: target.language, repo: target.repo, path: "", ownership: target.ownership, versionPolicy: target.versionPolicy, ...(target.ownership === "handwritten" ? { labels: ["lockstep"] } : {}) })),
  };
}

let kit: Record<string, string>;
let custom: Record<string, string>;

beforeAll(() => {
  kit = kitOf();
  custom = withSealedEdit(kit, EDITED, (text) => `${text}// acme: our own canonicalization note\n`);
}, 60_000);

function train(fake: FakeGitHub, fleet: (typeof LABELS)["fleets"][number], change: string, write: boolean): Promise<TargetPlan[]> {
  return trainRun(fake, manifestOf(fleet), change, { write });
}

function expectedLevel(target: TrainTarget, set: ChangeSet): Level {
  return target.versionPolicy === "kit" ? set.kit.level : decisionOf(target, set)!.level;
}

const agreement = { level: 0, cells: 0, under: [] as string[] };
const RANK: Readonly<Record<string, number>> = { none: 0, patch: 1, minor: 2, major: 3 };
const AGREEMENT_FLOOR = 177;
/** A plan below its label writes a version that does not warn callers their build breaks: never allowed. */
const UNDER_CEILING = 0;

describe("the release train on 20 changes x 3 fleets of 4 targets", () => {
  for (const change of LABELS.changes.map((row) => row.id)) {
    it(`${change}: one rolling PR per generated target at the ChangeSet's level, the labeled issues, and 0 writes on a rerun`, async () => {
      const set = await setOf(change);
      for (const fleet of LABELS.fleets) {
        const fake = new FakeGitHub();
        for (const target of fleet.targets) {
          fake.seedRepo(target.repo, target.ownership === "handwritten" ? { "README.md": `# ${target.id}\n` } : target.ownership === "generated-with-custom" ? custom : kit);
        }
        await fake.start();
        try {
          const first = await train(fake, fleet, change, true);
          for (const plan of first) {
            const target = plan.target;
            const label = LABELS.expect.find((row) => row.fleet === fleet.id && row.target === target.id && row.change === change)!;
            if (target.ownership === "handwritten") {
              const issues = fake.issues(target.repo);
              expect(issues.length, `${fleet.id}/${target.id}: at most one issue`).toBeLessThanOrEqual(1);
              if (label.action === "issue") expect(issues.length, `${fleet.id}/${target.id}: ${change} breaks, so an issue`).toBe(1);
              if (label.action === "none") expect(issues.length, `${fleet.id}/${target.id}: ${change} is safe, so no issue`).toBe(0);
              continue;
            }
            const level = expectedLevel(target, set);
            expect(plan.action.kind, `${fleet.id}/${target.id} ${change}: ${JSON.stringify(plan.action)}`).toBe("open-pr");
            expect(plan.level, `${fleet.id}/${target.id} ${change}`).toBe(level);
            const required = target.versionPolicy === "kit" ? set.kit.required : decisionOf(target, set)!.required;
            expect(plan.version?.to).toBe(nextVersion("1.4.0", required, true));
            const open = fake.pulls(target.repo).filter((pull) => pull.state === "open");
            expect(open, `${fleet.id}/${target.id}: exactly one open pull request`).toHaveLength(1);
            expect(open[0]!.head).toBe(`lockstep/${target.id}`);
            const branch = fake.filesOn(target.repo, `lockstep/${target.id}`);
            expect(JSON.parse(branch[RELEASE_FILE]!).version).toBe(plan.version?.to);
            if (target.ownership === "generated-with-custom") {
              expect(branch[EDITED], `${fleet.id}/${target.id}: the sealed edit is kept`).toBe(custom[EDITED]);
              expect(plan.merges.some((row) => row.path === EDITED && row.result === "kept-custom")).toBe(true);
            } else {
              expect(branch[EDITED]).toBe(kit[EDITED]);
            }
            agreement.cells += 1;
            if (label.level === plan.level) agreement.level += 1;
            else if ((RANK[plan.level ?? "none"] ?? 0) < (RANK[label.level ?? "none"] ?? 0)) agreement.under.push(`${fleet.id}/${target.id} ${change}: ${plan.level} < ${label.level}`);
          }
          fake.clearRequests();
          const second = await train(fake, fleet, change, true);
          expect(fake.writes().map((request) => `${request.method} ${request.path}`), `${fleet.id} ${change}: a rerun sends nothing`).toEqual([]);
          expect(second.every((plan) => plan.writes === 0)).toBe(true);
          for (const target of fleet.targets) {
            if (target.ownership !== "handwritten") expect(fake.pulls(target.repo)).toHaveLength(1);
            else expect(fake.issues(target.repo).length).toBeLessThanOrEqual(1);
          }
        } finally {
          await fake.stop();
        }
      }
    }, 120_000);
  }

  // Gated on the hand labels (fleets.json), not on the ChangeSet's own decision. A ratchet: the floors are the
  // values measured on wire-only decisions (2026-12-01) and move only up as the language lanes land.
  it("the labeled levels: the wire-only decisions agree with the hand labels on at least the measured cells", () => {
    expect(agreement.cells).toBe(180);
    process.stdout.write(`train-fleets: ${agreement.level} of ${agreement.cells} generated cells take the labeled level on wire-only decisions; ${agreement.under.length} under the label\n${agreement.under.join("\n")}\n`);
    expect(agreement.level).toBeGreaterThanOrEqual(AGREEMENT_FLOOR);
    expect(agreement.under.length).toBeLessThanOrEqual(UNDER_CEILING);
  });
});

describe("a generated-with-custom target's rolling branch", () => {
  it("passes the target's own verify when nothing conflicts", async () => {
    const fleet = LABELS.fleets.find((row) => row.id === "fleet-b")!;
    const fake = new FakeGitHub();
    for (const target of fleet.targets) fake.seedRepo(target.repo, target.ownership === "handwritten" ? { "README.md": "# hand\n" } : target.ownership === "generated-with-custom" ? custom : kit);
    await fake.start();
    try {
      await train(fake, fleet, "T05", true);
      for (const target of fleet.targets.filter((row) => row.ownership !== "handwritten")) {
        const dir = tempDir("lockstep-train-branch-");
        for (const [path, text] of Object.entries(fake.filesOn(target.repo, `lockstep/${target.id}`))) {
          mkdirSync(dirname(join(dir, path)), { recursive: true });
          writeFileSync(join(dir, path), text);
        }
        const report = verifyKit({ kitDir: dir, cwd: dir, project: null, specOverride: join(dir, "openapi.yaml") });
        expect(verifyExitCode(report, false), `${target.id}: ${JSON.stringify(report.rows.filter((row) => row.state !== "clean").slice(0, 3))}`).toBe(0);
        expect(report.state).toBe(target.ownership === "generated-with-custom" ? "custom" : "clean");
      }
    } finally {
      await fake.stop();
    }
  }, 120_000);
});
