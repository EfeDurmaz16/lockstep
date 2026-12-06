// Kit hygiene files (src/kit/hygiene.ts, SEC-08): SECURITY.md with a contact, a CycloneDX 1.5 SBOM, a lockfile that
// matches package.json, and a Python build toolchain where every requirement is hashed.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { BUILD_REQUIREMENTS, DEV_LOCK_PACKAGES, goRequires, pythonDependencies, specContact } from "../src/kit/hygiene.js";
import { generateSurfaces, parseOpenApi } from "./helpers/compat.js";

const HARBOR = resolve("examples/harbor/openapi.yaml");
const HARBOR_TEXT = readFileSync(HARBOR, "utf8");

function harbor(publish?: { repository: string }): Record<string, string> {
  return generateSurfaces(parseOpenApi(HARBOR, HARBOR_TEXT), { specText: HARBOR_TEXT, sanitizeIds: true, ...(publish ? { publish } : {}) }).files;
}

describe("kit hygiene files", () => {
  const files = harbor();

  it("are written before the record, and the record lists them", () => {
    for (const path of ["SECURITY.md", "sbom.cdx.json", "ci/requirements-build.txt", "package-lock.json"]) expect(files[path], path).toBeDefined();
    const record = JSON.parse(files["artifact-manifest.json"]!) as { files: Array<{ path: string }> };
    const listed = record.files.map((row) => row.path);
    for (const path of ["SECURITY.md", "sbom.cdx.json", "ci/requirements-build.txt", "package-lock.json"]) expect(listed).toContain(path);
  });

  it("lock exactly the devDependencies package.json declares, under the kit's own name and version", () => {
    const pkg = JSON.parse(files["package.json"]!) as { name: string; version: string; devDependencies: Record<string, string> };
    const lock = JSON.parse(files["package-lock.json"]!) as { name: string; version: string; lockfileVersion: number; packages: Record<string, { version?: string; integrity?: string; devDependencies?: Record<string, string> }> };
    expect(lock.lockfileVersion).toBe(3);
    expect([lock.name, lock.version]).toEqual([pkg.name, pkg.version]);
    expect(lock.packages[""]?.devDependencies).toEqual(pkg.devDependencies);
    // The template must hold the versions src/package-artifacts.ts pins; a moved pin fails here until the template moves.
    for (const [name, version] of Object.entries(pkg.devDependencies)) expect(DEV_LOCK_PACKAGES[`node_modules/${name}`]?.version, name).toBe(version);
    for (const entry of Object.values(DEV_LOCK_PACKAGES)) expect(entry.integrity).toMatch(/^sha512-/);
  });

  it("hash every Python build requirement, and pin the backend pyproject.toml names", () => {
    const requirements = BUILD_REQUIREMENTS.split("\n").filter((line) => /^[A-Za-z]/.test(line));
    expect(requirements.length).toBeGreaterThan(5);
    const blocks = BUILD_REQUIREMENTS.split(/\n(?=[A-Za-z])/);
    for (const block of blocks) expect(block, block.split("\n")[0]).toMatch(/--hash=sha256:[0-9a-f]{64}/);
    const backend = /requires = \["([^"]+)"\]/.exec(files["pyproject.toml"]!)?.[1];
    expect(backend).toBe("hatchling==1.27.0");
    expect(BUILD_REQUIREMENTS).toContain("hatchling==1.27.0 \\");
    expect(BUILD_REQUIREMENTS).toContain("build==1.3.0 \\");
    // The release workflow installs them with --require-hashes and builds without an isolated backend install.
    const workflow = files["ci/lockstep.yml"]!;
    expect(workflow).toContain("--require-hashes -r ci/requirements-build.txt");
    expect(workflow).toContain("python -m build --wheel --sdist --no-isolation");
    expect(workflow).toMatch(/npm ci --ignore-scripts/);
    expect(workflow).toContain("cp sbom.cdx.json release/sbom.cdx.json");
  });

  it("write a CycloneDX 1.5 SBOM naming the kit and every declared dependency, the same bytes every run", () => {
    const sbom = JSON.parse(files["sbom.cdx.json"]!) as { bomFormat: string; specVersion: string; serialNumber: string; metadata: { component: { name: string; version: string } }; components: Array<{ name: string; purl: string }> };
    expect([sbom.bomFormat, sbom.specVersion]).toEqual(["CycloneDX", "1.5"]);
    expect(sbom.serialNumber).toMatch(/^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    const pkg = JSON.parse(files["package.json"]!) as { name: string; version: string };
    expect(sbom.metadata.component).toMatchObject({ name: pkg.name, version: pkg.version });
    const names = sbom.components.map((row) => row.name);
    for (const dep of pythonDependencies(files["pyproject.toml"]!)) expect(names).toContain(dep.name);
    expect(names).toEqual(expect.arrayContaining(["typescript", "pyright", "@types/node"]));
    expect(harbor()["sbom.cdx.json"]).toBe(files["sbom.cdx.json"]);
  });

  it("name GitHub's private advisory form when publish.repository is set, and no invented contact otherwise", () => {
    expect(files["SECURITY.md"]).not.toMatch(/@|https:\/\/\S*advisories/);
    const owned = harbor({ repository: "https://github.com/acme/harbor-sdk" });
    expect(owned["SECURITY.md"]).toContain("https://github.com/acme/harbor-sdk/security/advisories/new");
  });

  it("reads go.mod require lines and pyproject dependencies", () => {
    expect(goRequires("module x\n\ngo 1.24\n\nrequire (\n\tgolang.org/x/text v0.3.0\n\texample.org/y v1.0.0 // indirect\n)\nrequire a.b/c v2.0.0\n")).toEqual([
      { path: "a.b/c", version: "v2.0.0" },
      { path: "golang.org/x/text", version: "v0.3.0" },
      { path: "example.org/y", version: "v1.0.0" },
    ]);
    expect(pythonDependencies('dependencies = [\n  "httpx>=0.27.0",\n  "typing-extensions>=4.10",\n]\n')).toEqual([{ name: "httpx", range: ">=0.27.0" }, { name: "typing-extensions", range: ">=4.10" }]);
  });
  it("reads info.contact from YAML and JSON specs without a YAML parser", () => {
    expect(specContact("openapi: 3.0.3\ninfo:\n  title: A\n  contact:\n    name: Sec\n    email: \"security@acme.test\" # report here\n  version: '1'\npaths: {}\n")).toEqual({ name: "Sec", email: "security@acme.test" });
    expect(specContact('{"openapi":"3.1.0","info":{"contact":{"url":"https://acme.test/security"}}}')).toEqual({ url: "https://acme.test/security" });
    expect(specContact("openapi: 3.0.3\npaths:\n  contact:\n    email: no@acme.test\n")).toEqual({});
  });
});
