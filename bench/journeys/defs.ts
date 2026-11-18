// The five stranger journeys (design 4.6, tiers 7.5: J01 and J05 at stage, J01 to J05 at merge).
// Each names what the user was told to expect at every step; the first step that does not hold makes
// the journey red. All run on Harbor, the house fixture, so they are fast and their spec edits are
// exact strings (a missing find string is an instrument error, reported as unknown).
import type { Journey } from "./types.js";

/** The Customer schema's last property in examples/harbor/openapi.yaml, followed by the next schema. */
const CUSTOMER_TAIL = "        created_at: { type: string }\n    NewCustomer:";

export const J01: Journey = {
  id: "J01",
  title: "first kit: inspect, generate, the drift gate is green, the sampled checks pass",
  specId: "harbor",
  steps: [
    { run: ["inspect", "{base}"], why: "inspect reads the spec a stranger brings" },
    { run: ["generate", "{base}", "--out", "{kit}"], why: "generate writes the kit" },
    { run: ["verify"], cwd: "kit", expectOut: "matches", why: "a kit nobody touched passes its own drift gate" },
    { run: ["check", "{base}"], expectOut: "Result: PASS", why: "the sampled checks pass on the house fixture" },
  ],
};

export const J02: Journey = {
  id: "J02",
  title: "regenerate with nothing changed: no file changes and verify stays green",
  specId: "harbor",
  steps: [
    { run: ["generate", "{base}", "--out", "{kit}"], why: "the first kit" },
    { run: ["generate"], cwd: "kit", why: "a bare generate inside the kit, as the kit docs say" },
    { expectNoDiff: "kit", why: "a second generate with no input change writes the same bytes" },
    { run: ["verify"], cwd: "kit", expectOut: "matches", why: "the drift gate is still green" },
  ],
};

export const J03: Journey = {
  id: "J03",
  title: "release after a spec change: v1 kit, v2 spec, bump --write, generate, verify, release dry run",
  specId: "harbor",
  steps: [
    { run: ["generate", "{base}", "--out", "{kit}"], why: "the v1 kit (spec inside the kit, the default layout)" },
    { copy: { from: "kit/release-manifest.json", to: "v1-release-manifest.json" }, why: "keep the v1 release record for the proof" },
    { editSpec: { file: "kit/openapi.yaml", find: CUSTOMER_TAIL, replace: "        created_at: { type: string }\n        tier: { type: string, nullable: true }\n    NewCustomer:" }, why: "an additive change: Customer gains a field" },
    { run: ["bump", "--base-spec", "{base}", "--write"], cwd: "kit", expectOut: "0\\.1\\.0 -> 0\\.1\\.1", why: "bump names the release and writes it" },
    { run: ["generate"], cwd: "kit", why: "the documented next step after bump" },
    { run: ["verify"], cwd: "kit", expectOut: "matches", why: "the kit made the documented way passes its drift gate" },
    { run: ["artifact-proof", ".", "--previous-manifest", "{work}/v1-release-manifest.json"], cwd: "kit", expectOut: "PASS artifact proof", needs: "python-build", why: "the release dry run passes" },
    { run: ["generate"], cwd: "kit", why: "a second generate after the release" },
    { expectNoDiff: "kit", why: "the release state converges: the second generate writes nothing" },
  ],
};

export const J04: Journey = {
  id: "J04",
  title: "a breaking change is named, versioned and mapped to files before release",
  specId: "harbor",
  steps: [
    { run: ["generate", "{base}", "--out", "{kit}"], why: "the kit at v1" },
    { copy: { from: "base.yaml", to: "v2.yaml" }, why: "the next spec" },
    { editSpec: { file: "v2.yaml", find: `        phone: { type: string, nullable: true }\n${CUSTOMER_TAIL}`, replace: CUSTOMER_TAIL }, why: "a breaking change: a response field goes away" },
    { run: ["diff", "{base}", "{work}/v2.yaml"], expectOut: "breaking[\\s\\S]*Customer\\.phone", why: "diff names the removed field as breaking" },
    { run: ["bump", "{work}/v2.yaml", "--base-spec", "{base}", "--kit", "{kit}"], expectOut: "0\\.1\\.0 -> 0\\.2\\.0", why: "below 1.0 a breaking change moves the minor" },
    { run: ["regenerate", "{base}", "{work}/v2.yaml"], expectOut: "sdk", why: "regenerate lists the SDK files that change" },
  ],
};

export const J05: Journey = {
  id: "J05",
  title: "the drift gate catches a hand edit and the fix it prints makes it green",
  specId: "harbor",
  steps: [
    { run: ["generate", "{base}", "--out", "{kit}"], why: "the kit" },
    { editSpec: { file: "kit/README.md", find: "\n", replace: "\nA hand edit.\n" }, why: "someone edits a generated file by hand" },
    { run: ["verify"], cwd: "kit", expectExit: 1, expectOut: "edited", why: "verify names the edited file" },
    { followPrintedFix: true, expectExit: 0, why: "the command verify printed as the fix runs" },
    { run: ["verify"], cwd: "kit", expectOut: "matches", why: "after the printed fix the gate is green" },
  ],
};

export const JOURNEYS: readonly Journey[] = [J01, J02, J03, J04, J05];

export function journeyById(id: string): Journey | undefined {
  return JOURNEYS.find((journey) => journey.id === id);
}
