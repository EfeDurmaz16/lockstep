import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { specView, viewKit } from "./helpers/kit-gen.js";
import { writeGenerated } from "../src/write.js";
import { engineCheck } from "./helpers/engine-check.js";
import { loadProjectFile } from "../src/project.js";
import { renderReleaseWorkflow } from "../src/ci-workflow.js";
import { renderCanonicalNpmScript } from "../src/canonical-npm.js";
import { packageNames } from "../src/package-artifacts.js";
import { installPlan } from "../src/surfaces/mcp/install.js";
import type { KitIdentity } from "../src/client/model.js";

type ContractIdentity = Pick<KitIdentity, "bins" | "packages" | "credentialEnv" | "baseUrlEnv">;

/** The packed-kit CLI and MCP jobs the contract renderers add to the kit workflow (campaign 2 PR 7), for an unpublished kit. */
function agentSurfaces(files: Record<string, string>) {
  const identity = { ...(JSON.parse(files["surface-contract.json"]!) as { identity: ContractIdentity }).identity, extraCredentialEnv: {} };
  return { identity, plan: installPlan(identity, { npm: false, pypi: false }), renderers: { cli: "contract", mcp: "contract" } };
}

const specPath = resolve("test/fixtures/kit-cold.yaml");
const specText = readFileSync(specPath, "utf8");
const sow = readFileSync(resolve("docs/gtm/sow.md"), "utf8");

describe("kit deliverable", () => {
  it("writes a self-owned folder from a cold spec and a stranger can regenerate", async () => {
    const ir = specView(specPath, specText);
    const first = viewKit(ir, { specText }).files;
    expect(first["openapi.yaml"]).toContain("Cold Notes");
    expect(first["lockstep.yaml"]).toContain("spec: ./openapi.yaml");
    expect(first["lockstep.yaml"]).toContain("out: .");
    // The kit's nightly job reads the kit's own variables (surface-contract.json identity).
    const identity = (JSON.parse(first["surface-contract.json"]!) as { identity: { credentialEnv: string; baseUrlEnv: string } }).identity;
    expect(first["ci/lockstep.yml"]).toBe(renderReleaseWorkflow({ publish: {}, names: packageNames(ir), version: "0.1.0", auth: (ir.authScheme?.kind ?? ir.auth) !== "none", credentialEnv: identity.credentialEnv, baseUrlEnv: identity.baseUrlEnv, agentSurfaces: agentSurfaces(first) }));
    expect(first["ci/canonicalize-npm.mjs"]).toBe(renderCanonicalNpmScript());
    // Maintainer mechanics live beside the user README, never inside it.
    expect(first["MAINTAINING.md"]).toContain("## Ownership");
    expect(first["MAINTAINING.md"]).toContain("You own this folder");
    expect(first["MAINTAINING.md"]).toContain("lockstep generate");
    expect(first["MAINTAINING.md"]).toContain("lockstep check");
    expect(first["MAINTAINING.md"]).toContain("lockstep diff --observe");
    expect(first["MAINTAINING.md"]).toContain("lockstep audit");
    expect(first["MAINTAINING.md"]).toContain("does not claim to beat a hand-written SDK");
    expect(first["README.md"]).not.toMatch(/\blockstep (generate|check|publish|audit)\b/);
    // The contract README (design-pr7 5.11) links the maintainers' page under Contributing.
    expect(first["README.md"]).toContain("[MAINTAINING.md](MAINTAINING.md) is for the team that owns it");
    expect(first["README.md"]).not.toMatch(/beats the (vendor|hand-written)/i);
    expect(first["AGENTS.md"]).toContain("lockstep diff --observe");
    // Both SDKs offer the operation: the surface contract names its TypeScript and Python methods (sdk.ts and sdk.py
    // are re-export files now, design-pr6 decision 13).
    type Contract = { operations: { operationId: string; names: { ts?: { path: string[] }; python?: { path: string[] } } }[] };
    const methodsOf = (files: Record<string, string>, operationId: string) => {
      const op = (JSON.parse(files["surface-contract.json"] ?? "{}") as Contract).operations.find((row) => row.operationId === operationId);
      return { ts: op?.names.ts?.path.length ?? 0, python: op?.names.python?.path.length ?? 0 };
    };
    expect(methodsOf(first, "listNotes")).toEqual({ ts: 2, python: 2 });

    const dir = mkdtempSync(join(tmpdir(), "lockstep-kit-"));
    writeGenerated(dir, first);
    const project = loadProjectFile(join(dir, "lockstep.yaml"));
    expect(project.spec).toBe(join(dir, "openapi.yaml"));
    expect(project.generateOut).toBe(dir);

    const copied = readFileSync(join(dir, "openapi.yaml"), "utf8");
    const again = viewKit(specView(join(dir, "openapi.yaml"), copied), { specText: copied }).files;
    expect(methodsOf(again, "getNote")).toEqual({ ts: 2, python: 2 });
    expect(again["ci/lockstep.yml"]).toBe(first["ci/lockstep.yml"]);

    const report = await engineCheck(join(dir, "openapi.yaml"));
    expect(report.ok, report.failures.join("\n") || report.text).toBe(true);
  }, 120_000);

  it("keeps a correct Harbor kit green after the kit files are added", async () => {
    const harborPath = resolve("examples/harbor/openapi.yaml");
    const harborText = readFileSync(harborPath, "utf8");
    const harbor = specView(harborPath, harborText);
    const files = viewKit(harbor).files;
    expect(files["ci/lockstep.yml"]).toBe(renderReleaseWorkflow({ publish: {}, names: packageNames(harbor), version: "0.1.0", auth: true, credentialEnv: "HARBOR_API_KEY", baseUrlEnv: "HARBOR_BASE_URL", agentSurfaces: agentSurfaces(files) }));
    expect(files["openapi.yaml"]).toBeUndefined();
    expect(files["MAINTAINING.md"]).toContain("You own this folder");
    const report = await engineCheck(harborPath);
    expect(report.ok, report.failures.join("\n") || report.text).toBe(true);
  }, 120_000);

  it("keeps public copy honest about M3C and the panel", () => {
    const readme = readFileSync(resolve("README.md"), "utf8");
    const limits = readFileSync(resolve("docs/limitations.md"), "utf8");
    const site = readFileSync(resolve("apps/web/index.html"), "utf8");
    expect(readme).toContain("M3C");
    expect(readme).toContain("We do not claim we beat a hand-written vendor SDK");
    expect(limits).toContain("24/24");
    expect(limits).toContain("23/23");
    expect(limits).toContain("51/51");
    expect(limits).toContain("7/10");
    expect(limits).toContain("31 to 100");
    expect(limits).toContain("blind panel still ships the vendor");
    expect(limits).toContain("2/13");
    expect(readme).toContain("2/13");
    expect(site).toContain("M3C");
    expect(site).toContain("23/23");
    expect(site).toContain("51/51");
    expect(site).toContain("does not claim to beat a hand-written SDK");
  });

  it("promises the kit and maintenance loop in the SOW, not a taste win", () => {
    expect(sow).toContain("lockstep generate");
    expect(sow).toContain("lockstep check");
    expect(sow).toContain("diff --observe");
    expect(sow).toContain("Regenerate plus conformance plus drift");
    expect(sow).toContain("24/24");
    expect(sow).toContain("23/23");
    expect(sow).toContain("51/51");
    expect(sow).toContain("Nothing in the folder requires calling us");
    expect(sow).toContain("A hosted control plane");
    expect(sow).toMatch(/Out of scope[\s\S]*A claim that the kit beats a hand-written vendor SDK/);
    expect(sow).not.toMatch(/we beat|beats Stripe|better than the vendor/i);
  });
});
