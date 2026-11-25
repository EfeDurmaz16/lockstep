// go-sdk testing rows. TS1 (buyer-first): the generated module passes the checks a buyer's CI runs on
// it: gofmt -l empty, go vet clean, a pinned golangci-lint set (staticcheck, revive and others) with
// generated files linted like any other file, go mod tidy -diff clean, and govulncheck when present.
import { writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { defineCriterion } from "../../core/criterion.js";
import { replaceInFile, replaceInFiles, writeFile } from "../../core/mutation.js";
import { runProcess, tail } from "../../core/proc.js";
import type { EvidenceRef } from "../../core/types.js";
import { ref } from "./refs.js";
import { existsSync, readdirSync, readFileSync as readText } from "node:fs";
import { goBindings, goEnv, goMissing, goModule, goReady, goScan, offlineGap, provisionGoDeps, runGo } from "./support.js";

/** A test run that failed only because the tests reach for a local server nobody started (a mock the README says to run). */
function needsLocalServer(output: string): string | undefined {
  const hit = /dial tcp (127\.0\.0\.1|localhost|\[::1\]):(\d+): connect: connection refused/.exec(output);
  return hit ? `the tests need a server on ${hit[1]}:${hit[2]} that the module does not start` : undefined;
}

/** The rubric's pinned set (regrade rubric/golangci-rubric.yml), with the generated-file skip turned off. */
const GOLANGCI_CONFIG = `version: "2"
linters:
  default: none
  exclusions:
    generated: disable
  enable: [govet, staticcheck, revive, noctx, bodyclose, errorlint, usestdlibvars, gocritic, errname]
  settings:
    revive:
      rules:
        - name: exported
        - name: package-comments
        - name: var-naming
        - name: receiver-naming
issues:
  max-issues-per-linter: 0
  max-same-issues: 0
`;

function onPath(binary: string): boolean {
  return spawnSync(binary, ["--version"], { encoding: "utf8" }).status === 0 || spawnSync(binary, ["-version"], { encoding: "utf8" }).status === 0;
}

export const ts1 = defineCriterion({
  id: "go-sdk/TS1",
  area: "go-sdk",
  version: 2,
  owner: 6,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("GO_CODE_QUALITY_POLICY.md", undefined, "generated code is not blanket-excluded from formatting or static analysis"), ref.openai("AGENTS.md", undefined, "go mod tidy -diff per module and govulncheck ./...")],
  applies(ctx) {
    return goModule(ctx.subject) ? true : { na: "the subject has no Go SDK" };
  },
  async run(ctx) {
    const missing = goMissing();
    if (missing) return ctx.unknown(missing);
    const mod = goModule(ctx.subject)!;
    if (!mod.module) return ctx.fail("the Go SDK has no go.mod, so go vet and go mod tidy cannot run");
    const deps = await provisionGoDeps(ctx.cacheDir, mod.dir);
    if (deps.error) return ctx.unknown(deps.error);
    const evidence: EvidenceRef[] = [];
    const fmt = await runProcess("gofmt", ["-l", "."], { cwd: mod.dir, env: goEnv(ctx.cacheDir) });
    const dirty = fmt.stdout.split("\n").filter(Boolean);
    evidence.push({ kind: "exit", summary: `gofmt -l: ${dirty.length ? dirty.slice(0, 5).join(", ") : "clean"}` });
    const vet = await runGo(["vet", "./..."], mod.dir, { cacheDir: ctx.cacheDir });
    evidence.push({ kind: "exit", summary: `go vet ./... exit ${vet.exit}${vet.exit ? `: ${tail(vet.stderr, 3).replace(/\n/g, "; ")}` : ""}` });
    const vetGap = vet.exit !== 0 ? offlineGap(vet.stderr) : undefined;
    if (vetGap && !dirty.length) return ctx.unknown(`go vet could not load the module: ${vetGap}`, evidence);
    if (dirty.length || vet.exit !== 0) return ctx.fail(`${dirty.length ? `gofmt lists ${dirty.length} files` : ""}${dirty.length && vet.exit ? "; " : ""}${vet.exit ? "go vet fails" : ""}`, evidence);
    const problems: string[] = [];
    const unmeasured: string[] = [];
    const tidy = await runGo(["mod", "tidy", "-diff"], mod.dir, { cacheDir: ctx.cacheDir });
    evidence.push({ kind: "exit", summary: `go mod tidy -diff exit ${tidy.exit}` });
    if (tidy.exit !== 0) problems.push("go mod tidy -diff reports changes");
    if (onPath("golangci-lint")) {
      const config = join(ctx.scratch, "golangci.yml");
      writeFileSync(config, GOLANGCI_CONFIG);
      const lint = await runProcess("golangci-lint", ["run", "-c", config, "./..."], { cwd: mod.dir, timeoutMs: 300_000, env: { ...goEnv(ctx.cacheDir), GOLANGCI_LINT_CACHE: join(ctx.cacheDir, "golangci-lint") } });
      const issues = /(\d+) issues?[.:]/.exec(lint.stdout)?.[1];
      const count = issues ? Number(issues) : lint.exit === 0 ? 0 : undefined;
      evidence.push({ kind: "exit", summary: `golangci-lint (pinned rubric set, generated files linted): ${count ?? "?"} issues${count ? `: ${tail(lint.stdout, 4).replace(/\n/g, " | ").slice(0, 300)}` : ""}` });
      if (count === undefined) unmeasured.push(`golangci-lint did not report (exit ${lint.exit}: ${tail(lint.stderr, 2).replace(/\n/g, "; ")})`);
      else if (count > 0) problems.push(`golangci-lint reports ${count} issues`);
    } else unmeasured.push("golangci-lint is not installed");
    if (onPath("govulncheck")) {
      const vuln = await runProcess("govulncheck", ["./..."], { cwd: mod.dir, timeoutMs: 300_000, env: goEnv(ctx.cacheDir) });
      evidence.push({ kind: "exit", summary: `govulncheck exit ${vuln.exit}` });
      if (vuln.exit !== 0) problems.push("govulncheck reports findings");
    } else unmeasured.push("govulncheck is not installed");
    if (problems.length) return ctx.partial(`gofmt and go vet are clean, but ${problems.join("; ")}`, evidence);
    if (unmeasured.length) return ctx.unknown(`gofmt, go vet and tidy are clean; not measured: ${unmeasured.join("; ")}`, evidence);
    return ctx.pass("gofmt, go vet, golangci-lint (generated files included), go mod tidy -diff and govulncheck are clean", evidence);
  },
  redFixtures: [
    {
      id: "gofmt-dirty",
      describe: "one generated file is not gofmt clean",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("go/version.go", "package harbor", "package  harbor", "a double space gofmt rewrites"));
      },
    },
  ],
});

function testSources(dir: string): Array<{ name: string; text: string }> {
  return readdirSync(dir)
    .filter((name) => name.endsWith("_test.go"))
    .map((name) => ({ name, text: readText(join(dir, name), "utf8") }));
}

/**
 * Every *_test.go of the module, in every package: go test ./... runs them all, so a test in a
 * subpackage (stripe-go keeps its per-operation tests in example/) is a test of the module. Nested
 * modules, vendor and testdata are not part of the module's go test ./....
 */
function moduleTestSources(moduleDir: string): Array<{ name: string; text: string }> {
  const found: Array<{ name: string; text: string }> = [];
  const walk = (dir: string, rel: string): void => {
    let names: string[];
    try {
      names = readdirSync(dir, { withFileTypes: true }).map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name));
    } catch {
      return;
    }
    for (const name of names.sort()) {
      if (name.endsWith("/")) {
        const base = name.slice(0, -1);
        if (base.startsWith(".") || base.startsWith("_") || base === "vendor" || base === "testdata" || base === "node_modules") continue;
        if (existsSync(join(dir, base, "go.mod"))) continue;
        walk(join(dir, base), rel ? `${rel}/${base}` : base);
      } else if (name.endsWith("_test.go")) found.push({ name: rel ? `${rel}/${name}` : name, text: readText(join(dir, name), "utf8") });
    }
  };
  walk(moduleDir, "");
  return found;
}

function kitCi(root: string): string {
  const dirs = [join(root, "ci"), join(root, ".github", "workflows")];
  return dirs
    .flatMap((dir) => {
      try {
        return readdirSync(dir).filter((name) => /\.ya?ml$/.test(name)).map((name) => readText(join(dir, name), "utf8"));
      } catch {
        return [];
      }
    })
    .join("\n");
}

// v3: the tests are read from every package of the module (go test ./... runs them all), not only the
// client package: v2 read mod.pkgDir alone, a layout assumption that missed stripe-go's per-operation
// tests in example/generated_examples_test.go.
export const ts2 = defineCriterion({
  id: "go-sdk/TS2",
  area: "go-sdk",
  version: 3,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("batch_test.go", 17, "reads TEST_API_BASE_URL, skips without the mock server")],
  applies(ctx) {
    if (!goModule(ctx.subject)) return { na: "the subject has no Go SDK" };
    return goBindings(ctx.subject).length ? true : { na: "the manifest binds no Go operation" };
  },
  async run(ctx) {
    const mod = goModule(ctx.subject)!;
    // Test and Example funcs both run under go test; either counts as a test that calls the operation.
    const tests = moduleTestSources(mod.dir).filter((file) => /^func (Test|Example)/m.test(file.text));
    const all = tests.map((file) => file.text).join("\n");
    const bindings = goBindings(ctx.subject);
    const covered = bindings.filter(({ binding }) => new RegExp(`\\.${binding.service}\\.${binding.method}\\(`).test(all));
    // CI lives at the subject root (a kit's ci/) or in the module's own tree (a module zip carries
    // .github/workflows): read both.
    const ci = [...new Set([ctx.subject.root, mod.dir])].map(kitCi).join("\n");
    // CI may run the tests through the repo's task runner (stripe-go: just ci-test): a just, make or
    // script/ call counts when that runner's file in the module runs go test.
    const runnerText = ["justfile", "Justfile", "Makefile", "makefile"].map((name) => join(mod.dir, name)).filter(existsSync).map((path) => readText(path, "utf8")).join("\n");
    const scripts = (() => {
      try {
        return readdirSync(join(mod.dir, "script")).map((name) => readText(join(mod.dir, "script", name), "utf8")).join("\n");
      } catch {
        return "";
      }
    })();
    const viaRunner = (/\bjust\s+[\w-]+|\bmake\s+[\w-]+/.test(ci) && /\bgo test\b|gotestsum/.test(runnerText)) || (/\bscript\/\w+/.test(ci) && /\bgo test\b|gotestsum/.test(scripts));
    const inCi = /\bgo test\b|gotestsum/.test(ci) || viaRunner;
    const evidence: EvidenceRef[] = [{ kind: "text", summary: `${covered.length} of ${bindings.length} operations are called by a Test or Example function (${tests.length} test files in the module); CI runs go test: ${inCi}` }];
    if (covered.length === 0) return ctx.fail("no generated test calls any operation", evidence);
    const problems: string[] = [];
    if (covered.length < bindings.length) problems.push(`${bindings.length - covered.length} operations have no test that calls them`);
    if (!inCi) problems.push("CI does not run go test");
    if (problems.length) return ctx.partial(problems.join("; "), evidence);
    return ctx.pass(`every one of ${bindings.length} operations has a test, run in CI`, evidence);
  },
  redFixtures: [
    {
      id: "no-operation-tests",
      describe: "the generated tests call no operation",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFiles(["go/*_test.go"], /\.(Customers|Orders|Health|Shipments)\.(\w+)\(/g, ".$1.Bench$2(", "rename every operation call in tests"));
      },
    },
    {
      id: "subpackage-tests-call-nothing",
      describe: "a test package below the module root exists, and no test anywhere in the module calls an operation",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(
          base,
          replaceInFiles(["go/*_test.go"], /\.(Customers|Orders|Health|Shipments)\.(\w+)\(/g, ".$1.Bench$2(", "rename every operation call in the root tests"),
          writeFile("go/example/example_test.go", "package example\n\nimport \"testing\"\n\nfunc TestNothing(t *testing.T) { t.Log(\"calls no operation\") }\n", "a subpackage test that calls no operation"),
        );
      },
    },
  ],
});

const TRANSPORT_TOPICS: Array<[string, RegExp]> = [
  ["User-Agent", /UserAgent/i],
  ["retry count and backoff", /Retr(y|ies)/],
  ["Retry-After", /RetryAfter/],
  ["Retry-After-Ms", /RetryAfterMs|RetryAfterMilli/i],
  ["context cancel during the request", /Cancel/],
  ["context cancel during backoff", /Cancel\w*(Backoff|Delay|Sleep)|(Backoff|Delay|Sleep)\w*Cancel/],
  ["context deadline", /Deadline|Timeout/],
  ["streaming deadline", /Stream\w*(Deadline|Timeout)/],
  ["idempotency key stability", /Idempoten|Key\w*Stable|StableKey/],
];

// v3: a test of a cancel during the wait is found whichever word comes first (Sleep...Cancel as well as
// Cancel...Sleep): v2 missed go-github's TestDo_rateLimit_abortSleepContextCancelled.
export const ts3 = defineCriterion({
  id: "go-sdk/TS3",
  area: "go-sdk",
  version: 3,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("client_test.go", 28, "TestUserAgentHeader, TestRetryAfter, TestRetryAfterMs, TestContextCancel, TestContextCancelDelay, TestContextDeadline, TestContextDeadlineStreaming")],
  applies(ctx) {
    return goModule(ctx.subject) ? true : { na: "the subject has no Go SDK" };
  },
  async run(ctx) {
    const missing = goMissing();
    if (missing) return ctx.unknown(missing);
    const mod = goModule(ctx.subject)!;
    const deps = await provisionGoDeps(ctx.cacheDir, mod.dir);
    if (deps.error) return ctx.unknown(deps.error);
    const names = testSources(mod.pkgDir).flatMap((file) => [...file.text.matchAll(/^func (Test\w+)\(/gm)].map((match) => match[1]!));
    const absent = TRANSPORT_TOPICS.filter(([, test]) => !names.some((name) => test.test(name))).map(([topic]) => topic);
    const evidence: EvidenceRef[] = [{ kind: "text", summary: `${names.length} Test functions; transport topics without a test: ${absent.join(", ") || "none"}` }];
    if (names.length === 0) return ctx.fail("the module ships no tests", evidence);
    const run = await runGo(["test", "-count=1", "./..."], mod.dir, { timeoutMs: 240_000, cacheDir: ctx.cacheDir });
    evidence.push({ kind: "exit", summary: `go test ./... exit ${run.exit}${run.exit ? `: ${tail(run.stdout + run.stderr, 4).replace(/\n/g, " | ")}` : ""}` });
    const prerequisite = run.exit !== 0 ? (needsLocalServer(run.stdout + run.stderr) ?? offlineGap(run.stdout + run.stderr)) : undefined;
    if (prerequisite) return ctx.unknown(`the shipped tests could not be judged: ${prerequisite}`, evidence);
    if (run.exit !== 0) return ctx.fail("the shipped tests fail", evidence);
    if (absent.length > TRANSPORT_TOPICS.length / 2) return ctx.fail(`most transport behaviors have no test: ${absent.join(", ")}`, evidence);
    if (absent.length) return ctx.partial(`the shipped tests pass; no test for ${absent.join(", ")}`, evidence);
    return ctx.pass("transport behavior has its own passing tests for every topic", evidence);
  },
  redFixtures: [
    {
      id: "no-transport-tests",
      describe: "the module ships no client tests",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, writeFile("go/client_test.go", "package harbor\n", "empty the client tests"));
      },
    },
  ],
});

export const ts4 = defineCriterion({
  id: "go-sdk/TS4",
  area: "go-sdk",
  version: 2,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.aws("service/s3/api_op_ListObjectsV2.go", 503, "ListObjectsV2APIClient interface for mocks"), ref.google("secretmanager/apiv1/secret_manager_client_example_test.go", undefined, "ExampleNewClient")],
  applies(ctx) {
    return goModule(ctx.subject) ? true : { na: "the subject has no Go SDK" };
  },
  async run(ctx) {
    const ready = await goReady(ctx);
    if ("unknown" in ready) return ctx.unknown(ready.unknown);
    const withTests = await goScan(ctx.cacheDir, ready.mod.pkgDir, { tests: true });
    const examples = (withTests.scan?.decls ?? []).filter((decl) => decl.kind === "func" && /^Example/.test(decl.name));
    // A test seam: an option that takes an interface (the package's own, or http.RoundTripper), or a
    // struct whose exported fields are the package's interfaces (a set of swappable backends).
    const interfaces = new Set(ready.scan.decls.filter((type) => type.kind === "type" && type.typeKind === "interface").map((type) => type.name));
    const ctor = ready.scan.decls.find((decl) => decl.kind === "func" && decl.name === ready.mod.constructorName);
    const optionType = ctor?.variadic ? ctor.params?.[ctor.params.length - 1]?.type.replace(/^\.\.\./, "") : undefined;
    const swappable = (type: string): boolean => {
      const bare = type.replace(/^\*/, "");
      if (interfaces.has(bare) || bare === "http.RoundTripper") return true;
      const struct = ready.scan.decls.find((decl) => decl.kind === "type" && decl.name === bare && decl.typeKind === "struct");
      return Boolean(struct?.fields?.some((field) => field.exported && interfaces.has(field.type.replace(/^\*/, ""))));
    };
    const seam = ready.scan.decls.find((decl) => decl.kind === "func" && decl.exported && (/^With[A-Z]/.test(decl.name) || (optionType !== undefined && (decl.results ?? [])[0] === optionType)) && (decl.params ?? []).some((param) => swappable(param.type)));
    const evidence: EvidenceRef[] = [{ kind: "text", summary: `${examples.length} Example funcs; test seam: ${seam ? `${seam.name}(${seam.params?.map((param) => param.type).join(", ")})` : "none"}` }];
    if (examples.length === 0 && !seam) return ctx.fail("no Example funcs and no interface to swap the transport for tests", evidence);
    const run = examples.length ? await runGo(["test", "-count=1", "-run", "^Example", "./..."], ready.mod.dir, { timeoutMs: 240_000, cacheDir: ctx.cacheDir }) : undefined;
    if (run) evidence.push({ kind: "exit", summary: `go test -run ^Example: exit ${run.exit}` });
    const problems: string[] = [];
    const prerequisite = run && run.exit !== 0 ? (needsLocalServer(run.stdout + run.stderr) ?? offlineGap(run.stdout + run.stderr)) : undefined;
    if (examples.length === 0) problems.push("no Example funcs");
    else if (prerequisite) {
      if (!seam) return ctx.partial(`no interface-typed option to swap the transport; the Example funcs could not be judged: ${prerequisite}`, evidence);
      return ctx.unknown(`the Example funcs could not be judged: ${prerequisite}`, evidence);
    } else if (run!.exit !== 0) problems.push("the Example funcs fail");
    if (!seam) problems.push("no interface-typed option to swap the transport");
    if (problems.length) return ctx.partial(problems.join("; "), evidence);
    return ctx.pass(`${examples.length} Example funcs compile and pass, and ${seam!.name} takes an interface for tests`, evidence);
  },
  redFixtures: [
    {
      id: "no-examples-no-seam",
      describe: "the Example funcs are gone and the HTTP client option takes a concrete type",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(
          base,
          writeFile("go/example_test.go", "package harbor_test\n", "drop the examples"),
          replaceInFile("go/client.go", "func WithHTTPClient(doer HTTPDoer) Option {", "func WithHTTPClient(doer *http.Client) Option {", "take a concrete *http.Client"),
        );
      },
    },
  ],
});

export const criteria = [ts1, ts2, ts3, ts4];
