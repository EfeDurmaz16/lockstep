import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadProjectFile, parsePublishConfig, requireLivePublishIdentity } from "../src/project.js";
import { runPublish } from "../src/publish.js";

describe("publish identity authority", () => {
  it("loads explicit npm and PyPI identities without deriving registry authority", () => {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-publish-config-"));
    const path = join(dir, "lockstep.yaml");
    writeFileSync(path, [
      "publish:",
      "  version: 1.2.3",
      "  license: MIT",
      "  repository: https://github.com/acme/acme-sdk",
      "  npm:",
      "    name: '@acme/api'",
      "    access: public",
      "    bin: acme",
      "  pypi:",
      "    distribution: acme-api",
      "    import: acme_api",
      "",
    ].join("\n"));

    expect(loadProjectFile(path).publish).toEqual({
      version: "1.2.3",
      license: "MIT",
      repository: "https://github.com/acme/acme-sdk",
      npm: { name: "@acme/api", access: "public", bin: "acme" },
      pypi: { distribution: "acme-api", import: "acme_api" },
    });
  });

  it("fails closed on typos and malformed identities", () => {
    expect(() => parsePublishConfig({ versoin: "1.2.3" })).toThrow(/unknown key: versoin/);
    expect(() => parsePublishConfig({ version: "latest" })).toThrow(/exact semantic version/);
    expect(() => parsePublishConfig({ repository: "https://user:secret@example.com/repo" })).toThrow(/without credentials/);
    expect(() => parsePublishConfig({ npm: { name: "UpperCase" } })).toThrow(/lowercase npm package/);
    expect(() => parsePublishConfig({ npm: { bin: "@acme/cli" } })).toThrow(/command name/);
    expect(() => parsePublishConfig({ npm: { access: "world" } })).toThrow(/public or restricted/);
    expect(() => parsePublishConfig({ pypi: { import: "bad-name" } })).toThrow(/Python import path/);
    expect(() => parsePublishConfig({ pypi: { import: "class.client" } })).toThrow(/Python keyword/);
    expect(() => parsePublishConfig({ pypi: { import: "class" } })).toThrow(/Python keyword/);
    expect(() => parsePublishConfig({ pypi: { import: "foo.class" } })).toThrow(/Python keyword/);
  });

  it("allows derived local identities but refuses them for live publication", () => {
    expect(requireLivePublishIdentity(undefined, { npm: true, pypi: true })).toEqual([
      "live publish requires explicit publish.version",
      "live publish requires explicit publish.repository",
      "live npm publish requires explicit publish.npm.name",
      "live PyPI publish requires explicit publish.pypi.distribution",
      "live PyPI publish requires explicit publish.pypi.import",
    ]);
    expect(requireLivePublishIdentity({
      version: "1.2.3",
      repository: "https://github.com/acme/sdk",
      npm: { name: "@acme/api" },
      pypi: { distribution: "acme-api", import: "acme_api" },
    }, { npm: true, pypi: true })).toEqual([]);

    const report = runPublish(mkdtempSync(join(tmpdir(), "lockstep-live-publish-")), {
      npm: true,
      pypi: true,
      live: true,
    });
    expect(report.ok).toBe(false);
    expect(report.lines.join("\n")).toContain("live npm publish requires explicit publish.npm.name");
    expect(report.lines.join("\n")).toContain("live PyPI publish requires explicit publish.pypi.import");
  });
});
