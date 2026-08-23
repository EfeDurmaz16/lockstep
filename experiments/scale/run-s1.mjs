#!/usr/bin/env node
/** Four-claim path on declared large specs. Local files only. Does not write results.json. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawn } from "node:child_process";

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const DECLARE = JSON.parse(readFileSync(join(ROOT, "experiments/scale/DECLARE.json"), "utf8"));
const TIMEOUT = DECLARE.check.timeout_ms ?? 900_000;

function resolveLocal(entry) {
  const candidates = [];
  if (entry.file) candidates.push(join(ROOT, entry.file));
  for (const ext of ["json", "yaml", "yml"]) {
    candidates.push(join(ROOT, "experiments/corpus/snapshots", `${entry.id}.${ext}`));
    candidates.push(join(ROOT, "experiments/generation/specs", `${entry.id}.${ext}`));
  }
  return candidates.find((path) => existsSync(path));
}

const argv = process.argv.slice(2);
const one = argv.includes("--id") ? argv[argv.indexOf("--id") + 1] : undefined;
const outPath = argv.includes("--out") ? argv[argv.indexOf("--out") + 1] : join(ROOT, "experiments/scale/s1.json");
const shard = argv.includes("--shard") ? argv[argv.indexOf("--shard") + 1] : undefined;

if (one) {
  const dist = join(ROOT, "dist/src/generation-lab.js");
  if (!existsSync(dist)) {
    process.stderr.write("build first (pnpm build)\n");
    process.exit(1);
  }
  const { loadCorpus, processLabApi } = await import(pathToFileURL(dist).href);
  const entry = loadCorpus(ROOT).find((row) => row.id === one);
  if (!entry) {
    writeFileSync(outPath, `${JSON.stringify({ id: one, run: "cannot", reason: "not in corpus" }, null, 2)}\n`);
    process.exit(0);
  }
  const local = resolveLocal(entry);
  if (!local) {
    writeFileSync(
      outPath,
      `${JSON.stringify({ id: one, run: "cannot", reason: "no local spec", claims_status: "fail" }, null, 2)}\n`,
    );
    process.exit(0);
  }
  const rss0 = process.memoryUsage().rss;
  const started = Date.now();
  const row = await processLabApi(
    { ...entry, file: local.replace(`${ROOT}/`, ""), url: undefined },
    { root: ROOT, claimsMaxOps: 1_000_000 },
  );
  row.scale = {
    local: local.replace(`${ROOT}/`, ""),
    wall_ms: Date.now() - started,
    rss_delta_bytes: process.memoryUsage().rss - rss0,
    peak_rss_bytes: process.memoryUsage().rss,
  };
  writeFileSync(outPath, `${JSON.stringify(row, null, 2)}\n`);
  process.stdout.write(`${one} claims=${row.claims_status} ops=${row.operation_count} wall=${row.scale.wall_ms}ms\n`);
  process.exit(0);
}

const ids = shard
  ? shard.split(",").map((id) => id.trim()).filter(Boolean)
  : DECLARE.ids;
const shardDir = join(ROOT, "experiments/scale/shards");
mkdirSync(shardDir, { recursive: true });
const rows = [];
for (const id of ids) {
  const shardPath = join(shardDir, `${id}.json`);
  process.stdout.write(`scale S1 ${id}...\n`);
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "--id", id, "--out", shardPath], {
    cwd: ROOT,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (buf) => {
    stdout += buf;
    process.stdout.write(buf);
  });
  child.stderr.on("data", (buf) => {
    stderr += buf;
    process.stderr.write(buf);
  });
  const outcome = await new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      resolve({ timeout: true });
    }, TIMEOUT);
    child.on("exit", (code) => {
      clearTimeout(timer);
      resolve({ code });
    });
  });
  if (outcome.timeout) {
    rows.push({
      id,
      run: "cannot",
      reason: `timeout ${TIMEOUT}ms`,
      claims_status: "fail",
      claims: [{ id: "1", ok: false, detail: `timeout ${TIMEOUT}ms` }],
    });
    writeFileSync(join(shardDir, `${id}.json`), `${JSON.stringify(rows.at(-1), null, 2)}\n`);
    continue;
  }
  if (!existsSync(shardPath)) {
    rows.push({
      id,
      run: "cannot",
      reason: `child exit ${outcome.code}: ${stderr.slice(0, 400)}`,
      claims_status: "fail",
      claims: [{ id: "1", ok: false, detail: stderr.slice(0, 400) || stdout.slice(0, 400) }],
    });
    continue;
  }
  rows.push(JSON.parse(readFileSync(shardPath, "utf8")));
}

const pass = rows.filter((row) => row.claims_status === "pass").length;
const summary = {
  metric: "M3CFULL",
  pass,
  total: DECLARE.ids.length,
  ran: rows.length,
  pass_of_declared: `${pass}/${DECLARE.ids.length}`,
  rows,
};
mkdirSync(dirname(outPath), { recursive: true });
if (shard) {
  writeFileSync(outPath, `${JSON.stringify({ ids, rows }, null, 2)}\n`);
} else {
  writeFileSync(outPath, `${JSON.stringify(summary, null, 2)}\n`);
}
process.stdout.write(`M3CFULL ${pass}/${DECLARE.ids.length} (this process ran ${rows.length})\n`);
