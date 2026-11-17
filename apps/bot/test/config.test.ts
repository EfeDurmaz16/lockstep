import { describe, expect, it } from "vitest";
import { parseInstallationsConfig, parseInstallationsJson, roleOf } from "../src/config.js";
import { exampleConfig } from "./fixtures.js";

const base = () => ({
  version: 1,
  installations: [
    {
      installationId: 4242,
      account: "acme",
      spec: { repo: "acme/api", paths: ["openapi.yaml"] },
      workflows: { pullRequest: "lockstep-pr.yml", fleet: "lockstep-fleet.yml" },
      sdks: [{ repo: "acme/sdk-typescript", workflow: "lockstep.yml" }],
      docs: [],
    },
  ],
});

type Mutable = ReturnType<typeof base>;

function errorsFor(mutate: (config: Mutable & Record<string, unknown>) => void): string[] {
  const config = base() as Mutable & Record<string, unknown>;
  mutate(config);
  const result = parseInstallationsConfig(config);
  return result.ok ? [] : result.errors;
}

function first(config: Mutable): Record<string, unknown> {
  return config.installations[0] as unknown as Record<string, unknown>;
}

describe("installation config", () => {
  it("parses the shipped example and fills defaults", () => {
    const config = exampleConfig();
    expect(config.installations).toHaveLength(1);
    const parsed = parseInstallationsConfig(base());
    expect(parsed.ok && parsed.config.installations[0]).toMatchObject({ forkPullRequests: "deny", schedule: false, spec: { branch: null } });
  });

  it("names repositories by role and denies the rest", () => {
    const config = exampleConfig().installations[0]!;
    expect(roleOf(config, "ACME/API")?.role).toBe("spec");
    expect(roleOf(config, "acme/sdk-python")?.role).toBe("sdk");
    expect(roleOf(config, "acme/docs")?.role).toBe("docs");
    expect(roleOf(config, "acme/internal-tools")).toBeNull();
  });

  const cases: [string, (config: Mutable & Record<string, unknown>) => void, string][] = [
    ["a repository owned by another account", (c) => { first(c).sdks = [{ repo: "evil/sdk", workflow: "lockstep.yml" }]; }, "not owned by account acme"],
    ["the spec repo listed again as an SDK", (c) => { first(c).sdks = [{ repo: "acme/api", workflow: "lockstep.yml" }]; }, "listed more than once"],
    ["an unknown key (a typo must not silently disable a rule)", (c) => { first(c).forkPullRequest = "allow"; }, 'unknown key "forkPullRequest"'],
    ["a workflow path instead of a file name", (c) => { first(c).sdks = [{ repo: "acme/sdk", workflow: "../../evil.yml" }]; }, "workflow file name"],
    ["a spec path that climbs out of the repository", (c) => { (first(c).spec as Record<string, unknown>).paths = ["../secrets.yaml"]; }, "relative path inside the repository"],
    ["schedule without a fleet workflow", (c) => { first(c).schedule = true; first(c).workflows = { pullRequest: "lockstep-pr.yml" }; }, "schedule: needs workflows.fleet"],
    ["the same installation twice", (c) => { c.installations.push(c.installations[0]!); }, "appears twice"],
    ["a missing version", (c) => { (c as Record<string, unknown>).version = undefined; }, "config.version: must be 1"],
    ["a non-integer installation id", (c) => { first(c).installationId = "4242"; }, "installationId: must be a positive integer"],
  ];

  for (const [name, mutate, message] of cases) {
    it(`rejects ${name}`, () => {
      expect(errorsFor(mutate).join("\n")).toContain(message);
    });
  }

  it("rejects text that is not JSON", () => {
    expect(parseInstallationsJson("{installations:")).toEqual({ ok: false, errors: ["config: not valid JSON"] });
  });
});
