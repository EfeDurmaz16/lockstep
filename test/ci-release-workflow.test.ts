import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { renderReleaseWorkflow } from "../src/ci-workflow.js";
import { ARTIFACT_NODE_VERSION, ARTIFACT_NPM_VERSION } from "../src/artifact-toolchain.js";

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
    expect(build).toContain(`node-version: "${ARTIFACT_NODE_VERSION}"`);
    expect(build).toContain(`npm install --global --ignore-scripts --no-audit --no-fund npm@${ARTIFACT_NPM_VERSION}`);
    expect(build).toContain(`test "$(npm --version)" = "${ARTIFACT_NPM_VERSION}"`);
    expect(build).toContain("npm install --ignore-scripts --no-audit --no-fund");
    expect(build).not.toContain("npm run artifact:proof");
    expect(build).not.toContain("npm run artifact:pack");
    expect(build).toContain("npm pack --dry-run --json");
    expect(build.match(/^\s*npm pack.*$/gm)?.every((line) => line.includes("--ignore-scripts"))).toBe(true);
    expect(build).toContain("node ci/canonicalize-npm.mjs release/npm/*.tgz");
    expect(build).toContain("node ci/canonicalize-npm.mjs .artifact-proof/repro/npm/*.tgz");
    expect(build).toContain("final npm tarball contents differ from release manifest");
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

  it("pins every third-party action to an immutable commit with a readable version", () => {
    expect(() => parse(workflow)).not.toThrow();
    const actionLines = workflow.match(/^\s*-?\s*uses:\s+\S+.*$/gm) ?? [];
    expect(actionLines.length).toBeGreaterThan(0);
    for (const line of actionLines) {
      expect(line).toMatch(/uses:\s+[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+@[a-f0-9]{40}\s+#\s+v\d+\.\d+\.\d+$/);
    }
    expect(workflow).not.toMatch(/uses:\s+\S+@(v\d|release\/|main\b|master\b)/);
    expect(workflow).toContain("actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1");
    expect(workflow).toContain("actions/setup-node@820762786026740c76f36085b0efc47a31fe5020 # v7.0.0");
    expect(workflow).toContain("actions/setup-python@5fda3b95a4ea91299a34e894583c3862153e4b97 # v7.0.0");
    expect(workflow).toContain("actions/upload-artifact@043fb46d1a93c77aae656e7c1c64a875d1fc6a0a # v7.0.1");
    expect(workflow.match(/actions\/download-artifact@3e5f45b2cfb9172054b4087a40e8e0b5a5461e7c # v8\.0\.1/g)).toHaveLength(4);
    expect(workflow.match(/id-token: write/g)).toHaveLength(2);
    expect(workflow).toContain("pypa/gh-action-pypi-publish@dc37677b2e1c63e2034f94d8a5b11f265b73ba33 # v1.14.2");
    expect(workflow).toContain("npm publish");
    expect(workflow).not.toContain("secrets.");
    const publishers = workflow.slice(workflow.indexOf("  npm-publish:"));
    expect(publishers).not.toContain("actions/checkout");
    expect(publishers).not.toContain("npm pack");
    expect(publishers).not.toContain("python -m build");
  });

  it("verifies the supported runtime floors and current runtimes without credentials", () => {
    const parsed = parse(workflow) as {
      jobs: Record<string, {
        needs?: string | string[];
        permissions?: Record<string, string>;
        strategy?: { matrix?: Record<string, string[]> };
      }>;
    };
    expect(parsed.jobs["node-runtime"]?.strategy?.matrix?.node).toEqual(["22", "26"]);
    expect(parsed.jobs["python-runtime"]?.strategy?.matrix?.python).toEqual(["3.9", "3.14"]);
    for (const name of ["node-runtime", "python-runtime"]) {
      expect(parsed.jobs[name]?.needs).toBe("build");
      expect(parsed.jobs[name]?.permissions).toEqual({ contents: "read" });
    }
    const runtimeJobs = workflow.slice(workflow.indexOf("  node-runtime:"), workflow.indexOf("  npm-publish:"));
    expect(runtimeJobs).toContain("sha256sum --check SHA256SUMS");
    expect(runtimeJobs).toContain("./release/npm/*.tgz");
    expect(runtimeJobs).toContain("release/pypi/*.whl");
    expect(runtimeJobs).toContain("release/pypi/*.tar.gz");
    expect(runtimeJobs).not.toContain("id-token: write");
    expect(runtimeJobs).not.toContain("secrets.");
    expect(runtimeJobs).not.toContain("npm pack");
    expect(runtimeJobs).not.toContain("python -m build");
    expect(parsed.jobs["npm-publish"]?.needs).toEqual(["build", "node-runtime", "python-runtime"]);
    expect(parsed.jobs["pypi-publish"]?.needs).toEqual(["build", "node-runtime", "python-runtime"]);
  });

  it("uses the generated Python floor instead of silently widening support", () => {
    const custom = renderReleaseWorkflow({
      publish: { version: "1.0.0", repository: "https://github.com/acme/sdk" },
      names: { npm: "acme", npmBin: "acme", pythonDistribution: "acme", pythonImport: "acme" },
      pythonFloor: "3.10",
      pythonVersion: "3.14",
    });
    const parsed = parse(custom) as { jobs: Record<string, { strategy?: { matrix?: Record<string, string[]> } }> };
    expect(parsed.jobs["python-runtime"]?.strategy?.matrix?.python).toEqual(["3.10", "3.14"]);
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
