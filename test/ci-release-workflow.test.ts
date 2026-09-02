import { describe, expect, it } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import { renderReleaseWorkflow } from "../src/ci-workflow.js";

function git(dir: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
}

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
    expect(build).toContain("--verifytypes acme_api --outputjson > .artifact-proof/pyright.json");
    expect(build).toContain('VIRTUAL_ENV="$PWD/.artifact-proof/python" PATH="$PWD/.artifact-proof/python/bin:$PATH"');
    expect(build).toContain('if [ "$pyright_status" -gt 1 ]');
    expect(build).toContain('typeof s!=="number" || s<0.75');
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

  it("keeps multi-commit pushes and tags bound to earlier release authority", () => {
    expect(workflow).toContain('previous_ref="${{ github.event.before }}:release-manifest.json"');
    expect(workflow).toContain("git rev-list --first-parent --skip=1 HEAD");
    expect(workflow).toContain('candidate_manifest="$(git rev-parse "$candidate")"');
    expect(workflow).not.toContain("HEAD^:release-manifest.json");

    const dir = mkdtempSync(join(tmpdir(), "lockstep-release-history-"));
    try {
      git(dir, "init", "-q");
      git(dir, "config", "user.email", "lockstep@example.test");
      git(dir, "config", "user.name", "Lockstep Test");
      writeFileSync(join(dir, "package.json"), JSON.stringify({ version: "1.2.3" }));
      writeFileSync(join(dir, "pyproject.toml"), 'version = "1.2.3"\n');
      writeFileSync(join(dir, "CHANGELOG.md"), "## [1.2.3]\n");
      writeFileSync(join(dir, "release-manifest.json"), JSON.stringify({ version: "1.2.3", irSha256: "a".repeat(64) }));
      git(dir, "add", ".");
      git(dir, "commit", "-qm", "release 1.2.3");
      const before = git(dir, "rev-parse", "HEAD");

      writeFileSync(join(dir, "release-manifest.json"), JSON.stringify({ version: "1.2.3", irSha256: "b".repeat(64) }));
      git(dir, "commit", "-qam", "change generated IR without a version bump");
      writeFileSync(join(dir, "follow-up.txt"), "multi-commit push\n");
      git(dir, "add", ".");
      git(dir, "commit", "-qm", "follow-up");

      const parsed = parse(workflow) as { jobs: { build: { steps: Array<{ name?: string; run?: string }> } } };
      const command = parsed.jobs.build.steps.find((step) => step.name?.startsWith("Verify version"))?.run
        ?.replace("${{ github.event.before }}", before);
      expect(command).toBeDefined();

      for (const refType of ["branch", "tag"]) {
        rmSync(join(dir, ".artifact-proof"), { force: true, recursive: true });
        const result = spawnSync("bash", ["-euo", "pipefail", "-c", command!], {
          cwd: dir,
          encoding: "utf8",
          env: {
            ...process.env,
            GITHUB_BASE_REF: "main",
            GITHUB_EVENT_NAME: "push",
            GITHUB_REF_NAME: refType === "tag" ? "v1.2.3" : "main",
            GITHUB_REF_TYPE: refType,
          },
        });
        expect(result.status, `${refType}: ${result.stderr}`).not.toBe(0);
        expect(result.stderr).not.toContain("SyntaxError");
        expect(result.stderr).toContain("Error: changed IR cannot reuse the same SDK version");
      }

      writeFileSync(join(dir, "release-manifest.json"), JSON.stringify({ version: "1.2.3", irSha256: "b".repeat(64), generatedSha256: "c".repeat(64) }));
      git(dir, "commit", "-qam", "change generated bytes without a version bump");
      const bytesOnly = spawnSync("bash", ["-euo", "pipefail", "-c", command!], {
        cwd: dir,
        encoding: "utf8",
        env: { ...process.env, GITHUB_BASE_REF: "main", GITHUB_EVENT_NAME: "push", GITHUB_REF_NAME: "v1.2.3", GITHUB_REF_TYPE: "tag" },
      });
      expect(bytesOnly.status).not.toBe(0);
      expect(bytesOnly.stderr).toContain("Error: changed generated bytes cannot reuse the same SDK version");

      writeFileSync(join(dir, "package.json"), JSON.stringify({ version: "1.2.4" }));
      writeFileSync(join(dir, "pyproject.toml"), 'version = "1.2.4"\n');
      writeFileSync(join(dir, "CHANGELOG.md"), "## [1.2.4]\n## [1.2.3]\n");
      writeFileSync(join(dir, "release-manifest.json"), JSON.stringify({ version: "1.2.4", irSha256: "b".repeat(64), generatedSha256: "d".repeat(64) }));
      git(dir, "commit", "-qam", "release 1.2.4");
      const bumped = spawnSync("bash", ["-euo", "pipefail", "-c", command!], {
        cwd: dir,
        encoding: "utf8",
        env: { ...process.env, GITHUB_BASE_REF: "main", GITHUB_EVENT_NAME: "push", GITHUB_REF_NAME: "v1.2.4", GITHUB_REF_TYPE: "tag" },
      });
      expect(bumped.status, bumped.stderr).toBe(0);
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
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
