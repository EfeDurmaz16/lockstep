#!/usr/bin/env node
// A CycloneDX 1.5 SBOM for a Lockstep npm tarball (design-pr8 D1, SEC-08). Nothing is published.
//
//   node release/sbom.mjs <lockstep-X.Y.Z.tgz> [--out <file>] [--offline]
//
// Installs the tarball the way a user does (npm install --omit=dev --ignore-scripts) into a scratch folder, reads
// npm's own record of what it installed (node_modules/.package-lock.json: version, resolved URL, integrity) and
// writes one component per installed package. The subject is the tarball itself with its sha512 and the generator
// tree digest a kit records. Deterministic for one install: no timestamp, the serial number derived from the content.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const USAGE = "usage: node release/sbom.mjs <tarball.tgz> [--out <file>] [--offline]";

function fail(message) {
  process.stderr.write(`sbom: ${message}\n`);
  process.exit(message === USAGE ? 2 : 1);
}

const args = process.argv.slice(2);
let tarball;
let out;
let offline = false;
for (let index = 0; index < args.length; index += 1) {
  const arg = args[index];
  if (arg === "--out") out = resolve(args[(index += 1)] ?? fail(USAGE));
  else if (arg === "--offline") offline = true;
  else if (!arg.startsWith("--") && !tarball) tarball = resolve(arg);
  else fail(USAGE);
}
if (!tarball || !existsSync(tarball)) fail(USAGE);

function purl(name, version) {
  return `pkg:npm/${name.startsWith("@") ? `%40${name.slice(1)}` : name}@${version}`;
}

function hexOf(integrity) {
  const match = /^(sha512|sha384|sha256|sha1)-(.+)$/.exec(integrity ?? "");
  if (!match) return undefined;
  const alg = { sha512: "SHA-512", sha384: "SHA-384", sha256: "SHA-256", sha1: "SHA-1" }[match[1]];
  return { alg, content: Buffer.from(match[2], "base64").toString("hex") };
}

/** The same digest as packageTreeDigest in src/generator-identity.ts, over an installed package folder. */
function treeDigest(root) {
  const listed = spawnSync("find", ["dist/src", "-type", "f"], { cwd: root, encoding: "utf8" });
  const files = ["package.json", ...listed.stdout.split("\n").filter(Boolean)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const hash = createHash("sha256");
  for (const path of files) hash.update(`${createHash("sha256").update(readFileSync(join(root, path))).digest("hex")}  ${path}\n`);
  return `sha256:${hash.digest("hex")}`;
}

const work = mkdtempSync(join(tmpdir(), "lockstep-sbom-"));
try {
  const installed = spawnSync("npm", ["install", "--prefix", work, "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund", "--no-save", ...(offline ? ["--offline"] : ["--prefer-offline"]), tarball], { encoding: "utf8", maxBuffer: 1 << 28 });
  if (installed.status !== 0) fail(`npm install of ${tarball} failed:\n${installed.stderr}`);
  const lock = JSON.parse(readFileSync(join(work, "node_modules", ".package-lock.json"), "utf8"));
  const bytes = readFileSync(tarball);
  const pkg = JSON.parse(spawnSync("tar", ["-xzOf", tarball, "package/package.json"], { encoding: "utf8" }).stdout);
  const subjectRef = purl(pkg.name, pkg.version);
  const components = [];
  for (const [path, entry] of Object.entries(lock.packages ?? {})) {
    // npm keys the entries by their path from its cwd, so only the part after the last node_modules/ is the name.
    const at = path.lastIndexOf("node_modules/");
    if (at < 0) continue;
    const name = path.slice(at + "node_modules/".length);
    if (name === pkg.name) continue;
    const hash = hexOf(entry.integrity);
    components.push({
      type: "library",
      "bom-ref": purl(name, entry.version),
      name,
      version: entry.version,
      scope: entry.optional ? "optional" : "required",
      purl: purl(name, entry.version),
      ...(entry.license ? { licenses: [{ expression: entry.license }] } : {}),
      ...(hash ? { hashes: [hash] } : {}),
      ...(entry.resolved ? { externalReferences: [{ type: "distribution", url: entry.resolved }] } : {}),
    });
  }
  const unique = [...new Map(components.map((row) => [row["bom-ref"], row])).values()].sort((a, b) => a["bom-ref"].localeCompare(b["bom-ref"]));
  const subject = {
    type: "application",
    "bom-ref": subjectRef,
    name: pkg.name,
    version: pkg.version,
    purl: subjectRef,
    ...(pkg.license ? { licenses: [{ expression: pkg.license }] } : {}),
    hashes: [{ alg: "SHA-512", content: createHash("sha512").update(bytes).digest("hex") }, { alg: "SHA-256", content: createHash("sha256").update(bytes).digest("hex") }],
    properties: [{ name: "lockstep:generator-tree", value: treeDigest(join(work, "node_modules", pkg.name)) }],
  };
  const body = { components: unique, dependencies: [{ ref: subjectRef, dependsOn: unique.filter((row) => row.scope === "required").map((row) => row["bom-ref"]) }] };
  const digest = createHash("sha256").update(JSON.stringify({ subject, body })).digest("hex");
  const document = {
    bomFormat: "CycloneDX",
    specVersion: "1.5",
    serialNumber: `urn:uuid:${digest.slice(0, 8)}-${digest.slice(8, 12)}-5${digest.slice(13, 16)}-${((Number.parseInt(digest[16], 16) & 3) | 8).toString(16)}${digest.slice(17, 20)}-${digest.slice(20, 32)}`,
    version: 1,
    metadata: { tools: { components: [{ type: "application", name: "release/sbom.mjs" }] }, component: subject },
    ...body,
  };
  const text = `${JSON.stringify(document, null, 2)}\n`;
  const target = out ?? tarball.replace(/\.tgz$/, ".cdx.json");
  writeFileSync(target, text);
  process.stdout.write(`${target}\n${unique.length} components, tree ${subject.properties[0].value}\n`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
