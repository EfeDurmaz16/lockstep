// One fix plan per shown finding (design PR 10 sections 3.9 and 4.7): regenerate a kit Lockstep owns, a failing test
// against the published SDK, a wire repro, or the docs edit PR 9 already computed. Pure: no network, no child process.
import type { Evidence, Finding } from "../../findings/index.js";
import { operationKey, parseOperationKey, type OperationKey } from "../../match/key.js";
import { resourceOf } from "../../read/assemble.js";
import type { ClaimSet } from "../../read/claims/claim.js";
import type { ReadResult } from "../../read/index.js";
import type { MethodNode, RequestFact, SdkModel } from "../../read/model.js";
import { referenceBasePaths, referenceOperations, type RefOperation } from "../../read/reference.js";
import { bindPublished, type PublishedCall } from "../../subjects/published-bind.js";
import type { Contract } from "../../contract/types.js";
import { shellQuote } from "../../judge/blame.js";
import type { TrainManifest } from "../../train/manifest.js";
import type { FamilyReference } from "../judged/reference.js";
import type { JudgedFinding } from "../judged/types.js";
import type { OrgInventory, OrgSurface } from "../types.js";
import { fixPrompt } from "./prompt.js";
import { wireReproFor } from "./repro.js";
import { testFor, type TestInput } from "./test.js";

export type FixLanguage = "ts" | "python" | "go";

export interface WireExpectation {
  method: string;
  /** "/v1/customers/{id}" */
  pathTemplate: string;
  /** "/v1/customers/cus_123": holes filled with stable sample values. */
  pathExample: string;
  /** Names that must be present. */
  query?: string[];
  /** Top-level names that must be present. */
  bodyFields?: string[];
  /** Where the expectation comes from: the reference operation, with a link. */
  source: Evidence;
}

export interface TestProof {
  state: "failed-as-expected" | "passed-unexpectedly" | "errored" | "not-run";
  /** The published version the test ran against. */
  package?: { system: string; name: string; version: string };
  where?: "container" | "host";
  ranAt?: string;
  /** Last 20 lines of the test output, secrets redacted, at most 2,000 characters. */
  log?: string;
  /** For "errored": why the test could not run (install failed, client could not be constructed). */
  error?: string;
}

export type FixPlan =
  | { kind: "regeneratePr"; target: string; command: string; note: string }
  | {
      kind: "failingTest";
      language: FixLanguage;
      shape: "call" | "presence";
      file: string;
      text: string;
      runsWith: string;
      expectation: WireExpectation;
      proof: TestProof;
      prompt: string;
    }
  | {
      kind: "wireRepro";
      expectation: WireExpectation;
      curl: string;
      /** Runs with no key and exits 1 while the finding stands (design 4.7). */
      check: string;
      /** The exit of `check` on the published version when --prove ran it (gate G10-10); absent when it was not run. */
      checkExit?: number | null;
      prompt: string;
    }
  | { kind: "edit"; file: string; start: number; end: number; text: string; prompt: string }
  | { kind: "none"; why: string };

export interface FixContext {
  inventory: OrgInventory;
  reads: ReadonlyMap<string, ReadResult>;
  reference?: FamilyReference;
  /** Set when the surface is a kit Lockstep generates (found in PR 8's train manifest of the working directory). */
  generatedTarget(surface: string): { target: string; command: string } | undefined;
}

/** Kinds read from a registry, a manifest or a release: a wire repro shows nothing, the fix is a regeneration (4.7 rule 3). */
const FACT_KINDS: ReadonlySet<string> = new Set(["api-version-lag", "generator-input-lag", "surface-pins-old-sdk", "release-lag", "registry-vs-repo-mismatch", "dead-package-pointer"]);
/** Kinds whose SDK side is a request the reader found: a call test drives the method that sends it. */
const CALL_KINDS: ReadonlySet<string> = new Set(["verb-or-path-differs", "params-differ"]);

/** The org language of a surface as a fix language; the reader's languages when the inventory has no row for it. */
function languageOf(surface: OrgSurface | undefined, model: SdkModel | undefined): FixLanguage | undefined {
  const named = surface?.language;
  if (named === "typescript" || named === "javascript") return "ts";
  if (named === "python" || named === "go") return named;
  const languages = model?.languages ?? [];
  if (languages.includes("python") && !languages.some((language) => language === "ts" || language === "js")) return "python";
  if (languages.includes("ts") || languages.includes("js")) return "ts";
  if (languages.includes("go")) return "go";
  return undefined;
}

function surfaceOf(inventory: OrgInventory, id: string): OrgSurface | undefined {
  for (const family of inventory.apis) for (const surface of family.surfaces) if (surface.id === id) return surface;
  return undefined;
}

/** The package the test is written against: the inventory's published package, else the one the read source names. */
function packageOf(surface: OrgSurface | undefined, model: SdkModel | undefined): TestInput["package"] | undefined {
  if (surface?.package) {
    const version = surface.package.version ?? surface.package.declaredVersion;
    return { system: surface.package.system, name: surface.package.name, version: version ?? "" };
  }
  const own = model?.package;
  if (!own) return undefined;
  const system = own.registry === "npm" || own.registry === "pypi" || own.registry === "go" ? own.registry : undefined;
  if (!system) return undefined;
  return { system, name: own.name, version: own.declaredVersion ?? "" };
}

function referenceOperation(reference: FamilyReference | undefined, key: string): RefOperation | undefined {
  return reference ? referenceOperations(reference.model).find((operation) => operation.key === key) : undefined;
}

/** Holes filled with "x1", "x2", ... in path order: the stable sample values every generated test sends. */
export function examplePath(template: string): string {
  let index = 0;
  return template.replace(/\{[^}]*\}/g, () => `x${(index += 1)}`);
}

/** The names a finding's anchors put on one side ("query:limit", "body:email"), when the reference declares them. */
function declaredAnchors(finding: Finding, where: "query" | "body", declared: readonly string[] | undefined): string[] {
  if (!declared?.length) return [];
  const names = (finding.anchors ?? []).filter((anchor) => anchor.startsWith(`${where}:`)).map((anchor) => anchor.slice(where.length + 1));
  return [...new Set(names.filter((name) => declared.includes(name)))].sort();
}

/**
 * What the API accepts for the finding's operation, from the reference operation: method, path template, the path
 * with sample values, and the query and body names the finding is about that the reference declares (a name the
 * reference only allows is never required). Undefined when the finding names no operation.
 */
export function expectationFor(finding: Finding, reference: FamilyReference | undefined): WireExpectation | undefined {
  const key = finding.operationKey;
  const parsed = key ? parseOperationKey(key) : undefined;
  if (!key || !parsed) return undefined;
  const operation = referenceOperation(reference, key);
  const path = operation?.path ?? parsed.path;
  const line = reference?.lines?.get(key);
  const sideRow = finding.evidence.find((row) => row.source === "spec" || row.source === "docs" || row.source === "consensus");
  const fromOperation = operation ? ("url" in operation.source ? { file: operation.source.url } : { file: operation.source.file, ...(operation.source.line > 0 ? { line: operation.source.line } : {}) }) : {};
  const where = line ? { file: line.file, line: line.line } : sideRow?.file ? { file: sideRow.file, ...(sideRow.line ? { line: sideRow.line } : {}) } : fromOperation;
  const source: Evidence = {
    class: "declared",
    source: reference ? (reference.model.kind === "spec" ? "spec" : reference.model.kind === "docs-derived" ? "docs" : "consensus") : (sideRow?.source ?? "spec"),
    ...where,
    ...(operation?.operationId ? { anchor: operation.operationId } : {}),
    excerpt: key,
  };
  const query = declaredAnchors(finding, "query", operation?.queryParams);
  const bodyFields = declaredAnchors(finding, "body", operation?.bodyFields);
  return {
    method: (operation?.method ?? parsed.method).toUpperCase(),
    pathTemplate: path,
    pathExample: examplePath(path),
    ...(query.length ? { query } : {}),
    ...(bodyFields.length ? { bodyFields } : {}),
    source,
  };
}

/** The base URL a repro names: the spec's first server, else the family's spec as the inventory read it. */
export function baseUrlFor(ctx: Pick<FixContext, "inventory" | "reference">, family: string): string | undefined {
  const model = ctx.reference?.model;
  if (model?.kind === "spec" && model.view.baseUrl) return model.view.baseUrl;
  const specs = ctx.inventory.apis.find((api) => api.id === family)?.specs ?? [];
  return specs.find((spec) => spec.baseUrl)?.baseUrl;
}

/** The facts a finding's SDK-side evidence rows name: the site and the function (Evidence.anchor), narrowed by its verb or path anchor. */
export function factsOf(finding: Finding, model: SdkModel): RequestFact[] {
  const rows = finding.evidence.filter((row) => row.file !== undefined && row.line !== undefined && row.source !== "spec" && row.source !== "docs" && row.source !== "consensus");
  const verb = finding.anchors?.find((anchor) => anchor.startsWith("verb:"))?.slice(5);
  const shape = finding.anchors?.find((anchor) => anchor.startsWith("path:"))?.slice(5);
  const out: RequestFact[] = [];
  for (const fact of model.requests) {
    if (!rows.some((row) => row.file === fact.site.file && row.line === fact.site.line && (row.anchor === undefined || row.anchor === fact.impl))) continue;
    if (verb !== undefined && fact.verb !== verb) continue;
    if (shape !== undefined && fact.shape !== shape) continue;
    out.push(fact);
  }
  return out;
}

/**
 * How one public method sends one fact, by PR 5's binding rule (src/subjects/published-bind.ts): the fact is offered
 * to bindPublished as the one request of a one-operation contract keyed by its own verb and path, so the method
 * choice and the argument names are the published-subject ones. Undefined when no public method reaches the fact.
 */
export function bindingOf(model: SdkModel, fact: RequestFact): { call: PublishedCall; method: MethodNode } | undefined {
  const key = operationKey(fact.verb, fact.pathTemplate);
  const claims: ClaimSet = { surface: model.label, judged: true, claims: [{ kind: "sends", surface: model.label, operationKey: key, facts: [fact], match: "exact" }], unproven: [], skipped: [] };
  // bindPublished reads only keys() and operation() of the contract; an absent operation keeps the fact's own path.
  const contract = { keys: (): readonly OperationKey[] => [key], operation: () => undefined } as unknown as Contract;
  const bound = bindPublished(model, claims, contract);
  const call = bound.calls[key];
  const method = model.methods.find((row) => row.callPath === bound.methods[key]);
  return call && method ? { call, method } : undefined;
}

/** The public call paths of the methods that send a request of the region an operation would live in. */
export function regionCallPaths(model: SdkModel, region: string): string[] {
  const byId = new Map(model.requests.map((fact) => [fact.id, fact]));
  const out = new Set<string>();
  for (const method of model.methods) {
    const ids = [...method.requests, ...(method.routes ?? []).map((route) => route.request)];
    if (ids.some((id) => byId.get(id)?.region === region)) out.add(method.callPath);
  }
  return [...out].sort();
}

function withPrompt<T extends Exclude<FixPlan, { kind: "none" } | { kind: "regeneratePr" }>>(finding: JudgedFinding, plan: T): T {
  return { ...plan, prompt: fixPrompt(finding, plan) };
}

/**
 * What `lockstep read` takes for the surface: its published package, else its repository, else (a folder typed in the
 * fleet door, which has no owner) the folder as typed. Undefined leaves the "<sdk>" placeholder.
 */
function readSourceOf(surface: OrgSurface | undefined, read: ReadResult | undefined): string | undefined {
  const pkg = surface?.package;
  if (pkg?.system === "npm" || pkg?.system === "pypi") return `${pkg.system}:${pkg.name}`;
  if (surface?.repo.owner && surface.repo.name) return `github:${surface.repo.owner}/${surface.repo.name}`;
  const typed = (read as { shownSource?: unknown } | undefined)?.shownSource;
  return typeof typed === "string" && typed ? typed : undefined;
}

function wireRepro(finding: JudgedFinding, expectation: WireExpectation, ctx: FixContext): FixPlan {
  const source = readSourceOf(surfaceOf(ctx.inventory, finding.surface), ctx.reads.get(finding.surface));
  const repro = wireReproFor(expectation, baseUrlFor(ctx, finding.family), finding.finding, source ? { source } : {});
  return withPrompt(finding, { kind: "wireRepro", expectation, curl: repro.curl, check: repro.check, prompt: "" });
}

/** The none plan of a fact-derived kind: the two links (4.7 rule 3), and the generator when one was recognized. */
function regenerateFromInput(finding: JudgedFinding, surface: OrgSurface | undefined): FixPlan {
  const stale = finding.staleArtifact;
  const generator = surface?.generator && surface.generator.confidence !== "none" ? surface.generator.generator : undefined;
  const links = stale ? `${stale.what} (${stale.link}) is behind ${stale.against.what} (${stale.against.link})` : finding.finding.claim;
  const how = generator ? `; the ${generator} generator's own documentation gives the regenerate command` : "";
  return { kind: "none", why: `regenerate from the newer input: ${links}${how}` };
}

/** Chooses the plan for one shown finding. Pure: no network, no child process. Rules in design section 4.7. */
export function planFix(finding: JudgedFinding, ctx: FixContext): FixPlan {
  const generated = ctx.generatedTarget(finding.surface);
  if (generated) {
    return { kind: "regeneratePr", target: generated.target, command: generated.command, note: `${generated.target} is generated by Lockstep: the release train regenerates it from the spec, so no hand fix is needed.` };
  }
  const kernel = finding.finding;
  const edit = kernel.fix?.edit;
  if (finding.kind === "docs-sample-wrong" && edit) {
    return withPrompt(finding, { kind: "edit", file: edit.file, start: edit.start, end: edit.end, text: edit.text, prompt: "" });
  }
  const surface = surfaceOf(ctx.inventory, finding.surface);
  if (finding.basis === "fact" || FACT_KINDS.has(finding.kind)) return regenerateFromInput(finding, surface);

  const expectation = expectationFor(kernel, ctx.reference);
  if (!expectation) return { kind: "none", why: `the finding names no operation of the reference, so there is no request to expect: ${kernel.claim}` };
  // A request the reference lacks is the reference's gap (or an extra call): nothing to expect from the SDK.
  if (finding.kind === "sdk-calls-undocumented") return { kind: "none", why: `the reference does not declare ${kernel.operationKey}: document it, or remove the call (${kernel.blame} is blamed)` };

  const read = ctx.reads.get(finding.surface);
  const model = read?.model;
  const language = languageOf(surface, model);
  const pkg = packageOf(surface, model);
  const sdk = (surface?.kind ?? (kernel.subject.startsWith("sdk:") ? "sdk" : undefined)) === "sdk";
  const blamesReference = kernel.blame === "spec" || kernel.blame === "docs";
  if (!model?.entry || !language || !pkg || !sdk || blamesReference) return wireRepro(finding, expectation, ctx);

  const basePaths = ctx.reference ? referenceBasePaths(ctx.reference.model) : [];
  const base: Omit<TestInput, "shape"> = { language, package: pkg, entry: model.entry, expectation, fingerprint: kernel.fingerprint, basePaths };
  let input: TestInput | undefined;
  if (CALL_KINDS.has(finding.kind)) {
    for (const fact of factsOf(kernel, model)) {
      const bound = bindingOf(model, fact);
      if (bound) {
        input = { ...base, shape: "call", method: bound.method, fact, call: bound.call };
        break;
      }
    }
  } else if (finding.kind === "endpoint-missing-in-sdk" && language !== "go") {
    const region = resourceOf(expectation.pathTemplate, basePaths);
    input = { ...base, shape: "presence", region: { name: region, callPaths: region ? regionCallPaths(model, region) : [] } };
  }
  const test = input ? testFor(input) : undefined;
  if (!test) return wireRepro(finding, expectation, ctx);
  return withPrompt(finding, {
    kind: "failingTest",
    language,
    shape: test.shape,
    file: test.file,
    text: test.text,
    runsWith: test.runsWith,
    expectation,
    proof: { state: "not-run", ...(pkg.version ? { package: { system: pkg.system, name: pkg.name, version: pkg.version } } : {}) },
    prompt: "",
  });
}

/** By fingerprint, for the shown findings only. */
export function planFixes(findings: readonly JudgedFinding[], ctx: FixContext): Map<string, FixPlan> {
  const out = new Map<string, FixPlan>();
  for (const finding of findings) if (finding.disposition === "shown") out.set(finding.finding.fingerprint, planFix(finding, ctx));
  return out;
}

/**
 * The generatedTarget lookup of FixContext from PR 8's train manifest (src/train/manifest.ts loadTrain): a target
 * whose ownership is generated maps its surface id ("<owner>/<repo>" or "<owner>/<repo>#<path>") to the train
 * command that regenerates it. A hand-written target is never a regeneration.
 */
export function trainTargets(manifest: TrainManifest | undefined): FixContext["generatedTarget"] {
  const bySurface = new Map<string, { target: string; command: string }>();
  for (const target of manifest?.targets ?? []) {
    if (target.ownership === "handwritten") continue;
    const surface = `${target.repo}${target.path ? `#${target.path}` : ""}`;
    const spec = manifest?.spec ? ` ${shellQuote(manifest.spec)}` : "";
    bySurface.set(surface, { target: target.id, command: `lockstep sync${spec} --only ${shellQuote(target.id)}` });
  }
  return (surface) => bySurface.get(surface);
}
