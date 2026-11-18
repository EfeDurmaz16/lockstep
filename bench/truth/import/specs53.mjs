#!/usr/bin/env node
// One-time build of bench/data/corpus/specs53.lock.json (the 53 real specs of the architecture
// regrade's parser-coverage table) and bench/data/corpus/gate-kits.json (every pinned spec id
// bench resolves that corpus/gate/manifest.json does not carry). No spec body is committed: each
// entry is a URL plus the sha256 of the exact bytes the regrade read. Run from the repo root:
//   node bench/truth/import/specs53.mjs <regrade-evidence> <spec-dir> <pins.jsonl>...
// spec-dir: the regrade's local copies (parser-coverage/specs); pins.jsonl: the output lines of
// bench/truth/import/resolve-pins.py (one JSON object per spec: key, sha256, pin, url, commit).
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

const [evidence, specDir, ...pinFiles] = process.argv.slice(2);
if (!evidence || !specDir || !pinFiles.length) throw new Error("usage: specs53.mjs <regrade-evidence> <spec-dir> <pins.jsonl>...");
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const sha = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");
const root = process.cwd();
const gate = readJson(join(root, "corpus", "gate", "manifest.json")).specs;
const fetchLock = readJson(join(root, "corpus", "fetch-lock.json")).entries;
const pins = new Map();
for (const file of pinFiles) for (const line of readFileSync(file, "utf8").split("\n")) if (line.startsWith("{")) pins.set(JSON.parse(line).key, JSON.parse(line));
const formatOf = (path) => (/\.ya?ml$/.test(path) ? "yaml" : "json");
const parserCoverage = readJson(join(evidence, "architecture", "cov", "specs.json")).filter((row) => row.key !== "petstore-v3");

/** Where a spec's bytes come from: the gate manifest, the repo's fetch lock, or the resolver. */
function pinOf(key, file, hash) {
  const fromGate = gate.find((row) => row.sha256 === hash);
  if (fromGate) return { id: fromGate.id, url: fromGate.url, pin: "gate", ...(fromGate.commit ? { commit: fromGate.commit } : {}) };
  const fromLock = fetchLock.find((row) => row.rawSha256 === hash);
  if (fromLock) return { id: `s53-${key}`, url: fromLock.sourceIdentity.replace(/^url:/, ""), pin: "fetch-lock" };
  const resolved = pins.get(key);
  if (resolved?.url && resolved.sha256 === hash) return { id: `s53-${key}`, url: resolved.url, pin: resolved.pin, ...(resolved.commit ? { commit: resolved.commit } : {}) };
  return { id: `s53-${key}`, pin: "none", note: resolved?.note ?? "a local copy with no public URL recorded" };
}

const specs = [];
for (const row of parserCoverage) {
  const file = row.path.replace("/tmp/lockstep-research/out/parser-coverage/specs", specDir);
  if (file.includes("/do-repo/")) {
    // A multi-file spec: the entry file of a git checkout (digitalocean/openapi at the commit the
    // regrade's clone was on), pinned by commit and entry path; its sha256 is the entry file's.
    specs.push({ id: `s53-${row.key}`, key: row.key, pin: "git-tree", repo: "digitalocean/openapi", commit: "21ded440c76012fc680661c87a244251ca705024", entry: file.split("/do-repo/")[1], sha256: sha(file), bytes: statSync(file).size, format: formatOf(file), openapi: row.version, specOps: Number(row.specOps), note: "multi-file: ensureSpec cannot fetch it by one URL; check out the commit and pass the entry path" });
    continue;
  }
  const hash = sha(file);
  specs.push({ key: row.key, ...pinOf(row.key, file, hash), sha256: hash, bytes: statSync(file).size, format: formatOf(file), openapi: row.version, specOps: Number(row.specOps) });
}
const order = ["id", "key", "pin", "url", "commit", "repo", "entry", "sha256", "bytes", "format", "openapi", "specOps", "note"];
const tidy = (row) => Object.fromEntries(order.filter((key) => row[key] !== undefined).map((key) => [key, row[key]]));
writeFileSync(
  join(root, "bench", "data", "corpus", "specs53.lock.json"),
  `${JSON.stringify(
    {
      schema: "bench.specs53-lock/v1",
      source: "regrade-evidence/architecture/cov/specs.json (the 53 real specs of the parser-coverage table; Petstore, the control, left out) and the regrade's local copies, hashed",
      pins: {
        gate: "the same bytes as an entry of corpus/gate/manifest.json: its id and commit URL",
        "fetch-lock": "the same bytes as an entry of corpus/fetch-lock.json: its source URL",
        commit: "a raw.githubusercontent.com URL at the oldest commit whose blob equals these bytes (git hash-object, blobless clone)",
        "url-sha256": "a versioned URL that served these bytes on 2026-11-18 (APIs.guru); ensureSpec refuses it if the bytes change",
        "git-tree": "a multi-file spec: repo, commit and entry path",
        none: "no public URL serves these bytes; the id cannot be fetched and a criterion that needs it says unknown",
      },
      counts: { specs: specs.length, fetchable: specs.filter((row) => row.url).length, byPin: specs.reduce((acc, row) => ({ ...acc, [row.pin]: (acc[row.pin] ?? 0) + 1 }), {}) },
      specs: specs.map(tidy),
    },
    null,
    2,
  )}\n`,
);

// gate-kits.json: pins for every spec id bench refers to that the repo's gate manifest does not
// carry (the specs53 entries, and the specs the labels and criteria name).
const extraIds = [
  ["stripe-2026-11-17", "stripe", "the Stripe spec the published-SDK audit and the 53-spec table read (stripe/openapi spec3.json on 2026-11-17); the gate's stripe id is a newer file"],
  ["adyen-checkout-v70", "adyen-checkout-v70", "change-impact real pair, base"],
  ["clerk-bapi-2024-10-01", "clerk-2024-10-01", "change-impact real pair, base"],
  ["clerk-bapi-2026-05-12", "clerk-2026-05-12", "change-impact real pair, head; also the Clerk spec of the check-engine false reds"],
  ["intercom-2.14", "intercom-2.14", "change-impact real pair, base (the head is the gate's intercom)"],
];
const kits = specs.filter((row) => row.pin !== "gate" && row.url).map((row) => ({ id: row.id, url: row.url, sha256: row.sha256, format: row.format, real: true, set: "specs53" }));
for (const [id, key, why] of extraIds) {
  const resolved = pins.get(key);
  const same = specs.find((row) => row.key === key);
  const url = resolved?.url ?? same?.url;
  const hash = resolved?.sha256 ?? same?.sha256;
  if (url && hash) kits.push({ id, url, sha256: hash, format: url.endsWith(".json") ? "json" : "yaml", real: true, set: "labels", why });
}
writeFileSync(
  join(root, "bench", "data", "corpus", "gate-kits.json"),
  `${JSON.stringify(
    {
      schema: "bench.gate-kits/v1",
      note: "Pins merged over corpus/gate/manifest.json by bench/core/kits.ts. Which kits each tier grades is in bench/data/tiers.json (stage: resend; merge: resend, pagerduty, hetzner-cloud, openai, all from the gate manifest). This file adds the ids the 53-spec table (AR-03) and the label sets name.",
      tiers: { stage: ["resend"], merge: ["resend", "pagerduty", "hetzner-cloud", "openai"], nightly: ["resend", "pagerduty", "hetzner-cloud", "openai", "github", "stripe"] },
      specs: kits,
      notPinned: specs.filter((row) => !row.url).map((row) => ({ id: row.id, pin: row.pin, note: row.note })).concat([{ id: "whop", pin: "none", note: "the check-engine Whop spec (whop-full.json, sha256 b681d9c34365) is a local copy with no public URL; check-engine/CE-01 names it" }]),
    },
    null,
    2,
  )}\n`,
);
process.stdout.write(`specs53: ${specs.length} specs, ${specs.filter((row) => row.url).length} fetchable; gate-kits: ${kits.length} pins\n`);
