// go-sdk versioning rows (owner PR 8). V1: module hygiene, read by the toolchain: `go list -m all`
// shows only the module itself, a semver Version constant, a CHANGELOG, and release tags a module in a
// subdirectory can be fetched by. V2: the API version the SDK was generated from is a constant and,
// when the API versions by header, sent on every call. V3: a go directive, a stated Go floor in the
// README that matches it, and a Go job in CI.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { defineCriterion } from "../../core/criterion.js";
import { replaceInFile } from "../../core/mutation.js";
import { readIr } from "../../core/roles.js";
import type { EvidenceRef } from "../../core/types.js";
import { requestHeader } from "../../core/wire.js";
import { errorRole } from "./errors.js";
import { ref } from "./refs.js";
import { goBindingFor, goMissing, goModule, goReady, runGo } from "./support.js";

function ciFiles(root: string): string[] {
  const out: string[] = [];
  for (const dir of [join(root, "ci"), join(root, ".github", "workflows")]) {
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) if (/\.ya?ml$/.test(name)) out.push(join(dir, name));
  }
  return out;
}

export const v1 = defineCriterion({
  id: "go-sdk/V1",
  area: "go-sdk",
  version: 1,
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
    const ready = await goReady(ctx);
    if ("unknown" in ready) return ctx.unknown(ready.unknown);
    const list = await runGo(["list", "-m", "all"], ready.mod.dir);
    const modules = list.stdout.split("\n").filter(Boolean);
    const evidence: EvidenceRef[] = [{ kind: "exit", summary: `go list -m all: exit ${list.exit}, ${modules.length} modules: ${modules.slice(0, 4).join(", ")}` }];
    if (list.exit !== 0) return ctx.fail(`go list -m all fails offline: ${list.stderr.split("\n")[0]?.slice(0, 160)}`, evidence);
    const problems: string[] = [];
    if (modules.length > 1) problems.push(`the core module depends on ${modules.length - 1} other modules`);
    const version = ready.scan.decls.find((decl) => decl.kind === "const" && /^(Version|PackageVersion|SDKVersion)$/.test(decl.name));
    if (!version || !/^"\d+\.\d+\.\d+/.test(version.value ?? "")) problems.push("no semver Version constant");
    const changelog = [join(ready.mod.dir, "CHANGELOG.md"), join(ctx.subject.root, "CHANGELOG.md")].find(existsSync);
    if (!changelog) problems.push("no CHANGELOG");
    const sub = relative(ctx.subject.root, ready.mod.dir);
    if (sub && !sub.startsWith("..")) {
      const ci = ciFiles(ctx.subject.root).map((file) => readFileSync(file, "utf8")).join("\n");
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

export const v2 = defineCriterion({
  id: "go-sdk/V2",
  area: "go-sdk",
  version: 1,
  owner: 8,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit"],
  exemplarRefs: [ref.stripe("api_version.go", undefined, 'APIVersion string = "2026-10-28.endive"; stripe.go:879 sends Stripe-Version'), ref.github("github/github.go", 52, 'headerAPIVersion = "X-Github-Api-Version"')],
  applies(ctx) {
    if (!goModule(ctx.subject)) return { na: "the subject has no Go SDK" };
    const ir = readIr(ctx.subject.root) as unknown as { version?: string } | undefined;
    return ir?.version ? true : { na: "the API description states no version" };
  },
  async run(ctx) {
    const ready = await goReady(ctx);
    if ("unknown" in ready) return ctx.unknown(ready.unknown);
    const ir = readIr(ctx.subject.root)! as unknown as { version: string; resources: Array<{ operations: Array<{ headerParams: Array<{ name: string }> }> }> };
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
    const worker = await ctx.worker("go");
    const result = await worker.call(role.opKey, role.args, "call", { script: { steps: [{ match: role.match, respond: [role.ok()] }] }, options: { maxRetries: 0 } });
    const sent = result.wire[0] ? requestHeader(result.wire[0], versionHeader.toLowerCase()) : undefined;
    evidence.push({ kind: "wire", summary: `${versionHeader}: ${sent ?? "not sent"}` });
    if (!sent) return ctx.partial(`${constant.name} pins ${ir.version}, but the ${versionHeader} header is not sent by default`, evidence);
    return ctx.pass(`${constant.name} pins ${ir.version} and ${versionHeader} is sent on every call`, evidence);
  },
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

export const v3 = defineCriterion({
  id: "go-sdk/V3",
  area: "go-sdk",
  version: 1,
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
    const readme = [join(mod.dir, "README.md"), join(ctx.subject.root, "README.md")].filter(existsSync).map((path) => readFileSync(path, "utf8")).join("\n");
    const floor = mod.goDirective.replace(/\.0$/, "");
    if (!new RegExp(`Go ${floor.replace(/\./g, "\\.")}`).test(readme)) problems.push(`the README does not state Go ${floor}`);
    const ci = ciFiles(ctx.subject.root).map((file) => readFileSync(file, "utf8")).join("\n");
    const goJob = /setup-go|go-version|\bgo (test|vet|build)\b/.test(ci);
    evidence.push({ kind: "file", summary: `CI has a Go job: ${goJob}` });
    if (!goJob) problems.push("CI runs no Go job (floor and latest)");
    if (!/version policy|supported go|go version policy/i.test(readme)) problems.push("no written Go version policy");
    if (problems.length >= 3) return ctx.fail(problems.join("; "), evidence);
    if (problems.length) return ctx.partial(problems.join("; "), evidence);
    return ctx.pass(`go ${mod.goDirective}, stated in the README with a policy, tested in CI`, evidence);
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

export const criteria = [v1, v2, v3];
