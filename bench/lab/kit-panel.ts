import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import type { ApiIR, Resource } from "../../src/ir.js";
import { jsIdent } from "../../src/ident.js";
import { specView, viewKit } from "../../test/helpers/kit-gen.js";
import { tsSdkSource } from "./sdk-source.js";
import { writeGenerated } from "../../src/write.js";
import { packageRoot } from "../../src/project.js";

export const K14_VERSION = "k14-panel-0.2";
export const K14_RESOURCE_LINES = 30;
export const K14_ERROR_LINES = 30;
export const K14_LINE_CAP = K14_RESOURCE_LINES + K14_ERROR_LINES;
export const K14_DIR = "experiments/benchmark/k14";
export const K15_DIR = "experiments/benchmark/k15";

export const K14_FROZEN = [
  "stripe",
  "openai",
  "anthropic",
  "twilio",
  "plaid",
  "cloudflare",
  "square",
  "adyen",
  "polar",
  "shopify",
  "zendesk",
  "linear",
  "resend",
  "clerk",
  "digitalocean",
] as const;

export type K14Id = (typeof K14_FROZEN)[number];

export const K14_DROPS: Partial<Record<K14Id, string>> = {
  linear: "no public REST OpenAPI; Linear is GraphQL-only",
  shopify: "no official bundled OpenAPI; REST Admin is deprecated toward GraphQL",
};

export interface K14PairConfig {
  id: K14Id;
  npm: string;
  specUrl: string;
  localSpec?: string;
}

export const K14_PAIRS: K14PairConfig[] = [
  {
    id: "stripe",
    npm: "stripe",
    specUrl: "https://raw.githubusercontent.com/stripe/openapi/master/latest/openapi.spec3.json",
    localSpec: "experiments/benchmark/specs/stripe.spec",
  },
  {
    id: "openai",
    npm: "openai",
    specUrl: "https://raw.githubusercontent.com/openai/openai-openapi/master/openapi.yaml",
    localSpec: "experiments/corpus/snapshots/openai.yaml",
  },
  {
    id: "anthropic",
    npm: "@anthropic-ai/sdk",
    specUrl: "https://raw.githubusercontent.com/anthropics/anthropic-sdk-typescript/main/.stats.yml",
  },
  {
    id: "twilio",
    npm: "twilio",
    specUrl: "https://raw.githubusercontent.com/twilio/twilio-oai/main/spec/json/twilio_api_v2010.json",
    localSpec: "experiments/corpus/snapshots/twilio.json",
  },
  {
    id: "plaid",
    npm: "plaid",
    specUrl: "https://raw.githubusercontent.com/plaid/plaid-openapi/master/2020-09-14.yml",
    localSpec: "experiments/corpus/snapshots/plaid.yaml",
  },
  {
    id: "cloudflare",
    npm: "cloudflare",
    specUrl: "https://raw.githubusercontent.com/cloudflare/api-schemas/main/openapi.json",
    localSpec: "experiments/benchmark/specs/cloudflare.spec",
  },
  {
    id: "square",
    npm: "square",
    specUrl: "https://raw.githubusercontent.com/square/connect-api-specification/master/api.json",
    localSpec: "experiments/benchmark/specs/square.spec",
  },
  {
    id: "adyen",
    npm: "@adyen/api-library",
    specUrl: "https://raw.githubusercontent.com/Adyen/adyen-openapi/main/json/CheckoutService-v71.json",
    localSpec: "corpus/raw/adyen-checkout.json",
  },
  {
    id: "polar",
    npm: "@polar-sh/sdk",
    specUrl: "https://polar.sh/docs/openapi/2026-10.openapi.json",
    localSpec: "experiments/benchmark/specs/polar.spec",
  },
  {
    id: "zendesk",
    npm: "node-zendesk",
    specUrl: "https://developer.zendesk.com/zendesk/oas.yaml",
    localSpec: "experiments/corpus/snapshots/zendesk.yaml",
  },
  {
    id: "resend",
    npm: "resend",
    specUrl: "https://raw.githubusercontent.com/resend/resend-openapi/main/resend.yaml",
    localSpec: "experiments/corpus/snapshots/resend.yaml",
  },
  {
    id: "clerk",
    npm: "@clerk/backend",
    specUrl: "https://raw.githubusercontent.com/clerk/openapi-specs/main/bapi/2021-02-05.yml",
    localSpec: "experiments/corpus/snapshots/clerk.yaml",
  },
  {
    id: "digitalocean",
    npm: "@digitalocean/dots",
    specUrl: "https://api-engineering.nyc3.digitaloceanspaces.com/spec-ci/DigitalOcean-public.v2.yaml",
  },
];

export interface K14CategoryLines {
  oursResource: number;
  oursError: number;
  theirsResource: number;
  theirsError: number;
}

export interface K14Selection {
  id: string;
  kept: boolean;
  dropReason: string | null;
  specOps: number;
  firstResource: string;
  oursFirst: boolean;
  lineCount: number;
  theirsLineCount: number;
  categoryLines: K14CategoryLines;
  shortfall: K14CategoryLines;
  oursFile: string;
  theirsErrorFile: string;
  theirsResourceFile: string;
  resourceFallback: boolean;
  specSource: string;
}

export interface K14PanelScore {
  reviewer: string;
  pair: string;
  readabilityA: number;
  readabilityB: number;
  ergonomicsA: number;
  ergonomicsB: number;
  ship: "a" | "b" | "both" | "neither";
  handwritten: "a" | "b" | "unsure";
  note: string;
  handwrittenWhy: string;
}

export interface PreparedExcerpt {
  ours: string;
  theirs: string;
  lineCount: number;
  theirsLineCount: number;
  categoryLines: K14CategoryLines;
  shortfall: K14CategoryLines;
  selection: Pick<K14Selection, "theirsErrorFile" | "theirsResourceFile" | "resourceFallback">;
}

const BRANDS = [
  "DigitalOcean",
  "Cloudflare",
  "OpenAPI Generator",
  "Speakeasy",
  "Stainless",
  "Lockstep",
  "Anthropic",
  "Shopify",
  "Zendesk",
  "Twilio",
  "OpenAI",
  "Stripe",
  "Plaid",
  "Square",
  "Adyen",
  "Polar",
  "Linear",
  "Resend",
  "Clerk",
  "Harbor",
  "PokeAPI",
  "Kiota",
  "DoTs",
  "Fern",
  "ElevenLabs",
];

export function firstResourceName(ir: ApiIR): string {
  const names = ir.resources.map((resource) => resource.name).sort((a, b) => a.localeCompare(b, "en"));
  const name = names[0];
  if (!name) throw new Error("IR has no resources");
  return name;
}

export function sliceNamedResource(ir: ApiIR, name: string, maxOps = 16): ApiIR {
  const resource = ir.resources.find((item) => item.name === name);
  if (!resource) throw new Error(`missing resource ${name}`);
  const operations = resource.operations.slice(0, maxOps);
  return {
    ...ir,
    resources: [{ ...resource, operations }],
    source: {
      ...ir.source,
      operationCount: operations.length,
      pathCount: new Set(operations.map((op) => op.path)).size,
    },
  };
}

export function sliceFirstResource(ir: ApiIR, maxOps = 16): ApiIR {
  return sliceNamedResource(ir, firstResourceName(ir), maxOps);
}

export function resourceNameOverlap(left: string, right: string): boolean {
  const a = normalizeName(left);
  const b = normalizeName(right);
  if (!a || !b) return false;
  if (a === b) return true;
  return a + "s" === b || b + "s" === a;
}

export function firstSharedResourceName(ours: string[], theirs: string[], singulars: string[] = []): string | null {
  const hits = ours.filter((name, i) =>
    theirs.some((other) => resourceNameOverlap(name, other) || resourceNameOverlap(singulars[i] ?? "", other)),
  );
  hits.sort((a, b) => a.localeCompare(b, "en"));
  return hits[0] ?? null;
}

export function k14OursFirst(id: string): boolean {
  return createHash("sha1").update(id).digest()[0]! % 2 === 0;
}

export function decodeK14Ship(ship: K14PanelScore["ship"], oursFirst: boolean): "ours" | "theirs" | "both" | "neither" {
  if (ship === "both" || ship === "neither") return ship;
  if (ship === "a") return oursFirst ? "ours" : "theirs";
  return oursFirst ? "theirs" : "ours";
}

export function decodeK14Handwritten(
  mark: K14PanelScore["handwritten"],
  oursFirst: boolean,
): "ours" | "theirs" | "unsure" {
  if (mark === "unsure") return "unsure";
  if (mark === "a") return oursFirst ? "ours" : "theirs";
  return oursFirst ? "theirs" : "ours";
}

export function anonymizeK14(text: string): string {
  let out = text
    .replace(/\/\*[\s\S]*?DO NOT EDIT\.[\s\S]*?\*\//g, "")
    .replace(/^\/\*[\s\S]*?\*\/\s*/m, "")
    .replace(/^(?:\/\/# sourceMappingURL.*\n?)+/gm, "")
    .replace(/HarborClient|WidgetClient|PolarSliceClient|PokeAPIClient|StripeClient|SquareClient/g, "Client")
    .replace(/LOCKSTEP_TOKEN/g, "API_TOKEN")
    .replace(/@(polar-sh\/sdk|adyen\/api-library|anthropic-ai\/sdk|clerk\/backend|digitalocean\/dots|shopify\/[\w-]+)/g, "vendor-sdk");
  for (const brand of BRANDS) {
    out = out.replace(new RegExp(brand, "gi"), "Vendor");
  }
  return out
    .replace(/\b(stripe|openai|anthropic|twilio|plaid|cloudflare|square|adyen|polar|shopify|zendesk|linear|resend|clerk|digitalocean|harbor|elevenlabs)\b/g, "vendor")
    .replace(/https?:\/\/[^\s"'`]+/g, "https://api.example.com")
    .replace(/claude-code-hint[\s\S]*?;/g, "/* agent hint removed */;")
    .replace(/\b(CLAUDECODE|CLAUDE_CODE_CHILD_SESSION|aiAgent|AI_AGENT)\b/g, "AGENT")
    .trim();
}

function takeBalanced(text: string, start: number): string {
  let depth = 0;
  let seen = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "{") {
      depth += 1;
      seen = true;
    } else if (ch === "}") {
      depth -= 1;
      if (seen && depth === 0) {
        const end = text[i + 1] === ";" ? i + 2 : i + 1;
        return text.slice(start, end);
      }
    }
  }
  return text.slice(start).split("\n").slice(0, 40).join("\n");
}

export function excerptErrorTypes(sdk: string): string {
  const start = sdk.search(/^export class ApiError/m);
  if (start < 0) return "";
  const from = sdk.slice(start);
  // A class written on one line (the native runtime's `export class ConflictError extends ApiError { ... }`)
  // ends on that line; a class written over several lines ends at its closing brace.
  const last = from.match(/export class ConflictError[^\n]*\}[ \t]*(?=\n)|export class ConflictError[\s\S]*?\n\}/);
  if (last && last.index != null) return from.slice(0, last.index + last[0].length);
  const timeout = from.match(/export class TimeoutError[^\n]*\}[ \t]*(?=\n)|export class TimeoutError[\s\S]*?\n\}/);
  if (!timeout || timeout.index == null) return from.split("\n").slice(0, 40).join("\n");
  return from.slice(0, timeout.index + timeout[0].length);
}

function clientHeader(sdk: string): { header: string; offset: number } | undefined {
  const match = /export class \w+ \{/.exec(sdk);
  if (match?.index == null) return undefined;
  const from = sdk.slice(match.index);
  const ctor = from.search(/\n  constructor\(/);
  const header = ctor >= 0 ? from.slice(0, ctor) : from;
  return { header, offset: match.index };
}

function takeNamedBlocks(sdk: string, ident: string): string {
  const field = new RegExp(`^  ${ident}: \\{`, "m").exec(sdk);
  const assign = new RegExp(`^    this\\.${ident} = \\{`, "m").exec(sdk);
  const parts: string[] = [];
  if (field?.index != null) parts.push(takeBalanced(sdk, field.index));
  if (assign?.index != null) parts.push(takeBalanced(sdk, assign.index));
  return parts.join("\n\n");
}

/** The resource class behind `client.<ident>`, when the SDK is laid out as one class per resource. */
function takeResourceClass(sdk: string, ident?: string): string {
  const name = ident ?? "[A-Za-z_]\\w*";
  // A field (`readonly customers: CustomersResource;`) or a lazy getter (`get customers(): CustomersResource {`).
  const field = new RegExp(`^  readonly ${name}: (\\w+Resource);`, "m").exec(sdk) ?? new RegExp(`^  get ${name}\\(\\): (\\w+Resource) \\{`, "m").exec(sdk);
  if (!field) return "";
  const start = new RegExp(`^export class ${field[1]} \\{`, "m").exec(sdk);
  return start?.index != null ? takeBalanced(sdk, start.index) : "";
}

export function excerptGeneratedResource(sdk: string, resource: string): string {
  const classBlock = takeResourceClass(sdk, jsIdent(resource)) || takeResourceClass(sdk);
  if (classBlock) return classBlock;
  const preferred = takeNamedBlocks(sdk, jsIdent(resource));
  if (preferred) return preferred;
  const client = clientHeader(sdk);
  if (!client) return "";
  const field = /^  (?!lastRequest|lastResponse)([A-Za-z_]\w*): \{/m.exec(client.header);
  const name = field?.[1];
  if (!name) return "";
  return takeNamedBlocks(sdk, name);
}

function normalizeName(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function listSourceFiles(root: string): string[] {
  if (!existsSync(root)) return [];
  const skip = new Set(["node_modules", ".git", "coverage", "docs", "examples", "tests", "__tests__", "scripts", "assets"]);
  const out: string[] = [];
  const walk = (dir: string) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      if (skip.has(entry.name)) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (/\.(test|spec|map)\./.test(entry.name) || entry.name.endsWith(".map")) continue;
      if (/\.(tsx?|d\.ts|mts|mjs|cjs|js)$/.test(entry.name) && !entry.name.endsWith(".min.js")) out.push(full);
    }
  };
  walk(root);
  return out.sort((a, b) => a.localeCompare(b, "en"));
}

function fileStem(path: string): string {
  return normalizeName(basename(path).replace(/\.(d\.ts|tsx?|js|mjs|cjs)$/i, ""));
}

function extBias(path: string): number {
  if (path.endsWith(".d.ts")) return 0;
  if (path.endsWith(".ts") || path.endsWith(".tsx")) return 0.1;
  return 0.2;
}

function isIndexFile(path: string): boolean {
  return /\/index\.(d\.ts|tsx?|js|mjs|cjs)$/i.test(path);
}

function errorScore(path: string): number {
  const base = fileStem(path);
  const n = normalizeName(path);
  if (base === "error" || base === "errors" || base === "apierror" || base === "apierrors") return 0 + extBias(path);
  if (n.includes("errors") && base.includes("error")) return 0.5 + extBias(path);
  if (base.includes("error")) return 1 + extBias(path);
  if (n.includes("error")) return 2 + extBias(path);
  return 99;
}

function nameMatches(fileBase: string, resource: string, singular: string): boolean {
  return resourceNameOverlap(fileBase, resource) || resourceNameOverlap(fileBase, singular);
}

export function pickVendorFiles(
  root: string,
  resource: string,
  singular: string,
): { errorFile: string; resourceFile: string; resourceFallback: boolean; resourceCandidates: string[] } {
  const files = listSourceFiles(root);
  const errors = files
    .map((file) => ({ file, score: errorScore(file) }))
    .filter((row) => row.score < 99)
    .sort((a, b) => a.score - b.score || a.file.localeCompare(b.file, "en"));
  const exact = files.filter((file) => nameMatches(fileStem(file), resource, singular) && !isIndexFile(file));
  const nested = files.filter((file) => {
    const n = normalizeName(file);
    return [resource, singular].map(normalizeName).some((key) => key && (n.includes(`resources${key}`) || n.includes(`api${key}`) || n.includes(`sdk${key}`)));
  });
  const fallback = files.filter((file) => /\/(resources?|api\/resources|lib\/rest|src\/resources|src\/sdk|src\/dots)\//i.test(file) && !isIndexFile(file));
  const matched = exact[0] ?? nested[0] ?? "";
  const resourceCandidates = [...new Set([matched, ...fallback, ...files.filter((file) => !isIndexFile(file))].filter(Boolean))];
  const resourceFile = matched || fallback[0] || files.find((file) => !isIndexFile(file)) || files[0] || "";
  return {
    errorFile: errors[0]?.file ?? "",
    resourceFile,
    resourceFallback: !matched,
    resourceCandidates,
  };
}

const VENDOR_RESOURCE_SKIP = new Set([
  "types",
  "type",
  "client",
  "requests",
  "request",
  "models",
  "model",
  "src",
  "dist",
  "serialization",
  "esm",
  "cjs",
  "lib",
  "index",
  "errors",
  "error",
]);

const VENDOR_RESOURCE_VERBS = new Set([
  "create",
  "list",
  "get",
  "update",
  "delete",
  "retrieve",
  "remove",
  "paginate",
  "post",
  "put",
  "patch",
]);

export function vendorResourceStems(root: string): string[] {
  const files = listSourceFiles(root);
  const stems = new Set<string>();
  const marker = /\/(?:resources|src\/sdk|src\/resources|api\/resources|esm\/resources|lib\/rest)\/([^/.]+)/gi;
  for (const file of files) {
    if (isIndexFile(file)) continue;
    let match = marker.exec(file);
    while (match) {
      const raw = match[1] ?? "";
      const stem = normalizeName(raw);
      if (stem && !stem.includes("error") && !VENDOR_RESOURCE_SKIP.has(stem) && !VENDOR_RESOURCE_VERBS.has(stem)) {
        stems.add(stem);
      }
      match = marker.exec(file);
    }
    marker.lastIndex = 0;
  }
  return [...stems].sort((a, b) => a.localeCompare(b, "en"));
}

export function firstSharedResource(ir: ApiIR, vendorRoot: string): { name: string; singular: string } | null {
  const theirs = vendorResourceStems(vendorRoot);
  const hit = firstSharedResourceName(
    ir.resources.map((row) => row.name),
    theirs,
    ir.resources.map((row) => row.singular),
  );
  const resource = ir.resources.find((row) => row.name === hit);
  return resource ? { name: resource.name, singular: resource.singular } : null;
}

function stripHeader(text: string): string {
  return text
    .replace(/^\/\*[\s\S]*?\*\/\s*/, "")
    .replace(/^(?:\/\/.*\n)+/, "")
    .replace(/^\/\/# sourceMappingURL.*$/gm, "")
    .trimStart();
}

function firstExportWindow(text: string, lines: number, resource?: string, singular?: string): string {
  const stripped = stripHeader(text);
  if (resource) {
    const keys = [resource, singular ?? ""].map(normalizeName).filter(Boolean);
    const classRe = /^(export )?(declare )?(class|interface|function|type|const) (\w+)/gm;
    let match = classRe.exec(stripped);
    while (match) {
      const name = match[4] ?? "";
      if (keys.includes(normalizeName(name)) || keys.some((key) => key.endsWith(normalizeName(name)) && normalizeName(name).length >= 4)) {
        return stripped.slice(match.index).split("\n").slice(0, lines).join("\n");
      }
      match = classRe.exec(stripped);
    }
  }
  const start = /^(export |declare |class |function |const |type |interface )/m.exec(stripped);
  const from = start?.index ?? 0;
  return stripped.slice(from).split("\n").slice(0, lines).join("\n");
}

function takeLines(text: string, n: number): string {
  return text.split("\n").slice(0, n).join("\n");
}

function lineCount(text: string): number {
  if (!text) return 0;
  return text.split("\n").length;
}

function takeCategory(text: string, budget: number): { text: string; lines: number; shortfall: number } {
  const trimmed = text.trim();
  if (!trimmed) return { text: "", lines: 0, shortfall: budget };
  const taken = takeLines(trimmed, budget);
  const lines = lineCount(taken);
  return { text: taken, lines, shortfall: Math.max(0, budget - lines) };
}

function joinCategories(resource: string, error: string): string {
  return [resource, error].filter(Boolean).join("\n\n");
}

export function emptyCategoryLines(shortfall = 0): K14CategoryLines {
  return { oursResource: shortfall, oursError: shortfall, theirsResource: shortfall, theirsError: shortfall };
}

export function emptySelection(id: string, dropReason: string | null): K14Selection {
  return {
    id,
    kept: false,
    dropReason,
    specOps: 0,
    firstResource: "",
    oursFirst: k14OursFirst(id),
    lineCount: 0,
    theirsLineCount: 0,
    categoryLines: emptyCategoryLines(0),
    shortfall: emptyCategoryLines(K14_RESOURCE_LINES),
    oursFile: "",
    theirsErrorFile: "",
    theirsResourceFile: "",
    resourceFallback: false,
    specSource: "",
  };
}

export function prepareK14Excerpt(opts: {
  id: string;
  sdk: string;
  vendorRoot: string;
  resource: string;
  singular: string;
}): PreparedExcerpt {
  const oursResource = takeCategory(anonymizeK14(excerptGeneratedResource(opts.sdk, opts.resource)), K14_RESOURCE_LINES);
  const oursError = takeCategory(anonymizeK14(excerptErrorTypes(opts.sdk)), K14_ERROR_LINES);
  const ours = joinCategories(oursResource.text, oursError.text);
  const picked = opts.vendorRoot
    ? pickVendorFiles(opts.vendorRoot, opts.resource, opts.singular)
    : { errorFile: "", resourceFile: "", resourceFallback: true, resourceCandidates: [] };
  const errorText = picked.errorFile && existsSync(picked.errorFile)
    ? firstExportWindow(readFileSync(picked.errorFile, "utf8"), K14_ERROR_LINES)
    : "";
  const chosenResource = picked.resourceFile;
  const resourceText = chosenResource && existsSync(chosenResource)
    ? firstExportWindow(readFileSync(chosenResource, "utf8"), K14_RESOURCE_LINES, opts.resource, opts.singular)
    : "";
  const theirsResource = takeCategory(anonymizeK14(resourceText), K14_RESOURCE_LINES);
  const theirsError = takeCategory(anonymizeK14(errorText), K14_ERROR_LINES);
  const theirsJoined = joinCategories(theirsResource.text, theirsError.text);
  const theirs = theirsJoined || "missing vendor excerpt";
  const categoryLines: K14CategoryLines = {
    oursResource: oursResource.lines,
    oursError: oursError.lines,
    theirsResource: theirsResource.lines,
    theirsError: theirsError.lines,
  };
  const shortfall: K14CategoryLines = {
    oursResource: oursResource.shortfall,
    oursError: oursError.shortfall,
    theirsResource: theirsResource.shortfall,
    theirsError: theirsError.shortfall,
  };
  return {
    ours,
    theirs,
    lineCount: lineCount(ours),
    theirsLineCount: lineCount(theirs),
    categoryLines,
    shortfall,
    selection: {
      theirsErrorFile: picked.errorFile,
      theirsResourceFile: chosenResource,
      resourceFallback: picked.resourceFallback,
    },
  };
}

export function writeK14Prompt(pairs: { id: string; oursFirst: boolean; ours: string; theirs: string }[]): string {
  const blocks = pairs.map((pair, index) => {
    const a = pair.oursFirst ? pair.ours : pair.theirs;
    const b = pair.oursFirst ? pair.theirs : pair.ours;
    return [
      `## Pair ${index + 1}`,
      "",
      "### Sample A",
      "",
      "```ts",
      a,
      "```",
      "",
      "### Sample B",
      "",
      "```ts",
      b,
      "```",
      "",
    ].join("\n");
  });
  return [
    "You are scoring anonymized TypeScript API-client excerpts.",
    "Do not guess the vendor or the generator. Do not mention product names.",
    "You will not be told which sample is handwritten.",
    "For each pair score Sample A and Sample B on readability (1-10) and ergonomics (1-10).",
    "Say which sample you would ship: a, b, both, or neither. One short sentence why, in your own words.",
    "Say which sample you believe is hand written: a, b, or unsure. One short sentence why.",
    'Reply with JSON only: {"scores":[{"pair":1,"readabilityA":n,"readabilityB":n,"ergonomicsA":n,"ergonomicsB":n,"ship":"a|b|both|neither","handwritten":"a|b|unsure","note":"...","handwrittenWhy":"..."}]}',
    "",
    ...blocks,
  ].join("\n");
}

export function vendorRoot(repo: string, npm: string): string {
  return join(repo, "experiments/dx-score/vendor/node_modules", ...npm.split("/"));
}

export function pairWinsOurs(panel: K14PanelScore[], id: string, oursFirst: boolean): boolean {
  const votes = panel.filter((row) => row.pair === id).map((row) => decodeK14Ship(row.ship, oursFirst));
  const ours = votes.filter((vote) => vote === "ours").length;
  const theirs = votes.filter((vote) => vote === "theirs").length;
  return ours > theirs && ours > votes.length / 2;
}

export function formatK14Report(input: { pairs: K14Selection[]; panel: K14PanelScore[] }): string {
  const kept = input.pairs.filter((row) => row.kept);
  const dropped = input.pairs.filter((row) => !row.kept);
  const lines = [
    "# K14 fifteen-pair blind panel",
    "",
    `Generated by ${K14_VERSION}. Excerpt rule (changed once): up to ${K14_RESOURCE_LINES} lines of the first alphabetical resource and up to ${K14_ERROR_LINES} lines of the error type, both sides, no category backfill. A missing category is a shortfall in results.json. The prior 60-line shared cap is void because errors crowded out the resource.`,
    "A/B assignment is sha1(id)[0] % 2. Reviewers were not told which sample is generated.",
    "K10 five-pair excerpts were left untouched.",
    "",
    "## Drops",
    "",
  ];
  if (!dropped.length) lines.push("None.");
  for (const row of dropped) {
    lines.push(`- ${row.id}: ${row.dropReason}`);
  }
  lines.push(
    "",
    "## Selection rule output",
    "",
    "| Pair | First resource | Ours first | Ours res/err | Theirs res/err | Shortfall | Vendor error file | Vendor resource file | Fallback |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  );
  for (const row of kept) {
    const oursCat = `${row.categoryLines.oursResource}/${row.categoryLines.oursError}`;
    const theirsCat = `${row.categoryLines.theirsResource}/${row.categoryLines.theirsError}`;
    const short = `${row.shortfall.oursResource}+${row.shortfall.oursError}/${row.shortfall.theirsResource}+${row.shortfall.theirsError}`;
    lines.push(
      `| ${row.id} | ${row.firstResource} | ${row.oursFirst ? "A" : "B"} | ${oursCat} | ${theirsCat} | ${short} | ${row.theirsErrorFile || "missing"} | ${row.theirsResourceFile || "missing"} | ${row.resourceFallback ? "yes" : "no"} |`,
    );
  }
  lines.push(
    "",
    "## Per-reviewer scores",
    "",
    "| Reviewer | Pair | Read A | Read B | Erg A | Erg B | Ship | Handwritten |",
    "| --- | --- | ---: | ---: | ---: | ---: | --- | --- |",
  );
  for (const row of input.panel) {
    lines.push(
      `| ${row.reviewer} | ${row.pair} | ${row.readabilityA} | ${row.readabilityB} | ${row.ergonomicsA} | ${row.ergonomicsB} | ${row.ship} | ${row.handwritten} |`,
    );
  }
  if (!input.panel.length) lines.push("| (pending) | | | | | | | |");
  if (input.panel.length) {
    lines.push("", "## Spread and decoded ship", "", "| Pair | Ours is | Ship | Handwritten | Readability spread | Ergonomics spread |", "| --- | --- | --- | --- | --- | --- |");
    for (const row of kept) {
      const rows = input.panel.filter((item) => item.pair === row.id);
      const reads = rows.flatMap((item) => [item.readabilityA, item.readabilityB]);
      const ergs = rows.flatMap((item) => [item.ergonomicsA, item.ergonomicsB]);
      const ship = rows.map((item) => `${item.reviewer}:${decodeK14Ship(item.ship, row.oursFirst)}`).join(" ");
      const hand = rows.map((item) => `${item.reviewer}:${decodeK14Handwritten(item.handwritten, row.oursFirst)}`).join(" ");
      const readSpread = reads.length ? `${Math.min(...reads)}-${Math.max(...reads)}` : "n/a";
      const ergSpread = ergs.length ? `${Math.min(...ergs)}-${Math.max(...ergs)}` : "n/a";
      lines.push(`| ${row.id} | ${row.oursFirst ? "A" : "B"} | ${ship || "n/a"} | ${hand || "n/a"} | ${readSpread} | ${ergSpread} |`);
    }
  }
  const wins = kept.filter((row) => pairWinsOurs(input.panel, row.id, row.oursFirst));
  const mb = input.panel.length ? `${wins.length}/${kept.length}` : `pending/${kept.length}`;
  lines.push("", `## MB`, "", `MB is ${mb}. A pair counts only when a majority of reviewers ship ours.`, "");
  lines.push("## why they preferred the vendor", "");
  const losses = kept.filter((row) => !pairWinsOurs(input.panel, row.id, row.oursFirst));
  if (!input.panel.length) {
    lines.push("Pending reviewer replies.");
  } else if (!losses.length) {
    lines.push("No pair lost.");
  } else {
    for (const row of losses) {
      const notes = input.panel
        .filter((item) => item.pair === row.id && decodeK14Ship(item.ship, row.oursFirst) === "theirs")
        .map((item) => `${item.reviewer}: ${item.note}`);
      lines.push(`- ${row.id}: ${notes.join(" / ") || "no vendor-ship note"}`);
    }
  }
  lines.push("");
  return lines.join("\n");
}

export function writeK14Artifacts(
  repo: string,
  excerpts: { id: string; oursFirst: boolean; ours: string; theirs: string }[],
  pairs: K14Selection[],
  panel: K14PanelScore[] = [],
  outDir = K14_DIR,
): { panelPath: string; reportPath: string; resultsPath: string } {
  const dir = resolve(repo, outDir);
  const excerptDir = join(dir, "excerpts");
  mkdirSync(excerptDir, { recursive: true });
  for (const pair of excerpts) {
    writeFileSync(join(excerptDir, `${pair.id}-ours.ts`), `${pair.ours}\n`);
    writeFileSync(join(excerptDir, `${pair.id}-theirs.ts`), `${pair.theirs}\n`);
    writeFileSync(join(excerptDir, `${pair.id}-a.ts`), `${pair.oursFirst ? pair.ours : pair.theirs}\n`);
    writeFileSync(join(excerptDir, `${pair.id}-b.ts`), `${pair.oursFirst ? pair.theirs : pair.ours}\n`);
  }
  const panelPath = join(dir, "PANEL.md");
  const reportPath = join(dir, "REPORT.md");
  const resultsPath = join(dir, "results.json");
  writeFileSync(panelPath, `${writeK14Prompt(excerpts)}\n`);
  writeFileSync(reportPath, formatK14Report({ pairs, panel }));
  writeFileSync(resultsPath, `${JSON.stringify({ version: K14_VERSION, resourceLines: K14_RESOURCE_LINES, errorLines: K14_ERROR_LINES, lineCap: K14_LINE_CAP, drops: K14_DROPS, pairs, excerpts: excerpts.map((row) => ({ id: row.id, oursFirst: row.oursFirst, lineCount: row.ours.split("\n").length })), panel }, null, 2)}\n`);
  return { panelPath, reportPath, resultsPath };
}

async function resolveSpec(repo: string, pair: K14PairConfig): Promise<{ text: string; source: string }> {
  if (pair.localSpec) {
    const path = resolve(repo, pair.localSpec);
    if (existsSync(path)) return { text: readFileSync(path, "utf8"), source: pair.localSpec };
  }
  const cache = resolve(repo, "experiments/benchmark/specs", `${pair.id}.spec`);
  if (existsSync(cache)) return { text: readFileSync(cache, "utf8"), source: cache };
  let url = pair.specUrl;
  if (pair.id === "anthropic") {
    const stats = await fetch(url, { headers: { "user-agent": "lockstep-k14/0.1" }, signal: AbortSignal.timeout(30_000) });
    if (!stats.ok) throw new Error(`anthropic stats.yml HTTP ${stats.status}`);
    const body = await stats.text();
    const match = body.match(/openapi_spec_url:\s*(\S+)/);
    if (!match?.[1]) throw new Error("anthropic stats.yml missing openapi_spec_url");
    url = match[1];
  }
  const response = await fetch(url, {
    headers: { "user-agent": "lockstep-k14/0.1", accept: "application/json, application/yaml, */*" },
    signal: AbortSignal.timeout(90_000),
  });
  if (!response.ok) throw new Error(`${pair.id} spec HTTP ${response.status}`);
  const text = await response.text();
  mkdirSync(resolve(repo, "experiments/benchmark/specs"), { recursive: true });
  writeFileSync(cache, text);
  return { text, source: url };
}

function relPath(repo: string, path: string): string {
  if (!path) return "";
  return relative(repo, path).replaceAll("\\", "/");
}

export async function runK14Prepare(opts?: { root?: string; dir?: string }): Promise<{
  pairs: K14Selection[];
  excerpts: { id: string; oursFirst: boolean; ours: string; theirs: string }[];
  panelPath: string;
}> {
  const repo = opts?.root ?? packageRoot();
  const outDir = opts?.dir ?? K14_DIR;
  const pairs: K14Selection[] = [];
  const excerpts: { id: string; oursFirst: boolean; ours: string; theirs: string }[] = [];
  for (const id of K14_FROZEN) {
    const drop = K14_DROPS[id];
    if (drop) {
      pairs.push(emptySelection(id, drop));
      continue;
    }
    const config = K14_PAIRS.find((item) => item.id === id);
    if (!config) {
      pairs.push(emptySelection(id, "no pair config"));
      continue;
    }
    try {
      const spec = await resolveSpec(repo, config);
      const full = specView(id, spec.text);
      const first = firstResourceName(full);
      const resource: Resource | undefined = full.resources.find((item) => item.name === first);
      const sliced = sliceFirstResource(full);
      const files = viewKit(sliced, { sanitizeIds: true }).files;
      const out = resolve(repo, outDir, "out", id);
      mkdirSync(out, { recursive: true });
      writeGenerated(out, files);
      const prepared = prepareK14Excerpt({
        id,
        sdk: tsSdkSource(files),
        vendorRoot: vendorRoot(repo, config.npm),
        resource: first,
        singular: resource?.singular ?? first,
      });
      excerpts.push({ id, oursFirst: k14OursFirst(id), ours: prepared.ours, theirs: prepared.theirs });
      pairs.push({
        id,
        kept: true,
        dropReason: null,
        specOps: full.source.operationCount,
        firstResource: first,
        oursFirst: k14OursFirst(id),
        lineCount: prepared.lineCount,
        theirsLineCount: prepared.theirsLineCount,
        categoryLines: prepared.categoryLines,
        shortfall: prepared.shortfall,
        oursFile: `${outDir}/out/${id}/sdk.ts`,
        theirsErrorFile: relPath(repo, prepared.selection.theirsErrorFile),
        theirsResourceFile: relPath(repo, prepared.selection.theirsResourceFile),
        resourceFallback: prepared.selection.resourceFallback,
        specSource: spec.source.replace(`${repo}/`, ""),
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      pairs.push(emptySelection(id, detail));
    }
  }
  const written = writeK14Artifacts(repo, excerpts, pairs, [], outDir);
  return { pairs, excerpts, panelPath: written.panelPath };
}

export function parseK14Reply(raw: string, pairIds: string[], reviewer: string): K14PanelScore[] {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end < 0) throw new Error(`${reviewer}: no JSON object`);
  const parsed = JSON.parse(raw.slice(start, end + 1)) as {
    scores?: Array<{
      pair: number | string;
      readabilityA: number;
      readabilityB: number;
      ergonomicsA: number;
      ergonomicsB: number;
      ship: K14PanelScore["ship"];
      handwritten?: K14PanelScore["handwritten"];
      note?: string;
      handwrittenWhy?: string;
    }>;
  };
  const scores = parsed.scores ?? [];
  return scores.map((row) => {
    const index = typeof row.pair === "number" ? row.pair - 1 : pairIds.indexOf(row.pair);
    const id = pairIds[index] ?? String(row.pair);
    return {
      reviewer,
      pair: id,
      readabilityA: row.readabilityA,
      readabilityB: row.readabilityB,
      ergonomicsA: row.ergonomicsA,
      ergonomicsB: row.ergonomicsB,
      ship: row.ship,
      handwritten: row.handwritten ?? "unsure",
      note: row.note ?? "",
      handwrittenWhy: row.handwrittenWhy ?? "",
    };
  });
}

export function mergeK14Panel(repo: string, panel: K14PanelScore[], outDir = K14_DIR): string {
  const resultsPath = join(repo, outDir, "results.json");
  const prior = JSON.parse(readFileSync(resultsPath, "utf8")) as {
    pairs: K14Selection[];
    excerpts: { id: string; oursFirst: boolean; lineCount: number }[];
    panel: K14PanelScore[];
  };
  prior.panel = panel;
  writeFileSync(resultsPath, `${JSON.stringify({ version: K14_VERSION, lineCap: K14_LINE_CAP, drops: K14_DROPS, ...prior }, null, 2)}\n`);
  writeFileSync(join(repo, outDir, "REPORT.md"), formatK14Report({ pairs: prior.pairs, panel }));
  return join(repo, outDir, "REPORT.md");
}
