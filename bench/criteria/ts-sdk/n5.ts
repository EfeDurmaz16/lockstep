// ts-sdk/N5 (buyer-first): the SDK carries the owner's brand, not the generator's. Package name,
// client class, env var names, the user agent on the wire and the README name the API owner; a
// generator is named at most on one attribution line. The criterion does not know which generator
// made the subject: it looks for any known generator name.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { defineCriterion } from "../../core/criterion.js";
import { globMatch, replaceInFile } from "../../core/mutation.js";
import { listFiles } from "../../core/paths.js";
import type { EvidenceRef } from "../../core/types.js";
import { requestHeader } from "../../core/wire.js";
import { ref } from "./refs.js";
import { tsPackage } from "./support.js";

export const GENERATORS = ["lockstep", "stainless", "speakeasy", "fern", "openapi-generator", "openapi generator", "swagger-codegen", "autorest", "kiota"];
const GENERATOR = new RegExp(`\\b(${GENERATORS.map((name) => name.replace(/[-\s]/g, "[-\\s]")).join("|")})\\b`, "i");
const GENERATOR_ENV = /\b(LOCKSTEP|STAINLESS|SPEAKEASY|FERN|KIOTA|AUTOREST)_[A-Z0-9_]+\b/g;
const ATTRIBUTION = /\b(generated|built|made|created)\b.*\b(by|with|using)\b/i;

/** The package root of the TS SDK: the nearest dir above the entry with a package.json. */
function packageRoot(entry: string): string | undefined {
  let dir = dirname(entry);
  for (let depth = 0; depth < 8; depth += 1) {
    if (existsSync(join(dir, "package.json"))) return dir;
    const up = dirname(dir);
    if (up === dir) return undefined;
    dir = up;
  }
  return undefined;
}

/** Files npm would ship: package.json#files (dirs or globs) plus README; every file when files is absent. */
function shippedFiles(root: string): string[] {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { files?: string[] };
  const all = listFiles(root);
  if (!pkg.files?.length) return all;
  const keep = (file: string): boolean =>
    /^readme(\.md)?$/i.test(file) || file === "package.json" || pkg.files!.some((entry) => file === entry || file.startsWith(`${entry.replace(/\/$/, "")}/`) || globMatch(entry, file));
  return all.filter(keep);
}

function specText(root: string): string {
  for (const name of ["openapi.yaml", "openapi.json", "openapi.yml", "schema.graphql"]) {
    const path = join(root, name);
    if (existsSync(path)) return readFileSync(path, "utf8").toLowerCase();
  }
  return "";
}

export const n5 = defineCriterion({
  id: "ts-sdk/N5",
  area: "ts-sdk",
  // v3: red fixtures retargeted at the native runtime and kit layout of PR 6; run() unchanged.
  version: 3,
  owner: 6,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [
    ref.openai("src/client.ts", 557, "process.env['OPENAI_API_KEY'], OPENAI_LOG"),
    ref.anthropic("src/client.ts", 1025, "ANTHROPIC_API_KEY, ANTHROPIC_LOG"),
  ],
  applies(ctx) {
    if (!ctx.has("ts")) return { na: "the subject has no TypeScript SDK" };
    if (!ctx.role("get") && !ctx.role("list")) return { na: "the API has no get or list operation to call" };
    return true;
  },
  async run(ctx) {
    const pkg = tsPackage(ctx.subject);
    const root = pkg ? packageRoot(pkg.entry) : undefined;
    if (!pkg || !root) return ctx.unknown("no package.json above the TypeScript entry");
    const evidence: EvidenceRef[] = [];
    const failures: string[] = [];
    const partials: string[] = [];

    const role = (ctx.role("get") ?? ctx.role("list"))!;
    const worker = await ctx.worker("ts");
    const call = await worker.call(role.opKey, role.args, "call", { script: { steps: [{ match: role.match, respond: [role.ok()] }] } });
    const agent = call.wire[0] ? requestHeader(call.wire[0], "user-agent") : undefined;
    evidence.push({ kind: "wire", summary: `user-agent on the wire: ${agent ?? "(none)"}` });
    if (agent && GENERATOR.test(agent)) failures.push(`the user agent names a generator (${agent})`);

    const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { name?: string };
    if (manifest.name && GENERATOR.test(manifest.name)) failures.push(`the package is named ${manifest.name}`);
    if (GENERATOR.test(pkg.clientExport)) failures.push(`the client class is ${pkg.clientExport}`);

    const spec = specText(ctx.subject.root);
    const envHits = new Map<string, string>();
    let attributions = 0;
    const readmeLines: string[] = [];
    const metaHits: string[] = [];
    for (const file of shippedFiles(root)) {
      if (!/\.(m?js|cjs|d\.m?ts|ts|md|json|txt)$/i.test(file)) continue;
      const text = readFileSync(join(root, file), "utf8");
      for (const match of text.matchAll(GENERATOR_ENV)) if (!envHits.has(match[0])) envHits.set(match[0], file);
      // v2: a changelog is history (commit subjects such as "update OpenAPI spec or Stainless config"), not
      // the README voice or an attribution; the gold control caught v1 counting openai-node's CHANGELOG.
      if (/\.md$/i.test(file) && !/(^|\/)(CHANGELOG|HISTORY|CHANGES)[^/]*\.md$/i.test(file)) {
        for (const line of text.split("\n")) {
          if (!GENERATOR.test(line)) continue;
          if (spec.includes(line.replace(/^[#>*\s-]+/, "").trim().toLowerCase().slice(0, 60))) continue; // the API's own words, from its spec
          if (ATTRIBUTION.test(line) && attributions === 0) {
            attributions += 1;
            continue;
          }
          readmeLines.push(`${file}: ${line.trim().slice(0, 100)}`);
        }
      } else if (/\.json$/i.test(file) && GENERATOR.test(text)) metaHits.push(file);
    }
    if (envHits.size) failures.push(`generator-named env vars ship in the package: ${[...envHits].slice(0, 4).map(([name, file]) => `${name} (${file})`).join(", ")}`);
    if (readmeLines.length) failures.push(`docs name a generator beyond one attribution line: ${readmeLines.slice(0, 3).join(" | ")}`);
    if (metaHits.length) partials.push(`shipped metadata names a generator: ${metaHits.slice(0, 4).join(", ")}`);
    evidence.push({ kind: "text", summary: `checked ${shippedFiles(root).length} shipped files; ${envHits.size} generator env names, ${readmeLines.length} doc lines, ${metaHits.length} metadata files` });
    if (failures.length) return ctx.fail(failures.join("; "), evidence);
    if (partials.length) return ctx.partial(partials.join("; "), evidence);
    return ctx.pass("package, client, env names, user agent and docs carry the owner's brand", evidence);
  },
  redFixtures: [
    {
      id: "generator-user-agent",
      describe: "the SDK sends the generator's user agent",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("dist/sdk/core/constants.mjs", /userAgent: "[^"]*",/, 'userAgent: "lockstep-generated/0.1",', "send the generator's user agent"));
      },
    },
  ],
});
