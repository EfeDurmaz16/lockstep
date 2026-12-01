// The cold-start journeys J06 to J11 (design-pr8.md 6.3, gate G8-14; regrade/cold-start.md, six paths).
// Each is what a stranger does on a clean machine, step by step, with what the user was told to expect.
// They are definitions only: the journey runner (run.ts) runs Lockstep CLI steps, and these also need
// host steps (pack and serve a tarball through a local registry, run the image, run the action's steps
// under env -i) and the specId of a real user spec. Until the runner runs host steps they read CANNOT
// RUN in gate G8-14; they are not in JOURNEYS, so the stage and merge tiers do not run them yet (core
// change request of stage L0). They will be red until PR 8's delivery stage (D1) lands.
import type { JourneyStep } from "./types.js";

/**
 * A step outside the Lockstep CLI. `exec` runs a host program in the work dir with `env` only (no
 * inherited environment, as `env -i`); `registry` serves `<work>/<tarball>` as package `name` from a
 * local npm registry on a real socket (the wirekit recording server's responder) and puts its URL in
 * `{registry}`; `image` runs the PR 2 image with the work dir mounted. A missing program (docker, npm)
 * makes the journey unknown, never red.
 */
export type HostStep =
  | { exec: { program: string; args: string[]; env?: Record<string, string> }; expectExit?: number; expectOut?: string; why: string }
  | { registry: { tarball: string; name: string }; why: string }
  | { image: { args: string[] }; expectExit?: number; expectOut?: string; needs: "docker"; why: string }
  /** The path (relative to work) must not exist after the previous step. */
  | { expectNoFile: string; why: string };

export type ColdStartStep = JourneyStep | HostStep;

export interface ColdStartJourney {
  id: string;
  title: string;
  /** The regrade path it closes (regrade/cold-start.md). */
  path: string;
  /** A spec id as kits.ts resolves it; "none" for a journey that starts with no spec. */
  specId: string;
  steps: ColdStartStep[];
}

/** The Lockstep CLI as the user installed it: `{lockstep}` is the installed bin, never the checkout's dist. */
const INSTALLED = "{work}/node_modules/.bin/lockstep";

export const J06: ColdStartJourney = {
  id: "J06",
  title: "install from a tarball through a local registry, then the first kit",
  path: "npm tarball",
  specId: "harbor",
  steps: [
    { exec: { program: "npm", args: ["pack", "--pack-destination", "{work}", "{repo}"] }, why: "the release tarball, as release/pack.mjs makes it" },
    { registry: { tarball: "lockstep-*.tgz", name: "lockstep" }, why: "a registry the user installs from (no network)" },
    { exec: { program: "npm", args: ["install", "lockstep", "--registry", "{registry}", "--no-audit", "--no-fund"], env: { PATH: "{node-bin}", HOME: "{work}" } }, why: "the install a stranger runs" },
    { exec: { program: INSTALLED, args: ["generate", "{base}", "--out", "{kit}"], env: { PATH: "{node-bin}", HOME: "{work}" } }, why: "the installed CLI writes a kit" },
    { exec: { program: INSTALLED, args: ["verify"], env: { PATH: "{node-bin}", HOME: "{work}" } }, expectOut: "matches|clean", why: "the drift gate is green on the fresh kit" },
  ],
};

export const J07: ColdStartJourney = {
  id: "J07",
  title: "the image: generate and verify a kit with only docker on the machine",
  path: "Docker image",
  specId: "harbor",
  steps: [
    { image: { args: ["generate", "/work/base.yaml", "--out", "/work/kit"] }, needs: "docker", why: "the image generates a kit from a mounted spec" },
    { image: { args: ["verify", "--kit", "/work/kit"] }, expectOut: "matches|clean", needs: "docker", why: "the image's own drift gate is green" },
  ],
};

export const J08: ColdStartJourney = {
  id: "J08",
  title: "the action: the fresh kit's workflow, step by step under env -i, installs the generator the kit records",
  path: "GitHub Action",
  specId: "harbor",
  steps: [
    { run: ["generate", "{base}", "--out", "{kit}"], why: "the fresh kit and its rendered workflow" },
    { registry: { tarball: "lockstep-*.tgz", name: "lockstep" }, why: "the generator version the kit records, served locally" },
    {
      exec: { program: "{node-bin}/node", args: ["{repo}/action/resolve.mjs"], env: { PATH: "{node-bin}:/usr/bin:/bin", HOME: "{work}", RUNNER_TEMP: "{work}", LOCKSTEP_INPUT_REGISTRY: "{registry}", LOCKSTEP_INPUT_WORKING_DIRECTORY: "{kit}" } },
      expectOut: "matches the kit's record",
      why: "the action reads the generator from the kit's artifact-manifest.json, installs exactly that version and checks its tree digest",
    },
    { exec: { program: "{work}/lockstep/bin/lockstep", args: ["verify"], env: { PATH: "{node-bin}:/usr/bin:/bin", HOME: "{work}" } }, why: "the step the workflow runs next ends green" },
  ],
};

export const J09: ColdStartJourney = {
  id: "J09",
  title: "init on a user's own spec: no placeholder scenario, a real next step",
  path: "init on a user's spec",
  specId: "resend",
  steps: [
    { run: ["init", "--spec", "{base}"], cwd: "work", rejectOut: "placeholder|TODO", why: "init beside a real spec" },
    { expectNoFile: "scenarios/proposed.yaml", why: "no placeholder scenario is written beside a real spec" },
    { run: ["generate"], cwd: "work", why: "the next step init printed runs" },
    { run: ["verify"], cwd: "work", expectOut: "matches|clean", why: "the kit init set up passes its drift gate" },
  ],
};

export const J10: ColdStartJourney = {
  id: "J10",
  title: "org on a company name: a report, or a dead end that names the next command",
  path: "org on a name",
  specId: "none",
  steps: [
    { run: ["org", "harbor-bench-fixture"], cwd: "work", expectExit: 0, rejectOut: "Error:|at .*\\(node:", why: "org on a name the user types; org is PR 2's command, run here, not built" },
  ],
};

export const J11: ColdStartJourney = {
  id: "J11",
  title: "recover with no spec: the user is routed, not stranded",
  path: "recover with no spec",
  specId: "none",
  steps: [
    { run: ["recover"], cwd: "work", expectExit: 2, expectOut: "lockstep (org|recover|init)", rejectOut: "at .*\\(node:", why: "with no spec, the message names the command that gets one; recover is another PR's command, run here, not built" },
  ],
};

export const COLD_START_JOURNEYS: readonly ColdStartJourney[] = [J06, J07, J08, J09, J10, J11];
