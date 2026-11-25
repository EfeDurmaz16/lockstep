// go-sdk versioning rows (owner PR 8). V1: module hygiene, read by the toolchain: `go list -m all`
// shows only the module itself, a semver Version constant, a CHANGELOG, and release tags a module in a
// subdirectory can be fetched by. V2: the API version the SDK was generated from is a constant and,
// when the API versions by header, sent on every call. V3: a go directive, a stated Go floor in the
// README that matches it, and a Go job in CI.
import { cpSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { parseOperationKey } from "../../../src/match/key.js";
import type { SpecModel } from "../../core/spec.js";
import { tail } from "../../core/proc.js";
import { defineCriterion, type RunContext, type VerdictDraft } from "../../core/criterion.js";
import { replaceInFile, replaceInFiles, writeFile } from "../../core/mutation.js";
import { readIr } from "../../core/roles.js";
import type { EvidenceRef } from "../../core/types.js";
import { requestHeader } from "../../core/wire.js";
import { errorRole, probeOnce } from "./errors.js";
import { goCall, goRun } from "./gocall.js";
import { ref } from "./refs.js";
import { bindingMethod, clientTypeOf, docWithDirectives, goBindingFor, goBindings, goMissing, goModule, goReady, goScan, namesRoute, offlineGap, runGo, provisionGoDeps, sdkVersionConst, shippedIndexes, withoutRuntime, type GoBinding, type GoReady, type ScanDecl } from "./support.js";

/** CI workflow files at the subject root (a kit's ci/) and in the module's own tree (a module zip carries .github/workflows). */
function ciFiles(root: string, moduleDir?: string): string[] {
  const out: string[] = [];
  const roots = [...new Set([root, ...(moduleDir ? [moduleDir] : [])])];
  for (const dir of roots.flatMap((base) => [join(base, "ci"), join(base, ".github", "workflows")])) {
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) if (/\.ya?ml$/.test(name)) out.push(join(dir, name));
  }
  return out;
}

// v3: "depends on the standard library only" counts the modules the client package needs to build
// (go list -deps on it). v2 counted every line of go list -m all, which also lists modules that only
// the tests and test-helper packages require: stripe-go was charged 7 modules, of which its client
// imports one (shopspring/decimal).
export const v1 = defineCriterion({
  id: "go-sdk/V1",
  area: "go-sdk",
  version: 3,
  owner: 8,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.stripe("go.mod", 1, "/v87 with CHANGELOG.md"), ref.azure("sdk/azcore/go.mod", undefined, "introduction.md:563 modules, semver 2.0; :579 exchange types from the standard library only")],
  applies(ctx) {
    return goModule(ctx.subject) ? true : { na: "the subject has no Go SDK" };
  },
  async run(ctx) {
    // The rule's core (standard library only) is readable from go.mod alone: a require that cannot even
    // be fetched against a go.sum fails the row instead of leaving it unknown.
    const mod = goModule(ctx.subject);
    const goMod = mod ? join(mod.dir, "go.mod") : undefined;
    const requires = goMod && existsSync(goMod) ? [...readFileSync(goMod, "utf8").replace(/^require\s*\(([^)]*)\)/gm, (_, block: string) => block.split("\n").map((line) => `require ${line}`).join("\n")).matchAll(/^require\s+(\S+)\s+v\S+/gm)].map((match) => match[1]!) : [];
    if (mod && requires.length) {
      const deps = await provisionGoDeps(ctx.cacheDir, mod.dir);
      if (deps.error) return ctx.fail(`go.mod requires ${requires.length} other modules (${requires.slice(0, 3).join(", ")}), which cannot be fetched verified: ${deps.error}`);
    }
    const ready = await goReady(ctx);
    if ("unknown" in ready) return ctx.unknown(ready.unknown);
    const list = await runGo(["list", "-m", "all"], ready.mod.dir, { cacheDir: ctx.cacheDir });
    const modules = list.stdout.split("\n").filter(Boolean);
    const evidence: EvidenceRef[] = [{ kind: "exit", summary: `go list -m all: exit ${list.exit}, ${modules.length} modules: ${modules.slice(0, 4).join(", ")}` }];
    if (list.exit !== 0) return ctx.fail(`go list -m all fails offline: ${list.stderr.split("\n")[0]?.slice(0, 160)}`, evidence);
    // What a consumer pulls in: the modules the client package (the one a consumer imports) needs to
    // build. go list -m all also names what only the tests and the module's test-helper packages need
    // (testify and its own requirements), which a consumer of the client never builds.
    const pkgRel = relative(ready.mod.dir, ready.mod.pkgDir);
    const pkg = pkgRel ? `./${pkgRel}` : ".";
    const deps = await runGo(["list", "-deps", "-f", "{{with .Module}}{{.Path}}{{end}}", pkg], ready.mod.dir, { cacheDir: ctx.cacheDir });
    if (deps.exit !== 0) return ctx.unknown(`go list -deps ${pkg} did not run: ${(offlineGap(deps.stderr) ?? deps.stderr.split("\n")[0] ?? "").slice(0, 160)}`, evidence);
    const imported = [...new Set(deps.stdout.split("\n").filter(Boolean))].filter((path) => path !== ready.mod.module).sort();
    evidence.push({ kind: "exit", summary: `go list -deps ${pkg}: the client package builds with ${imported.length} other modules${imported.length ? ` (${imported.slice(0, 4).join(", ")})` : ""}; ${modules.length - 1 - imported.length} more are needed only by tests or test-helper packages` });
    const problems: string[] = [];
    if (imported.length) problems.push(`the client package depends on ${imported.length} other module${imported.length > 1 ? "s" : ""} (${imported.slice(0, 3).join(", ")})`);
    if (!sdkVersionConst(ready.scan)) problems.push("no semver Version constant");
    const changelog = [join(ready.mod.dir, "CHANGELOG.md"), join(ctx.subject.root, "CHANGELOG.md")].find(existsSync);
    if (!changelog) problems.push("no CHANGELOG");
    const sub = relative(ctx.subject.root, ready.mod.dir);
    // A module unpacked from the module proxy (path@version) is the release itself; tags are a repo matter.
    if (sub && !sub.startsWith("..") && !/@v\d/.test(sub)) {
      const ci = ciFiles(ctx.subject.root, goModule(ctx.subject)?.dir).map((file) => readFileSync(file, "utf8")).join("\n");
      const tagged = new RegExp(`${sub.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/v`).test(ci);
      evidence.push({ kind: "file", summary: `module in ${sub}/; release tags in CI ${tagged ? `include ${sub}/v*` : "do not include a " + sub + "/v* pattern"}` });
      if (!tagged) problems.push(`the module lives in ${sub}/ but no release tag is ${sub}/vX.Y.Z, so go get <path>@vX.Y.Z cannot resolve`);
    }
    if (problems.length >= 3) return ctx.fail(problems.join("; "), evidence);
    if (problems.length) return ctx.partial(problems.join("; "), evidence);
    return ctx.pass("standard library only, a semver Version, a CHANGELOG, and module-path release tags", evidence);
  },
  redFixtures: [
    {
      id: "foreign-dependency",
      describe: "the module requires a dependency that is not in the module cache",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("go/go.mod", /^go (\S+)$/m, "go $1\n\nrequire example.invalid/benchdep v1.0.0", "add a dependency"));
      },
    },
  ],
});

// v3: the rule's last part is measured too: the SDK's own version constant (sdkVersionConst) must be
// what the User-Agent carries, read off one call through the consumer probe. v2 never checked it, so an
// SDK whose User-Agent named no version passed. A constant missing, or not in the User-Agent, is a gap
// (partial); a User-Agent that cannot be read leaves the row unknown, never pass.
export const v2 = defineCriterion({
  id: "go-sdk/V2",
  area: "go-sdk",
  version: 3,
  owner: 8,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.stripe("api_version.go", undefined, 'APIVersion string = "2026-10-28.endive"; stripe.go:879 sends Stripe-Version'), ref.github("github/github.go", 52, 'headerAPIVersion = "X-Github-Api-Version"')],
  applies(ctx) {
    if (!goModule(ctx.subject)) return { na: "the subject has no Go SDK" };
    const ir = readIr(ctx.subject.root) as unknown as { version?: string } | undefined;
    // An exemplar pins no model; its API version is read off its own constants below.
    return ir?.version || (!ir && ctx.subject.kind === "exemplar") ? true : { na: "the API description states no version" };
  },
  run: goRun(async (ctx) => {
    const ready = await goReady(ctx);
    if ("unknown" in ready) return ctx.unknown(ready.unknown);
    const ua = await versionInUserAgent(ctx, ready);
    return withUserAgentHalf(ctx, await apiVersionHalf(ctx, ready), ua);
  }),
  redFixtures: [
    {
      id: "no-api-version",
      describe: "the SDK does not record the API version it was generated from",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("go/version.go", /const APIVersion = ".*"/, 'const APIVersion = "unknown"', "forget the API version"));
      },
    },
  ],
});

/** Whether the User-Agent of one call carries the SDK's own version constant (V2's last part). */
async function versionInUserAgent(ctx: RunContext, ready: GoReady): Promise<{ gap?: string; unknown?: string; evidence: EvidenceRef }> {
  const constant = sdkVersionConst(ready.scan);
  if (!constant) return { gap: "the package exposes no SDK version constant for the User-Agent", evidence: { kind: "text", summary: "SDK version constant: none" } };
  const value = JSON.parse(constant.value) as string;
  const role = errorRole(ctx);
  const binding = role ? goBindingFor(ctx.subject, role.opKey) : undefined;
  if (!role || !binding) return { unknown: "no get or list binding to read the User-Agent from", evidence: { kind: "text", summary: `SDK version constant: ${constant.name} = ${value}` } };
  const server = await ctx.server();
  const before = server.exchanges().length;
  const result = await probeOnce(ctx, ready, role, binding, [role.ok()]);
  const sent = server.exchanges().slice(before)[0];
  if ("error" in result || result.setup || !sent) return { unknown: `the User-Agent could not be read: ${"error" in result ? result.error : (result.setup ?? "the call reached no server")}`.slice(0, 200), evidence: { kind: "text", summary: `SDK version constant: ${constant.name} = ${value}` } };
  const agent = requestHeader(sent, "user-agent") ?? "";
  const carries = withoutRuntime(agent).includes(value) || withoutRuntime(agent).includes(value.replace(/^v/, ""));
  return { ...(carries ? {} : { gap: `the User-Agent (${agent || "none"}) does not carry ${constant.name} ${value}` }), evidence: { kind: "wire", summary: `SDK version constant ${constant.name} = ${value}; User-Agent: ${agent || "none"}` } };
}

/** The API-version half's verdict, with the User-Agent half folded in: a gap makes a pass partial; not read makes it unknown. */
function withUserAgentHalf(ctx: RunContext, verdict: VerdictDraft, ua: { gap?: string; unknown?: string; evidence: EvidenceRef }): VerdictDraft {
  const evidence = [...verdict.evidence, ua.evidence];
  if (verdict.status === "pass" && ua.gap) return ctx.partial(`${verdict.note}; but ${ua.gap}`, evidence);
  if (verdict.status === "partial" && ua.gap) return ctx.partial(`${verdict.note}; and ${ua.gap}`, evidence);
  if (verdict.status === "pass" && ua.unknown) return ctx.unknown(`${verdict.note}; ${ua.unknown}, so the version-in-User-Agent part is not measured`, evidence);
  if (verdict.status === "pass") return ctx.pass(`${verdict.note}; the User-Agent carries the SDK version constant`, evidence);
  return { ...verdict, evidence };
}

/** V2's API-version half: a constant pins the spec's version and the version header is sent. */
async function apiVersionHalf(ctx: RunContext, ready: GoReady): Promise<VerdictDraft> {
  {
    const ir = readIr(ctx.subject.root) as unknown as { version: string; resources: Array<{ operations: Array<{ headerParams: Array<{ name: string }> }> }> } | undefined;
    if (!ir) return exemplarApiVersion(ctx, ready);
    const holding = ready.scan.decls.filter((decl) => decl.kind === "const" && decl.value === JSON.stringify(ir.version));
    // Prefer the API version constant over an SDK version that happens to equal it.
    const constant = holding.find((decl) => /api/i.test(decl.name)) ?? holding[0];
    const evidence: EvidenceRef[] = [{ kind: "text", summary: `spec version ${ir.version}; constant ${constant ? `${constant.name} = ${constant.value}` : "none"}` }];
    if (!constant) return ctx.fail(`no constant holds the API version ${ir.version}`, evidence);
    const versionHeader = ir.resources.flatMap((resource) => resource.operations).flatMap((op) => op.headerParams).find((param) => /version/i.test(param.name))?.name;
    if (!versionHeader) return ctx.pass(`${constant.name} pins ${ir.version}; the API declares no version header`, evidence);
    const missing = goMissing();
    if (missing) return ctx.unknown(missing, evidence);
    const role = errorRole(ctx);
    if (!role || !goBindingFor(ctx.subject, role.opKey)) return ctx.unknown("no get or list binding to read the header from", evidence);
    const result = await goCall(ctx, ready, role.opKey, role.args, "call", { script: { steps: [{ match: role.match, respond: [role.ok()] }] }, client: { maxRetries: 0 } });
    const sent = result.wire[0] ? requestHeader(result.wire[0], versionHeader.toLowerCase()) : undefined;
    evidence.push({ kind: "wire", summary: `${versionHeader}: ${sent ?? "not sent"}` });
    if (!sent) return ctx.partial(`${constant.name} pins ${ir.version}, but the ${versionHeader} header is not sent by default`, evidence);
    return ctx.pass(`${constant.name} pins ${ir.version} and ${versionHeader} is sent on every call`, evidence);
  }
}

/**
 * V2 on a subject with no model: the API version is whatever constant of the package pins one (named
 * for an API version, or holding a dated version such as 2022-11-28), and the header half holds when a
 * call carries that value in a request header. Run through the consumer probe, so no host is needed.
 */
async function exemplarApiVersion(ctx: RunContext, ready: GoReady) {
  const versionLike = /^"(\d{4}-\d{2}-\d{2}[.\w-]*|v?\d+(\.\d+)+)"$/;
  const dated = /^"\d{4}-\d{2}-\d{2}[.\w-]*"$/;
  const constants = ready.scan.decls.filter((decl) => decl.kind === "const" && decl.value && (/api.?version/i.test(decl.name) ? versionLike.test(decl.value) : dated.test(decl.value)));
  const evidence: EvidenceRef[] = [{ kind: "text", summary: `API version constants: ${constants.map((decl) => `${decl.name} = ${decl.value}`).join(", ") || "none"}` }];
  if (!constants.length) return ctx.fail("no constant pins the API version the SDK targets", evidence);
  const role = errorRole(ctx);
  const binding = role ? goBindingFor(ctx.subject, role.opKey) : undefined;
  if (!role || !binding) return ctx.unknown("no get or list binding to read the header from", evidence);
  const server = await ctx.server();
  const before = server.exchanges().length;
  const result = await probeOnce(ctx, ready, role, binding, [role.ok()]);
  if ("error" in result) return ctx.unknown(result.error, evidence);
  if (result.setup) return ctx.unknown(`the probe could not call ${binding.service}.${binding.method}: ${result.setup}`, evidence);
  const sent = server.exchanges().slice(before)[0];
  const values = new Set(constants.map((decl) => JSON.parse(decl.value!) as string));
  const header = sent?.request.headers.find(([, value]) => values.has(value));
  evidence.push({ kind: "wire", summary: header ? `${header[0]}: ${header[1]}` : `no request header carries ${[...values].join(" or ")}` });
  if (!sent) return ctx.unknown("the call reached no server", evidence);
  if (!header) return ctx.partial(`${constants[0]!.name} pins ${constants[0]!.value}, but no request header sends it`, evidence);
  const constant = constants.find((decl) => JSON.parse(decl.value!) === header[1])!;
  return ctx.pass(`${constant.name} pins ${constant.value} and ${header[0]} sends it on every call`, evidence);
}

export const v3 = defineCriterion({
  id: "go-sdk/V3",
  area: "go-sdk",
  // v2: CI is read in the module's own tree too (a module zip carries .github/workflows); the policy and
  // the floor are read from the README, CONTRIBUTING and any version or support policy doc, and a policy
  // that ties the floor to the go directive states the floor.
  version: 2,
  owner: 8,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("GO_VERSION_POLICY.md", undefined, "the current stable Go release and the one before it"), ref.openai("AGENTS.md", undefined, "test every CI-listed Go line with GOTOOLCHAIN=local")],
  applies(ctx) {
    return goModule(ctx.subject) ? true : { na: "the subject has no Go SDK" };
  },
  async run(ctx) {
    const mod = goModule(ctx.subject)!;
    const evidence: EvidenceRef[] = [{ kind: "file", summary: `go directive: ${mod.goDirective ?? "none"}` }];
    if (!mod.goDirective) return ctx.fail("go.mod has no go directive, so the supported Go floor is unstated", evidence);
    const problems: string[] = [];
    const docNames = (dir: string): string[] => {
      try {
        return readdirSync(dir).filter((name) => /^(README|CONTRIBUTING|SUPPORT)\.md$|(VERSION|POLICY|SUPPORT)\w*\.md$/i.test(name)).map((name) => join(dir, name));
      } catch {
        return [];
      }
    };
    const docs = [...new Set([mod.dir, ctx.subject.root])].flatMap(docNames);
    const readme = docs.map((path) => readFileSync(path, "utf8")).join("\n");
    evidence.push({ kind: "file", summary: `docs read: ${docs.map((path) => path.slice(path.lastIndexOf("/") + 1)).join(", ") || "none"}` });
    const floor = mod.goDirective.replace(/\.0$/, "");
    const tiedToDirective = /go directive[\s\S]{0,80}?\b(minimum|reflects|floor|oldest)\b|\b(minimum|floor|oldest)\b[\s\S]{0,80}?\bgo directive/i.test(readme);
    if (!new RegExp(`Go ${floor.replace(/\./g, "\\.")}`).test(readme) && !tiedToDirective) problems.push(`the docs do not state Go ${floor}`);
    const ci = ciFiles(ctx.subject.root, goModule(ctx.subject)?.dir).map((file) => readFileSync(file, "utf8")).join("\n");
    const goJob = /setup-go|go-version|\bgo (test|vet|build)\b/.test(ci);
    evidence.push({ kind: "file", summary: `CI has a Go job: ${goJob}` });
    if (!goJob) problems.push("CI runs no Go job (floor and latest)");
    if (!/version (support )?policy|supported go|support policy/i.test(readme)) problems.push("no written Go version policy");
    if (problems.length >= 3) return ctx.fail(problems.join("; "), evidence);
    if (problems.length) return ctx.partial(problems.join("; "), evidence);
    return ctx.pass(`go ${mod.goDirective}, stated in the docs with a policy, tested in CI`, evidence);
  },
  redFixtures: [
    {
      id: "no-go-directive",
      describe: "go.mod states no go directive",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("go/go.mod", /^go \S+\n/m, "", "drop the go directive"));
      },
    },
  ],
});

type Part = { state: "ok" | "broken" | "unknown"; note: string };

/** The bound operation V4 changes or removes: the get role's, else the first bound one. */
function v4Target(ctx: RunContext, ready: GoReady): { key: string; binding: GoBinding; decl: ScanDecl } | undefined {
  const get = ctx.role("get");
  const all = goBindings(ctx.subject).map(({ key, binding }) => ({ key, binding, decl: bindingMethod(ready.scan, ready.clientType, binding) })).filter((entry): entry is { key: string; binding: GoBinding; decl: ScanDecl } => Boolean(entry.decl));
  return all.find((entry) => entry.key === get?.opKey && entry.binding.pathArgs.length > 0) ?? all.find((entry) => entry.binding.pathArgs.length > 0) ?? all[0];
}

/**
 * The spec with one path parameter of the target operation retyped from string to int64, written as
 * JSON beside the scratch dir, or why it cannot be (no string path parameter the spec declares).
 */
function retypedSpec(model: SpecModel, key: string, scratch: string): { file: string; param: string } | { why: string } {
  const parsed = parseOperationKey(key.split("#")[0]!);
  if (!parsed) return { why: `${key} is not a METHOD /path key` };
  const root = structuredClone(model.root) as Record<string, unknown>;
  const deref = (node: unknown): Record<string, unknown> | undefined => {
    if (!node || typeof node !== "object") return undefined;
    const pointer = (node as { $ref?: unknown }).$ref;
    if (typeof pointer !== "string" || !pointer.startsWith("#/")) return node as Record<string, unknown>;
    let target: unknown = root;
    for (const part of pointer.slice(2).split("/")) target = target && typeof target === "object" ? (target as Record<string, unknown>)[part.replace(/~1/g, "/").replace(/~0/g, "~")] : undefined;
    return target && typeof target === "object" ? (target as Record<string, unknown>) : undefined;
  };
  const paths = (root.paths ?? {}) as Record<string, Record<string, unknown>>;
  const pathKey = Object.keys(paths).find((candidate) => candidate === parsed.path) ?? Object.keys(paths).find((candidate) => model.basePaths.some((base) => `${base}${candidate}` === parsed.path));
  const item = pathKey ? paths[pathKey] : undefined;
  const operation = item ? deref(item[parsed.method.toLowerCase()]) : undefined;
  const params = [...((operation?.parameters as unknown[]) ?? []), ...((item?.parameters as unknown[]) ?? [])].map(deref).filter((param): param is Record<string, unknown> => Boolean(param));
  for (const param of params) {
    if (param.in !== "path") continue;
    const schema = deref(param.schema) ?? param;
    if (schema.type !== "string" || schema.enum) continue;
    if (param.schema !== undefined) param.schema = { type: "integer", format: "int64" };
    else Object.assign(param, { type: "integer", format: "int64" });
    const file = join(scratch, "v4-head.json");
    writeFileSync(file, `${JSON.stringify(root, null, 2)}\n`);
    return { file, param: String(param.name) };
  }
  return { why: `${key} has no string path parameter in the spec to retype` };
}

// v2: on a subject with no generator (an exemplar) the signature-break gate is looked for in the CI the
// module ships (a public API diff step in its workflows, task runner or scripts). v1 said "cannot be
// run" on every exemplar, whatever its CI held.
export const v4 = defineCriterion({
  id: "go-sdk/V4",
  area: "go-sdk",
  version: 2,
  owner: 8,
  mode: "machine",
  buyerFirst: false,
  tier: "merge",
  timeoutMs: 600_000,
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [
    ref.openai("scripts/detect-breaking-changes", undefined, "a public API diff run before release"),
    ref.github("openapi_operations.yaml", undefined, "1858 operations tracked against GitHub's published OpenAPI; tools/metadata keeps //meta:operation in step"),
  ],
  applies(ctx) {
    if (!goModule(ctx.subject)) return { na: "the subject has no Go SDK" };
    return goBindings(ctx.subject).length ? true : { na: "the manifest binds no Go operation" };
  },
  async run(ctx) {
    const ready = await goReady(ctx);
    if ("unknown" in ready) return ctx.unknown(ready.unknown);
    const target = v4Target(ctx, ready);
    if (!target) return ctx.unknown("no manifest binding resolved to a method in the scanned package");
    const evidence: EvidenceRef[] = [];
    const parts: Part[] = [];

    // 1. The SDK records which operations it covers: each bound operation's route is named in code (a
    // doc line or a directive) or in an index file it ships.
    const indexes = shippedIndexes(ctx.subject, ready.mod);
    const bindings = goBindings(ctx.subject);
    const unrecorded: string[] = [];
    for (const { key, binding } of bindings) {
      const decl = bindingMethod(ready.scan, ready.clientType, binding);
      const parsed = parseOperationKey(key.split("#")[0]!);
      if (!parsed) continue;
      const inCode = decl ? namesRoute(docWithDirectives(decl), parsed.method, parsed.path) : false;
      if (!inCode && !indexes.some((index) => namesRoute(index.text, parsed.method, parsed.path))) unrecorded.push(key);
    }
    evidence.push({ kind: "text", summary: `${bindings.length - unrecorded.length} of ${bindings.length} bound operations are recorded in code or a shipped index (${indexes.map((index) => index.path.split("/").pop()).join(", ") || "no index files"})` });
    parts.push(unrecorded.length === 0 ? { state: "ok", note: "every bound operation is recorded" } : { state: "broken", note: `${unrecorded.length} of ${bindings.length} bound operations are recorded nowhere: ${unrecorded.slice(0, 2).join(", ")}` });

    // 2. Removing an operation's method fails the module's own gate: go vet ./... compiles the
    // package, its tests and its examples, on a copy where the method is renamed away.
    const copy = join(ctx.scratch, "v4-module");
    cpSync(ready.mod.dir, copy, { recursive: true, filter: (source) => !/\/\.git(\/|$)/.test(source) });
    const file = join(copy, relative(ready.mod.dir, ready.mod.pkgDir), target.decl.file);
    const lines = readFileSync(file, "utf8").split("\n");
    const line = lines[target.decl.line - 1] ?? "";
    const renamed = `benchRemoved${target.binding.method}`;
    if (!line.includes(`) ${target.binding.method}(`)) parts.push({ state: "unknown", note: `could not find ${target.binding.service}.${target.binding.method} at ${target.decl.file}:${target.decl.line} to remove it` });
    else {
      lines[target.decl.line - 1] = line.replace(`) ${target.binding.method}(`, `) ${renamed}(`);
      writeFileSync(file, lines.join("\n"));
      const vet = await runGo(["vet", "./..."], copy, { cacheDir: ctx.cacheDir, timeoutMs: 300_000 });
      const output = `${vet.stdout}\n${vet.stderr}`;
      const caught = vet.exit !== 0 && new RegExp(`\\b${target.binding.method}\\b`).test(output);
      evidence.push({ kind: "exit", summary: `${target.binding.service}.${target.binding.method} removed: go vet ./... exit ${vet.exit}${vet.exit ? `: ${tail(output, 2).replace(/\n/g, "; ").slice(0, 200)}` : ""}` });
      if (caught) parts.push({ state: "ok", note: `removing ${target.binding.service}.${target.binding.method} fails the module's own build of its tests and examples` });
      else if (vet.exit !== 0) parts.push({ state: "unknown", note: `go vet fails on the copy for another reason: ${(offlineGap(output) ?? tail(output, 1)).slice(0, 160)}` });
      else parts.push({ state: "broken", note: `removing ${target.binding.service}.${target.binding.method} leaves go vet ./... green: no test or example calls it` });
    }
    rmSync(copy, { recursive: true, force: true });

    // 3. A changed signature is reported as breaking. Only a subject with a generator and a spec can be
    // regenerated from an edited spec; an exemplar's break gate is release tooling in its repository.
    const model = ctx.spec();
    if (!ctx.subject.lockstepCli || !ctx.subject.specFile || !model) {
      // No generator to regenerate with (an exemplar). Its gate, if it has one, is a step of the CI it
      // ships: a public API diff (apidiff, gorelease, a breaking-change script). CI that is in the
      // module and has no such step lets a changed signature through; no CI in the artifact is unknown.
      const ci = ciFiles(ctx.subject.root, ready.mod.dir);
      const runners = ["justfile", "Justfile", "Makefile", "makefile"].map((name) => join(ready.mod.dir, name)).filter(existsSync);
      const scriptDir = ["script", "scripts"].map((name) => join(ready.mod.dir, name)).filter(existsSync);
      const scripts = scriptDir.flatMap((dir) => readdirSync(dir).map((name) => join(dir, name))).filter((path) => /\.(sh|bash|go|py|mjs|js)$|\/[^.\/]+$/.test(path));
      const DIFF = /apidiff|gorelease|go-apidiff|apicompat|api[-_ ]?diff|detect[-_]breaking|breaking[-_ ]changes?/i;
      const read = (path: string): string => {
        try {
          return readFileSync(path, "utf8");
        } catch {
          return "";
        }
      };
      const hit = [...ci, ...runners, ...scripts].find((path) => DIFF.test(read(path)));
      const names = ci.map((path) => path.split("/").pop()).join(", ");
      evidence.push({ kind: "file", summary: `no generator to regenerate with; CI shipped in the module: ${names || "none"}; ${runners.length + scripts.length} runner and script files; public API diff step: ${hit ? relative(ready.mod.dir, hit) : "none"}` });
      if (ci.length === 0) parts.push({ state: "unknown", note: "the signature-break gate cannot be run: the subject ships no generator and spec to regenerate from, and no CI to read a public API diff step in" });
      else if (hit) parts.push({ state: "unknown", note: `the subject's CI names a public API diff (${relative(ready.mod.dir, hit)}), which bench cannot run without its repository history` });
      else parts.push({ state: "broken", note: `the CI the module ships (${names}) runs no public API diff, so a changed signature would not fail it` });
    }
    else {
      const head = retypedSpec(model, target.key, ctx.scratch);
      if ("why" in head) parts.push({ state: "unknown", note: head.why });
      else {
        const out = join(ctx.scratch, "v4-head-kit");
        const generated = await ctx.tool.run("generate", [head.file, "--out", out, "--previous", ctx.subject.specFile], { cwd: ctx.scratch, timeoutMs: 420_000 });
        const headDir = join(out, relative(ctx.subject.root, ready.mod.pkgDir));
        const headScan = generated.exit === 0 && existsSync(headDir) ? (await goScan(ctx.cacheDir, headDir)).scan : undefined;
        const headClient = headScan ? (clientTypeOf(headScan, ready.mod.constructorName) ?? ready.clientType) : undefined;
        const after = headScan ? bindingMethod(headScan, headClient!, target.binding) : undefined;
        const signature = (decl: ScanDecl | undefined) => (decl ? `(${(decl.params ?? []).map((param) => param.type).join(", ")}) (${(decl.results ?? []).join(", ")})` : "missing");
        evidence.push({ kind: "result", summary: `${head.param} of ${target.key} retyped string to int64: ${target.binding.service}.${target.binding.method} ${signature(target.decl)} became ${signature(after)}${generated.exit ? ` (generate exit ${generated.exit})` : ""}` });
        if (generated.exit !== 0) parts.push({ state: "unknown", note: `the generator failed on the edited spec (exit ${generated.exit})` });
        else if (signature(after) === signature(target.decl)) parts.push({ state: "unknown", note: "the edit did not change the Go signature, so there is no break to report" });
        else {
          const check = await ctx.tool.run("pr-check", [head.file, "--base-spec", ctx.subject.specFile, "--json"], { cwd: ctx.scratch, timeoutMs: 300_000 });
          const bump = await ctx.tool.run("bump", [head.file, "--base-spec", ctx.subject.specFile, "--json"], { cwd: ctx.scratch, timeoutMs: 300_000 });
          const json = (text: string): Record<string, unknown> | undefined => {
            try {
              return JSON.parse(text) as Record<string, unknown>;
            } catch {
              return undefined;
            }
          };
          const report = json(check.stdout);
          const verdict = (report?.verdict ?? {}) as { conclusion?: string; title?: string };
          const surfaces = (((report?.impact ?? {}) as { surfaces?: Array<{ surface: string; methods?: Array<{ name?: string; breaking?: boolean }> }> }).surfaces ?? []);
          const goBreak = surfaces.filter((surface) => surface.surface === "go").flatMap((surface) => surface.methods ?? []).some((method) => method.breaking && (method.name ?? "").includes(target.binding.method));
          const goLevel = ((json(bump.stdout)?.sdks ?? []) as Array<{ surface: string; level?: string }>).find((sdk) => sdk.surface === "go")?.level ?? (json(bump.stdout)?.kit as { level?: string } | undefined)?.level;
          const changelog = existsSync(join(out, "CHANGELOG.md")) ? readFileSync(join(out, "CHANGELOG.md"), "utf8") : "";
          const noted = /breaking/i.test(changelog) && !/\b0 breaking\b/i.test(changelog) && changelog.includes(target.binding.method);
          evidence.push({ kind: "result", summary: `the subject's own gate: pr-check ${verdict.conclusion ?? `exit ${check.exit}`} (${verdict.title ?? "no title"}), Go method flagged breaking ${goBreak}; bump level for Go ${goLevel ?? "?"}; CHANGELOG names the break ${noted}` });
          if ((goBreak || noted) && (goLevel === "major" || verdict.conclusion === "failure")) parts.push({ state: "ok", note: `the signature change of ${target.binding.service}.${target.binding.method} is reported as breaking and blocks a non-major release` });
          else parts.push({ state: "broken", note: `${target.binding.service}.${target.binding.method} changed signature, but the subject's gate reports ${verdict.title ?? "no break"} and a ${goLevel ?? "non-major"} bump` });
        }
        rmSync(out, { recursive: true, force: true });
      }
    }

    // The two gates (a removed operation, a changed signature) are the rule's core; the record supports
    // them. Fail when every gate that could be measured lets its break through.
    const notes = parts.map((part) => part.note);
    const gates = parts.slice(1);
    if (parts.every((part) => part.state === "ok")) return ctx.pass(notes.join("; "), evidence);
    if (gates.some((part) => part.state === "broken") && !gates.some((part) => part.state === "ok")) return ctx.fail(notes.join("; "), evidence);
    if (!parts.some((part) => part.state === "broken")) return ctx.unknown(notes.join("; "), evidence);
    return ctx.partial(notes.join("; "), evidence);
  },
  redFixtures: [
    {
      id: "silent-break-gate",
      describe: "no test or example calls an operation, routes are recorded nowhere, and the generator's gate reports a signature change as no API change",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        const copy = await fx.mutate(
          base,
          replaceInFiles(["go/*.go"], /^\/\/ API route: .*\n/gm, "", "drop the route lines"),
          writeFile("go/example_test.go", "package harbor_test\n", "drop the examples"),
          writeFile("go/client_test.go", "package harbor\n", "drop the client tests"),
          writeFile("api.md", "# API\n", "drop the method index"),
        );
        // A generator stand-in: generate runs the real build, pr-check and bump report a patch with no API change.
        const fake = join(fx.scratch, "silent-break-gate.mjs");
        writeFileSync(
          fake,
          [
            'import { spawnSync } from "node:child_process";',
            `const real = ${JSON.stringify(base.lockstepCli ?? "")};`,
            "const [command] = process.argv.slice(2);",
            'if (command === "pr-check") { process.stdout.write(JSON.stringify({ verdict: { conclusion: "success", title: "No API change in this spec edit" }, impact: { surfaces: [] } })); process.exit(0); }',
            'if (command === "bump") { process.stdout.write(JSON.stringify({ kit: { level: "patch" }, sdks: [{ surface: "go", level: "patch" }] })); process.exit(0); }',
            'const run = spawnSync(process.execPath, [real, ...process.argv.slice(2)], { stdio: "inherit" });',
            "process.exit(run.status ?? 1);",
          ].join("\n"),
        );
        return { ...copy, lockstepCli: fake };
      },
    },
  ],
});

export const criteria = [v1, v2, v3, v4];
