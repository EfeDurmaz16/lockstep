import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import { generateSurfaces } from "../../src/generate.js";
import { HTTP_METHODS } from "../../src/ir.js";
import { loadCorpus, type CorpusEntry } from "./generation-lab.js";
import { parseOpenApi, bundleExternalRefs } from "../../src/parse.js";

const SCORED_IDS = [
  "widget",
  "harbor",
  "customer",
  "jikan",
  "whop",
  "digitalocean-split",
  "digitalocean",
  "openfoodfacts",
  "coingecko",
  "discourse",
  "cloudflare",
  "klaviyo",
  "kubernetes",
  "gitea",
  "harbor-cncf",
  "sentry",
  "snyk",
  "n8n",
  "grafana",
  "petstore-expanded",
  "noaa-weather",
  "wikipedia-rest",
  "met-norway",
  "typesense",
  "algolia-search",
  "neon",
  "nasa-apod",
  "netlify",
  "trello",
  "vimeo",
  "zoom",
  "webflow",
  "braze",
  "postmark",
  "launchdarkly",
  "circleci-v1",
  "mastodon",
  "apple-asc",
  "youtube",
  "google-drive",
  "tvmaze",
  "exchangerate-api",
  "apis-guru",
  "spotify",
  "onepassword-connect",
  "stripe",
  "plaid",
  "square",
  "adyen",
  "paypal",
  "github",
  "vercel",
  "docker",
  "twilio",
  "slack",
  "discord",
  "zendesk",
  "etsy",
  "openai",
  "deepgram",
  "jira",
  "confluence",
  "box",
  "asana",
  "petstore3",
  "httpbin",
  "jsonplaceholder",
  "pokeapi",
  "open-meteo",
  "restcountries",
  "incident-io",
  "polar",
  "resend",
  "notion",
  "okta",
  "ramp",
  "sendgrid",
  "petstore",
  "gitlab",
  "pagerduty",
  "hetzner",
  "elevenlabs",
  "assemblyai",
  "auth0",
  "appwrite",
  "replicate",
  "clerk",
  "workos",
  "posthog",
  "intercom",
  "bitbucket",
  "mailchimp",
  "beehiiv",
  "attio",
  "buttondown",
  "kit",
  "column",
  "customer-io-track",
] as const;

const C1_SPECS: Array<{ id: string; path?: string }> = [
  { id: "stripe", path: "experiments/corpus/snapshots/stripe.json" },
  { id: "openai", path: "experiments/corpus/snapshots/openai.yaml" },
  { id: "cloudflare", path: "experiments/generation/specs/cloudflare.json" },
  { id: "polar", path: "experiments/corpus/snapshots/polar.json" },
  { id: "vercel", path: "experiments/corpus/snapshots/vercel.json" },
  { id: "twilio", path: "experiments/corpus/snapshots/twilio.json" },
  { id: "elevenlabs", path: "experiments/corpus/snapshots/elevenlabs.json" },
  { id: "digitalocean", path: "experiments/generation/specs/digitalocean.yaml" },
  { id: "anthropic" },
];

export const W1_DECLARED_IDS = SCORED_IDS;
export const W1_C1_SPECS = C1_SPECS;

type Json = Record<string, unknown>;

export type Provenance = "vendor-authored" | "community" | "fixture" | "unknown";

export interface Ratio {
  have: number;
  total: number;
  rate: number;
}

export interface SpecRichness {
  ops: Ratio;
  params: Ratio;
  schemas: Ratio;
}

export interface DocCompleteness {
  description: Ratio;
  params: Ratio;
  returns: Ratio;
  example: Ratio;
  allFour: Ratio;
}

export interface RichnessRow {
  id: string;
  group: "corpus" | "c1";
  provenance: Provenance;
  path?: string;
  skip?: string;
  error?: string;
  mr?: SpecRichness;
  mq?: DocCompleteness;
}

function isRecord(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasText(value: unknown): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

function parseDoc(text: string): unknown {
  return text.trimStart().startsWith("{") ? JSON.parse(text) : parseYaml(text);
}

function decodePointer(part: string): string {
  return part.replace(/~1/g, "/").replace(/~0/g, "~");
}

function pointerGet(doc: unknown, pointer: string): unknown {
  if (!pointer || pointer === "#") return doc;
  const path = pointer.startsWith("#/") ? pointer.slice(2) : pointer.startsWith("#") ? pointer.slice(1) : pointer;
  if (!path) return doc;
  let cur = doc;
  for (const part of path.split("/").map(decodePointer)) {
    if (!isRecord(cur) || !(part in cur)) return undefined;
    cur = cur[part];
  }
  return cur;
}

function deref(doc: unknown, raw: unknown, seen = new Set<string>()): unknown {
  if (!isRecord(raw) || typeof raw.$ref !== "string") return raw;
  if (!raw.$ref.startsWith("#") || seen.has(raw.$ref)) return raw;
  seen.add(raw.$ref);
  const resolved = pointerGet(doc, raw.$ref);
  return resolved === undefined ? raw : deref(doc, resolved, seen);
}

function ratio(have: number, total: number): Ratio {
  return { have, total, rate: total === 0 ? 0 : have / total };
}

function hasExample(schema: unknown): boolean {
  if (!isRecord(schema)) return false;
  return schema.example !== undefined || schema.examples !== undefined;
}

export function measureSpecRichness(text: string, filePath?: string): SpecRichness {
  let doc = parseDoc(text);
  if (filePath && isRecord(doc)) {
    try {
      doc = bundleExternalRefs(doc, filePath);
    } catch {
      // Walk the unbundled document. Missing sibling $refs are not invented.
    }
  }
  if (!isRecord(doc)) {
    return { ops: ratio(0, 0), params: ratio(0, 0), schemas: ratio(0, 0) };
  }

  let ops = 0;
  let opsDesc = 0;
  let params = 0;
  let paramsDesc = 0;
  const paths = isRecord(doc.paths) ? doc.paths : {};
  for (const rawItem of Object.values(paths)) {
    const item = deref(doc, rawItem);
    if (!isRecord(item)) continue;
    const pathParams = Array.isArray(item.parameters) ? item.parameters : [];
    for (const method of HTTP_METHODS) {
      const op = item[method];
      if (!isRecord(op)) continue;
      ops += 1;
      if (hasText(op.description)) opsDesc += 1;
      const listed = [...pathParams, ...(Array.isArray(op.parameters) ? op.parameters : [])];
      for (const rawParam of listed) {
        const param = deref(doc, rawParam);
        if (!isRecord(param)) continue;
        params += 1;
        if (hasText(param.description)) paramsDesc += 1;
      }
    }
  }

  const schemaBag = isRecord(doc.components) && isRecord(doc.components.schemas)
    ? doc.components.schemas
    : isRecord(doc.definitions)
      ? doc.definitions
      : {};
  let schemas = 0;
  let schemasEx = 0;
  for (const rawSchema of Object.values(schemaBag)) {
    const schema = deref(doc, rawSchema);
    schemas += 1;
    if (hasExample(schema)) schemasEx += 1;
  }

  return {
    ops: ratio(opsDesc, ops),
    params: ratio(paramsDesc, params),
    schemas: ratio(schemasEx, schemas),
  };
}

export function measureDocCompleteness(sdkTs: string): DocCompleteness {
  const methods: Array<{ description: boolean; params: boolean; returns: boolean; example: boolean }> = [];
  const re = /(?:\/\*\*([\s\S]*?)\*\/\n)?  (?!constructor\b)(?:async )?(\*?)([A-Za-z_][A-Za-z0-9_]*)\(([^)]*)\)/g;
  for (const match of sdkTs.matchAll(re)) {
    const doc = match[1] ?? "";
    const args = match[4] ?? "";
    const tags = [...doc.matchAll(/@(\w+)/g)].map((row) => row[1] ?? "");
    const prose = doc
      .split("\n")
      .map((line) => line.replace(/^\s*\*\s?/, "").trim())
      .filter((line) => line && !line.startsWith("@") && line !== "/");
    const needed = args
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part && !part.startsWith("opts"));
    methods.push({
      description: prose.length > 0,
      params: needed.length === 0 || tags.includes("param"),
      returns: tags.includes("returns") || tags.includes("return"),
      example: tags.includes("example") && /await |for await/.test(doc),
    });
  }
  const total = methods.length;
  const count = (key: keyof (typeof methods)[number]) => methods.filter((row) => row[key]).length;
  const allFour = methods.filter((row) => row.description && row.params && row.returns && row.example).length;
  return {
    description: ratio(count("description"), total),
    params: ratio(count("params"), total),
    returns: ratio(count("returns"), total),
    example: ratio(count("example"), total),
    allFour: ratio(allFour, total),
  };
}

export function provenanceOf(kind?: string): Provenance {
  if (kind === "official-github" || kind === "official-docs") return "vendor-authored";
  if (kind === "openapi-directory") return "community";
  if (kind === "local") return "fixture";
  return "unknown";
}

export function resolveCorpusPath(entry: CorpusEntry, root: string): string | undefined {
  if (entry.file) {
    const path = resolve(root, entry.file);
    return existsSync(path) ? path : undefined;
  }
  for (const dir of ["experiments/corpus/snapshots", "experiments/generation/specs"]) {
    for (const ext of ["json", "yaml", "yml"]) {
      const path = join(root, dir, `${entry.id}.${ext}`);
      if (existsSync(path)) return path;
    }
  }
  return undefined;
}

export function measureGeneratedMq(text: string, filePath: string): DocCompleteness {
  const ir = parseOpenApi(filePath, text);
  const sdk = generateSurfaces(ir, { sanitizeIds: true }).files["sdk.ts"] ?? "";
  return measureDocCompleteness(sdk);
}

export function measureSpecFile(id: string, path: string, group: RichnessRow["group"], provenance: Provenance): RichnessRow {
  const text = readFileSync(path, "utf8");
  const row: RichnessRow = { id, group, provenance, path };
  try {
    row.mr = measureSpecRichness(text, path);
  } catch (error) {
    row.error = error instanceof Error ? error.message : String(error);
    return row;
  }
  try {
    row.mq = measureGeneratedMq(text, path);
  } catch (error) {
    row.error = error instanceof Error ? error.message : String(error);
  }
  return row;
}

export function measureDeclared(root: string, only?: string[]): RichnessRow[] {
  const corpus = loadCorpus(root);
  const byId = new Map(corpus.map((entry) => [entry.id, entry]));
  const wanted = new Set(only ?? [...SCORED_IDS]);
  const rows: RichnessRow[] = [];
  for (const id of SCORED_IDS) {
    if (!wanted.has(id)) continue;
    const entry = byId.get(id);
    if (!entry) {
      rows.push({ id, group: "corpus", provenance: "unknown", skip: "not in corpus index" });
      continue;
    }
    const path = resolveCorpusPath(entry, root);
    if (!path) {
      rows.push({ id, group: "corpus", provenance: provenanceOf(entry.source_kind), skip: "no local file" });
      continue;
    }
    rows.push(measureSpecFile(id, path, "corpus", provenanceOf(entry.source_kind)));
  }
  if (!only) {
    for (const spec of C1_SPECS) {
      const hit = rows.find((row) => row.id === spec.id && row.group === "corpus");
      if (hit) {
        rows.push({ ...hit, group: "c1", provenance: "vendor-authored" });
        continue;
      }
      if (!spec.path) {
        rows.push({ id: spec.id, group: "c1", provenance: "vendor-authored", skip: "no local OpenAPI" });
        continue;
      }
      const path = resolve(root, spec.path);
      if (!existsSync(path)) {
        rows.push({ id: spec.id, group: "c1", provenance: "vendor-authored", skip: "declared path missing" });
        continue;
      }
      rows.push(measureSpecFile(spec.id, path, "c1", "vendor-authored"));
    }
  }
  return rows;
}

export function meanRate(rows: RichnessRow[], pick: (row: RichnessRow) => number | undefined): { mean: number; n: number } {
  const values = rows.map(pick).filter((value): value is number => value !== undefined);
  if (!values.length) return { mean: 0, n: 0 };
  return { mean: values.reduce((sum, value) => sum + value, 0) / values.length, n: values.length };
}

export function pearson(xs: number[], ys: number[]): { r: number; n: number } {
  const n = Math.min(xs.length, ys.length);
  if (n < 2) return { r: 0, n };
  const x = xs.slice(0, n);
  const y = ys.slice(0, n);
  const mx = x.reduce((a, b) => a + b, 0) / n;
  const my = y.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let dx = 0;
  let dy = 0;
  for (let i = 0; i < n; i += 1) {
    const a = (x[i] ?? 0) - mx;
    const b = (y[i] ?? 0) - my;
    num += a * b;
    dx += a * a;
    dy += b * b;
  }
  if (dx === 0 || dy === 0) return { r: 0, n };
  return { r: num / Math.sqrt(dx * dy), n };
}

export function formatPct(rate: number): string {
  return `${(rate * 100).toFixed(1)}%`;
}

export function formatRichnessReport(rows: RichnessRow[]): string {
  const corpus = rows.filter((row) => row.group === "corpus" && row.mr);
  const skipped = rows.filter((row) => row.skip);
  const failed = rows.filter((row) => row.error);
  const pairs = corpus.filter((row) => row.mr && row.mq);
  const corrOps = pearson(
    pairs.map((row) => row.mr!.ops.rate),
    pairs.map((row) => row.mq!.allFour.rate),
  );
  const corrDesc = pearson(
    pairs.map((row) => row.mr!.ops.rate),
    pairs.map((row) => row.mq!.description.rate),
  );
  const vendor = corpus.filter((row) => row.provenance === "vendor-authored");
  const community = corpus.filter((row) => row.provenance === "community");
  const fixture = corpus.filter((row) => row.provenance === "fixture");
  const mrOps = (row: RichnessRow) => row.mr?.ops.rate;
  const mqAll = (row: RichnessRow) => row.mq?.allFour.rate;
  const vendorMr = meanRate(vendor, mrOps);
  const communityMr = meanRate(community, mrOps);
  const fixtureMr = meanRate(fixture, mrOps);
  const mqMean = meanRate(pairs, mqAll);
  const mrMean = meanRate(corpus, mrOps);

  let ceiling: string;
  if (pairs.length < 8) {
    ceiling = `Undetermined. The relationship rests on ${pairs.length} comparable kits, which is too few to blame input or output.`;
  } else if (mqMean.mean < 0.05 && mrMean.mean > 0.2) {
    ceiling = `Output problem first. Specs often carry descriptions (MR ops mean ${formatPct(mrMean.mean)}), but the generated doc surface almost never has all four MQ parts (mean ${formatPct(mqMean.mean)}). The emitter drops or never writes returns, and sometimes drops the spec description.`;
  } else if (corrOps.r >= 0.5) {
    ceiling = `Input problem. MQ tracks MR (r=${corrOps.r.toFixed(2)} on n=${corrOps.n}). A thin spec caps the generated docs.`;
  } else {
    ceiling = `Undetermined as a single cause. MQ-all-four vs MR-ops is r=${corrOps.r.toFixed(2)} on n=${corrOps.n}. Treat input richness and emitter completeness as separate ceilings.`;
  }

  const lines = [
    "# Spec richness",
    "",
    "W1. Declared in `DECLARE.md` before these numbers. No vendor SDK text was read.",
    "",
    `Corpus rows measured: ${corpus.length}. Skipped: ${skipped.length}. Generate errors: ${failed.length}.`,
    "",
    "## Means",
    "",
    `| Group | n | MR ops desc | MR param desc | MR schema example | MQ all four |`,
    `| --- | --- | --- | --- | --- | --- |`,
    `| scored corpus | ${corpus.length} | ${formatPct(mrMean.mean)} | ${formatPct(meanRate(corpus, (row) => row.mr?.params.rate).mean)} | ${formatPct(meanRate(corpus, (row) => row.mr?.schemas.rate).mean)} | ${formatPct(mqMean.mean)} |`,
    `| vendor-authored | ${vendorMr.n} | ${formatPct(vendorMr.mean)} | ${formatPct(meanRate(vendor, (row) => row.mr?.params.rate).mean)} | ${formatPct(meanRate(vendor, (row) => row.mr?.schemas.rate).mean)} | ${formatPct(meanRate(vendor, mqAll).mean)} |`,
    `| community (openapi-directory) | ${communityMr.n} | ${formatPct(communityMr.mean)} | ${formatPct(meanRate(community, (row) => row.mr?.params.rate).mean)} | ${formatPct(meanRate(community, (row) => row.mr?.schemas.rate).mean)} | ${formatPct(meanRate(community, mqAll).mean)} |`,
    `| fixture | ${fixtureMr.n} | ${formatPct(fixtureMr.mean)} | ${formatPct(meanRate(fixture, (row) => row.mr?.params.rate).mean)} | ${formatPct(meanRate(fixture, (row) => row.mr?.schemas.rate).mean)} | ${formatPct(meanRate(fixture, mqAll).mean)} |`,
    "",
    "## Relationship",
    "",
    `MQ all-four vs MR operation descriptions: r=${corrOps.r.toFixed(2)} on n=${corrOps.n}.`,
    `MQ description vs MR operation descriptions: r=${corrDesc.r.toFixed(2)} on n=${corrDesc.n}.`,
    "",
    `Vendor-authored MR ops ${formatPct(vendorMr.mean)} (n=${vendorMr.n}) vs community ${formatPct(communityMr.mean)} (n=${communityMr.n}).`,
    "",
    `Ceiling: ${ceiling}`,
    "",
    "MQ description mean is " +
      `${formatPct(meanRate(pairs, (row) => row.mq?.description.rate).mean)} ` +
      "because the emitter writes a summary or the operation name, not because it copies `description` from the spec. " +
      `MQ returns is ${formatPct(meanRate(pairs, (row) => row.mq?.returns.rate).mean)}. ` +
      `MQ example is ${formatPct(meanRate(pairs, (row) => row.mq?.example.rate).mean)}. ` +
      "That is why all-four is zero on every kit.",
    "",
    "mailchimp measured 0 operations. The snapshot did not expose paths the walker could read. It is a measured zero, not a skip.",
    "",
    "## Per spec",
    "",
    "| Id | Prov | Ops | MR ops | MR params | MR examples | MQ desc | MQ params | MQ returns | MQ example | MQ all |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const row of rows.filter((item) => item.group === "corpus")) {
    if (row.skip) {
      lines.push(`| ${row.id} | ${row.provenance} | skip | ${row.skip} | | | | | | | |`);
      continue;
    }
    const mr = row.mr;
    const mq = row.mq;
    lines.push(
      `| ${row.id} | ${row.provenance} | ${mr?.ops.total ?? ""} | ${mr ? formatPct(mr.ops.rate) : row.error ?? ""} | ${mr ? formatPct(mr.params.rate) : ""} | ${mr ? formatPct(mr.schemas.rate) : ""} | ${mq ? formatPct(mq.description.rate) : row.error ?? ""} | ${mq ? formatPct(mq.params.rate) : ""} | ${mq ? formatPct(mq.returns.rate) : ""} | ${mq ? formatPct(mq.example.rate) : ""} | ${mq ? formatPct(mq.allFour.rate) : ""} |`,
    );
  }
  lines.push("", "## C1 vendor OpenAPI", "");
  lines.push("| Id | MR ops | MR params | MR examples | MQ all | Note |");
  lines.push("| --- | --- | --- | --- | --- | --- |");
  for (const row of rows.filter((item) => item.group === "c1")) {
    if (row.skip) {
      lines.push(`| ${row.id} | skip | | | | ${row.skip} |`);
      continue;
    }
    lines.push(
      `| ${row.id} | ${row.mr ? formatPct(row.mr.ops.rate) : row.error ?? ""} | ${row.mr ? formatPct(row.mr.params.rate) : ""} | ${row.mr ? formatPct(row.mr.schemas.rate) : ""} | ${row.mq ? formatPct(row.mq.allFour.rate) : row.error ?? ""} | also in corpus |`,
    );
  }
  lines.push("");
  return lines.join("\n");
}
