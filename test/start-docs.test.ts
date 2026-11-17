import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { checkManifest, readManifest } from "../src/release-package.js";
import { checkStartDocs, type StartIdentity } from "../src/start-docs.js";

const ROOT = resolve(".");
const VERSION = String(readManifest(ROOT).version);
const TARBALL_START = `npx --yes --package ./lockstep-${VERSION}.tgz lockstep init`;
const GOOD_README = `# X\n\n## Install\n\n\`\`\`bash\n${TARBALL_START}\n\`\`\`\n\n## Next\n`;
const GOOD_INSTALL = `# Install\n\n\`\`\`bash\n${TARBALL_START}\n\`\`\`\n`;

/** The manifest.docs row for a root holding only these two pages. */
function docsRow(install: string, readme: string): { status: string; detail: string } {
  const root = mkdtempSync(join(tmpdir(), "lockstep-start-docs-"));
  mkdirSync(join(root, "docs"));
  writeFileSync(join(root, "docs/install.md"), install);
  writeFileSync(join(root, "README.md"), readme);
  return checkManifest(root, readManifest(ROOT)).find((row) => row.id === "manifest.docs")!;
}

describe("start docs", () => {
  it("passes pages that lead with the tarball start while the npm name is not ours", () => {
    expect(docsRow(GOOD_INSTALL, GOOD_README)).toMatchObject({ status: "ok" });
  });

  it("fails install docs that lead with another package's start even when ours is appended last", () => {
    const row = docsRow(`# Install\n\n\`\`\`bash\nnpx somebody-else init\n\`\`\`\n\nlater\n${TARBALL_START}\n`, GOOD_README);
    expect(row.status).toBe("failed");
    expect(row.detail).toContain("docs/install.md leads with npx somebody-else init");
    expect(row.detail).toContain("npx somebody-else init starts the npm package somebody-else");
  });

  it("fails a README Install section that leads with the registry line before the name is ours", () => {
    const row = docsRow(GOOD_INSTALL, "# X\n\n```text\ndiagram\n```\n\n## Install\n\n```bash\nnpx lockstep init\n```\n");
    expect(row.status).toBe("failed");
    expect(row.detail).toContain(`README.md Install leads with npx lockstep init; expected ${TARBALL_START}`);
  });

  it("follows a rename in src/product.ts: these docs fail for the new name even with its start appended last", () => {
    const identity: StartIdentity = { packageName: "@zzprobe/api-kit", binName: "apikit", version: VERSION, registryLive: false };
    const install = `${readFileSync(resolve("docs/install.md"), "utf8")}\nnpx --package @zzprobe/api-kit apikit init\n`;
    const problems = checkStartDocs({ readme: readFileSync(resolve("README.md"), "utf8"), install }, identity);
    expect(problems).toContain(`docs/install.md leads with ${TARBALL_START}; expected npx --yes --package ./zzprobe-api-kit-${VERSION}.tgz apikit init`);
    expect(problems).toContain("docs/install.md: npx lockstep init starts the npm package lockstep, not @zzprobe/api-kit");
  });

  it("fails a tarball start that names another version", () => {
    const stale = `npx --yes --package ./lockstep-0.1.0.tgz lockstep init`;
    const problems = checkStartDocs({ readme: GOOD_README, install: `# Install\n\n\`\`\`bash\n${stale}\n\`\`\`\n` }, { packageName: "lockstep", binName: "lockstep", version: VERSION, registryLive: false });
    expect(problems).toContain(`docs/install.md: ${stale} installs lockstep-0.1.0.tgz; package.json makes lockstep-${VERSION}.tgz`);
  });

  it("requires the registry line first once the name is live", () => {
    const live: StartIdentity = { packageName: "lockstep", binName: "lockstep", version: VERSION, registryLive: true };
    expect(checkStartDocs({ readme: GOOD_README, install: GOOD_INSTALL }, live)).toContain(`docs/install.md leads with ${TARBALL_START}; expected npx lockstep init`);
    const registry = "```bash\nnpx lockstep init\n```\n";
    expect(checkStartDocs({ readme: `## Install\n\n${registry}`, install: `# Install\n\n${registry}` }, live)).toEqual([]);
  });
});
