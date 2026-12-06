#!/usr/bin/env node
// Export the thin action (action.yml and action/*.mjs) as a standalone tree, for a public action repository the
// rendered workflows can pin while this repository stays private (design-pr8 D1). Nothing is pushed or published.
//
//   node release/action-export.mjs --out <dir> [--json]
//
// The action has no dependencies and no build: the export is the three files, LICENSE and a README, plus
// ACTION-SHA256SUMS so the exported tree can be compared with the commit LOCKSTEP_ACTION_SHA pins.
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const FILES = ["action.yml", "action/resolve.mjs", "action/run.mjs", "LICENSE"];

const args = process.argv.slice(2);
const outAt = args.indexOf("--out");
const out = outAt >= 0 && args[outAt + 1] ? resolve(args[outAt + 1]) : undefined;
if (!out || args.some((arg, index) => arg.startsWith("--") && arg !== "--out" && arg !== "--json" && index !== outAt + 1)) {
  process.stderr.write("usage: node release/action-export.mjs --out <dir> [--json]\n");
  process.exit(2);
}
if (existsSync(out) && readdirSync(out).length) {
  process.stderr.write(`action-export: ${out} is not empty\n`);
  process.exit(1);
}
for (const file of FILES) {
  if (!existsSync(join(root, file))) {
    process.stderr.write(`action-export: ${file} is missing\n`);
    process.exit(1);
  }
}
mkdirSync(join(out, "action"), { recursive: true });
const sums = [];
for (const file of FILES) {
  cpSync(join(root, file), join(out, file));
  sums.push(`${createHash("sha256").update(readFileSync(join(out, file))).digest("hex")}  ${file}`);
}
const readme = `# Lockstep action

Installs the Lockstep that generated a committed kit and runs the drift gate (\`lockstep verify\`) and the
sampled checks (\`lockstep check\`). The kit's artifact-manifest.json names the generator: its version, contract
and file tree digest. The action fetches that version from the npm registry, checks the registry's integrity
digest, recomputes the tree digest and refuses a tarball whose tree differs from the kit's record.

The action itself installs nothing for itself (Node built-ins only) and changes rarely, so a workflow pins it
by commit and does not move that pin when the generator changes.

Inputs: see action.yml. ACTION-SHA256SUMS lists the exported files.
`;
writeFileSync(join(out, "README.md"), readme);
sums.push(`${createHash("sha256").update(readme).digest("hex")}  README.md`);
writeFileSync(join(out, "ACTION-SHA256SUMS"), `${sums.join("\n")}\n`);
if (args.includes("--json")) process.stdout.write(`${JSON.stringify({ out, files: [...FILES, "README.md"], sums }, null, 2)}\n`);
else process.stdout.write(`${out}\n${sums.join("\n")}\n`);
