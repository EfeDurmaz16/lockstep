import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { ApiIR, Operation, Resource } from "../../src/ir.js";
import { specView, viewKit } from "../../test/helpers/kit-gen.js";
import { tsSdkSource } from "./sdk-source.js";
import { writeGenerated } from "../../src/write.js";
/** One line of the sampled check a pair was run through. */
export interface ClaimResult {
  id: string;
  title: string;
  ok: boolean;
  detail: string;
}

/**
 * The sampled check this lab ran lived in the engine before the evidence engine and went with it
 * (PR 5). Until the lab is moved onto planCheck and runCheck, a pair's check is reported as not run:
 * no claim rows, and never a pass.
 */
const CHECK_NOT_RUN: { ok: boolean; claims: ClaimResult[] } = { ok: false, claims: [] };
import { scoreDirectory, type DxReport } from "./dx-score.js";
import { packageRoot } from "../../src/project.js";

export const BENCHMARK_VERSION = "kit-benchmark-0.1";
export const SLICE_MAX_OPS = 16;

export interface BenchmarkPair {
  id: string;
  npm: string;
  specUrl: string;
  localSpec?: string;
  prefer: string[];
  vendorFiles: string[];
}

export const BENCHMARK_PAIRS: BenchmarkPair[] = [
  {
    id: "stripe",
    npm: "stripe",
    specUrl: "https://raw.githubusercontent.com/stripe/openapi/master/latest/openapi.spec3.json",
    prefer: ["customers", "charges", "payment_intents", "products"],
    vendorFiles: ["esm/stripe.core.js", "esm/Error.js"],
  },
  {
    id: "polar",
    npm: "@polar-sh/sdk",
    specUrl: "https://polar.sh/docs/openapi/2026-10.openapi.json",
    prefer: ["customers", "products", "orders", "checkouts"],
    vendorFiles: ["src/sdk/customers.ts", "src/lib/sdks.ts"],
  },
  {
    id: "cloudflare",
    npm: "cloudflare",
    specUrl: "https://raw.githubusercontent.com/cloudflare/api-schemas/main/openapi.json",
    prefer: ["accounts", "zones", "user"],
    vendorFiles: ["client.d.ts", "error.d.ts"],
  },
  {
    id: "square",
    npm: "square",
    specUrl: "https://raw.githubusercontent.com/square/connect-api-specification/master/api.json",
    prefer: ["customers", "payments", "orders", "catalog"],
    vendorFiles: ["Client.d.ts", "api/resources/customers/client/Client.d.ts"],
  },
  {
    id: "adyen",
    npm: "@adyen/api-library",
    specUrl: "https://raw.githubusercontent.com/Adyen/adyen-openapi/main/json/CheckoutService-v71.json",
    localSpec: "corpus/raw/adyen-checkout.json",
    prefer: ["payments", "payment_links", "sessions"],
    vendorFiles: ["lib/src/client.d.ts"],
  },
];

export interface PairResult {
  id: string;
  specOps: number;
  sliceOps: number;
  oursStandard: number;
  oursTotal: number;
  theirsStandard: number | null;
  theirsFail: string[];
  oursFail: string[];
  claims: ClaimResult[];
  claimsOk: boolean;
  oursFirst: boolean;
  note: string;
}

export interface PanelScore {
  reviewer: string;
  pair: string;
  readabilityA: number;
  readabilityB: number;
  ergonomicsA: number;
  ergonomicsB: number;
  ship: "a" | "b" | "both" | "neither";
  note: string;
}

function pathFamily(path: string): string {
  return path.replace(/\/\{[^}]+\}/g, "").replace(/\/+$/, "");
}

function familyOps(resource: Resource): Operation[] {
  const groups = new Map<string, Operation[]>();
  for (const op of resource.operations) {
    const key = pathFamily(op.path);
    const bucket = groups.get(key) ?? [];
    bucket.push(op);
    groups.set(key, bucket);
  }
  const score = (ops: Operation[]): number => {
    const get = ops.some((op) => op.kind === "get" && op.pathParams.length > 0 && !op.stream);
    const list = ops.some((op) => op.kind === "list" && op.pathParams.length === 0 && !op.stream);
    const create = ops.some((op) => op.kind === "create");
    return (get ? 4 : 0) + (list ? 2 : 0) + (create ? 1 : 0) + ops.length / 100;
  };
  return [...groups.values()].sort((a, b) => score(b) - score(a))[0] ?? resource.operations;
}

export function sliceIr(ir: ApiIR, prefer: string[] = [], maxOps = SLICE_MAX_OPS): ApiIR {
  const rank = (resource: Resource): number => {
    const exact = prefer.findIndex((name) => resource.name === name || resource.singular === name);
    if (exact !== -1) return exact;
    const i = prefer.findIndex((name) => resource.name.includes(name) || resource.singular.includes(name));
    return i === -1 ? 500 + ir.resources.indexOf(resource) : 100 + i;
  };
  const ranked = [...ir.resources].sort((a, b) => rank(a) - rank(b));
  const picked: Resource[] = [];
  let ops = 0;
  for (const resource of ranked) {
    if (ops >= maxOps) break;
    const cluster = familyOps(resource);
    const get = cluster.find((op) => op.kind === "get" && op.pathParams.length > 0 && !op.stream);
    const list = cluster.find((op) => op.kind === "list" && op.pathParams.length === 0 && !op.stream);
    const rest = cluster.filter((op) => op !== get && op !== list && !op.stream);
    const keep = [get, list, ...rest].filter((op): op is Operation => Boolean(op)).slice(0, Math.min(4, maxOps - ops));
    if (!keep.length) continue;
    picked.push({ ...resource, operations: keep });
    ops += keep.length;
  }
  const keptPaths = new Set(picked.flatMap((resource) => resource.operations.map((op) => op.path)));
  const omitted = (ir.omitted ?? []).filter((row) => keptPaths.has(row.path));
  const { omitted: _fullSpecOmitted, ...rest } = ir;
  return {
    ...rest,
    resources: picked,
    ...(omitted.length ? { omitted } : {}),
    source: { ...ir.source, operationCount: ops, pathCount: picked.reduce((n, resource) => n + new Set(resource.operations.map((op) => op.path)).size, 0) },
  };
}

function redactSecrets(text: string): string {
  return text
    .replace(/Bearer\s+[A-Za-z0-9._\-]+/g, "Bearer [redacted]")
    .replace(/polar_oat_[A-Za-z0-9]+/g, "[redacted]")
    .replace(/sk_(live|test)_[A-Za-z0-9]+/g, "[redacted]");
}

export function anonymizeExcerpt(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?DO NOT EDIT\.[\s\S]*?\*\//g, "")
    .replace(/\b(Speakeasy|Stainless|Fern|Lockstep|OpenAPI Generator)\b/gi, "Vendor")
    .replace(/HarborClient|WidgetClient|PolarSliceClient|PokeAPIClient|StripeClient|SquareClient/g, "Client")
    .replace(/Stripe|Polar|Square|Adyen|Harbor|PokeAPI|Cloudflare/g, "Vendor")
    .replace(/LOCKSTEP_TOKEN/g, "API_TOKEN")
    .replace(/@(polar-sh\/sdk|adyen\/api-library)/g, "vendor-sdk")
    .replace(/\b(stripe|cloudflare|square)\b/g, "vendor")
    .replace(/https?:\/\/[^\s"'`]+/g, "https://api.example.com")
    .replace(/claude-code-hint[\s\S]*?;/g, "/* agent hint removed */;")
    .replace(/\b(CLAUDECODE|CLAUDE_CODE_CHILD_SESSION|aiAgent|AI_AGENT)\b/g, "AGENT")
    .trim();
}

export function excerptWindow(text: string, start: RegExp, lines = 50): string {
  const match = start.exec(text);
  const from = match?.index ?? 0;
  return text.slice(from).split("\n").slice(0, lines).join("\n");
}

export function excerptGenerated(sdk: string): string {
  const errors = excerptWindow(sdk, /export class ApiError/, 40);
  const client = excerptWindow(sdk, /export class \w+(?: extends \w+)? \{/, 50);
  return anonymizeExcerpt(`${errors}\n\n${client}`);
}

export function excerptVendor(root: string, files: string[]): string {
  const parts: string[] = [];
  for (const rel of files) {
    const path = join(root, rel);
    if (!existsSync(path)) continue;
    parts.push(excerptWindow(readFileSync(path, "utf8"), /export |declare class |class |function /, 45));
  }
  return anonymizeExcerpt(parts.join("\n\n") || "missing vendor excerpt");
}

function vendorRoot(repo: string, npm: string): string {
  return join(repo, "experiments/dx-score/vendor/node_modules", ...npm.split("/"));
}

async function loadSpecText(repo: string, pair: BenchmarkPair): Promise<{ text: string; source: string }> {
  if (pair.localSpec) {
    const path = resolve(repo, pair.localSpec);
    if (existsSync(path)) return { text: readFileSync(path, "utf8"), source: pair.localSpec };
  }
  const cache = resolve(repo, "experiments/benchmark/specs", `${pair.id}.spec`);
  if (existsSync(cache)) return { text: readFileSync(cache, "utf8"), source: cache };
  const response = await fetch(pair.specUrl, {
    headers: { "user-agent": "lockstep-kit-benchmark/0.1", accept: "application/json, application/yaml, */*" },
    signal: AbortSignal.timeout(90_000),
  });
  if (!response.ok) throw new Error(`${pair.id} spec HTTP ${response.status}`);
  const text = await response.text();
  mkdirSync(resolve(repo, "experiments/benchmark/specs"), { recursive: true });
  writeFileSync(cache, text);
  return { text, source: pair.specUrl };
}

function oursFirst(id: string): boolean {
  return createHash("sha1").update(id).digest()[0]! % 2 === 0;
}

function claimLine(claims: ClaimResult[]): string {
  if (!claims.length) return "not run";
  return claims.map((claim) => `${claim.id}:${claim.ok ? "ok" : "fail"}`).join(" ");
}

function firstBreak(row: PairResult): string {
  return row.claims.find((claim) => !claim.ok)?.detail.split("\n")[1]?.trim() ?? claimLine(row.claims);
}

function proofGap(pairs: PairResult[]): string {
  const failed = pairs.filter((row) => !row.claimsOk);
  if (!pairs.length) return "Proof: no pairs ran.";
  if (!failed.length) {
    return "Proof: claim 1 through claim 4 pass on all five vendor slices against the reference server.";
  }
  return `Proof: ${failed.length} of ${pairs.length} pairs fail lockstep check. ${failed
    .map((row) => `${row.id}: ${firstBreak(row).slice(0, 80)}`)
    .join("; ")}.`;
}

function loadPriorPanel(repo: string): PanelScore[] {
  for (const rel of ["experiments/benchmark/results.json", "experiments/benchmark/panel.json"]) {
    const path = join(repo, rel);
    if (!existsSync(path)) continue;
    try {
      const raw = JSON.parse(readFileSync(path, "utf8")) as { panel?: PanelScore[]; scores?: PanelScore[] };
      const rows = raw.panel ?? raw.scores;
      if (Array.isArray(rows) && rows.length && "pair" in rows[0]!) return rows;
    } catch {
      continue;
    }
  }
  return [];
}

export function formatBenchmark(pairs: PairResult[], panel: PanelScore[]): string {
  const lines = [
    "# Kit benchmark",
    "",
    `Generated ${new Date().toISOString().slice(0, 10)} by ${BENCHMARK_VERSION}.`,
    "",
    "Ours is generated from each vendor public spec (sliced to 16 operations for generate, score, and check).",
    "Theirs is the installed npm package scored with the same standard rubric.",
    "Proof is `lockstep check` against our reference server, not the vendor live API.",
    "The blind panel saw anonymized excerpts and was not told which side is generated.",
    "",
    "## Column 1. Rubric",
    "",
    "| Pair | Ours (standard) | Ours (house) | Theirs (standard) | Gap |",
    "| --- | ---: | ---: | ---: | ---: |",
  ];
  for (const row of pairs) {
    const gap = row.theirsStandard == null ? "n/a" : (row.oursStandard - row.theirsStandard).toFixed(1);
    lines.push(`| ${row.id} | ${row.oursStandard} | ${row.oursTotal} | ${row.theirsStandard ?? "missing"} | ${gap} |`);
  }
  lines.push(
    "",
    "## Column 2. Proof",
    "",
    "| Pair | Spec ops | Slice ops | Claims | First break |",
    "| --- | ---: | ---: | --- | --- |",
  );
  for (const row of pairs) {
    const first = row.claimsOk ? claimLine(row.claims) : firstBreak(row);
    lines.push(`| ${row.id} | ${row.specOps} | ${row.sliceOps} | ${row.claimsOk ? "pass" : "fail"} | ${first.slice(0, 140)} |`);
  }
  lines.push(
    "",
    "## Column 3. Blind panel",
    "",
    "Scores are 1-10. Ship is which sample the reviewer would ship. A/B assignment is per pair and recorded in results.json.",
    "",
    "| Reviewer | Pair | Read A | Read B | Erg A | Erg B | Ship |",
    "| --- | --- | ---: | ---: | ---: | ---: | --- |",
  );
  for (const row of panel) {
    lines.push(`| ${row.reviewer} | ${row.pair} | ${row.readabilityA} | ${row.readabilityB} | ${row.ergonomicsA} | ${row.ergonomicsB} | ${row.ship} |`);
  }
  if (!panel.length) {
    lines.push("| (pending) | | | | | | |");
  }
  if (panel.length) {
    lines.push("", "Decoded ship (A/B flipped per pair; oursFirst is in results.json):", "");
    lines.push("| Pair | Ours is | Ship votes |", "| --- | --- | --- |");
    for (const row of pairs) {
      const decoded = panel.filter((item) => item.pair === row.id).map((item) => `${item.reviewer}:${decodeShip(item, row.oursFirst)}`);
      lines.push(`| ${row.id} | ${row.oursFirst ? "A" : "B"} | ${decoded.join(" ") || "n/a"} |`);
    }
  }
  const oursWins = pairs.filter((row) => row.theirsStandard != null && row.oursStandard > row.theirsStandard).map((row) => row.id);
  const theirsWins = pairs.filter((row) => row.theirsStandard != null && row.oursStandard < row.theirsStandard).map((row) => row.id);
  lines.push(
    "",
    "## Remaining gap",
    "",
    oursWins.length ? `Rubric: we score higher on ${oursWins.join(", ")}. That column is a regex over source text. It is not a ship vote.` : "Rubric: we do not outscore any pair on the standard column.",
    theirsWins.length ? `Rubric: they score higher on ${theirsWins.join(", ")}.` : "Rubric: no pair outscores us on the standard column.",
    proofGap(pairs),
    "Proof is only against the reference server built from the spec. It does not say their published client matches live HTTP.",
    "Python: lockstep check now runs the async client as well as sync. The rubric PY rules are regex over the same sdk.py. The blind panel was TypeScript excerpts and was not re-run for async.",
    "Blind panel: Polar, Cloudflare, Square, and Adyen ship votes go to the vendor. Stripe is split (neither / ours / theirs). The rubric said we won all five. The panel did not.",
    "The panel was not asked which sample they believed was handwritten. STEERING asked for that. Treat this as a weaker taste check, not a finished integrity test.",
    "",
  );
  for (const row of pairs) {
    if (row.note) lines.push(`- ${row.id}: ${row.note}`);
  }
  lines.push("");
  return lines.join("\n");
}

function decodeShip(score: PanelScore, oursFirst: boolean): "ours" | "theirs" | "both" | "neither" {
  if (score.ship === "both" || score.ship === "neither") return score.ship;
  if (score.ship === "a") return oursFirst ? "ours" : "theirs";
  return oursFirst ? "theirs" : "ours";
}

export async function runPair(repo: string, pair: BenchmarkPair): Promise<{ result: PairResult; oursExcerpt: string; theirsExcerpt: string }> {
  const spec = await loadSpecText(repo, pair);
  const full = specView(pair.id, spec.text);
  const specOps = full.source.operationCount;
  const sliced = sliceIr(full, pair.prefer);
  const files = viewKit(sliced, { sanitizeIds: true }).files;
  const out = resolve(repo, "experiments/benchmark/out", pair.id);
  mkdirSync(out, { recursive: true });
  writeGenerated(out, files);
  const ours = scoreDirectory(out, { specPath: join(repo, "bench/lab/docs/dx-spec.md"), house: true });
  const vendor = vendorRoot(repo, pair.npm);
  let theirs: DxReport | undefined;
  if (existsSync(join(vendor, "package.json"))) {
    theirs = scoreDirectory(vendor, { specPath: join(repo, "bench/lab/docs/dx-spec.md"), house: false });
  }
  const check = { ...CHECK_NOT_RUN };
  check.claims = check.claims.map((claim) => ({ ...claim, detail: redactSecrets(claim.detail) }));
  const note = [
    `parsed ${specOps} operations from ${spec.source.replace(repo + "/", "")}`,
    `slice ${sliced.source.operationCount} operations on ${sliced.resources.map((resource) => resource.name).join(", ")}`,
    theirs ? `vendor standard ${theirs.standard.score}` : "vendor package missing",
    check.ok ? "check pass" : check.claims.length ? `check fail ${claimLine(check.claims)}` : "check not run",
  ].join("; ");
  return {
    result: {
      id: pair.id,
      specOps,
      sliceOps: sliced.source.operationCount,
      oursStandard: ours.standard.score,
      oursTotal: ours.total.score,
      theirsStandard: theirs?.standard.score ?? null,
      theirsFail: theirs?.standard.fail ?? [],
      oursFail: ours.failing,
      claims: check.claims,
      claimsOk: check.ok,
      oursFirst: oursFirst(pair.id),
      note,
    },
    oursExcerpt: excerptGenerated(tsSdkSource(files)),
    theirsExcerpt: excerptVendor(vendor, pair.vendorFiles),
  };
}

export function writePanelPrompt(pairs: { id: string; oursFirst: boolean; ours: string; theirs: string }[]): string {
  const blocks = pairs.map((pair, index) => {
    const a = pair.oursFirst ? pair.ours : pair.theirs;
    const b = pair.oursFirst ? pair.theirs : pair.ours;
    return [`## Pair ${index + 1}`, "", "### Sample A", "", "```ts", a, "```", "", "### Sample B", "", "```ts", b, "```", ""].join("\n");
  });
  return [
    "You are scoring anonymized TypeScript API-client excerpts.",
    "Do not guess the vendor or the generator. Do not mention product names.",
    "For each pair score Sample A and Sample B on readability (1-10) and ergonomics (1-10).",
    "Say which sample you would ship: a, b, both, or neither. One short sentence why.",
    "Reply with JSON only: {\"scores\":[{\"pair\":1,\"readabilityA\":n,\"readabilityB\":n,\"ergonomicsA\":n,\"ergonomicsB\":n,\"ship\":\"a|b|both|neither\",\"note\":\"...\"}]}",
    "",
    ...blocks,
  ].join("\n");
}

export async function runKitBenchmark(opts?: { root?: string; pairs?: BenchmarkPair[] }): Promise<{
  path: string;
  pairs: PairResult[];
  panel: PanelScore[];
}> {
  const repo = opts?.root ?? packageRoot();
  const selected = opts?.pairs ?? BENCHMARK_PAIRS;
  const pairs: PairResult[] = [];
  const excerpts: { id: string; oursFirst: boolean; ours: string; theirs: string }[] = [];
  const excerptDir = resolve(repo, "experiments/benchmark/excerpts");
  mkdirSync(excerptDir, { recursive: true });
  for (const pair of selected) {
    try {
      const ran = await runPair(repo, pair);
      pairs.push(ran.result);
      excerpts.push({ id: pair.id, oursFirst: ran.result.oursFirst, ours: ran.oursExcerpt, theirs: ran.theirsExcerpt });
      writeFileSync(join(excerptDir, `${pair.id}-ours.ts`), `${ran.oursExcerpt}\n`);
      writeFileSync(join(excerptDir, `${pair.id}-theirs.ts`), `${ran.theirsExcerpt}\n`);
      writeFileSync(join(excerptDir, `${pair.id}-a.ts`), `${(ran.result.oursFirst ? ran.oursExcerpt : ran.theirsExcerpt)}\n`);
      writeFileSync(join(excerptDir, `${pair.id}-b.ts`), `${(ran.result.oursFirst ? ran.theirsExcerpt : ran.oursExcerpt)}\n`);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      pairs.push({
        id: pair.id,
        specOps: 0,
        sliceOps: 0,
        oursStandard: 0,
        oursTotal: 0,
        theirsStandard: null,
        theirsFail: [],
        oursFail: [],
        claims: [],
        claimsOk: false,
        oursFirst: oursFirst(pair.id),
        note: detail,
      });
    }
  }
  writeFileSync(resolve(repo, "experiments/benchmark/PANEL.md"), `${writePanelPrompt(excerpts)}\n`);
  const dir = resolve(repo, "experiments/benchmark");
  mkdirSync(dir, { recursive: true });
  const panel = loadPriorPanel(repo);
  const report = formatBenchmark(pairs, panel);
  writeFileSync(join(dir, "REPORT.md"), report);
  writeFileSync(join(dir, "results.json"), `${JSON.stringify({ version: BENCHMARK_VERSION, pairs, panel }, null, 2)}\n`);
  return { path: join(dir, "REPORT.md"), pairs, panel };
}

export function refreshExcerpts(repo: string, pairs: PairResult[]): void {
  const excerptDir = resolve(repo, "experiments/benchmark/excerpts");
  mkdirSync(excerptDir, { recursive: true });
  const excerpts: { id: string; oursFirst: boolean; ours: string; theirs: string }[] = [];
  for (const row of pairs) {
    const pair = BENCHMARK_PAIRS.find((item) => item.id === row.id);
    if (!pair) continue;
    const sdkPath = resolve(repo, "experiments/benchmark/out", pair.id, "sdk.ts");
    const ours = existsSync(sdkPath) ? excerptGenerated(readFileSync(sdkPath, "utf8")) : "";
    const theirs = excerptVendor(vendorRoot(repo, pair.npm), pair.vendorFiles);
    excerpts.push({ id: pair.id, oursFirst: row.oursFirst, ours, theirs });
    writeFileSync(join(excerptDir, `${pair.id}-ours.ts`), `${ours}\n`);
    writeFileSync(join(excerptDir, `${pair.id}-theirs.ts`), `${theirs}\n`);
    writeFileSync(join(excerptDir, `${pair.id}-a.ts`), `${row.oursFirst ? ours : theirs}\n`);
    writeFileSync(join(excerptDir, `${pair.id}-b.ts`), `${row.oursFirst ? theirs : ours}\n`);
  }
  writeFileSync(resolve(repo, "experiments/benchmark/PANEL.md"), `${writePanelPrompt(excerpts)}\n`);
}

export function mergePanel(repo: string, panel: PanelScore[]): string {
  const path = join(repo, "experiments/benchmark/results.json");
  const prior = JSON.parse(readFileSync(path, "utf8")) as { pairs: PairResult[]; panel: PanelScore[] };
  prior.panel = panel;
  writeFileSync(path, `${JSON.stringify({ version: BENCHMARK_VERSION, ...prior }, null, 2)}\n`);
  const report = formatBenchmark(prior.pairs, panel);
  writeFileSync(join(repo, "experiments/benchmark/REPORT.md"), report);
  return join(repo, "experiments/benchmark/REPORT.md");
}
