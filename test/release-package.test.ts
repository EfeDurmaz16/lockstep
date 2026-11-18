import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { BIN_NAME, BIN_PATH, PACKAGE_NAME, startCommand } from "../src/product.js";
import { changelogHasVersion, checkLicenses, checkManifest, checkPackedFiles, licenseAllowed, readManifest, REQUIRED_PACKED_FILES } from "../src/release-package.js";

const ROOT = resolve(".");

function failedIds(checks: Array<{ id: string; status: string }>): string[] {
  return checks.filter((row) => row.status === "failed").map((row) => row.id);
}

describe("release package", () => {
  it("names the package and its command from src/product.ts", () => {
    const pkg = JSON.parse(readFileSync(resolve("package.json"), "utf8")) as { name: string; bin: Record<string, string> };
    expect(pkg.name).toBe(PACKAGE_NAME);
    expect(pkg.bin).toEqual({ [BIN_NAME]: BIN_PATH });
  });

  it("passes every manifest check on this checkout", () => {
    const checks = checkManifest(ROOT);
    expect(failedIds(checks), JSON.stringify(checks, null, 2)).toEqual([]);
  });

  it("fails a manifest that is private again", () => {
    expect(failedIds(checkManifest(ROOT, { ...readManifest(ROOT), private: true }))).toEqual(["manifest.public"]);
  });

  it("fails a manifest without exports, which would make every internal file API", () => {
    const { exports: _dropped, ...pkg } = readManifest(ROOT);
    void _dropped;
    expect(failedIds(checkManifest(ROOT, pkg))).toEqual(["manifest.exports"]);
  });

  it("fails a manifest that stops shipping examples/github", () => {
    const pkg = readManifest(ROOT);
    const files = (pkg.files as string[]).filter((entry) => entry !== "examples/github");
    expect(failedIds(checkManifest(ROOT, { ...pkg, files }))).toEqual(["manifest.files"]);
  });

  it("fails a renamed package until package.json follows src/product.ts", () => {
    expect(failedIds(checkManifest(ROOT, { ...readManifest(ROOT), name: "renamed" }))).toEqual(["manifest.identity"]);
  });

  it("fails a version that has no CHANGELOG heading", () => {
    expect(failedIds(checkManifest(ROOT, { ...readManifest(ROOT), version: "9.9.9" }))).toContain("manifest.changelog");
    expect(changelogHasVersion("## [0.2.0]\n", "0.2.0")).toBe(true);
    expect(changelogHasVersion("## [0.2.0] - 2026-11-17\n", "0.2.0")).toBe(true);
    expect(changelogHasVersion("## [0.2.01]\n## [0.2.0-rc.1]\nsee 0.2.0\n", "0.2.0")).toBe(false);
  });

  it("fails a license with no LICENSE file to back it", () => {
    expect(failedIds(checkManifest(ROOT, { ...readManifest(ROOT), license: "Apache-2.0" }))).toEqual(["manifest.license"]);
  });

  it("reads SPDX OR and AND expressions against the allowlist", () => {
    expect(licenseAllowed("MIT")).toBe(true);
    expect(licenseAllowed("(MIT OR GPL-3.0-only)")).toBe(true);
    expect(licenseAllowed("MIT AND Apache-2.0")).toBe(true);
    expect(licenseAllowed("MIT AND GPL-3.0-only")).toBe(false);
    expect(licenseAllowed("GPL-3.0-only")).toBe(false);
    expect(licenseAllowed("UNKNOWN")).toBe(false);
  });

  it("does not take a parenthesised group at each end for one outer pair", () => {
    // Stripping /^\((.*)\)$/ turned these into "MIT OR Apache-2.0) AND (GPL-3.0-only" and let MIT carry them.
    expect(licenseAllowed("(MIT OR Apache-2.0) AND (GPL-3.0-only)")).toBe(false);
    expect(licenseAllowed("(GPL-3.0-only) AND (MIT OR ISC)")).toBe(false);
    expect(licenseAllowed("MIT OR (GPL-3.0-only AND X)")).toBe(true);
    expect(licenseAllowed("((MIT))")).toBe(true);
  });

  it("binds AND tighter than OR", () => {
    expect(licenseAllowed("MIT OR ISC AND GPL-3.0-only")).toBe(true);
    expect(licenseAllowed("GPL-3.0-only AND MIT OR ISC")).toBe(true);
    expect(licenseAllowed("GPL-3.0-only OR MIT AND GPL-2.0-only")).toBe(false);
  });

  it("treats WITH, a trailing + and LicenseRef as unknown", () => {
    expect(licenseAllowed("Apache-2.0 WITH LLVM-exception")).toBe(false);
    expect(licenseAllowed("MIT OR (Apache-2.0 WITH LLVM-exception)")).toBe(true);
    expect(licenseAllowed("Apache-2.0+")).toBe(false);
    expect(licenseAllowed("LicenseRef-MIT")).toBe(false);
  });

  it("fails an expression it cannot parse", () => {
    for (const expression of ["", "(MIT", "MIT)", "MIT OR", "MIT AND OR ISC", "MIT ISC", "mit or isc", "MIT, ISC", "()"]) {
      expect(licenseAllowed(expression), expression).toBe(false);
    }
  });

  it("finds only allowlisted licenses across the installed production closure", () => {
    const result = checkLicenses(ROOT);
    expect(result.status, result.detail).toBe("ok");
    expect(result.detail).toMatch(/^\d+ production packages: /);
  });

  it("fails a production dependency that is not installed", () => {
    const pkg = { ...readManifest(ROOT), dependencies: { "lockstep-no-such-package": "1.0.0" } };
    const result = checkLicenses(ROOT, pkg);
    expect(result.status).toBe("failed");
    expect(result.detail).toContain("lockstep-no-such-package is not installed");
  });

  it("requires the first-run files in the tarball and refuses tests, sources and research", () => {
    const listed = readManifest(ROOT).files as string[];
    expect(checkPackedFiles([...REQUIRED_PACKED_FILES], listed).status).toBe("ok");
    const missing = checkPackedFiles(REQUIRED_PACKED_FILES.filter((path) => path !== "examples/github/lockstep.yml"), listed);
    expect(missing.detail).toBe("missing examples/github/lockstep.yml");
    const leaked = checkPackedFiles([...REQUIRED_PACKED_FILES, "test/install.test.ts", "src/cli.ts", ".env.local", "experiments/patrol/x.json", "lockstep-0.1.0.tgz"], listed);
    expect(leaked.status).toBe("failed");
    expect(leaked.detail.split("; ")).toHaveLength(5);
    // The precision table is the one file under src that ships; nothing else under src does.
    expect(checkPackedFiles([...REQUIRED_PACKED_FILES, "src/data/precision.json"], listed).status).toBe("ok");
    expect(checkPackedFiles([...REQUIRED_PACKED_FILES, "src/data/other.json"], listed).detail).toBe("must not ship src/data/other.json");
  });

  it("refuses key, dotfile and source map paths inside shipped folders, and paths outside package.json files", () => {
    const listed = readManifest(ROOT).files as string[];
    const leaked = [
      "examples/customer/.npmrc",
      "examples/harbor/id_rsa",
      "examples/harbor/deploy.key",
      "examples/jikan/secret.pem",
      "dist/src/cli.js.map",
      "dist/test/x.js",
      "examples/x/readme.md",
      "CAMPAIGN.md",
    ];
    const result = checkPackedFiles([...REQUIRED_PACKED_FILES, ...leaked], listed);
    expect(result.status).toBe("failed");
    const problems = result.detail.split("; ");
    expect(problems).toHaveLength(leaked.length);
    leaked.forEach((path, index) => expect(problems[index]).toContain(path));
  });

  it("spells the one-line start for a package whose command name differs", () => {
    expect(startCommand("lockstep", "lockstep")).toBe("npx lockstep init");
    expect(startCommand("@acme/kit", "kit")).toBe("npx --package @acme/kit kit init");
  });

  it("refuses a publish from the checkout and lets a dry run through", () => {
    const env = { ...process.env };
    delete env.npm_config_dry_run;
    const refused = spawnSync(process.execPath, ["scripts/release-guard.mjs"], { cwd: ROOT, env, encoding: "utf8" });
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("pnpm release:dry-run");
    const dry = spawnSync(process.execPath, ["scripts/release-guard.mjs"], { cwd: ROOT, env: { ...env, npm_config_dry_run: "true" }, encoding: "utf8" });
    expect(dry.status).toBe(0);
  });
});
