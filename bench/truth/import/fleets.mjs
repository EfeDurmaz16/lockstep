#!/usr/bin/env node
// One-time build of bench/data/corpus/fleets.lock.json: the orgs and SDK sources the fleet rows run
// on, in two strata, every source pinned to a commit with `git ls-remote` (no clone) or, for the
// labeled regrade fleets, to the commit that was current when the regrade read it (a tree-less
// clone into scratch, commits only). Run from the repo root after `pnpm build:bench`:
//   node bench/truth/import/fleets.mjs <research-dir> <corpus-scratch-dir> <scratch-dir>
// research-dir: experiments/research/2026-11-17; corpus-scratch-dir: the corpus agents' scratch
// (per-corpus routes outputs and run lists); scratch-dir: where tree-less clones may go.
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import { seededShuffle } from "../../../dist/src/stats/index.js";

const run = promisify(execFile);
const [research, corpus, scratch] = process.argv.slice(2);
if (!research || !corpus || !scratch) throw new Error("usage: fleets.mjs <research-dir> <corpus-scratch-dir> <scratch-dir>");
const EVIDENCE = join(research, "regrade-evidence");
const SEED = "fleets-2026-11-17";
const REGRADE_READ_BEFORE = "2026-11-17T23:59:59Z";
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const files = (dir, test = () => true) => (existsSync(dir) ? readdirSync(dir).filter(test) : []);

/** @type {Map<string, {org: string, stratum: string, corpus: string, docs?: string, labeled?: boolean, sources: Map<string, {label: string, repo: string, subdir?: string}>}>} */
const orgs = new Map();
function add(orgId, stratum, corpusName, repo, label, extra = {}) {
  const org = orgs.get(orgId) ?? { org: orgId, stratum, corpus: corpusName, sources: new Map() };
  const key = `${repo.toLowerCase()}${extra.subdir ? `/${extra.subdir}` : ""}`;
  if (!org.sources.has(key)) org.sources.set(key, { label, repo, ...extra });
  orgs.set(orgId, org);
}
const LANG = { ts: "node", js: "node", javascript: "node", typescript: "node", py: "python", python: "python", go: "go", rb: "ruby", ruby: "ruby", java: "java", kotlin: "kotlin", php: "php", cs: "csharp", csharp: "csharp", rust: "rust", swift: "swift" };
/** A source label from the repo name's tokens first (node-asana is node), then the reader's language. */
const TOKENS = [["python", "python"], ["py", "python"], ["nodejs", "node"], ["node", "node"], ["js", "node"], ["javascript", "node"], ["typescript", "node"], ["ts", "node"], ["golang", "go"], ["go", "go"], ["ruby", "ruby"], ["rb", "ruby"], ["gem", "ruby"], ["java", "java"], ["kotlin", "kotlin"], ["php", "php"], ["dotnet", "csharp"], ["csharp", "csharp"], ["net", "csharp"], ["netstandard", "csharp"], ["rust", "rust"], ["swift", "swift"], ["cli", "cli"], ["mcp", "mcp"]];
function labelOf(repo, routesFile) {
  const tokens = repo.split("/")[1].toLowerCase().split(/[-_.]+/);
  for (const [token, label] of TOKENS) if (tokens.includes(token)) return label;
  if (routesFile && existsSync(routesFile)) {
    try {
      const language = readJson(routesFile).languages?.[0];
      if (language && LANG[language]) return LANG[language];
    } catch {}
  }
  return repo.split("/")[1].toLowerCase();
}

// --- Buyer stratum, part 1: the 7 fleets the regrade ran and hand-checked (labels exist). -----
const REGRADE_FLEETS = {
  jotform: "https://api.jotform.com/docs/",
  dwolla: "https://developers.dwolla.com/docs/api-reference",
  brevo: "https://developers.brevo.com/reference",
  activecampaign: "https://developers.activecampaign.com/reference",
  postmark: "https://postmarkapp.com/developer/api/overview",
  getresponse: "https://apireference.getresponse.com/",
  airtable: "https://airtable.com/developers/web/api/introduction",
};
for (const [orgId, docs] of Object.entries(REGRADE_FLEETS)) {
  // The labels and sources exactly as the regrade's fleet run took them (fleet.json surfaces).
  for (const surface of readJson(join(EVIDENCE, "fleet-report", orgId, "fleet", "fleet.json")).surfaces ?? []) {
    const source = String(surface.source ?? "");
    if (!surface.id?.startsWith("sdk:") || !source.startsWith("github:")) continue;
    add(orgId, "buyer", "regrade/fleet-report", source.slice("github:".length).replace(/#.*$/, ""), surface.label);
  }
  const org = orgs.get(orgId);
  if (org) Object.assign(org, { docs, labeled: true, corpus: "regrade/fleet-report" });
}
const LABELED = new Set(Object.keys(REGRADE_FLEETS));

// --- Buyer stratum, part 2: the market list's core segment (active hand-written server SDKs in
// three or more languages, market/penetration.md), plus ShipEngine (PLAN section 3). -----------
const CORE = ["Slack", "Plivo", "Contentful", "Resend", "Ably", "LiveKit", "Flagsmith", "Zendesk", "Vonage", "Supabase", "Checkout.com", "Razorpay", "EasyPost", "Pusher", "WebScraping.AI", "Mailgun", "Sanity", "Cloudinary", "Weaviate", "LiveChat", "Postmark", "Smartsheet", "Loops", "TrueLayer", "Greip", "Customer.io", "Cronofy", "Firecrawl", "Intuit QuickBooks", "Shopify"];
const NOT_SDK = /(test|sample|example|jsdoc|changelog|signing|transformation-builder|oauth2|discovery|runtime|hooks|repl|radar|app_framework|bifur|resource-bindings|recommend|engram|stream-sdk|laravel|function-|buy-sdk|connect_ruby|api_client$|accounts-sdk|products-sdk|developer-sdk|sdk-core|swift|android|ios|dart|scala|flutter)/i;
const companies = new Map(readJson(join(research, "market", "penetration-data.json")).companies.map((row) => [row.company, row]));
const BUYER_ID = { "Checkout.com": "checkout", "Customer.io": "customerio", "Intuit QuickBooks": "intuit", "WebScraping.AI": "webscraping-ai", Postmark: "postmark", Sanity: "sanity-io", Slack: "slackapi", Greip: "greipio", Loops: "loops-so" };
for (const name of CORE) {
  const company = companies.get(name);
  if (!company) continue;
  const orgId = BUYER_ID[name] ?? company.github_owner.toLowerCase();
  if (LABELED.has(orgId)) continue; // the regrade's own source list stays exact for labeled fleets
  for (const repo of company.repos.filter((row) => !row.archived && !NOT_SDK.test(row.repo.split("/")[1])).map((row) => row.repo)) add(orgId, "buyer", "market/penetration-data.json", repo, labelOf(repo));
}
for (const repo of ["ShipEngine/shipengine-js", "ShipEngine/shipengine-python", "ShipEngine/shipengine-java", "ShipEngine/shipengine-ruby"]) add("shipengine", "buyer", "campaign2/corpus-content-commerce.md", repo, labelOf(repo));
const BUYERS = new Set([...orgs.keys()]);

// --- Well-known stratum: the 9 corpus groups (campaign2/corpus-*.md), every source their
// `routes` runs read. Orgs already in the buyer stratum are not repeated. ---------------------
function wellKnown(orgId, corpusName, repo, label) {
  const id = orgId.toLowerCase();
  const mapped = id === "activecampaign" && /postmark/i.test(repo) ? "postmark" : id === "wildbit" ? "postmark" : id;
  if (BUYERS.has(mapped)) return;
  add(mapped, "well-known", corpusName, repo, label);
}
const C = (name) => join(corpus, `corpus-${name}`);
for (const file of files(join(C("ai"), "routes"), (name) => name.endsWith(".json"))) {
  const [owner, repo] = basename(file, ".json").split("__");
  if (repo) wellKnown(owner, "ai", `${owner}/${repo}`, labelOf(`${owner}/${repo}`, join(C("ai"), "routes", file)));
}
for (const owner of files(join(C("content-commerce"), "routes"))) for (const file of files(join(C("content-commerce"), "routes", owner), (name) => name.endsWith(".json"))) wellKnown(owner, "content-commerce", `${owner}/${basename(file, ".json")}`, labelOf(`${owner}/${basename(file, ".json")}`, join(C("content-commerce"), "routes", owner, file)));
for (const file of files(join(C("forms-finance"), "routes"), (name) => name.endsWith(".json"))) {
  const stem = basename(file, ".json");
  const cut = stem.indexOf("_");
  wellKnown(stem.slice(0, cut), "forms-finance", `${stem.slice(0, cut)}/${stem.slice(cut + 1)}`, labelOf(`${stem.slice(0, cut)}/${stem.slice(cut + 1)}`, join(C("forms-finance"), "routes", file)));
}
for (const owner of files(join(C("identity"), "out"))) for (const file of files(join(C("identity"), "out", owner, "routes"), (name) => name.endsWith(".json") && !name.startsWith("npm-"))) wellKnown(owner, "identity", `${owner}/${basename(file, ".json")}`, labelOf(`${owner}/${basename(file, ".json")}`, join(C("identity"), "out", owner, "routes", file)));
if (existsSync(join(C("infra"), "bin", "targets.tsv"))) {
  for (const line of readFileSync(join(C("infra"), "bin", "targets.tsv"), "utf8").split("\n").filter(Boolean)) {
    const [org, label, url, subdir] = line.split("\t");
    if (!existsSync(join(C("infra"), "routes", `${label}.json`))) continue;
    const repo = url.replace("https://github.com/", "");
    const id = org.toLowerCase();
    if (BUYERS.has(id)) continue;
    add(id, "well-known", "infra", repo, label, subdir && subdir !== "-" ? { subdir } : {});
  }
}
for (const file of files(join(C("messaging"), "out", "routes"), (name) => name.endsWith(".json"))) {
  const [owner, repo] = basename(file, ".json").split("__");
  if (repo) wellKnown(owner, "messaging", `${owner}/${repo}`, labelOf(`${owner}/${repo}`, join(C("messaging"), "out", "routes", file)));
}
for (const owner of files(join(C("observability"), "out"))) {
  for (const file of files(join(C("observability"), "out", owner, "routes"), (name) => name.endsWith(".json"))) {
    const source = String(readJson(join(C("observability"), "out", owner, "routes", file)).source ?? "");
    const match = /clones\/([^/]+)\/([^/]+)(?:\/(.+))?$/.exec(source);
    if (match) {
      if (BUYERS.has(owner.toLowerCase())) continue;
      add(owner.toLowerCase(), "well-known", "observability", `${match[1]}/${match[2]}`, basename(file, ".json"), match[3] ? { subdir: match[3] } : {});
    }
  }
}
for (const owner of files(join(C("payments"), "out"))) {
  const log = join(C("payments"), "out", owner, "log.txt");
  if (!existsSync(log)) continue;
  const lines = readFileSync(log, "utf8").split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const clone = /^clone (\S+)/.exec(lines[index]);
    const routes = /^routes (\S+) exit/.exec(lines[index + 1] ?? "");
    if (clone && routes) wellKnown(owner, "payments", clone[1], routes[1]);
  }
}
for (const file of files(join(C("saas"), "out"), (name) => name.endsWith(".routes.json"))) {
  const [owner, repo] = basename(file, ".routes.json").split("__");
  if (repo) wellKnown(owner, "saas", `${owner}/${repo}`, labelOf(`${owner}/${repo}`, join(C("saas"), "out", file)));
}

// --- Pin every source. ----------------------------------------------------------------------
async function pool(items, size, work) {
  const queue = [...items];
  await Promise.all(Array.from({ length: size }, async () => {
    while (queue.length) await work(queue.shift());
  }));
}
mkdirSync(join(scratch, "fleet-pins"), { recursive: true });
const failures = [];
const allSources = [...orgs.values()].flatMap((org) => [...org.sources.values()].map((source) => ({ org, source })));
await pool(allSources, 12, async ({ org, source }) => {
  const url = `https://github.com/${source.repo}.git`;
  try {
    if (org.labeled) {
      // The commit that was current when the regrade read the repo.
      const dir = join(scratch, "fleet-pins", source.repo.replace("/", "__"));
      if (!existsSync(dir)) await run("git", ["clone", "--quiet", "--bare", "--filter=tree:0", "--single-branch", url, dir], { timeout: 300_000 });
      const { stdout } = await run("git", ["-C", dir, "rev-list", "-1", `--before=${REGRADE_READ_BEFORE}`, "HEAD"]);
      source.sha = stdout.trim();
      source.pin = "head-at-regrade";
    } else {
      const { stdout } = await run("git", ["ls-remote", url, "HEAD"], { timeout: 60_000, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
      source.sha = stdout.split(/\s+/)[0];
      source.pin = "ls-remote-head";
    }
    if (!/^[0-9a-f]{40}$/.test(source.sha ?? "")) throw new Error(`no commit for ${source.repo}`);
  } catch (error) {
    failures.push({ org: org.org, repo: source.repo, reason: String(error.message ?? error).split("\n")[0].slice(0, 160) });
    source.sha = undefined;
  }
});

// Unique labels inside one org (fleet takes label=source pairs).
const out = [];
for (const org of [...orgs.values()].sort((a, b) => a.org.localeCompare(b.org))) {
  const seen = new Map();
  const sources = [...org.sources.values()]
    .filter((source) => source.sha)
    .sort((a, b) => a.repo.localeCompare(b.repo))
    .map((source) => {
      const count = (seen.get(source.label) ?? 0) + 1;
      seen.set(source.label, count);
      return { label: count === 1 ? source.label : `${source.label}-${count}`, repo: source.repo, sha: source.sha, pin: source.pin, ...(source.subdir ? { subdir: source.subdir } : {}) };
    });
  if (!sources.length) continue;
  out.push({ org: org.org, stratum: org.stratum, corpus: org.corpus, ...(org.docs ? { docs: org.docs } : {}), labeled: Boolean(org.labeled), handChecked: false, heldOut: false, sources });
}
// Held out from all tuning: drawn with a fixed seed from the orgs nobody has hand-checked yet. An
// org named in a hand-check section of the regrade or of a corpus report has been read by the
// builders (and its reader bugs will be fixed against it), so it cannot be held out.
const handChecked = [
  ...["ai", "content-commerce", "forms-finance", "identity", "infra", "messaging", "observability", "payments", "saas"].map((group) => {
    const text = readFileSync(join(research, "campaign2", `corpus-${group}.md`), "utf8");
    return text.split(/\n(?=## )/).filter((section) => /^## .*(hand[- ]check|fleet verdicts|reader quality|fleet results|per-org detail|org by org)/i.test(section)).join("\n");
  }),
  readFileSync(join(research, "regrade", "fleet-report.md"), "utf8"),
  readFileSync(join(research, "regrade", "published-sdk-audit.md"), "utf8"),
]
  .join("\n")
  .toLowerCase();
/** The names the reports use for an org whose lock id is its GitHub owner. */
const SPOKEN = { togethercomputer: "together", "kinde-oss": "kinde", stytchauth: "stytch", "pinecone-io": "pinecone", "cohere-ai": "cohere", getsentry: "sentry", segmentio: "segment", makenotion: "notion", "ramp-public": "ramp", "loops-so": "loops", "webscraping-ai": "webscraping", xeroapi: "xero", mercurytechnologies: "mercury", "modern-treasury": "modern treasury", forcedotcom: "salesforce", salesforcecli: "salesforce", slackapi: "slack", "sanity-io": "sanity", greipio: "greip", huggingface: "hugging face" };
const named = (org) => [org, org.replace(/-/g, " "), org.replace(/-?(oss|auth|io|ai|hq|so|public|technologies)$/, ""), SPOKEN[org] ?? org].some((name) => name.length >= 3 && new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(handChecked));
for (const row of out) row.handChecked = row.labeled || named(row.org);
for (const [stratum, count] of [["well-known", 10], ["buyer", 8]]) {
  const pool = out.filter((row) => row.stratum === stratum && !row.handChecked).map((row) => row.org).sort();
  for (const org of seededShuffle(pool, `${SEED}:${stratum}`).slice(0, count)) out.find((row) => row.org === org).heldOut = true;
}
const lock = {
  schema: "bench.fleets-lock/v1",
  pinnedAt: new Date().toISOString().slice(0, 10),
  seed: SEED,
  rules: {
    strata: "buyer: the 7 fleets the fleet-report regrade ran and hand-checked, the market list's core segment (market/penetration.md, 30 companies) and ShipEngine; well-known: every org of the 9 corpus groups (campaign2/corpus-*.md) not already a buyer",
    sources: "labeled fleets keep the regrade's exact source list; corpus orgs keep the sources their routes runs read; market orgs keep their non-archived SDK repos from penetration-data.json, minus test, sample, client-side and helper repos",
    pins: "head-at-regrade: the last commit before 2026-11-17T23:59:59Z (what the regrade read); ls-remote-head: HEAD when this lock was built",
    heldOut: "10 well-known and 8 buyer orgs, drawn with seededShuffle(seed:stratum) from the orgs no hand-check section of the regrade or the corpus reports names (handChecked false); never used to tune a reader or a rule",
  },
  counts: {
    orgs: out.length,
    sources: out.reduce((sum, row) => sum + row.sources.length, 0),
    wellKnown: out.filter((row) => row.stratum === "well-known").length,
    buyer: out.filter((row) => row.stratum === "buyer").length,
    heldOut: { "well-known": out.filter((row) => row.stratum === "well-known" && row.heldOut).length, buyer: out.filter((row) => row.stratum === "buyer" && row.heldOut).length },
    handChecked: out.filter((row) => row.handChecked).length,
    notPinned: failures.length,
  },
  notPinned: failures.sort((a, b) => a.repo.localeCompare(b.repo)),
  orgs: out,
};
mkdirSync(join(process.cwd(), "bench", "data", "corpus"), { recursive: true });
writeFileSync(join(process.cwd(), "bench", "data", "corpus", "fleets.lock.json"), `${JSON.stringify(lock, null, 2)}\n`);
process.stdout.write(`fleets.lock: ${JSON.stringify(lock.counts)}\n`);
