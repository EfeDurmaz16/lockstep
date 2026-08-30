import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { renderReleaseWorkflow } from "../src/ci-workflow.js";

describe("generated release workflow", () => {
  const workflow = renderReleaseWorkflow({
    publish: {
      version: "1.2.3",
      repository: "https://github.com/acme/sdk",
      npm: { name: "@acme/api", access: "public", bin: "acme" },
      pypi: { distribution: "acme-api", import: "acme_api" },
    },
  });

  it("builds and proves artifacts without a credential or installed Lockstep CLI", () => {
    const build = workflow.slice(workflow.indexOf("  build:"), workflow.indexOf("  npm-publish:"));
    expect(build).toContain("permissions:\n      contents: read");
    expect(build).not.toContain("id-token: write");
    expect(build).not.toContain("NODE_AUTH_TOKEN");
    expect(build).not.toMatch(/run: lockstep\b/);
    expect(build).toContain("npm install --ignore-scripts --no-audit --no-fund");
    expect(build).not.toContain("npm run artifact:proof");
    expect(build).not.toContain("npm run artifact:pack");
    expect(build).toContain("npm pack --dry-run --json");
    expect(build.match(/^\s*npm pack.*$/gm)?.every((line) => line.includes("--ignore-scripts"))).toBe(true);
    expect(build).toContain("python -m build --wheel --sdist");
    expect(build).toContain("quickstart.mjs --check");
    expect(build).toContain("--verifytypes acme_api --ignoreexternal --outputjson > .artifact-proof/pyright.json");
    expect(build).toContain('VIRTUAL_ENV="$PWD/.artifact-proof/python" PATH="$PWD/.artifact-proof/python/bin:$PATH"');
    expect(build).toContain('if [ "$pyright_status" -gt 1 ]');
    expect(build).toContain("s!==1");
    expect(build).toContain("tests/typecheck.py --outputjson > .artifact-proof/pyright-consumer.json");
    expect(build).toContain("strict installed wheel consumer was not checked cleanly");
    expect(build).toContain("tests/typecheck.py --outputjson > .artifact-proof/pyright-consumer-sdist.json");
    expect(build).toContain("fetch-depth: 0");
    expect(build).toContain("previous-release-manifest.json");
    expect(build).toContain("git cat-file -e \"$previous_ref\"");
    expect(build).toContain(".lockstep-initial-release.json");
    expect(build).toContain('"initialRelease":true');
    expect(build).toContain("initial release attestation must bind this version and IR SHA-256");
    expect(build).not.toContain("|| true");
    expect(build).not.toContain("release-history.json");
    expect(build).toContain("name: release-dists-${{ github.sha }}");
  });

  it("uses maintained action majors and immutable handoff to isolated publishers", () => {
    expect(() => parse(workflow)).not.toThrow();
    expect(workflow).toContain("actions/checkout@v7");
    expect(workflow).toContain("actions/setup-node@v7");
    expect(workflow).toContain("actions/setup-python@v6");
    expect(workflow).toContain("actions/upload-artifact@v7");
    expect(workflow.match(/actions\/download-artifact@v7/g)).toHaveLength(2);
    expect(workflow.match(/id-token: write/g)).toHaveLength(2);
    expect(workflow).toContain("pypa/gh-action-pypi-publish@release/v1");
    expect(workflow).toContain("npm publish");
    expect(workflow).not.toContain("secrets.");
    const publishers = workflow.slice(workflow.indexOf("  npm-publish:"));
    expect(publishers).not.toContain("actions/checkout");
    expect(publishers).not.toContain("npm pack");
    expect(publishers).not.toContain("python -m build");
  });

  it("refuses a workflow without explicit release authority", () => {
    expect(() => renderReleaseWorkflow({ publish: {} })).toThrow(/SDK version/);
  });

  it("keeps partial publish identity verify-only until full authority exists", () => {
    const partial = renderReleaseWorkflow({
      publish: { npm: { name: "acme" }, pypi: { distribution: "acme" } },
      version: "1.0.0",
      names: { npm: "acme", npmBin: "acme", pythonDistribution: "acme", pythonImport: "acme" },
    });
    expect(partial).toContain("  build:");
    expect(partial).not.toContain("  npm-publish:");
    expect(partial).not.toContain("  pypi-publish:");
  });
});
