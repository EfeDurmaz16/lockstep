// The journey runner on a stand-in CLI (a 30-line Node script that writes a kit and plays verify),
// so each step rule is proven without the real generator: exit and output checks, the printed fix,
// expectNoDiff, and an edit that does not apply being unknown, never red. The real journeys run on
// Harbor in the stage and merge tiers and in bench replay.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { benchEnv } from "../core/paths.js";
import { JOURNEYS } from "../journeys/defs.js";
import { printedFix, runJourney } from "../journeys/run.js";
import type { Journey } from "../journeys/types.js";

const root = mkdtempSync(join(tmpdir(), "journey-test-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

// generate <spec> --out <dir> writes kit/a.txt (and a counter when GROW is set in the spec);
// generate with no args rewrites ./a.txt; verify fails when a.txt was edited, and prints a fix.
const FAKE = `
const fs = require("node:fs"); const path = require("node:path");
const [cmd, ...rest] = process.argv.slice(2);
if (cmd === "generate") {
  const at = rest.indexOf("--out");
  const out = at >= 0 ? rest[at + 1] : ".";
  const spec = at >= 0 ? rest[0] : "spec.yaml";
  fs.mkdirSync(out, { recursive: true });
  if (at >= 0) fs.copyFileSync(spec, path.join(out, "spec.yaml"));
  const text = fs.readFileSync(path.join(out, "spec.yaml"), "utf8");
  fs.writeFileSync(path.join(out, "a.txt"), "generated\\n");
  if (text.includes("GROW")) fs.writeFileSync(path.join(out, "n.txt"), String(Date.now()));
  console.log("wrote kit"); process.exit(0);
}
if (cmd === "verify") {
  if (fs.readFileSync("a.txt", "utf8") !== "generated\\n") { console.log("a.txt edited\\n\\nfix:\\n  lockstep generate"); process.exit(1); }
  console.log("verify: kit matches"); process.exit(0);
}
console.log("unknown command " + cmd); process.exit(2);
`;
const cli = join(root, "fake-cli.cjs");
writeFileSync(cli, FAKE);
const cacheDir = join(root, "cache");
mkdirSync(cacheDir, { recursive: true });
const env = { ...benchEnv({ cacheDir, lockstepCli: cli }) };
const spec = (text: string): string => {
  const file = join(root, `spec-${Math.random().toString(16).slice(2)}.yaml`);
  writeFileSync(file, text);
  return `file:${file}`;
};

describe("journey runner", () => {
  it("passes a journey whose every step holds, and follows the printed fix", async () => {
    const journey: Journey = {
      id: "T1",
      title: "fake loop",
      specId: spec("openapi: 3.0.0\n"),
      steps: [
        { run: ["generate", "{base}", "--out", "{kit}"], why: "kit" },
        { editSpec: { file: "kit/a.txt", find: "generated", replace: "edited" }, why: "hand edit" },
        { run: ["verify"], cwd: "kit", expectExit: 1, expectOut: "edited", why: "caught" },
        { followPrintedFix: true, expectExit: 0, why: "fix" },
        { run: ["verify"], cwd: "kit", expectOut: "matches", why: "green" },
      ],
    };
    const result = await runJourney(journey, env);
    expect(result.status).toBe("pass");
    expect(result.steps.map((step) => step.ok)).toEqual([true, true, true, true, true]);
  });

  it("is red at the first step whose exit or output is not what the user was told", async () => {
    const journey: Journey = {
      id: "T2",
      title: "fake red",
      specId: spec("openapi: 3.0.0\n"),
      steps: [
        { run: ["generate", "{base}", "--out", "{kit}"], why: "kit" },
        { run: ["publish"], why: "a command the build does not have" },
        { run: ["verify"], cwd: "kit", why: "never reached" },
      ],
    };
    const result = await runJourney(journey, env);
    expect(result.status).toBe("fail");
    expect(result.failedStep).toBe(2);
    expect(result.steps).toHaveLength(2);
  });

  it("expectNoDiff is red when the step before it changed the kit, green when it did not", async () => {
    const noDiff = (text: string, id: string): Journey => ({
      id,
      title: "regenerate",
      specId: spec(text),
      steps: [
        { run: ["generate", "{base}", "--out", "{kit}"], why: "kit" },
        { run: ["generate"], cwd: "kit", why: "again" },
        { expectNoDiff: "kit", why: "same bytes" },
      ],
    });
    expect((await runJourney(noDiff("openapi: 3.0.0\n", "T3"), env)).status).toBe("pass");
    const grows = await runJourney(noDiff("openapi: 3.0.0\n# GROW\n", "T4"), env);
    expect(grows.status).toBe("fail");
    expect(grows.failedStep).toBe(3);
  });

  it("an edit that does not apply is an instrument error (unknown), not a product verdict", async () => {
    const journey: Journey = { id: "T5", title: "bad edit", specId: spec("openapi: 3.0.0\n"), steps: [{ editSpec: { file: "base.yaml", find: "not there", replace: "x" }, why: "edit" }] };
    expect((await runJourney(journey, env)).status).toBe("unknown");
  });

  it("reads the fix a CLI prints", () => {
    expect(printedFix("verify: drifted\n\nfix:\n  lockstep generate\n")).toEqual(["generate"]);
    expect(printedFix("Next: run lockstep generate. It rebuilds the kit.")).toEqual(["generate"]);
    expect(printedFix("nothing to do")).toBeUndefined();
  });

  it("defines J01 to J05 on Harbor, and J03 is the release loop of PLAN section 10", () => {
    expect(JOURNEYS.map((journey) => journey.id)).toEqual(["J01", "J02", "J03", "J04", "J05"]);
    for (const journey of JOURNEYS) expect(journey.specId).toBe("harbor");
    const j03 = JOURNEYS.find((journey) => journey.id === "J03")!;
    const commands = j03.steps.flatMap((step) => ("run" in step ? [step.run[0]] : []));
    expect(commands).toEqual(["generate", "bump", "generate", "verify", "artifact-proof", "generate"]);
  });
});
