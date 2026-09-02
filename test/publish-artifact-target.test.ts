import { describe, expect, it } from "vitest";
import { provedPublishCommand } from "../src/publish.js";

const artifacts = {
  npmTarball: "npm/acme-1.2.3.tgz",
  pythonWheel: "pypi/acme-1.2.3-py3-none-any.whl",
  pythonSdist: "pypi/acme-1.2.3.tar.gz",
  sha256: {
    "npm/acme-1.2.3.tgz": "a".repeat(64),
    "pypi/acme-1.2.3-py3-none-any.whl": "b".repeat(64),
    "pypi/acme-1.2.3.tar.gz": "c".repeat(64),
  },
};

describe("publish targets proved immutable bytes", () => {
  it("passes the exact npm tarball path to dry-run and live publish", () => {
    expect(provedPublishCommand("npm", "/kit/release", artifacts, { live: false })).toEqual([
      "npm", "publish", "/kit/release/npm/acme-1.2.3.tgz", "--dry-run",
    ]);
    expect(provedPublishCommand("npm", "/kit/release", artifacts, {
      live: true,
      identity: { npm: { name: "@acme/api", access: "public" } },
    })).toEqual(["npm", "publish", "/kit/release/npm/acme-1.2.3.tgz", "--access", "public"]);
  });

  it("enumerates the exact wheel and sdist with no dist glob or rebuild", () => {
    const command = provedPublishCommand("pypi", "/kit/release", artifacts, { live: true });
    expect(command).toEqual([
      "python3", "-m", "twine", "upload",
      "/kit/release/pypi/acme-1.2.3-py3-none-any.whl",
      "/kit/release/pypi/acme-1.2.3.tar.gz",
    ]);
    expect(command.join(" ")).not.toMatch(/\*|\bbuild\b|\/dist\//);
  });
});
