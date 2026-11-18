import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { BIN_NAME, BIN_PATH, leadStartCommand, PACKAGE_NAME } from "./product.js";
import { parseSpdx, spdxSatisfies } from "./spdx.js";
import { checkStartDocs, productIdentity } from "./start-docs.js";

/** ok passes; warn passes and is printed; failed stops the release. */
export type ReleaseCheckStatus = "ok" | "warn" | "failed";

export interface ReleaseCheck {
  id: string;
  status: ReleaseCheckStatus;
  detail: string;
}

/** The package.json fields a public release depends on. */
export interface ReleaseManifestFields {
  name?: unknown;
  version?: unknown;
  private?: unknown;
  license?: unknown;
  bin?: unknown;
  engines?: { node?: unknown };
  exports?: unknown;
  files?: unknown;
  repository?: unknown;
  publishConfig?: { access?: unknown };
  scripts?: Record<string, unknown>;
  dependencies?: Record<string, unknown>;
}

/** Licenses a stranger can install and ship without asking a lawyer. A
 * dependency outside this list fails the release check until a person looks. */
export const ALLOWED_LICENSES: readonly string[] = [
  "0BSD",
  "Apache-2.0",
  "BlueOak-1.0.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "ISC",
  "MIT",
];

/** Files a stranger's first run needs from the tarball. docs/ci.md tells them
 * to copy examples/github, so it ships. */
export const REQUIRED_PACKED_FILES: readonly string[] = [
  "CHANGELOG.md",
  "LICENSE",
  "README.md",
  "bin/lockstep.mjs",
  "dist/src/cli.js",
  "docs/install.md",
  "examples/github/lockstep.yml",
  "experiments/adapt/registry.json",
  "package.json",
];

/** Paths that must never ship, even inside a folder package.json `files`
 * lists: tests, TypeScript sources the bin does not need, any dotfile or dot
 * folder (.env, .npmrc, .ssh), key material, source maps, nested tarballs,
 * research and campaign state. */
export const FORBIDDEN_PACKED: readonly RegExp[] = [
  /^test\//,
  // Sources never ship; the one data file under src does: findings precision, which loadPrecision reads.
  /^src\/(?!data\/precision\.json$)/,
  /(^|\/)\./,
  /\.(pem|key|p12|pfx|jks|keystore)$/i,
  /(^|\/)id_(rsa|dsa|ecdsa|ed25519)/,
  /\.map$/,
  /\.tgz$/,
  /(^|\/)node_modules\//,
  /^corpus\//,
  /^apps\//,
  /^experiments\/(?!adapt\/registry\.json$)/,
  /^docs\/(?:research|gtm|agents|product-theses)\//,
  /^\.github\//,
];

export function readManifest(root: string): ReleaseManifestFields {
  return JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as ReleaseManifestFields;
}

function check(id: string, problems: string[], okDetail: string, warnings: string[] = []): ReleaseCheck {
  if (problems.length) return { id, status: "failed", detail: problems.join("; ") };
  if (warnings.length) return { id, status: "warn", detail: warnings.join("; ") };
  return { id, status: "ok", detail: okDetail };
}

function repositoryUrl(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const url = (value as { url?: unknown }).url;
    return typeof url === "string" ? url : undefined;
  }
  return undefined;
}

/** Does the changelog have a `## [<version>]` heading, optionally followed by a date? */
export function changelogHasVersion(text: string, version: string): boolean {
  const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^## \\[${escaped}\\](?:[ \\t].*)?$`, "m").test(text);
}

/** package.json fields, against the product constants and the files on disk. */
export function checkManifest(root: string, pkg: ReleaseManifestFields = readManifest(root)): ReleaseCheck[] {
  const checks: ReleaseCheck[] = [];

  const identity: string[] = [];
  if (pkg.name !== PACKAGE_NAME) identity.push(`name is ${JSON.stringify(pkg.name)}, src/product.ts says ${PACKAGE_NAME}: run pnpm product:sync`);
  const bin = pkg.bin && typeof pkg.bin === "object" && !Array.isArray(pkg.bin) ? (pkg.bin as Record<string, unknown>) : {};
  const binKeys = Object.keys(bin);
  if (binKeys.length !== 1 || binKeys[0] !== BIN_NAME || bin[BIN_NAME] !== BIN_PATH) {
    identity.push(`bin must be exactly {"${BIN_NAME}": "${BIN_PATH}"}, found ${JSON.stringify(pkg.bin)}: run pnpm product:sync`);
  }
  if (!existsSync(join(root, BIN_PATH))) identity.push(`${BIN_PATH} is missing`);
  else if (!readFileSync(join(root, BIN_PATH), "utf8").startsWith("#!/usr/bin/env node\n")) identity.push(`${BIN_PATH} has no node shebang`);
  if (typeof pkg.version !== "string" || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(pkg.version)) identity.push(`version ${JSON.stringify(pkg.version)} is not semver`);
  checks.push(check("manifest.identity", identity, `${PACKAGE_NAME}@${String(pkg.version)}, bin ${BIN_NAME}`));

  const visibility: string[] = [];
  if (pkg.private === true) visibility.push("private is true, so npm refuses to publish it");
  if (pkg.publishConfig?.access !== "public") visibility.push('publishConfig.access must be "public"');
  const prepublish = pkg.scripts?.prepublishOnly;
  if (typeof prepublish !== "string" || !prepublish.includes("scripts/release-guard.mjs")) {
    visibility.push("prepublishOnly must run scripts/release-guard.mjs so a plain npm publish from a checkout stops");
  }
  checks.push(check("manifest.public", visibility, "public; a plain npm publish from a checkout stops at the prepublishOnly guard (--ignore-scripts or a tarball publish bypass it; npm 2FA and trusted publishing are the real gate)"));

  const license: string[] = [];
  if (typeof pkg.license !== "string" || !ALLOWED_LICENSES.includes(pkg.license)) {
    license.push(`license ${JSON.stringify(pkg.license)} is not one of ${ALLOWED_LICENSES.join(", ")}`);
  } else if (!existsSync(join(root, "LICENSE"))) {
    license.push("LICENSE file is missing");
  } else if (!readFileSync(join(root, "LICENSE"), "utf8").split("\n")[0]?.includes(`${pkg.license} License`)) {
    license.push(`LICENSE does not start with "${pkg.license} License"`);
  }
  checks.push(check("manifest.license", license, `${String(pkg.license)}, LICENSE file agrees`));

  const changelog: string[] = [];
  const changelogPath = join(root, "CHANGELOG.md");
  if (!existsSync(changelogPath)) changelog.push("CHANGELOG.md is missing");
  else if (typeof pkg.version === "string" && !changelogHasVersion(readFileSync(changelogPath, "utf8"), pkg.version)) {
    changelog.push(`CHANGELOG.md has no "## [${pkg.version}]" heading; write the release note for this version first`);
  }
  checks.push(check("manifest.changelog", changelog, `CHANGELOG.md has ## [${String(pkg.version)}]`));

  const engines: string[] = [];
  if (pkg.engines?.node !== ">=22") engines.push(`engines.node is ${JSON.stringify(pkg.engines?.node)}, docs promise ">=22"`);
  checks.push(check("manifest.engines", engines, "node >=22"));

  const exportsProblems: string[] = [];
  const exportsField = pkg.exports && typeof pkg.exports === "object" && !Array.isArray(pkg.exports) ? (pkg.exports as Record<string, unknown>) : undefined;
  if (!exportsField) exportsProblems.push("exports is missing, so every internal file is importable and becomes API by accident");
  else {
    for (const [subpath, target] of Object.entries(exportsField)) {
      if (typeof target !== "string") exportsProblems.push(`exports ${subpath} must map to one file`);
      else if (!existsSync(join(root, target))) exportsProblems.push(`exports ${subpath} points at missing ${target}`);
    }
  }
  checks.push(check("manifest.exports", exportsProblems, `${Object.keys(exportsField ?? {}).join(", ")} only; no programmatic API yet`));

  const files: string[] = [];
  const listed = Array.isArray(pkg.files) ? pkg.files.filter((entry): entry is string => typeof entry === "string") : [];
  for (const required of ["bin/lockstep.mjs", "dist/src", "examples/github", "LICENSE", "CHANGELOG.md", "docs/install.md"]) {
    if (!listed.includes(required)) files.push(`files does not list ${required}`);
  }
  for (const entry of listed) {
    if (!existsSync(join(root, entry))) files.push(`files lists missing ${entry}`);
  }
  checks.push(check("manifest.files", files, `${listed.length} entries, all present`));

  const repo = repositoryUrl(pkg.repository);
  const repository: string[] = [];
  if (!repo) repository.push("repository.url is missing; npm provenance and trusted publishing need it to match the GitHub repository");
  checks.push(check("manifest.repository", repository, repo ?? ""));

  const page = (path: string): string | undefined => (existsSync(join(root, path)) ? readFileSync(join(root, path), "utf8") : undefined);
  const start = productIdentity(String(pkg.version));
  const docs = checkStartDocs({ readme: page("README.md"), install: page("docs/install.md") }, start);
  checks.push(check("manifest.docs", docs, `README.md Install and docs/install.md lead with ${leadStartCommand(start.version, start)}`));

  return checks;
}

interface DependencyManifest {
  name?: unknown;
  version?: unknown;
  license?: unknown;
  dependencies?: Record<string, unknown>;
  optionalDependencies?: Record<string, unknown>;
}

/** Node resolution, by hand: the nearest node_modules/<name> walking up from
 * the directory of the package that depends on it. pnpm's real paths keep
 * each dependency next to the package that asked for it. */
function findPackage(fromDir: string, name: string): string | undefined {
  let dir = fromDir;
  for (;;) {
    const candidate = join(dir, "node_modules", name, "package.json");
    if (existsSync(candidate)) return realpathSync(candidate);
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/** Does an SPDX expression grant use under the allowlist? OR needs one
 * allowed side, AND needs both (src/spdx.ts). An expression that does not
 * parse, a WITH exception and an "or later" + are unknown and fail. */
export function licenseAllowed(expression: string, allowed: readonly string[] = ALLOWED_LICENSES): boolean {
  const parsed = parseSpdx(expression);
  return parsed.ok && spdxSatisfies(parsed.expression, allowed);
}

export interface LicenseRow {
  name: string;
  version: string;
  license: string;
}

/** Every production dependency a stranger installs, transitively, with its
 * declared license. Optional peers are not installed for them and are skipped. */
export function productionDependencies(root: string, pkg: ReleaseManifestFields = readManifest(root)): { rows: LicenseRow[]; missing: string[] } {
  const rows = new Map<string, LicenseRow>();
  const missing: string[] = [];
  const queue: Array<{ from: string; name: string; optional: boolean }> = Object.keys(pkg.dependencies ?? {}).map((name) => ({ from: root, name, optional: false }));
  while (queue.length) {
    const next = queue.shift()!;
    const manifestPath = findPackage(next.from, next.name);
    if (!manifestPath) {
      if (!next.optional) missing.push(next.name);
      continue;
    }
    const dep = JSON.parse(readFileSync(manifestPath, "utf8")) as DependencyManifest;
    const key = `${next.name}@${String(dep.version)}`;
    if (rows.has(key)) continue;
    rows.set(key, { name: next.name, version: String(dep.version), license: typeof dep.license === "string" ? dep.license : "UNKNOWN" });
    const dir = dirname(manifestPath);
    for (const child of Object.keys(dep.dependencies ?? {})) queue.push({ from: dir, name: child, optional: false });
    for (const child of Object.keys(dep.optionalDependencies ?? {})) queue.push({ from: dir, name: child, optional: true });
  }
  return { rows: [...rows.values()].sort((a, b) => a.name.localeCompare(b.name)), missing };
}

export function checkLicenses(root: string, pkg: ReleaseManifestFields = readManifest(root)): ReleaseCheck {
  const { rows, missing } = productionDependencies(root, pkg);
  const problems = [
    ...missing.map((name) => `${name} is not installed; run pnpm install first`),
    ...rows.filter((row) => !licenseAllowed(row.license)).map((row) => `${row.name}@${row.version} is ${row.license}`),
  ];
  const counts = new Map<string, number>();
  for (const row of rows) counts.set(row.license, (counts.get(row.license) ?? 0) + 1);
  const summary = [...counts.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([license, count]) => `${license} ${count}`).join(", ");
  return check("licenses", problems, `${rows.length} production packages: ${summary}`);
}

/** npm packs these at the package root whatever `files` says. */
const ALWAYS_PACKED = /^(?:package\.json|(?:README|LICEN[CS]E)(?:\.[^/]*)?)$/i;

/** Is the path one package.json `files` asked for? Entries are plain paths
 * (a file, or a folder and everything under it); a glob entry matches nothing
 * here, so a glob added to `files` fails closed until this learns it. */
function listedInFiles(path: string, listed: readonly string[]): boolean {
  if (ALWAYS_PACKED.test(path)) return true;
  return listed.some((entry) => {
    const prefix = entry.replace(/^\.\//, "").replace(/\/+$/, "");
    return path === prefix || path.startsWith(`${prefix}/`);
  });
}

/** The tarball's file list, against what a first run needs, what package.json
 * `files` lists (an allowlist), and what must never ship (a denylist that
 * applies inside listed folders too). One problem per path. */
export function checkPackedFiles(files: readonly string[], listed: readonly string[]): ReleaseCheck {
  const present = new Set(files);
  const problems = [...REQUIRED_PACKED_FILES.filter((path) => !present.has(path)).map((path) => `missing ${path}`)];
  for (const path of files) {
    if (FORBIDDEN_PACKED.some((pattern) => pattern.test(path))) problems.push(`must not ship ${path}`);
    else if (!listedInFiles(path, listed)) problems.push(`${path} is outside package.json files`);
  }
  return check("tarball.contents", problems, `${files.length} files, all under package.json files; ${REQUIRED_PACKED_FILES.length} required present; nothing forbidden`);
}
