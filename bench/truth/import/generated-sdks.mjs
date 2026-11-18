#!/usr/bin/env node
// One-time build of bench/data/corpus/generated-sdks.lock.json (public generated SDKs, each pinned
// to a commit) and of each SDK's answer key, bench/data/labels/wire/reader/answer-keys/<id>.json:
// the routes the SDK's own repository says it sends. Rows PA-13 and PA-16 read them.
//
// The answer key is always a file the generator or the SDK's build wrote into the repository:
// Stainless and Castiron `api.md` route titles (plus `.stats.yml` configured_endpoints), Fern
// `wiremock/wiremock-mappings.json`, openapi-generator and swagger-codegen endpoint tables (README,
// else the per-API docs pages), or the spec the repository says the SDK was generated from
// (Speakeasy `.speakeasy/out.openapi.yaml` or the workflow's source output, the hey-api config
// input, the go-swagger Makefile spec, the Kiota lock's description, Stone route specs in the spec
// submodule, any single embedded OpenAPI file). No operation is written by hand. A repository whose
// generator marker or key cannot be found is left out with the reason.
//
// Every pin is a commit: the fleets.lock.json sha when the repo is there, else the sha written
// below, resolved once (2026-11-18) through the unauthenticated GitHub API. Each pin is fetched as
// a codeload tarball into the scratch dir; only answer-key and marker files are extracted, read as
// text, and never run. Run from the repo root with Node 26.7.0, after `pnpm build` (the kernel's
// path helpers are read from dist):
//   node bench/truth/import/generated-sdks.mjs <scratch-dir>
import { execFile } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, posix } from "node:path";
import { promisify } from "node:util";
import { parse as parseYaml } from "yaml";
import { asVerb, pathShape } from "../../../dist/src/match/route.js";

const run = promisify(execFile);
const [scratch] = process.argv.slice(2);
if (!scratch) throw new Error("usage: generated-sdks.mjs <scratch-dir>");
const ROOT = process.cwd();
const PINNED_AT = "2026-11-18";
const SEED = "generated-sdks-2026-11-18";
const LABELED_AT = "2026-11-18";
const LABELED_BY = "bench/truth/import/generated-sdks.mjs from the SDK repository's own answer-key file at the pinned commit; no hand edits";
const OUT = join(ROOT, "bench", "data", "labels", "wire", "reader", "answer-keys");
const LOCK = join(ROOT, "bench", "data", "corpus", "generated-sdks.lock.json");
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const write = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);

// --- Candidates. `sha` only where the repo is not in fleets.lock.json; `evidence` only where the
// generator writes no marker file (a file and the header text that names the generator);
// `submodule` where the key lives in a spec submodule (its gitlink, resolved once through the API).
const C = (repo, language, generator, extra = {}) => ({ repo, language, generator, ...extra });
const DROPBOX_SPEC = { repo: "dropbox/dropbox-api-spec", sha: "8cf131c768c41271a1c4a92a3e2cd13783615345" };
const CANDIDATES = [
  // Stainless (api.md route titles, .stats.yml configured_endpoints).
  C("anthropics/anthropic-sdk-typescript", "ts", "stainless"),
  C("anthropics/anthropic-sdk-python", "python", "stainless"),
  C("anthropics/anthropic-sdk-go", "go", "stainless", { sha: "65730ae1423d33f65d1c27ac4e118fa3524ca00f" }),
  C("togethercomputer/together-typescript", "ts", "stainless"),
  C("togethercomputer/together-py", "python", "stainless"),
  C("togethercomputer/together-go", "go", "stainless"),
  C("groq/groq-typescript", "ts", "stainless"),
  C("groq/groq-python", "python", "stainless"),
  C("Modern-Treasury/modern-treasury-node", "ts", "stainless"),
  C("Modern-Treasury/modern-treasury-python", "python", "stainless"),
  C("Modern-Treasury/modern-treasury-go", "go", "stainless"),
  C("cloudflare/cloudflare-go", "go", "stainless"),
  C("MercuryTechnologies/mercury-go", "go", "stainless"),
  C("lithic-com/lithic-node", "ts", "stainless", { sha: "f2762ac9ae872b55bb6be91ded7f610e8c5496fb" }),
  C("lithic-com/lithic-python", "python", "stainless", { sha: "de6db32fa2e35169b1fed1433f053f73e2dc7b0a" }),
  C("orbcorp/orb-python", "python", "stainless", { sha: "af15d76467ce867cd9af81f42dbf6b77ae4c37d3" }),
  C("Finch-API/finch-api-go", "go", "stainless", { sha: "0fa15124c5d8d1c75f6cffe25109a025659808ea" }),
  // Castiron, OpenAI's own generator (api.md route titles, .castiron.stats.yml).
  C("openai/openai-node", "ts", "castiron"),
  C("openai/openai-python", "python", "castiron"),
  C("openai/openai-go", "go", "castiron"),
  // Speakeasy (.speakeasy/out.openapi.yaml, else the workflow source's output when committed).
  C("vercel/sdk", "ts", "speakeasy"),
  C("Dwolla/dwolla-typescript", "ts", "speakeasy"),
  C("Dwolla/dwolla-php", "php", "speakeasy"),
  C("mistralai/client-ts", "ts", "speakeasy"),
  C("mistralai/client-python", "python", "speakeasy"),
  C("goshippo/shippo-javascript-sdk", "ts", "speakeasy"),
  C("goshippo/shippo-python-sdk", "python", "speakeasy"),
  C("goshippo/shippo-php-sdk", "php", "speakeasy"),
  C("clerk/clerk-sdk-python", "python", "speakeasy"),
  // Fern (wiremock/wiremock-mappings.json, written when wire tests are on).
  C("auth0/auth0-python", "python", "fern"),
  C("auth0/go-auth0", "go", "fern"),
  C("auth0/node-auth0", "ts", "fern"),
  C("cohere-ai/cohere-go", "go", "fern"),
  C("cohere-ai/cohere-typescript", "ts", "fern"),
  C("cohere-ai/cohere-python", "python", "fern"),
  C("cohere-ai/cohere-java", "java", "fern"),
  C("square/square-go-sdk", "go", "fern"),
  C("square/square-nodejs-sdk", "ts", "fern"),
  C("square/square-python-sdk", "python", "fern"),
  C("plaid/plaid-go", "go", "fern"),
  C("plaid/plaid-node", "ts", "fern"),
  C("elevenlabs/elevenlabs-js", "ts", "fern"),
  C("elevenlabs/elevenlabs-python", "python", "fern"),
  C("getbrevo/brevo-php", "php", "fern"),
  C("getbrevo/brevo-node", "ts", "fern"),
  C("getbrevo/brevo-python", "python", "fern"),
  C("mailchimp/mailchimp-marketing-typescript-sdk", "ts", "fern"),
  C("mailchimp/mailchimp-marketing-python-sdk", "python", "fern"),
  C("VapiAI/server-sdk-go", "go", "fern", { sha: "3a8bb9fe202a1df706aea7dec5b44c74b5194e7b" }),
  C("deepgram/deepgram-python-sdk", "python", "fern", { sha: "7bb602334316f6fa5ee02a4771ca77dc0e96514a" }),
  C("merge-api/merge-go-client", "go", "fern", { sha: "61f4a37bacb47670688c619a4acf9584ca912ca7" }),
  // openapi-generator (README endpoint table, else the per-API docs tables, else the spec in FILES).
  C("ory/client-go", "go", "openapi-generator"),
  C("ory/client-python", "python", "openapi-generator"),
  C("ory/client-java", "java", "openapi-generator"),
  C("ory/client-php", "php", "openapi-generator", { sha: "f26691609f1d4b9a0a153255c757fa65205b4366" }),
  C("lob/lob-python", "python", "openapi-generator"),
  C("launchdarkly/api-client-go", "go", "openapi-generator"),
  C("launchdarkly/api-client-typescript", "ts", "openapi-generator"),
  C("hashicorp/vault-client-go", "go", "openapi-generator", { evidence: ["api_secrets.go", "Code generated with OpenAPI Generator"] }),
  C("plaid/plaid-python", "python", "openapi-generator"),
  C("XeroAPI/xero-python", "python", "openapi-generator", { evidence: ["xero_python/accounting/api/accounting_api.py", "OpenAPI"] }),
  C("OneSignal/onesignal-go-api", "go", "openapi-generator", { sha: "a8a00b14fc3569fb597bd5a1539478ae2adfa98e", evidence: ["api_default.go", "Code generated by OpenAPI Generator"] }),
  C("OneSignal/onesignal-python-api", "python", "openapi-generator", { sha: "8b186ad503f990788b39383efcecdc962dd60aa1", evidence: ["onesignal/api/default_api.py", "openapi-generator.tech"] }),
  C("ionos-cloud/sdk-go", "go", "openapi-generator", { sha: "14c0cedd05647627a937d67ab75f6afdf9649f47", evidence: ["api_backup_units.go", "Code generated by OpenAPI Generator"] }),
  C("fastly/fastly-py", "python", "openapi-generator", { sha: "0f08ec29bca2b9428e85cec1b0f77308201177ee", evidence: ["fastly/api/acl_api.py", "The version of the OpenAPI document"] }),
  // swagger-codegen (README endpoint table, else docs tables).
  C("getbrevo/brevo-go", "go", "swagger-codegen", { evidence: ["README.md", "swagger-codegen"] }),
  C("getbrevo/brevo-java", "java", "swagger-codegen"),
  C("getbrevo/brevo-ruby", "ruby", "swagger-codegen"),
  C("docusign/docusign-esign-node-client", "js", "swagger-codegen", { evidence: [".swagger-codegen-ignore", "Swagger Codegen"] }),
  C("mailchimp/mailchimp-marketing-python", "python", "swagger-codegen", { evidence: ["mailchimp_marketing/api_client.py", "[Ss]wagger"] }),
  // hey-api (the openapi-ts config's input).
  C("kinde-oss/management-api-js", "ts", "hey-api"),
  C("messagebird/bird-sdk-typescript", "ts", "hey-api", { evidence: ["packages/sdk/src/generated/client.gen.ts", "@hey-api/openapi-ts"] }),
  // go-swagger (the spec the Makefile hands to swagger).
  C("netlify/open-api", "go", "go-swagger"),
  C("goharbor/go-client", "go", "go-swagger", { sha: "ab47876d7d77e0172c7806c1faf51176f22668ff" }),
  C("grafana/grafana-openapi-client-go", "go", "go-swagger", { evidence: ["client/dashboards/dashboards_client.go", "go-swagger"] }),
  // Kiota (the lock's descriptionLocation).
  C("hashicorp/go-tfe", "go", "kiota"),
  C("digitalocean/dots", "ts", "kiota"),
  C("octokit/go-sdk", "go", "kiota"),
  // Stone (route specs in the dropbox-api-spec submodule).
  C("dropbox/dropbox-sdk-js", "js", "stone", { evidence: ["lib/routes.js", "Auto-generated by Stone"], submodule: { path: "generator/dropbox-api-spec", ...DROPBOX_SPEC } }),
  C("dropbox/dropbox-sdk-python", "python", "stone", { evidence: ["dropbox/base.py", "Auto-generated by Stone"], submodule: { path: "spec", ...DROPBOX_SPEC } }),
  C("dropbox/dropbox-sdk-go-unofficial", "go", "stone", { evidence: ["generator/go_client.stoneg.py", "stone"], submodule: { path: "generator/dropbox-api-spec", ...DROPBOX_SPEC } }),
  // Generators with no answer-key reader: any single embedded OpenAPI file, else left out.
  C("kinde-oss/kinde-go", "go", "ogen", { evidence: ["kinde/management_api/oas_client_gen.go", "Code generated by ogen"] }),
  C("messagebird/bird-sdk-go", "go", "oapi-codegen", { evidence: ["oapi-codegen.yaml", "oapi-codegen"] }),
  C("pinecone-io/go-pinecone", "go", "oapi-codegen", { evidence: ["internal/gen/db_control/db_control_2026-07.oas.go", "oapi-codegen"] }),
  C("digitalocean/pydo", "python", "autorest", { evidence: ["src/pydo/_client.py", "AutoRest"] }),
  C("paypal/PayPal-TypeScript-Server-SDK", "ts", "apimatic", { evidence: [".codegenignore", ""] }),
  C("paypal/PayPal-Python-Server-SDK", "python", "apimatic", { evidence: [".codegenignore", ""] }),
];
const LANGUAGES = new Set(["ts", "js", "python", "go", "java", "php", "ruby", "csharp"]);

// --- Pins and held-out flags from fleets.lock.json. --------------------------------------------
const fleets = readJson(join(ROOT, "bench", "data", "corpus", "fleets.lock.json"));
const byRepo = new Map();
const byOwner = new Map();
for (const org of fleets.orgs) {
  for (const source of org.sources) {
    byRepo.set(source.repo.toLowerCase(), { org, source });
    byOwner.set(source.repo.split("/")[0].toLowerCase(), org);
  }
}

// --- Fetching and reading a pinned tarball. ----------------------------------------------------
mkdirSync(join(scratch, "tarballs"), { recursive: true });
const fetches = new Map();
/** One download per pin, shared by every reader of it. */
function fetchPin(repo, sha) {
  const file = join(scratch, "tarballs", `${repo.replace("/", "__")}@${sha}.tar.gz`);
  if (!fetches.has(file)) {
    fetches.set(file, (async () => {
      if (!existsSync(file)) {
        await run("curl", ["-sSfL", "--retry", "3", "-o", `${file}.part`, `https://codeload.github.com/${repo}/tar.gz/${sha}`], { timeout: 600_000 });
        renameSync(`${file}.part`, file);
      }
      return file;
    })());
  }
  return fetches.get(file);
}
/** A pinned repository: its file list, and files read on demand (regular files only). */
async function openRepo(repo, sha) {
  const tarball = await fetchPin(repo, sha);
  const { stdout } = await run("tar", ["-tzf", tarball], { maxBuffer: 1 << 28 });
  const members = stdout.split("\n").filter(Boolean);
  const top = members[0].split("/")[0];
  const entries = new Set(members.filter((name) => !name.endsWith("/")).map((name) => name.slice(top.length + 1)).filter(Boolean));
  const dir = join(scratch, "extract", `${repo.replace("/", "__")}@${sha}`);
  const cache = new Map();
  async function readMany(paths) {
    const wanted = [...new Set(paths)].filter((path) => entries.has(path) && !cache.has(path));
    for (let at = 0; at < wanted.length; at += 400) {
      const chunk = wanted.slice(at, at + 400);
      mkdirSync(dir, { recursive: true });
      const list = join(dir, "..", `${top}.members`);
      writeFileSync(list, chunk.map((path) => `${top}/${path}`).join("\n"));
      await run("tar", ["-xzf", tarball, "-C", dir, "-T", list], { maxBuffer: 1 << 26 }).catch(() => undefined);
      rmSync(list, { force: true });
    }
    for (const path of wanted) {
      const file = join(dir, top, path);
      cache.set(path, existsSync(file) && lstatSync(file).isFile() ? readFileSync(file, "utf8") : undefined);
    }
    return paths.map((path) => cache.get(path));
  }
  return { repo, sha, entries, has: (path) => entries.has(path), read: async (path) => (await readMany([path]))[0], readMany, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

// --- Spec reading. -------------------------------------------------------------------------------
const IGNORED = ["x-speakeasy-ignore", "x-fern-ignore"];
function parseSpecText(path, text) {
  return path.endsWith(".json") ? JSON.parse(text) : parseYaml(text, { maxAliasCount: -1, uniqueKeys: false });
}
function pointer(doc, ref) {
  return ref.slice(2).split("/").reduce((node, key) => node?.[key.replace(/~1/g, "/").replace(/~0/g, "~")], doc);
}
/** Operations of an OpenAPI 3 or Swagger 2 document; paths as the document writes them. */
function specOperations(doc) {
  const operations = [];
  const skipped = { ignored: 0, otherVerb: 0, externalRef: 0 };
  for (const [path, rawItem] of Object.entries(doc?.paths ?? {})) {
    let item = rawItem;
    if (typeof item?.$ref === "string") {
      if (!item.$ref.startsWith("#/")) {
        skipped.externalRef += 1;
        continue;
      }
      item = pointer(doc, item.$ref);
    }
    if (!item || typeof item !== "object" || IGNORED.some((key) => item[key] === true)) continue;
    for (const [method, operation] of Object.entries(item)) {
      if (!/^(get|put|post|delete|options|head|patch|trace)$/.test(method)) continue;
      if (IGNORED.some((key) => operation?.[key] === true)) {
        skipped.ignored += 1;
        continue;
      }
      const verb = asVerb(method);
      if (!verb) {
        skipped.otherVerb += 1;
        continue;
      }
      operations.push({ verb, path, ...(typeof operation?.operationId === "string" ? { operationId: operation.operationId } : {}) });
    }
  }
  return { operations, skipped };
}
const isSpec = (doc) => Boolean(doc && typeof doc === "object" && (typeof doc.openapi === "string" || typeof doc.swagger === "string") && doc.paths && typeof doc.paths === "object");
async function specKey(view, path, extra = {}) {
  const text = await view.read(path);
  if (text === undefined) return { reason: `${path} is not a regular file in the repository` };
  let doc;
  try {
    doc = parseSpecText(path, text);
  } catch (error) {
    return { reason: `${path} does not parse: ${String(error.message).split("\n")[0].slice(0, 120)}` };
  }
  if (!isSpec(doc)) return { reason: `${path} is not an OpenAPI or Swagger document` };
  const { operations, skipped } = specOperations(doc);
  return { kind: "embedded-spec", file: path, operations, skipped, ...extra };
}
/** Resolve a path the repository writes relative to a file of its own: in the repo, missing, outside it, or remote. */
function resolveIn(view, fromFile, target) {
  if (/^[a-z]+:\/\//i.test(target) || target.startsWith("registry.")) return { remote: target };
  const joined = posix.normalize(posix.join(posix.dirname(fromFile), target));
  if (joined.startsWith("..") || joined.startsWith("/")) return { outside: target };
  return view.has(joined) ? { path: joined } : { missing: joined };
}
const SPEC_NAME = /(^|\/)(openapi|swagger|spec|api)[^/]*\.(ya?ml|json)$/i;
const NOT_SPEC_DIR = /(^|\/)(tests?|examples?|fixtures?|samples?|node_modules|\.github|docs?|cassettes|e2e|mock|mocks)\//i;
/** Any single embedded OpenAPI file at depth 3 or less, outside test, example and docs folders. */
async function embeddedSpec(view) {
  const names = [...view.entries].filter((path) => SPEC_NAME.test(path) && !NOT_SPEC_DIR.test(path) && path.split("/").length <= 3);
  const found = [];
  for (const path of names) {
    const key = await specKey(view, path);
    if (key.kind && key.operations.length) found.push(key);
  }
  if (found.length === 1) return found[0];
  if (found.length > 1) return { reason: `${found.length} embedded OpenAPI files (${found.map((key) => key.file).join(", ")}), none named by a generator config` };
  return { reason: "no generator manifest and no embedded OpenAPI file in the repository" };
}

// --- Answer-key readers, one per generator family. -----------------------------------------------
async function statsCount(view, file) {
  const text = await view.read(file);
  if (text === undefined) return undefined;
  const count = parseYaml(text)?.configured_endpoints;
  return Number.isInteger(count) ? count : undefined;
}
async function apiMdKey(view, statsFile) {
  const endpointCount = await statsCount(view, statsFile);
  // Large SDKs split the reference: the root api.md plus one per resource folder (cloudflare-go 126).
  const files = [...view.entries].filter((path) => /(^|\/)api\.md$/.test(path) && !path.includes("node_modules/")).sort();
  const operations = [];
  for (const text of await view.readMany(files)) {
    for (const match of (text ?? "").matchAll(/<code title="([a-z]+) ([^"\s]+)">/g)) {
      const verb = asVerb(match[1]);
      if (verb) operations.push({ verb, path: match[2].split("?")[0] });
    }
  }
  const file = files.length > 1 ? "**/api.md" : "api.md";
  if (operations.length) return { kind: "method-reference", file, operations, ...(endpointCount !== undefined ? { endpointCount } : {}) };
  if (endpointCount !== undefined) return { kind: "stats-file", file: statsFile, operations: [], endpointCount };
  return { reason: "api.md has no route titles and the stats file states no configured_endpoints" };
}
async function wiremockKey(view) {
  const file = "wiremock/wiremock-mappings.json";
  if (!view.has(file)) return { reason: `no ${file} (Fern writes it only with wire tests on); reference.md lists methods without routes` };
  const operations = [];
  let unreadable = 0;
  for (const mapping of JSON.parse(await view.read(file)).mappings ?? []) {
    const path = mapping.request?.urlPathTemplate ?? mapping.request?.urlPath ?? mapping.request?.url;
    const verb = asVerb(mapping.request?.method);
    if (!verb || typeof path !== "string") unreadable += 1;
    else operations.push({ verb, path: path.split("?")[0] });
  }
  return { kind: "endpoint-table", file, operations, skipped: { unreadable } };
}
const TABLE_ROW = /\|\s*\*\*([A-Za-z]+)\*\*\s+(\/[^\s|]*)\s*\|/;
function tableRows(text) {
  const operations = [];
  for (const line of (text ?? "").split("\n")) {
    const match = TABLE_ROW.exec(line);
    const verb = match && asVerb(match[1]);
    if (verb) operations.push({ verb, path: match[2].split("?")[0] });
  }
  return operations;
}
async function tablesKey(view, specFallback) {
  const readme = tableRows(await view.read("README.md"));
  if (readme.length) return { kind: "endpoint-table", file: "README.md", operations: readme };
  const docs = [...view.entries].filter((path) => /\.md$/.test(path) && (/^docs\//.test(path) || /^[^/]*Api\.md$/i.test(path))).sort();
  const operations = (await view.readMany(docs)).flatMap((text) => tableRows(text));
  if (operations.length) return { kind: "endpoint-table", file: docs.every((path) => path.startsWith("docs/")) ? "docs" : ".", operations };
  if (specFallback) {
    const files = (await view.read(".openapi-generator/FILES")) ?? "";
    const spec = files.split("\n").map((line) => line.trim()).find((line) => /(^|\/)(openapi|swagger)\.(ya?ml|json)$/.test(line) && view.has(line));
    if (spec) return specKey(view, spec);
  }
  const embedded = await embeddedSpec(view);
  return embedded.kind ? embedded : { reason: `no endpoint table in README.md or docs, and ${embedded.reason}` };
}
async function speakeasyKey(view) {
  if (view.has(".speakeasy/out.openapi.yaml")) return specKey(view, ".speakeasy/out.openapi.yaml");
  const text = await view.read(".speakeasy/workflow.yaml");
  if (!text) return { reason: "no .speakeasy/out.openapi.yaml and no .speakeasy/workflow.yaml" };
  const workflow = parseYaml(text);
  const targets = Object.values(workflow?.targets ?? {});
  const main = targets.find((target) => !target.output || target.output === "." || target.output === "./") ?? (targets.length === 1 ? targets[0] : undefined);
  const source = main && workflow.sources?.[main.source];
  if (!source) return { reason: "the workflow names no source for the root target" };
  if (source.output) {
    const at = resolveIn(view, "workflow.yaml", source.output);
    if (at.path) return specKey(view, at.path);
  }
  const inputs = source.inputs ?? [];
  if (inputs.length === 1 && !(source.overlays ?? []).length) {
    const at = resolveIn(view, "workflow.yaml", inputs[0].location);
    if (at.path) return specKey(view, at.path);
  }
  const where = inputs.map((input) => input.location).join(", ");
  return { reason: `no .speakeasy/out.openapi.yaml; the workflow source is not committed (${where}${source.output ? `, output ${source.output} not in the repository` : ""})` };
}
async function heyApiKey(view) {
  const config = [...view.entries].find((path) => /(^|\/)openapi-ts\.config\.(ts|js|mjs|cjs)$/.test(path) && !NOT_SPEC_DIR.test(path));
  if (!config) return embeddedSpec(view);
  const input = /input:\s*(?:\{\s*path:\s*)?["'`]([^"'`]+)["'`]/.exec((await view.read(config)) ?? "")?.[1];
  if (!input) return { reason: `${config} names no literal input` };
  const at = resolveIn(view, config, input);
  return at.path ? specKey(view, at.path) : { reason: `${config} input ${input} is not in the repository` };
}
async function goSwaggerKey(view) {
  const makefile = (await view.read("Makefile")) ?? "";
  for (const match of makefile.matchAll(/^([A-Z0-9_.]*SPEC[A-Z0-9_.]*)\s*[:?]?=\s*(\S+\.(?:ya?ml|json))\s*$/gm)) {
    if (view.has(match[2])) return specKey(view, match[2]);
  }
  const embedded = await embeddedSpec(view);
  return embedded.kind ? embedded : { reason: `the Makefile names no spec in the repository, and ${embedded.reason}` };
}
async function kiotaKey(view) {
  const locks = [...view.entries].filter((path) => /(^|\/)kiota-lock\.json$/.test(path));
  if (!locks.length) return { reason: "no kiota-lock.json" };
  const reasons = [];
  for (const file of locks) {
    const lock = JSON.parse(await view.read(file));
    if ((lock.includePatterns ?? []).length || (lock.excludePatterns ?? []).length) {
      reasons.push(`${file} filters paths (include or exclude patterns)`);
      continue;
    }
    const at = resolveIn(view, file, lock.descriptionLocation ?? "");
    if (at.path) return specKey(view, at.path);
    reasons.push(`${file} descriptionLocation ${lock.descriptionLocation} is ${at.remote ? "remote" : at.outside ? "outside the repository" : "not committed"}`);
  }
  return { reason: reasons.join("; ") };
}
const stoneRoutes = new Map();
/** Every route of a Stone spec repo: RPC, upload and download routes are all POST to /2/<namespace>/<route>[_v<N>]. */
function readStoneRoutes(repo, sha) {
  const pin = `${repo}@${sha}`;
  if (!stoneRoutes.has(pin)) {
    stoneRoutes.set(pin, (async () => {
      const spec = await openRepo(repo, sha);
      const operations = [];
      for (const text of await spec.readMany([...spec.entries].filter((path) => /^[^/]+\.stone$/.test(path)).sort())) {
        const namespace = /^namespace\s+(\w+)/m.exec(text ?? "")?.[1];
        if (!namespace) continue;
        for (const match of (text ?? "").matchAll(/^route\s+([\w/]+)(?::(\d+))?\s*\(/gm)) {
          const suffix = Number(match[2] ?? 1) > 1 ? match[2] : undefined;
          operations.push({ verb: "POST", path: `/2/${namespace}/${match[1]}${suffix ? `_v${suffix}` : ""}`, operationId: `${namespace}/${match[1]}${suffix ? `:${suffix}` : ""}` });
        }
      }
      spec.cleanup();
      return operations;
    })());
  }
  return stoneRoutes.get(pin);
}
async function stoneKey(view, candidate) {
  const { submodule } = candidate;
  const gitmodules = (await view.read(".gitmodules")) ?? "";
  if (!gitmodules.includes(`path = ${submodule.path}`) || !gitmodules.includes(submodule.repo)) return { reason: `.gitmodules does not name ${submodule.repo} at ${submodule.path}` };
  const operations = await readStoneRoutes(submodule.repo, submodule.sha);
  return { kind: "embedded-spec", file: `${submodule.path}/*.stone`, operations, specRepo: `${submodule.repo}@${submodule.sha}` };
}

// --- Generator markers and versions. ------------------------------------------------------------
const MARKERS = {
  stainless: async (view) => /configured_endpoints/.test((await view.read(".stats.yml")) ?? "") || [...view.entries].some((path) => path.startsWith(".stainless/")),
  castiron: async (view) => view.has(".castiron.stats.yml"),
  speakeasy: async (view) => view.has(".speakeasy/gen.lock"),
  fern: async (view) => view.has(".fern/metadata.json") || view.has(".fernignore"),
  "openapi-generator": async (view) => view.has(".openapi-generator/VERSION") || view.has("openapitools.json"),
  "swagger-codegen": async (view) => view.has(".swagger-codegen/VERSION"),
  "hey-api": async (view) => [...view.entries].some((path) => /(^|\/)openapi-ts\.config\.(ts|js|mjs|cjs)$/.test(path)),
  "go-swagger": async (view) => /go-swagger|goswagger/.test((await view.read("Makefile")) ?? ""),
  kiota: async (view) => [...view.entries].some((path) => /(^|\/)kiota-lock\.json$/.test(path)),
  stone: async () => false,
  ogen: async () => false,
  "oapi-codegen": async () => false,
  autorest: async () => false,
  apimatic: async () => false,
};
const VERSIONS = {
  speakeasy: async (view) => parseYaml((await view.read(".speakeasy/gen.lock")) ?? "")?.management?.speakeasyVersion,
  fern: async (view) => (view.has(".fern/metadata.json") ? JSON.parse(await view.read(".fern/metadata.json")).generatorVersion : undefined),
  "openapi-generator": async (view) => (await view.read(".openapi-generator/VERSION"))?.trim(),
  "swagger-codegen": async (view) => (await view.read(".swagger-codegen/VERSION"))?.trim(),
  "hey-api": async (view) => {
    const packages = [...view.entries].filter((path) => /(^|\/)package\.json$/.test(path) && !path.includes("node_modules/")).sort((a, b) => a.length - b.length);
    for (const text of await view.readMany(packages)) {
      try {
        const json = JSON.parse(text ?? "{}");
        const version = json.devDependencies?.["@hey-api/openapi-ts"] ?? json.dependencies?.["@hey-api/openapi-ts"];
        if (version) return String(version).replace(/^[\^~]/, "");
      } catch {}
    }
    return undefined;
  },
  "go-swagger": async (view) => /^SWAGGER_VERSION\s*[:?]?=\s*(\S+)/m.exec((await view.read("Makefile")) ?? "")?.[1] ?? /github\.com\/go-swagger\/go-swagger\s+(v\S+)/.exec((await view.read("go.mod")) ?? "")?.[1],
  kiota: async (view) => {
    const lock = [...view.entries].find((path) => /(^|\/)kiota-lock\.json$/.test(path));
    return lock ? JSON.parse(await view.read(lock)).kiotaVersion : undefined;
  },
};
const KEYS = {
  stainless: (view) => apiMdKey(view, ".stats.yml"),
  castiron: (view) => apiMdKey(view, ".castiron.stats.yml"),
  speakeasy: speakeasyKey,
  fern: wiremockKey,
  "openapi-generator": (view) => tablesKey(view, true),
  "swagger-codegen": (view) => tablesKey(view, false),
  "hey-api": heyApiKey,
  "go-swagger": goSwaggerKey,
  kiota: kiotaKey,
  stone: stoneKey,
  ogen: embeddedSpec,
  "oapi-codegen": embeddedSpec,
  autorest: embeddedSpec,
  apimatic: embeddedSpec,
};

/** Dedupe on the kernel's route shape (verb plus anonymized holes), keep the first raw template. */
function dedupe(operations) {
  const seen = new Map();
  for (const operation of operations) {
    const key = `${operation.verb} ${pathShape(operation.path)}`;
    if (!seen.has(key)) seen.set(key, operation);
  }
  return [...seen.values()].sort((a, b) => a.path.localeCompare(b.path) || a.verb.localeCompare(b.verb));
}

// --- Derive. -------------------------------------------------------------------------------------
async function derive(candidate) {
  if (!LANGUAGES.has(candidate.language)) throw new Error(`${candidate.repo}: language ${candidate.language}`);
  const [owner, name] = candidate.repo.split("/");
  const inLock = byRepo.get(candidate.repo.toLowerCase());
  const lockOrg = inLock?.org ?? byOwner.get(owner.toLowerCase());
  const sha = inLock?.source.sha ?? candidate.sha;
  if (inLock && candidate.sha && candidate.sha !== inLock.source.sha) throw new Error(`${candidate.repo}: sha differs from fleets.lock.json`);
  if (!/^[0-9a-f]{40}$/.test(sha ?? "")) throw new Error(`${candidate.repo}: no 40-hex pin`);
  const base = {
    id: `${owner}__${name}`.toLowerCase(),
    org: lockOrg?.org ?? owner.toLowerCase(),
    repo: candidate.repo,
    sha,
    language: candidate.language,
    generator: candidate.generator,
    heldOut: lockOrg ? Boolean(lockOrg.heldOut) : true,
  };
  const view = await openRepo(candidate.repo, sha);
  try {
    let marker = await MARKERS[candidate.generator](view);
    if (!marker && candidate.evidence) {
      const [file, text] = candidate.evidence;
      const content = await view.read(file);
      marker = content !== undefined && new RegExp(text).test(content);
    }
    if (!marker) return { ...base, reason: `no ${candidate.generator} marker (marker file${candidate.evidence ? ` or ${candidate.evidence[0]} header` : ""})` };
    const version = await VERSIONS[candidate.generator]?.(view);
    const key = await KEYS[candidate.generator](view, candidate);
    if (!key.kind) return { ...base, reason: key.reason };
    const operations = dedupe(key.operations);
    if (!operations.length && key.endpointCount === undefined) return { ...base, reason: `${key.file} lists no operation` };
    return { ...base, ...(version ? { generatorVersion: String(version) } : {}), key: { ...key, rawCount: key.operations.length, operations } };
  } finally {
    view.cleanup();
  }
}

async function pool(items, size, work) {
  const queue = items.map((item, index) => ({ item, index }));
  const out = [];
  await Promise.all(Array.from({ length: size }, async () => {
    while (queue.length) {
      const { item, index } = queue.shift();
      out[index] = await work(item);
    }
  }));
  return out;
}
const results = await pool(CANDIDATES, 6, async (candidate) => {
  try {
    return await derive(candidate);
  } catch (error) {
    return { repo: candidate.repo, generator: candidate.generator, language: candidate.language, reason: `failed: ${String(error.message ?? error).split("\n")[0].slice(0, 160)}` };
  }
});

// --- Write. --------------------------------------------------------------------------------------
mkdirSync(OUT, { recursive: true });
const KIND_TEXT = {
  "method-reference": "route titles of the generated method reference",
  "endpoint-table": "rows of the generated endpoint table",
  "embedded-spec": "operations of the spec the SDK was generated from",
  "stats-file": "the endpoint count the generator states",
};
const sdks = [];
for (const result of results.filter((row) => row.key)) {
  const { key } = result;
  const source = `${result.repo}@${result.sha} ${key.file}${key.specRepo ? ` (submodule ${key.specRepo})` : ""}: ${KIND_TEXT[key.kind]}${key.endpointCount !== undefined ? `, configured_endpoints ${key.endpointCount}` : ""}; ${key.rawCount} rows, ${key.operations.length} after dedupe by verb and route shape${key.skipped ? `; skipped ${JSON.stringify(key.skipped)}` : ""}; imported by bench/truth/import/generated-sdks.mjs`;
  write(join(OUT, `${result.id}.json`), {
    schema: "bench.labels/v1",
    id: `wire/reader/answer-keys/${result.id}`,
    level: "wire",
    tool: "read",
    source,
    provenance: "recorded",
    labeledBy: LABELED_BY,
    labeledAt: LABELED_AT,
    sdk: result.id,
    operations: key.operations,
    ...(key.endpointCount !== undefined ? { endpointCount: key.endpointCount } : {}),
  });
  sdks.push({ id: result.id, org: result.org, repo: result.repo, sha: result.sha, language: result.language, generator: result.generator, ...(result.generatorVersion ? { generatorVersion: result.generatorVersion } : {}), heldOut: result.heldOut, answerKey: { kind: key.kind, file: key.file } });
}
sdks.sort((a, b) => a.id.localeCompare(b.id));
const leftOut = results.filter((row) => !row.key).map(({ repo, generator, language, reason }) => ({ repo, generator, language, reason })).sort((a, b) => a.repo.localeCompare(b.repo));
const tally = (field) => Object.fromEntries([...new Set(sdks.map((row) => row[field]))].sort().map((value) => [value, sdks.filter((row) => row[field] === value).length]));
const lock = {
  schema: "bench.generated-sdks-lock/v1",
  pinnedAt: PINNED_AT,
  seed: SEED,
  rules: {
    set: "public generated SDKs from the fleets.lock.json sources, the campaign2 corpus reports and the regrade, across the generator families of design-pr4 3.1, TypeScript, JavaScript, Python and Go first, plus Java, PHP and Ruby where a dialect pack claims them; a candidate whose generator marker or answer key is not in the repository is listed in leftOut",
    pins: "the fleets.lock.json sha when the repo is there; any other repo's sha is HEAD resolved once on 2026-11-18 through the unauthenticated GitHub API and written as a literal in the import script",
    heldOut: "copied from the fleets.lock.json org when the org is there; an org this stage added (not in fleets.lock.json, read by no builder and no hand check) is held out; no draw, so the seed is not used",
    answerKey: "embedded-spec: every get, put, post, patch, delete and head operation of the spec the repository names as the generator input (Speakeasy out.openapi.yaml or workflow source output, hey-api config input, go-swagger Makefile spec, Kiota lock description, Stone route specs of the pinned spec submodule), minus x-speakeasy-ignore and x-fern-ignore; endpoint-table: rows of the form | **VERB** /path | in README.md (file README.md), else in the per-API docs pages (file docs), or Fern wiremock mappings (a lower bound: Fern writes no mapping for an endpoint its wire tests skip); method-reference: <code title=\"verb /path\"> lines of api.md, or of every api.md when the reference is split per resource folder (file **/api.md); stats-file: an endpoint count only. Paths as the key writes them (no server base path added), query stripped, deduped on the kernel's route shape (pathShape). endpointCount is the generator's configured_endpoints, which counts methods, so it can exceed the number of distinct routes",
  },
  counts: {
    sdks: sdks.length,
    heldOut: sdks.filter((row) => row.heldOut).length,
    tuning: sdks.filter((row) => !row.heldOut).length,
    generator: tally("generator"),
    language: tally("language"),
    answerKey: Object.fromEntries([...new Set(sdks.map((row) => row.answerKey.kind))].sort().map((kind) => [kind, sdks.filter((row) => row.answerKey.kind === kind).length])),
    operations: sdks.reduce((sum, row) => sum + readJson(join(OUT, `${row.id}.json`)).operations.length, 0),
    leftOut: leftOut.length,
  },
  sdks,
  leftOut,
};
write(LOCK, lock);
process.stdout.write(`generated-sdks.lock: ${JSON.stringify(lock.counts)}\n`);
for (const row of leftOut) process.stdout.write(`left out ${row.repo} (${row.generator}): ${row.reason}\n`);
