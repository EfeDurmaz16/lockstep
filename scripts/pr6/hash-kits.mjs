#!/usr/bin/env node
// PR 6 baseline (design-pr6 6.1 S0.0 and S0.3): generate the Harbor, Widget and Resend kits with this
// tree's built CLI, the way bench/core/kits.ts does (`generate <spec> --out <dir>` from an empty working
// dir), and write per-file sha256, file count and bytes. `--check <baseline.json>` compares a fresh run
// against a saved one and exits 1 on any difference. Not shipped.
//
// node scripts/pr6/hash-kits.mjs --out <file.json> [--work <dir>] [--check <baseline.json>]
// Needs `pnpm build` and `pnpm build:bench`; Resend comes from the bench cache (BENCH_CACHE).
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const args = process.argv.slice(2);
const flag = (name) => {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
};
const out = flag("--out");
const check = flag("--check");
const work = resolve(flag("--work") ?? mkdtempSync(join(tmpdir(), "pr6-kits-")));
const cli = join(root, "dist/src/cli.js");
const cache = process.env.BENCH_CACHE ?? join(root, ".bench-cache");

const { ensureSpec } = await import(pathToFileURL(join(root, "dist/bench/core/kits.js")).href);
const specs = {
  harbor: join(root, "examples/harbor/openapi.yaml"),
  widget: join(root, "examples/widget/openapi.yaml"),
  resend: await ensureSpec("resend", cache, root),
};

function walk(dir) {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...walk(path));
    else if (entry.isFile()) files.push(path);
  }
  return files;
}

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const result = { schema: "pr6.kits-baseline/1", head: git("rev-parse", "HEAD"), kits: {} };

function git(...argv) {
  return spawnSync("git", argv, { cwd: root, encoding: "utf8" }).stdout.trim();
}

for (const [id, spec] of Object.entries(specs)) {
  const cwd = join(work, id, "cwd");
  const kit = join(work, id, "kit");
  rmSync(join(work, id), { recursive: true, force: true });
  mkdirSync(cwd, { recursive: true });
  const run = spawnSync(process.execPath, [cli, "generate", spec, "--out", kit], { cwd, encoding: "utf8", maxBuffer: 64 << 20 });
  if (run.status !== 0) {
    process.stderr.write(`generate ${id} failed (${run.status})\n${run.stderr}\n`);
    process.exit(2);
  }
  const files = {};
  let bytes = 0;
  for (const path of walk(kit).sort()) {
    const body = readFileSync(path);
    bytes += statSync(path).size;
    files[relative(kit, path).split("\\").join("/")] = sha(body);
  }
  result.kits[id] = { spec: relative(root, spec).startsWith("..") ? `bench-cache:${id}` : relative(root, spec), fileCount: Object.keys(files).length, bytes, files };
}

if (out) writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`);
if (!flag("--work")) rmSync(work, { recursive: true, force: true });

if (check) {
  const base = JSON.parse(readFileSync(check, "utf8"));
  let diffs = 0;
  for (const id of Object.keys(base.kits)) {
    const a = base.kits[id].files;
    const b = result.kits[id]?.files ?? {};
    for (const path of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (a[path] !== b[path]) {
        diffs++;
        process.stdout.write(`${id}: ${path} ${a[path] ? (b[path] ? "differs" : "missing") : "added"}\n`);
      }
    }
  }
  process.stdout.write(diffs ? `${diffs} file(s) differ\n` : "kits byte-identical to the baseline\n");
  process.exit(diffs ? 1 : 0);
}
for (const [id, kit] of Object.entries(result.kits)) process.stdout.write(`${id}: ${kit.fileCount} files, ${kit.bytes} bytes\n`);
