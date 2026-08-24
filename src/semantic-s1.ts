import type { HttpMethod } from "./ir.js";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { adaptPublished, installPublished, introspectNpm, refuseRemotePackage } from "./adapt.js";
import { generatedMethodPaths } from "./generate.js";
import { parseOpenApi } from "./parse.js";
import { packageRoot } from "./project.js";
import {
  assertSandboxOutsideRepo,
  impliedRoleFromMethod,
  namesAgree,
  scanProvenance,
  scoreAgreement,
  splitVendors,
  type ProvenanceFamily,
  type SemanticDomain,
  type SemanticPair,
} from "./semantic.js";
import { SEMANTIC_SKIPPED, SEMANTIC_VENDORS, type DeclaredVendor } from "./semantic-vendors.js";
import { nameOperation } from "./semantic-name.js";

export interface VendorJobResult {
  id: string;
  npm: string;
  specUrl: string;
  domain: SemanticDomain;
  ok: boolean;
  skipReason: string | null;
  packageVersion: string | null;
  sandbox: string;
  ops: number;
  mapped: number;
  provenance: { family: ProvenanceFamily; evidence: string[] };
  pairs: Array<Omit<SemanticPair, "split" | "provenance" | "domain">>;
}

export interface SemanticCorpus {
  version: string;
  splitRule: string;
  vendors: Array<{
    id: string;
    npm: string;
    domain: SemanticDomain;
    provenance: ProvenanceFamily;
    evidence: string[];
    split: "train" | "test" | "skipped";
    mapped: number;
    ops: number;
    skipReason: string | null;
  }>;
  pairs: SemanticPair[];
  baseline: {
    mn: ReturnType<typeof scoreAgreement>;
    mnr: ReturnType<typeof scoreAgreement>;
  };
}

export const SPLIT_RULE =
  "Within each provenance family, sort vendor ids alphabetically; first ceil(n/2) train, rest test. Declared before MN is measured. Skipped vendors are not split.";

export function sandboxFor(id: string): string {
  return join(tmpdir(), `lockstep-semantic-${id}`);
}

export async function fetchPublicSpec(url: string): Promise<string> {
  if (!/^https?:\/\//i.test(url)) throw new Error("spec URL must be http(s)");
  const response = await fetch(url, { method: "GET", redirect: "follow" });
  if (!response.ok) throw new Error(`GET ${url} -> ${response.status}`);
  return await response.text();
}

function packageVersion(sandbox: string, pkg: string): string | null {
  try {
    const path = join(sandbox, "node_modules", ...pkg.split("/"), "package.json");
    const raw = JSON.parse(readFileSync(path, "utf8")) as { version?: string };
    return raw.version ?? null;
  } catch {
    return null;
  }
}

export async function runVendorJob(vendor: DeclaredVendor, repo = packageRoot()): Promise<VendorJobResult> {
  refuseRemotePackage(vendor.npm);
  const sandbox = sandboxFor(vendor.id);
  assertSandboxOutsideRepo(sandbox, repo);
  const empty: VendorJobResult = {
    id: vendor.id,
    npm: vendor.npm,
    specUrl: vendor.specUrl,
    domain: vendor.domain,
    ok: false,
    skipReason: vendor.skipReason ?? "unknown",
    packageVersion: null,
    sandbox,
    ops: 0,
    mapped: 0,
    provenance: { family: "other", evidence: [] },
    pairs: [],
  };
  if (vendor.skipReason || !vendor.specUrl) return { ...empty, skipReason: vendor.skipReason ?? "no public spec URL" };
  if (vendor.specUrl.endsWith(".stats.yml")) {
    return { ...empty, skipReason: "spec URL is an SDK stats file, not OpenAPI" };
  }
  mkdirSync(sandbox, { recursive: true });
  let specText: string;
  try {
    specText = await fetchPublicSpec(vendor.specUrl);
  } catch (error) {
    return { ...empty, skipReason: `spec fetch failed: ${error instanceof Error ? error.message : String(error)}` };
  }
  writeFileSync(join(sandbox, "openapi"), specText);
  let ir;
  try {
    ir = parseOpenApi(`${vendor.id}.openapi`, specText);
  } catch (error) {
    return { ...empty, skipReason: `parse failed: ${error instanceof Error ? error.message : String(error)}` };
  }
  const ops = ir.resources.reduce((n, resource) => n + resource.operations.length, 0);
  if (!ops) return { ...empty, skipReason: "parsed spec has 0 operations", ops };
  let installDir: string;
  try {
    installDir = installPublished(vendor.npm, "ts", join(sandbox, "sdk"));
  } catch (error) {
    return { ...empty, skipReason: `install failed: ${error instanceof Error ? error.message : String(error)}`, ops };
  }
  assertSandboxOutsideRepo(installDir, repo);
  let tree;
  try {
    tree = introspectNpm(installDir, vendor.npm);
  } catch (error) {
    return { ...empty, skipReason: `introspect failed: ${error instanceof Error ? error.message : String(error)}`, ops };
  }
  const pkgRoot = join(installDir, "node_modules", ...vendor.npm.split("/"));
  const provenance = scanProvenance(pkgRoot);
  const adapted = adaptPublished({
    ir,
    pkg: vendor.npm,
    language: "ts",
    className: "Published",
    tree,
  });
  const ours = generatedMethodPaths(ir, "js");
  const oursByOp = new Map(ours.map((row) => [`${row.method} ${row.path} ${row.operationId}`, row]));
  const pairs: VendorJobResult["pairs"] = [];
  for (const mapping of adapted.mappings) {
    if (!mapping.target || mapping.confidence === "low") continue;
    const generated = oursByOp.get(`${mapping.method} ${mapping.path} ${mapping.operationId}`);
    if (!generated) continue;
    pairs.push({
      vendor: vendor.id,
      npm: vendor.npm,
      method: mapping.method,
      path: mapping.path,
      operationId: mapping.operationId,
      human: mapping.target,
      ours: `${generated.resource}.${generated.name}`,
      oursKind: generated.kind,
      impliedRole: impliedRoleFromMethod(mapping.target),
      confidence: mapping.confidence,
    });
  }
  return {
    id: vendor.id,
    npm: vendor.npm,
    specUrl: vendor.specUrl,
    domain: vendor.domain,
    ok: true,
    skipReason: null,
    packageVersion: packageVersion(installDir, vendor.npm),
    sandbox,
    ops,
    mapped: pairs.length,
    provenance,
    pairs,
  };
}

export function mergeCorpus(results: VendorJobResult[]): SemanticCorpus {
  const normalized = results.map((row) =>
    row.ok && row.mapped === 0
      ? { ...row, ok: false, skipReason: row.skipReason ?? "adapt mapped 0 methods" }
      : row,
  );
  const paired = normalized.filter((row) => row.ok && row.mapped > 0);
  const splits = splitVendors(paired.map((row) => ({ id: row.id, provenance: row.provenance.family })));
  const splitOf = new Map(splits.map((row) => [row.id, row.split]));
  const pairs: SemanticPair[] = [];
  for (const result of paired) {
    const split = splitOf.get(result.id) ?? "train";
    for (const pair of result.pairs) {
      pairs.push({
        ...pair,
        provenance: result.provenance.family,
        domain: result.domain,
        split,
      });
    }
  }
  const vendors = [
    ...SEMANTIC_SKIPPED.map((vendor) => ({
      id: vendor.id,
      npm: vendor.npm,
      domain: vendor.domain,
      provenance: "other" as const,
      evidence: [vendor.skipReason ?? "skipped"],
      split: "skipped" as const,
      mapped: 0,
      ops: 0,
      skipReason: vendor.skipReason ?? "skipped",
    })),
    ...normalized.map((result) => ({
      id: result.id,
      npm: result.npm,
      domain: result.domain,
      provenance: result.provenance.family,
      evidence: result.provenance.evidence,
      split: result.ok && result.mapped > 0 ? (splitOf.get(result.id) ?? "train") : ("skipped" as const),
      mapped: result.mapped,
      ops: result.ops,
      skipReason: result.skipReason,
    })),
  ];
  const mnRows = pairs.map((pair) => ({
    agree: namesAgree(pair.ours, pair.human),
    vendor: pair.vendor,
    provenance: pair.provenance,
    split: pair.split,
  }));
  const mnrRows = pairs.map((pair) => ({
    agree: pair.oursKind === pair.impliedRole,
    vendor: pair.vendor,
    provenance: pair.provenance,
    split: pair.split,
  }));
  return {
    version: "semantic-s1-0.1",
    splitRule: SPLIT_RULE,
    vendors,
    pairs,
    baseline: {
      mn: scoreAgreement(mnRows),
      mnr: scoreAgreement(mnrRows),
    },
  };
}

export function rewriteOurs(corpus: SemanticCorpus): SemanticCorpus {
  const pairs = corpus.pairs.map((pair) => {
    const named = nameOperation({
      method: pair.method.toLowerCase() as HttpMethod,
      path: pair.path,
      kind: pair.oursKind,
      id: pair.operationId,
    });
    return { ...pair, ours: `${named.resource}.${named.method}`, oursKind: named.role };
  });
  const mnRows = pairs.map((pair) => ({
    agree: namesAgree(pair.ours, pair.human),
    vendor: pair.vendor,
    provenance: pair.provenance,
    split: pair.split,
  }));
  const mnrRows = pairs.map((pair) => ({
    agree: pair.oursKind === pair.impliedRole,
    vendor: pair.vendor,
    provenance: pair.provenance,
    split: pair.split,
  }));
  return { ...corpus, pairs, baseline: { mn: scoreAgreement(mnRows), mnr: scoreAgreement(mnrRows) } };
}

export function writeCorpus(repo: string, corpus: SemanticCorpus): string {
  const dir = resolve(repo, "experiments/semantic");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "pairs.json");
  writeFileSync(path, `${JSON.stringify(corpus, null, 2)}\n`);
  return path;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  if (argv.includes("--merge")) {
    const { existsSync } = await import("node:fs");
    const results: VendorJobResult[] = [];
    for (const vendor of SEMANTIC_VENDORS) {
      const path = join(sandboxFor(vendor.id), "result.json");
      if (!existsSync(path)) continue;
      results.push(JSON.parse(readFileSync(path, "utf8")) as VendorJobResult);
    }
    const corpus = mergeCorpus(results);
    const path = writeCorpus(packageRoot(), corpus);
    process.stdout.write(`merged ${results.length} vendors ${corpus.pairs.length} pairs -> ${path}\n`);
    process.stdout.write(`MN held-out ${corpus.baseline.mn.heldOut.agree}/${corpus.baseline.mn.heldOut.total} MNR ${corpus.baseline.mnr.heldOut.agree}/${corpus.baseline.mnr.heldOut.total}\n`);
    return;
  }
  if (argv.includes("--rewrite-ours")) {
    const path = join(packageRoot(), "experiments/semantic/pairs.json");
    const corpus = rewriteOurs(JSON.parse(readFileSync(path, "utf8")) as SemanticCorpus);
    writeCorpus(packageRoot(), corpus);
    process.stdout.write(`rewrote ours MN held-out ${corpus.baseline.mn.heldOut.agree}/${corpus.baseline.mn.heldOut.total} MNR ${corpus.baseline.mnr.heldOut.agree}/${corpus.baseline.mnr.heldOut.total}\n`);
    return;
  }
  const id = argv[argv.indexOf("--id") + 1];
  if (!id || argv.indexOf("--id") < 0) {
    process.stderr.write("usage: node dist/src/semantic-s1.js --id <vendor> | --merge\n");
    process.exit(2);
  }
  const vendor = SEMANTIC_VENDORS.find((item) => item.id === id);
  if (!vendor) throw new Error(`unknown vendor ${id}`);
  const result = await runVendorJob(vendor);
  const out = join(sandboxFor(id), "result.json");
  mkdirSync(sandboxFor(id), { recursive: true });
  writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`);
  process.stdout.write(`${result.id} ok=${result.ok} mapped=${result.mapped} ops=${result.ops} ${result.skipReason ?? result.provenance.family}\n`);
  process.stdout.write(`wrote ${out}\n`);
}

const invoked = process.argv[1] ? resolve(process.argv[1]) : "";
if (invoked.includes("semantic-s1")) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : error}\n`);
    process.exit(1);
  });
}
