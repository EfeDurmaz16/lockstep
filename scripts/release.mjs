// Release dry run for the Lockstep package itself. Run through
// `pnpm release:dry-run`, which builds first. Nothing is published.
//
//   pnpm release:dry-run [-- --spec <openapi file>] [--no-smoke] [--offline] [--tag <dist-tag>] [--out <dir>] [--keep] [--json]
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2).filter((arg) => arg !== "--");
const options = { root: fileURLToPath(new URL("..", import.meta.url)) };
let json = false;
for (let index = 0; index < args.length; index += 1) {
  const arg = args[index];
  const value = () => {
    const next = args[index + 1];
    if (!next || next.startsWith("--")) {
      process.stderr.write(`${arg} needs a value\n`);
      process.exit(2);
    }
    index += 1;
    return next;
  };
  if (arg === "--spec") options.spec = resolve(value());
  else if (arg === "--tag") options.tag = value();
  else if (arg === "--out") options.outDir = resolve(value());
  else if (arg === "--no-smoke") options.smoke = false;
  else if (arg === "--offline") options.registry = false;
  else if (arg === "--keep") options.keep = true;
  else if (arg === "--json") json = true;
  else {
    process.stderr.write(`unknown option ${arg}\nusage: pnpm release:dry-run [-- --spec <file>] [--no-smoke] [--offline] [--tag <dist-tag>] [--out <dir>] [--keep] [--json]\n`);
    process.exit(2);
  }
}
if (options.spec !== undefined && !existsSync(options.spec)) {
  process.stderr.write(`--spec ${options.spec} does not exist\n`);
  process.exit(2);
}
// Imported after the arguments are checked, so a usage error needs no build.
const { formatReleaseDryRun, runReleaseDryRun } = await import("../dist/src/release-dry-run.js");
const report = runReleaseDryRun(options);
process.stdout.write(json ? `${JSON.stringify(report, null, 2)}\n` : formatReleaseDryRun(report));
if (options.keep) process.stdout.write(`kept ${report.workDir}\n`);
if (report.proved) process.stdout.write(`proved tarball: ${report.proved}\n`);
process.exitCode = report.ok ? 0 : 1;
