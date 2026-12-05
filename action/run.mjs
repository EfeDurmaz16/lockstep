#!/usr/bin/env node
// Run one Lockstep gate for the composite action and keep its report: `node run.mjs verify` or `node run.mjs check`.
// The lockstep on PATH is the one action/resolve.mjs installed and checked against the kit's record.
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";

const mode = process.argv[2];
const env = process.env;
const report = env.LOCKSTEP_REPORT_DIR;
if (mode !== "verify" && mode !== "check") {
  process.stderr.write("usage: run.mjs verify|check\n");
  process.exit(2);
}
if (!report) {
  process.stderr.write("LOCKSTEP_REPORT_DIR is not set\n");
  process.exit(2);
}
mkdirSync(report, { recursive: true });

// Only absolute PATH entries count: a relative entry would resolve against the kit, which the pull request controls.
const lockstep = (env.PATH ?? "").split(delimiter).filter((entry) => entry.startsWith("/")).map((entry) => join(entry, "lockstep")).find((path) => existsSync(path));
if (!lockstep) {
  process.stdout.write(`::error title=lockstep ${mode}::lockstep is not on PATH; the install step did not run\n`);
  process.exit(127);
}

const args = env.LOCKSTEP_CONFIG_INPUT ? ["--config", env.LOCKSTEP_CONFIG_INPUT] : [];
if (mode === "verify") {
  const result = spawnSync(lockstep, ["verify", ...args, "--report", report], { stdio: "inherit" });
  const status = result.status ?? 1;
  const markdown = join(report, "verify.md");
  if (env.GITHUB_STEP_SUMMARY && existsSync(markdown)) appendFileSync(env.GITHUB_STEP_SUMMARY, readFileSync(markdown));
  if (status !== 0) process.stdout.write("::error title=lockstep verify::the committed kit is out of sync with the spec. Run lockstep verify locally for the file list, then lockstep generate.\n");
  process.exit(status);
}

const result = spawnSync(lockstep, ["check", ...args], { encoding: "utf8", maxBuffer: 1 << 28 });
const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
process.stdout.write(output);
writeFileSync(join(report, "check.txt"), output);
const status = result.status ?? 1;
if (status !== 0) process.stdout.write("::error title=lockstep check::sampled checks failed against the reference server. See check.txt in the report artifact.\n");
process.exit(status);
