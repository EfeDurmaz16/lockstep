// py-sdk rows about the SDK project and its API version: X3 the README and the sample code run in CI
// against a server (and run here the way CI runs them); V2 a SemVer policy in the README, a
// breaking-change gate in CI, a CHANGELOG with real entries; V3 the SDK sends the API version it was
// generated for, documents it, and lets a client and a call override it. X3 and V2 need the SDK's
// source tree: on a subject that is only its published wheel they are unknown, never not-applicable.
import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { OwnedRunContext } from "../../core/context.js";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import { replaceInFile, replaceInFiles, writeFile } from "../../core/mutation.js";
import { listFiles } from "../../core/paths.js";
import type { RoleBinding, RoleName } from "../../core/roles.js";
import type { EvidenceRef } from "../../core/types.js";
import { requestHeader } from "../../core/wire.js";
import { NO_EGRESS } from "./auth.js";
import { fences, headings } from "./docs.js";
import { sampleFiles } from "./docstrings.js";
import { ref } from "./refs.js";
import { NO_ARGS, pyBinding, pyPackage, pyprojectDir, pyWorker, rawParams, rawSpecOperation, rawSpecOperations, readText, runProbe, specAnswerSteps, specDeref, WHEEL_ONLY, wheelOf, type PyBinding } from "./support.js";

const NOTEBOOK = "file:bench/criteria/py-sdk/red/notebook.yaml";

/** The CI workflow files of a project (ci/*.yml, .github/workflows/*.yml), with their text. */
function ciFiles(project: string): Array<{ file: string; text: string }> {
  return listFiles(project, (path) => /(^|\/)(node_modules|dist|go|\.venv)(\/|$)/.test(path))
    .filter((file) => /\.ya?ml$/.test(file) && /(^|\/)(ci|\.github\/workflows)\//.test(file))
    .map((file) => ({ file, text: readFileSync(join(project, file), "utf8") }));
}

/** The README pyproject.toml names, or README.md. */
function readmeText(project: string): { file: string; text: string } | undefined {
  const toml = readText(join(project, "pyproject.toml")) ?? "";
  const named = /^\s*readme\s*=\s*(?:"([^"]+)"|\{[^}]*file\s*=\s*"([^"]+)")/m.exec(toml);
  const file = named ? (named[1] ?? named[2])! : "README.md";
  const text = readText(join(project, file));
  return text ? { file, text } : undefined;
}

/** The CI line that runs a file with Python, and the arguments after the file name. */
function ciRun(ci: Array<{ file: string; text: string }>, sample: string): { line: string; args: string[] } | undefined {
  const name = basename(sample);
  for (const { text } of ci) {
    for (const line of text.split("\n")) {
      const at = line.indexOf(name);
      if (at < 0 || !/\bpython[0-9.]*\b|\bpytest\b|\buv run\b/.test(line)) continue;
      const after = line.slice(at + name.length).trim().split(/\s+/).filter((word) => word && !/^[|&;>]/.test(word));
      return { line: line.trim(), args: after.slice(0, 4) };
    }
  }
  return undefined;
}

export const x3 = defineCriterion({
  id: "py-sdk/X3",
  area: "py-sdk",
  version: 2,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.azureGuide("docs/python/design.md", 793, "python-snippets-docstrings"), ref.azureGuide("docs/python/design.md", 832, "python-samples-runnable")],
  applies(ctx) {
    return ctx.has("python") ? true : { na: "the subject has no Python SDK" };
  },
  async run(ctx) {
    const pkg = pyPackage(ctx.subject);
    if (!pkg) return ctx.unknown("the manifest names no Python package");
    const project = pyprojectDir(pkg);
    if (!project) return ctx.unknown(WHEEL_ONLY);
    const ci = ciFiles(project);
    const samples = sampleFiles(project, pkg.dir);
    const readme = readmeText(project);
    const readmeBlocks = readme ? fences(readme.text).filter((block) => block.lang === "python" || block.lang === "py").length : 0;
    const runs = samples.map((sample) => ({ sample, run: ciRun(ci, sample) }));
    const readmeInCi = ci.some(({ text }) => /README/i.test(text) && /\b(doctest|pytest-markdown|markdown-exec|mdx|codeblocks?|snippets?|phmdoctest|pytest --markdown|readme[-_]?test)/i.test(text));
    const server = ci.some(({ text }) => /\b(serve|mock|prism|stainless|server)\b|--check\b/i.test(text));
    const evidence: EvidenceRef[] = [{ kind: "file", summary: `${ci.length} CI files; ${samples.length} sample files (${runs.map((entry) => `${entry.sample} ${entry.run ? "run in CI" : "not in CI"}`).join(", ") || "none"}); README ${readme?.file ?? "none"} with ${readmeBlocks} Python blocks, ${readmeInCi ? "executed in CI" : "not executed in CI"}; a server in CI: ${server ? "yes" : "no"}` }];

    // Run each sample the way CI runs it, with the API's env names pointing at the recording server.
    const environment: Record<string, string | null> = { ...NO_EGRESS };
    const serverHandle = await ctx.server();
    const credential = ctx.subject.manifest?.env.python?.credential;
    const baseUrl = ctx.subject.manifest?.env.python?.baseUrl;
    if (credential) environment[credential] = "bench-canary-x3";
    if (baseUrl) environment[baseUrl] = serverHandle.url;
    const steps = (["get", "list", "create", "update", "delete"] as RoleName[]).flatMap((name) => {
      const role = ctx.role(name);
      return role ? [{ match: role.match, respond: [role.ok()] }] : [];
    });
    // v2: a sample bench did not write may call operations no role covers. A failed run whose requests
    // met bench's empty fallback is run again with those operations answered in the spec's own response
    // shape (events of the spec's text/event-stream schema when the request asks for a stream);
    // v1 fed them an empty body and blamed the sample. A sample that still cannot be fed is reported as
    // not measured, not as failing.
    const fallback = { status: 200, headers: { "content-type": "application/json" }, body: { json: {} } };
    const failed: string[] = [];
    const unmeasured: string[] = [];
    for (const entry of runs.filter((item) => item.run).slice(0, 4)) {
      // A fresh interpreter of the host's environment runs the file with CI's arguments (an async sample
      // calls asyncio.run, which cannot run inside the host's own event loop).
      const probe = { kind: "script" as const, file: join(project, entry.sample), args: entry.run!.args, cwd: project, pythonPath: pkg.importRoot, env: environment, timeoutS: 90 };
      const worker = await pyWorker(ctx, { probes: { "probe:sample": probe } }, { env: NO_EGRESS, manifestBindings: false });
      let ran = await runProbe(worker, "probe:sample", NO_ARGS, { script: { steps, fallback } });
      let exit = ran.report?.exit as number | null | undefined;
      let fed = "";
      if (exit !== 0 && ran.wire.some((exchange) => exchange.stepIndex === -1)) {
        const answers = specAnswerSteps(ctx, ran.wire);
        if (answers.steps.length) {
          ran = await runProbe(worker, "probe:sample", NO_ARGS, { script: { steps: [...answers.steps, ...steps], fallback } });
          exit = ran.report?.exit as number | null | undefined;
          fed = " (its operations answered in the spec's response shape)";
        }
      }
      const tail = String(ran.report?.stderr ?? ran.report?.error ?? ran.failure ?? "").trim().split("\n").pop() ?? "";
      evidence.push({ kind: "result", summary: `${entry.sample} ${entry.run!.args.join(" ")}${fed}: ${exit === 0 ? "exit 0" : `exit ${String(exit)}: ${tail.slice(0, 120)}`}` });
      if (exit === 0) continue;
      if (ran.wire.some((exchange) => exchange.stepIndex === -1)) unmeasured.push(entry.sample);
      else failed.push(entry.sample);
    }

    const inCi = runs.filter((entry) => entry.run).length;
    if (inCi === 0 && !readmeInCi) return ctx.fail(`CI runs none of the ${samples.length} samples and not the README's code`, evidence);
    const gaps: string[] = [];
    if (inCi < samples.length) gaps.push(`${samples.length - inCi} of ${samples.length} samples are not run in CI`);
    if (readmeBlocks && !readmeInCi) gaps.push(`the README's ${readmeBlocks} Python blocks are not executed in CI`);
    if (!server) gaps.push("no server is started for them in CI");
    if (failed.length) gaps.push(`${failed.join(", ")} fail when run as CI runs them`);
    if (unmeasured.length) gaps.push(`${unmeasured.join(", ")} call operations bench cannot answer (no role and no spec response), so whether they run was not measured`);
    if (gaps.length) return ctx.partial(`CI runs ${inCi} of ${samples.length} samples; ${gaps.join("; ")}`, evidence);
    return ctx.pass(`CI runs every sample and the README's code against a server, and the samples run here as CI runs them`, evidence);
  },
  redFixtures: [
    {
      id: "samples-not-in-ci",
      describe: "the CI workflow stops running the Python quickstarts",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("ci/lockstep.yml", /^.*\bpython\b.*quickstart(_async)?\.py"? --check\n/gm, "", "drop the quickstart runs from CI"));
      },
    },
  ],
});

const SEMVER = /\bsemver\b|semantic versioning|semantic version/i;
const GATE = /\bgriffe\b|detect[-_]breaking|breaking[-_ ]changes?\b|api[-_ ]?diff|public[-_ ]api|lockstep (diff|upgrade --check)|oasdiff/i;
const OLD_TESTS = /detect[-_]breaking[-_]changes|git (show|checkout|worktree add)[^\n]*\b(tests?|v?\d+\.\d+)/i;

export const v2 = defineCriterion({
  id: "py-sdk/V2",
  area: "py-sdk",
  version: 1,
  owner: 8,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("scripts/detect-breaking-changes", undefined, "old tests against the new source through pyright"), ref.openai("README.md", 1231, "Versioning"), ref.azureGuide("docs/python/design.md", 719, "versioning")],
  applies(ctx) {
    return ctx.has("python") ? true : { na: "the subject has no Python SDK" };
  },
  async run(ctx) {
    const pkg = pyPackage(ctx.subject);
    if (!pkg) return ctx.unknown("the manifest names no Python package");
    const project = pyprojectDir(pkg);
    if (!project) {
      const wheel = wheelOf(pkg);
      const policy = wheel ? headings(wheel.description).some((heading) => /version/i.test(heading)) && SEMVER.test(wheel.description) : false;
      return ctx.unknown(`${WHEEL_ONLY}; the wheel's README ${policy ? "states a SemVer policy" : "states no SemVer policy"}`);
    }
    const readme = readmeText(project);
    const versioning = readme ? headings(readme.text).some((heading) => /\bversion(ing)?\b|semver/i.test(heading)) : false;
    const policy = Boolean(readme && versioning && SEMVER.test(readme.text));
    const ci = ciFiles(project);
    const gate = ci.find(({ text }) => GATE.test(text));
    const oldTests = ci.find(({ text }) => OLD_TESTS.test(text));
    const changelogFile = readdirSync(project).find((name) => /^(CHANGELOG|CHANGES|HISTORY)(\.md|\.rst|\.txt)?$/i.test(name));
    const changelog = changelogFile ? (readText(join(project, changelogFile)) ?? "") : "";
    const entries = changelog.split("\n").filter((line) => /^\s*[-*+]\s+\S/.test(line)).length;
    const evidence: EvidenceRef[] = [{ kind: "file", summary: `README ${readme?.file ?? "none"}: ${policy ? "a versioning section that names SemVer" : versioning ? "a versioning section without SemVer" : "no versioning section"}; CI: API-diff gate ${gate ? gate.file : "none"}, old tests type-checked against the new SDK ${oldTests ? oldTests.file : "no"}; ${changelogFile ?? "no CHANGELOG"} with ${entries} listed changes` }];
    if (!policy && !gate && entries < 2) return ctx.fail("no SemVer policy in the README, no breaking-change gate in CI, and the CHANGELOG lists no changes", evidence);
    const gaps: string[] = [];
    if (!policy) gaps.push("the README states no SemVer policy");
    if (!gate) gaps.push("CI has no public-API diff gate");
    if (!oldTests) gaps.push("CI does not type-check the previous release's tests against the new SDK");
    if (entries < 2) gaps.push(`${changelogFile ?? "the CHANGELOG"} lists ${entries} changes`);
    if (gaps.length) return ctx.partial(gaps.join("; "), evidence);
    return ctx.pass("a SemVer policy in the README, a public-API diff gate and an old-tests type check in CI, and a CHANGELOG with real entries", evidence);
  },
  redFixtures: [
    {
      id: "no-policy",
      describe: "the README loses its versioning section and the CHANGELOG is emptied",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        const readme = readText(join(base.root, "README.md")) ?? "";
        return fx.mutate(
          base,
          writeFile("README.md", readme.replace(/^## Versioning[\s\S]*?(?=^## )/m, "").replace(/semantic versioning|semver/gi, "versions"), "drop the versioning section"),
          writeFile("CHANGELOG.md", "# Changelog\n", "an empty CHANGELOG"),
        );
      },
    },
  ],
});

/** A header parameter that pins the API version, on a role's operation, with its default and another value. */
function versionHeader(ctx: Pick<RunContext, "spec" | "role" | "subject">): { role: RoleBinding; binding: PyBinding; header: string; keyword?: string; pinned: string; other: string } | undefined {
  const model = ctx.spec();
  if (!model) return undefined;
  const info = (model.root as { info?: { version?: unknown } }).info;
  for (const name of ["get", "list", "create", "update", "delete"] as RoleName[]) {
    const role = ctx.role(name);
    const raw = rawSpecOperation(ctx, role);
    if (!role || !raw) continue;
    const pathItem = role.spec ? (specDeref(model.root, (model.root as { paths?: Record<string, unknown> }).paths?.[role.spec.path]) as Record<string, unknown> | undefined) : undefined;
    const param = rawParams(model.root, pathItem, raw).find((entry) => entry.in === "header" && /version/i.test(String(entry.name)));
    if (!param) continue;
    const schema = (specDeref(model.root, param.schema) ?? {}) as { default?: unknown; enum?: unknown[]; example?: unknown };
    const pinned = String(schema.default ?? schema.enum?.[0] ?? param.example ?? schema.example ?? info?.version ?? "");
    if (!pinned) continue;
    const other = String(schema.enum?.find((value) => String(value) !== pinned) ?? "2099-01-01");
    const binding = pyBinding(ctx as RunContext, role.opKey);
    if (!binding) continue;
    const keyword = binding.kwargs.headers.find((entry) => entry.wire.toLowerCase() === String(param.name).toLowerCase())?.name;
    return { role, binding, header: String(param.name), ...(keyword ? { keyword } : {}), pinned, other };
  }
  return undefined;
}

/** Some operation of the spec declares a header parameter that names a version (policy rule 6 looks at every operation). */
function anyVersionHeader(ctx: Pick<RunContext, "spec">): string | undefined {
  const model = ctx.spec();
  if (!model) return undefined;
  for (const entry of rawSpecOperations(ctx)) {
    const param = rawParams(model.root, entry.pathItem, entry.op).find((candidate) => candidate.in === "header" && /version/i.test(String(candidate.name)));
    if (param) return `${String(param.name)} on ${entry.key}`;
  }
  return undefined;
}

export const v3 = defineCriterion({
  id: "py-sdk/V3",
  area: "py-sdk",
  version: 1,
  owner: 8,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.stripe("stripe/_api_version.py", undefined, 'CURRENT = "2026-10-28.endive"'), ref.azureGuide("docs/python/design.md", 142, "python-client-constructor-api-version-argument-1")],
  applies(ctx) {
    if (!ctx.has("python")) return { na: "the subject has no Python SDK" };
    if (ctx.spec() && !versionHeader(ctx) && !anyVersionHeader(ctx)) return { na: "no operation of the spec declares an API version header (a path version is fixed by the routes)" };
    return true;
  },
  async run(ctx) {
    if (!ctx.spec()) return ctx.unknown("no pinned spec says whether the API pins a version header");
    const found = versionHeader(ctx);
    if (!found) return ctx.unknown(`the spec declares a version header (${anyVersionHeader(ctx)}) only on operations no role reaches, so bench cannot call one`);
    const { role, binding, header, keyword, pinned, other } = found;
    const evidence: EvidenceRef[] = [];
    const script = { steps: [{ match: role.match, respond: [role.ok()] }] };
    const headers = Object.fromEntries(Object.entries(role.args.headers).filter(([name]) => name.toLowerCase() !== header.toLowerCase()));
    const args = { ...role.args, headers };
    const worker = await pyWorker(ctx, { probes: { "probe:call": { kind: "call", binding } } }, { env: NO_EGRESS });

    // 1. By default the pinned version goes out.
    const plain = await runProbe(worker, "probe:call", args, { script, options: { maxRetries: 0 } });
    const sent = plain.wire[0] ? requestHeader(plain.wire[0], header) : undefined;
    evidence.push({ kind: "wire", summary: `no version given: ${header} ${sent === undefined ? "absent" : JSON.stringify(sent)} (pinned ${pinned})` });
    if (sent !== pinned) return ctx.fail(`the SDK does not send ${header}: ${pinned} by default (${sent === undefined ? "absent" : `sends ${sent}`})`, evidence);

    const gaps: string[] = [];
    // 2. Per call.
    if (keyword) {
      const perCall = await runProbe(worker, "probe:call", { ...args, headers: { ...headers, [header]: other } }, { script, options: { maxRetries: 0 } });
      const value = perCall.wire[0] ? requestHeader(perCall.wire[0], header) : undefined;
      evidence.push({ kind: "wire", summary: `${keyword}=${other} on the call: ${header} ${JSON.stringify(value ?? null)}` });
      if (value !== other) gaps.push(`${keyword}= on a call does not change ${header}`);
    } else gaps.push(`no per-call keyword for ${header}`);
    // 3. Per client: a constructor keyword that names the version.
    const pkg = pyPackage(ctx.subject);
    const init = await pyWorker(ctx, { probes: { "probe:init": { kind: "signature", path: ["__init__"] } } }, { env: NO_EGRESS, manifestBindings: false });
    const signature = await runProbe(init, "probe:init", NO_ARGS);
    const option = ((signature.report?.params as Array<{ name: string }> | undefined) ?? []).find((param) => /version/i.test(param.name))?.name;
    if (option && pkg?.clientClass) {
      const spec = (ctx as OwnedRunContext).loadSpec("python");
      const owned = await ctx.worker("python", { env: NO_EGRESS, client: { ...(spec.client ?? {}), options: { ...(spec.client?.options ?? {}), [option]: other } } }).catch(() => undefined);
      const call = owned ? await owned.call(role.opKey, args, "call", { script }) : undefined;
      const value = call?.wire[0] ? requestHeader(call.wire[0], header) : undefined;
      evidence.push({ kind: "wire", summary: `${pkg.clientClass}(${option}=${other}): ${header} ${JSON.stringify(value ?? null)}` });
      if (value !== other) gaps.push(`${option}= on the client does not change ${header}`);
    } else gaps.push("the client constructor takes no API version");
    // 4. Documented: the README names the header or the pinned version.
    const project = pkg ? pyprojectDir(pkg) : undefined;
    const readme = project ? (readText(join(project, "README.md")) ?? "") : "";
    if (!readme.includes(header) && !readme.includes(pinned)) gaps.push(`the README does not name ${header} or ${pinned}`);
    if (gaps.length) return ctx.partial(`${header}: ${pinned} is sent by default; ${gaps.join("; ")}`, evidence);
    return ctx.pass(`${header}: ${pinned} is sent by default, documented, and a client or a call can override it`, evidence);
  },
  redFixtures: [
    {
      id: "version-not-sent",
      describe: "the version header is never sent, even when a call names it",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: NOTEBOOK });
        return fx.mutate(base, replaceInFiles(["src/notebook_api/resources/*.py"], /_headers\["Notebook-Version"\] = notebook_version/g, "pass", "drop the version header"));
      },
    },
  ],
});
