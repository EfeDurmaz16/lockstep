// Red test (rv-review, finding R5): the lockstep.fleet/v1 view must not say less than the process says.
// (a) A typed source that cannot be read is skipped: runFleet returns 2 (fleet.ts, "An unread source makes the run
//     incomplete"), yet fleet.json says verdict "no-drift" and exit 0, because toFleetV1 and judgedExit never see
//     inventory.skipped and report.limits.complete stays true.
// (b) docs/fleet.md: a source that is not judged means `fleet` "cannot say "no drift" while it is in the run" (main's
//     src/routes/fleet.ts made that "cannot-judge"). With the opaque Harbor SDK in the run the view says "no-drift".
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { runFleet } from "../src/commands/fleet.js";
import { createRuntimeContext } from "../src/runtime/index.js";
import { CORE } from "./fixtures/org-judged/core/harbor.js";

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});
const temp = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  scratch.push(dir);
  return dir;
};

interface View { summary: { verdict: string; exit: number; reason: string }; findings: Array<{ kind: string; surfaces: string[]; title: string }> }

async function fleet(sources: string[]): Promise<{ code: number; view: View }> {
  const out = temp("lockstep-rv-view-out-");
  const runtime = createRuntimeContext({ processEnv: {}, cwd: temp("lockstep-rv-view-cwd-"), cacheDir: temp("lockstep-rv-view-cache-"), now: () => new Date("2026-12-06T12:00:00Z") });
  const argv = [...sources, "--spec", join(CORE, "spec/harbor.yaml"), "--no-registry", "--json", "--out", out];
  const code = await runFleet(argv, runtime, { out: () => undefined, err: () => undefined });
  return { code, view: JSON.parse(readFileSync(join(out, "fleet.json"), "utf8")) as View };
}

describe("fleet view summary against the process exit", () => {
  it("does not say no-drift, exit 0, when a typed source was skipped and the process exits 2", async () => {
    const { code, view } = await fleet([`node=${join(CORE, "sdks/node")}`, `python=${join(CORE, "sdks/python")}`, `gone=${join(CORE, "sdks/does-not-exist")}`]);
    expect(code).toBe(2);
    expect(view.summary.exit).toBe(code);
    expect(view.summary.verdict).toBe("cannot-judge");
    // The view names the source it could not read, as it names a source it could not judge.
    expect(view.findings.filter((row) => row.kind === "not-judged").map((row) => row.surfaces)).toEqual([["local/gone"]]);
    expect(view.findings.find((row) => row.kind === "not-judged")?.title).toMatch(/does-not-exist could not be read/);
  }, 120_000);

  it("does not say no-drift while a source that is not judged is in the run (docs/fleet.md)", async () => {
    const { view } = await fleet([`node=${join(CORE, "sdks/node")}`, `python=${join(CORE, "sdks/python")}`, `opaque=${join(CORE, "sdks/opaque")}`]);
    expect(view.summary.verdict).not.toBe("no-drift");
    expect(view.summary.exit).toBe(2);
    expect(view.summary.reason).toMatch(/opaque could not be judged/);
  }, 120_000);
});
