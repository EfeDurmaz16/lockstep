#!/usr/bin/env node
// The generator contract guard (design-pr8 2.8, decision F12). GENERATOR_CONTRACT in
// src/generator-identity.ts is bumped by hand, in the same change, whenever unchanged inputs give
// different kit bytes, so a kit recorded by one build is not called stale by the next for no visible
// reason. test/fixtures/quality/golden.json holds the kit bytes of the golden corpus: a diff that
// changes it without changing the contract fails here.
//
//   node scripts/contract-guard.mjs [--base <ref>]
//
// The diff is <base> against the working tree. The default base is origin/main when it exists, else
// HEAD. Exit 0 when the guard holds, 1 when it does not, 2 on a usage or git error. Read only.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const GOLDEN = "test/fixtures/quality/golden.json";
const IDENTITY = "src/generator-identity.ts";
const CONTRACT = /export const GENERATOR_CONTRACT\s*=\s*(\d+)\s*;/;

function git(args) {
  const result = spawnSync("git", args, { cwd: ROOT, encoding: "utf8" });
  return { ok: result.status === 0, out: (result.stdout ?? "").trim(), err: (result.stderr ?? "").trim() };
}

function contractIn(text) {
  const match = CONTRACT.exec(text ?? "");
  // A tree from before the contract existed records contract 0.
  return match ? Number(match[1]) : 0;
}

function main(argv) {
  let base;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--base" && argv[i + 1]) base = argv[++i];
    else if (argv[i] !== "--") {
      process.stderr.write(`contract-guard: unknown argument ${argv[i]}\nusage: node scripts/contract-guard.mjs [--base <ref>]\n`);
      return 2;
    }
  }
  base ??= git(["rev-parse", "--verify", "--quiet", "origin/main"]).ok ? "origin/main" : "HEAD";
  if (!git(["rev-parse", "--verify", "--quiet", `${base}^{commit}`]).ok) {
    process.stderr.write(`contract-guard: ${base} is not a commit\n`);
    return 2;
  }
  const changed = git(["diff", "--name-only", base, "--", GOLDEN, IDENTITY]);
  if (!changed.ok) {
    process.stderr.write(`contract-guard: git diff failed: ${changed.err}\n`);
    return 2;
  }
  const files = new Set(changed.out.split("\n").filter(Boolean));
  if (!files.has(GOLDEN)) {
    process.stdout.write(`contract-guard: ${GOLDEN} unchanged since ${base}\n`);
    return 0;
  }
  const before = contractIn(git(["show", `${base}:${IDENTITY}`]).out);
  const after = contractIn(readFileSync(join(ROOT, IDENTITY), "utf8"));
  if (after === before) {
    process.stderr.write(
      `contract-guard: ${GOLDEN} changed since ${base}, but GENERATOR_CONTRACT is still ${after}.\n` +
      `Kit bytes moved for unchanged inputs: bump GENERATOR_CONTRACT in ${IDENTITY} in the same change.\n`,
    );
    return 1;
  }
  process.stdout.write(`contract-guard: ${GOLDEN} changed and GENERATOR_CONTRACT moved ${before} -> ${after}\n`);
  return 0;
}

process.exitCode = main(process.argv.slice(2));
