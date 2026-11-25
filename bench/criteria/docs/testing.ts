// docs testing rows, read from the tests and CI the subject ships. X1 counts bound operations that a
// shipped test calls (both the required-only and the all-params case), checks the tests point at a
// mock server and that CI runs them, and for kits runs the test command in a fresh copy. X2 counts
// documented examples that show their output (or carry a not-run label) and looks for the CI step that
// runs the docs check. X3 counts the transport behaviors the shipped tests cover (retry, timeout,
// cancellation, pagination, error mapping, redaction). Bench does not mutate a subject's transport to
// see a test fail (that needs a generator-neutral mutation it does not have), so X3 never passes
// without that measurement: it says unknown when every behavior is covered.
import { cpSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { defineCriterion } from "../../core/criterion.js";
import { deref, specOperationFor, type SpecModel, type SpecOperation } from "../../core/spec.js";
import { replaceInFiles, writeFile } from "../../core/mutation.js";
import { listFiles } from "../../core/paths.js";
import { runProcess } from "../../core/proc.js";
import type { EvidenceRef } from "../../core/types.js";
import { fences } from "./support.js";
import { carriesRepo, docRoot, readmeOf, REPO_SCOPE } from "./probe.js";
import { ref } from "./refs.js";

const SKIP = /(^|\/)(node_modules|\.git|dist|build|vendor|_vendor|\.venv|__pycache__)(\/|$)/;

/** Test files: under a tests dir, or named like a test in TS, JS, Python or Go. */
function testFiles(root: string): Array<{ file: string; text: string }> {
  const dir = docRoot(root);
  return listFiles(dir, (rel) => SKIP.test(rel))
    .filter((file) => /\.(m?[jt]s|cjs|py|go)$/.test(file) && (/(^|\/)(tests?|__tests__|spec)\//.test(file) || /\.(test|spec)\.m?[jt]s$|(^|\/)test_[^/]+\.py$|_test\.(py|go)$/.test(file)))
    .map((file) => ({ file, text: readFileSync(join(dir, file), "utf8") }));
}

/** CI config the subject ships: GitHub workflows, or a ci/ dir of workflow files. */
function ciFiles(root: string): Array<{ file: string; text: string }> {
  const dir = docRoot(root);
  return listFiles(dir, (rel) => SKIP.test(rel))
    .filter((file) => /^(\.github\/workflows|ci|\.circleci|\.gitlab)\/[^/]+\.ya?ml$|^\.gitlab-ci\.ya?ml$/.test(file))
    .map((file) => ({ file, text: readFileSync(join(dir, file), "utf8") }));
}

/** The call text a test would contain for an operation, per language. */
function callNeedles(row: { ts?: unknown; python?: unknown; go?: unknown }): string[] {
  const out: string[] = [];
  const ts = row.ts as { kind?: string; path?: string[] } | undefined;
  const py = row.python as { kind?: string; path?: string[] } | undefined;
  const go = row.go as { kind?: string; service?: string; method?: string } | undefined;
  if (ts?.kind === "ts" && ts.path) out.push(`.${ts.path.join(".")}(`);
  if (py?.kind === "python" && py.path) out.push(`.${py.path.join(".")}(`);
  if (go?.kind === "go" && go.service && go.method) out.push(`.${go.service}.${go.method}(`);
  return out;
}

/** The end of a balanced (), {} or [] group that opens at text[open]; strings and comments are skipped. -1 when it never closes. */
function closeOf(text: string, open: number): number {
  const pairs: Record<string, string> = { "(": ")", "{": "}", "[": "]" };
  const stack: string[] = [];
  for (let at = open; at < text.length; at += 1) {
    const char = text[at]!;
    if (char === "/" && text[at + 1] === "/") {
      const end = text.indexOf("\n", at);
      at = end === -1 ? text.length : end;
      continue;
    }
    if (char === "/" && text[at + 1] === "*") {
      const end = text.indexOf("*/", at + 2);
      at = end === -1 ? text.length : end + 1;
      continue;
    }
    if (char === '"' || char === "'" || char === "`") {
      for (at += 1; at < text.length && text[at] !== char; at += 1) if (text[at] === "\\") at += 1;
      continue;
    }
    if (pairs[char]) stack.push(pairs[char]!);
    else if (char === ")" || char === "}" || char === "]") {
      if (stack.pop() !== char) return -1;
      if (!stack.length) return at;
    }
  }
  return -1;
}

/** The test cases of a test file: it()/test() calls in JS and TS, def test_* in Python, func Test* in Go, each as its text. */
function testBodies(test: { file: string; text: string }): string[] {
  const { text } = test;
  const out: string[] = [];
  if (test.file.endsWith(".py")) {
    const lines = text.split("\n");
    lines.forEach((line, index) => {
      const head = /^(\s*)(?:async\s+)?def\s+test\w*\s*\(/.exec(line);
      if (!head) return;
      const body = [line];
      for (const next of lines.slice(index + 1)) {
        if (next.trim() && next.length - next.trimStart().length <= head[1]!.length) break;
        body.push(next);
      }
      out.push(body.join("\n"));
    });
    return out;
  }
  const head = test.file.endsWith(".go") ? /\bfunc\s+Test\w*\s*\([^)]*\)\s*\{/g : /(?<![\w$.])(?:it|test)(?:\.(?:only|skip|concurrent|each\([^)]*\)))?\s*\(\s*['"`]/g;
  for (const match of text.matchAll(head)) {
    const open = test.file.endsWith(".go") ? match.index! + match[0].length - 1 : text.indexOf("(", match.index!);
    const close = closeOf(text, open);
    if (close > open) out.push(text.slice(match.index!, close + 1));
  }
  return out;
}

/** The schema of an operation's request body in any media type (SpecBody keeps the JSON one only; a multipart body counts too). */
function bodySchemaOf(model: SpecModel, op: SpecOperation): unknown {
  if (op.body?.schema !== undefined) return op.body.schema;
  const paths = (model.root as { paths?: Record<string, Record<string, unknown>> }).paths;
  const raw = deref(model.root, paths?.[op.path]?.[op.method.toLowerCase()]) as { requestBody?: unknown } | undefined;
  const body = deref(model.root, raw?.requestBody) as { content?: Record<string, { schema?: unknown }> } | undefined;
  return Object.values(body?.content ?? {}).find((media) => media?.schema !== undefined)?.schema;
}

/** The optional query parameters and body properties of an operation in the spec, by name (allOf parts merged). */
function optionalNames(model: SpecModel | undefined, op: SpecOperation | undefined): string[] | undefined {
  if (!model || !op) return undefined;
  const names = op.params.filter((param) => param.in === "query" && !param.required).map((param) => param.name);
  const properties = new Set<string>();
  const required = new Set<string>();
  const visit = (raw: unknown, depth: number): void => {
    const node = deref(model.root, raw) as { properties?: Record<string, unknown>; required?: string[]; allOf?: unknown[] } | undefined;
    if (!node || typeof node !== "object" || depth > 6) return;
    for (const part of node.allOf ?? []) visit(part, depth + 1);
    for (const name of Object.keys(node.properties ?? {})) properties.add(name);
    for (const name of node.required ?? []) required.add(name);
  };
  visit(bodySchemaOf(model, op), 0);
  names.push(...[...properties].filter((name) => !required.has(name)));
  return names;
}

/** A test body names a parameter as an argument: name: (JS, Go struct) or name= (Python), in its spec, camel or Pascal spelling. */
function namesParam(body: string, names: readonly string[]): boolean {
  const forms = new Set(names.flatMap((name) => {
    const camel = name.replace(/[_-]([a-z0-9])/g, (_, char: string) => char.toUpperCase());
    return [name, camel, camel.charAt(0).toUpperCase() + camel.slice(1)];
  }));
  const escaped = [...forms].map((form) => form.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return escaped.length > 0 && new RegExp(`(?<![\\w$])["']?(?:${escaped.join("|")})["']?\\s*[:=](?!=)`).test(body);
}

// v2: a test counts only where the call sits inside a test case (an it()/test() body, a def test_ or a
// func Test), and the two param cases are found per operation by the arguments the case passes, not by
// test titles: a case that calls the operation naming none of the spec's optional parameters is the
// required-only case, one that names at least one is the all-params case (the spec, ctx.spec(), says
// which are optional). v1 matched method names and Stainless's own titles anywhere in a test file. The
// tests are run only where bench may run the subject's code (a kit it built; never a downloaded
// exemplar): elsewhere a row whose other parts hold is unknown, not pass, since the run was not measured.
export const x1 = defineCriterion({
  id: "docs/X1",
  area: "docs",
  version: 2,
  owner: 9,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  timeoutMs: 300_000,
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("tests/api-resources/batches.test.ts", 1, "client at TEST_API_BASE_URL, only required params and required and optional params")],
  applies(ctx) {
    // The rule is about an SDK repository's per-operation tests: a CLI-only or MCP-only subject has none to judge.
    return (ctx.subject.manifest?.operations ?? []).some((row) => callNeedles(row).length) ? true : { na: "the subject binds no SDK operation" };
  },
  async run(ctx) {
    const rows = ctx.subject.manifest!.operations.filter((row) => callNeedles(row).length);
    const tests = testFiles(ctx.subject.root);
    const bodies = tests.flatMap(testBodies);
    const model = ctx.spec();
    const keys = new Set(rows.map((row) => row.key.split("#")[0]!));
    const covered: typeof rows = [];
    const withOptional: string[] = [];
    const bothFound: string[] = [];
    for (const row of rows) {
      const calling = bodies.filter((body) => callNeedles(row).some((needle) => body.includes(needle)));
      if (!calling.length) continue;
      covered.push(row);
      const optional = optionalNames(model, model ? specOperationFor(model, row.key, keys) : undefined);
      if (!optional?.length) continue;
      withOptional.push(row.key);
      if (calling.some((body) => !namesParam(body, optional)) && calling.some((body) => namesParam(body, optional))) bothFound.push(row.key);
    }
    const bothCases = model ? (withOptional.length ? bothFound.length / withOptional.length >= 0.9 : covered.length > 0) : undefined;
    const mock = tests.some((test) => /127\.0\.0\.1|localhost|TEST_API_BASE_URL|mock|prism/i.test(test.text));
    const ci = ciFiles(ctx.subject.root);
    const ciRunsTests = ci.some((file) => /\b(npm|pnpm|yarn)\s+(run\s+)?test\b|scripts\/test\b|\bpytest\b|\bgo test\b|\bnox\b|\btox\b/.test(file.text));
    const evidence: EvidenceRef[] = [{ kind: "file", summary: `${tests.length} test files, ${bodies.length} test cases; ${covered.length} of ${rows.length} bound operations called inside a test case; ${model ? `${bothFound.length} of ${withOptional.length} tested operations with optional parameters have a required-only and an all-params case` : "param cases not read (no spec pinned)"}; mock server ${mock}; CI runs the tests ${ciRunsTests} (${ci.map((file) => file.file).join(", ") || "no CI config"})` }];
    const share = rows.length ? covered.length / rows.length : 0;
    let ran: { exit: number | null } | undefined;
    // Bench runs the code of a subject it built (a kit of the build under test), never a downloaded exemplar's.
    const runnable = ctx.subject.kind === "kit";
    if (runnable && share >= 0.5) {
      const dir = docRoot(ctx.subject.root);
      const pkg = existsSync(join(dir, "package.json")) ? (JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { scripts?: Record<string, string> }) : undefined;
      if (pkg?.scripts?.test) {
        const copy = join(ctx.scratch, "fresh");
        cpSync(dir, copy, { recursive: true, filter: (source) => !source.includes("node_modules") });
        mkdirSync(join(ctx.scratch, "home"), { recursive: true });
        const run = await runProcess("npm", ["test", "--silent"], { cwd: copy, env: { PATH: [dirname(process.execPath), "/usr/bin", "/bin"].join(":"), HOME: join(ctx.scratch, "home"), npm_config_cache: join(ctx.scratch, "npm-cache"), HTTP_PROXY: "http://127.0.0.1:9", HTTPS_PROXY: "http://127.0.0.1:9", NO_PROXY: "127.0.0.1,localhost,::1" }, timeoutMs: 240_000 });
        ran = { exit: run.exit };
        evidence.push({ kind: "exit", summary: `npm test in a fresh copy: exit ${run.exit}` });
      }
    }
    if (!tests.length && !ci.length && !carriesRepo(ctx.subject)) return ctx.unknown(`no tests or CI ship in the package; ${REPO_SCOPE}`, evidence);
    if (share < 0.5) return ctx.fail(`${rows.length - covered.length} of ${rows.length} bound operations have no shipped test`, evidence);
    if (ran && ran.exit !== 0) return ctx.fail(`the shipped tests fail in a fresh copy (npm test exit ${ran.exit})`, evidence);
    const gaps = [...(share < 0.9 ? [`${rows.length - covered.length} of ${rows.length} operations untested`] : []), ...(bothCases === false ? [`${withOptional.length - bothFound.length} of ${withOptional.length} tested operations with optional parameters lack a required-only or an all-params case`] : []), ...(mock ? [] : ["the tests name no mock server"]), ...(ciRunsTests ? [] : ["no CI config runs them"])];
    if (gaps.length) return ctx.partial(gaps.join("; "), evidence);
    if (bothCases === undefined) return ctx.unknown(`${covered.length} of ${rows.length} operations are called inside shipped test cases against a mock server, run by CI; the param cases are not read (no spec is pinned for this subject)`, evidence);
    if (!ran) return ctx.unknown(`${covered.length} of ${rows.length} operations have shipped test cases in both param cases against a mock server, run by CI; whether they pass is not measured (bench runs no code of a subject it did not build)`, evidence);
    return ctx.pass(`${covered.length} of ${rows.length} operations have shipped tests in both param cases against a mock server, run by CI, and npm test passes in a fresh copy`, evidence);
  },
  redFixtures: [
    {
      id: "smoke-test-only",
      describe: "the kit's tests only construct the client",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFiles(["tests/*"], /[\s\S]+/, "// constructs the client only\n", "empty the shipped tests"), writeFile("tests/one.test.mjs", "// required params only\nawait client.orders.get('order_1');\n", "one test for one operation"));
      },
    },
  ],
});

const RUNNABLE = /^(ts|typescript|js|javascript|mjs|tsx|python|py|go|sh|bash|shell|console)$/;
const LABEL = /not run|unrunnable|illustrative|not executed|pseudo-?code|skip-check|<!--\s*(no-run|skip)\s*-->/i;

export const x2 = defineCriterion({
  id: "docs/X2",
  area: "docs",
  version: 1,
  owner: 9,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("README.md", 25, "README examples with no shown output (the regrade's X2 FAIL)")],
  applies(ctx) {
    return ctx.subject.manifest?.operations.length ? true : { na: "the subject documents no API" };
  },
  async run(ctx) {
    const readme = readmeOf(ctx.subject.root);
    if (!readme) return ctx.fail("the subject ships no README");
    const bins = [ctx.subject.manifest?.packages.cli?.bin].filter((bin): bin is string => Boolean(bin));
    const all = fences(readme.text);
    const lines = readme.text.split("\n");
    // An example is a code fence that calls the API: SDK code, or a shell line that runs the CLI.
    const examples = all.filter((fence) => RUNNABLE.test(fence.lang) && (!/^(sh|bash|shell|console)$/.test(fence.lang) || bins.some((bin) => new RegExp(`(^|\\s)${bin}\\s`, "m").test(fence.code))) && !/^\s*(npm|pnpm|yarn|pip|go get|export)\b/.test(fence.code.trim()));
    // Whether an output block follows a fence: an "Output" (or "prints") line then a fence, before any prose.
    const outputAfter = (fence: (typeof all)[number]): boolean => {
      const index = all.indexOf(fence);
      const next = all[index + 1];
      if (!next) return false;
      const between = lines.slice(fence.line + fence.code.split("\n").length, next.line - 1).filter((line) => line.trim() && !/^```/.test(line.trim()));
      return between.length <= 2 && between.some((line) => /\boutput\b|\bprints?\b|\bresult\b/i.test(line));
    };
    const adjacent = (a: (typeof all)[number], b: (typeof all)[number] | undefined): boolean => Boolean(b) && lines.slice(a.line + a.code.split("\n").length, b!.line - 1).filter((line) => line.trim() && !/^```/.test(line.trim())).length === 0;
    let shown = 0;
    let labelled = 0;
    for (const fence of examples) {
      const next = all[all.indexOf(fence) + 1];
      const before = lines.slice(Math.max(0, fence.line - 3), fence.line - 1).join("\n");
      // The same example in two languages shares the output block after the second one.
      if (outputAfter(fence) || (next && examples.includes(next) && next.lang !== fence.lang && adjacent(fence, next) && outputAfter(next))) shown += 1;
      else if (/\/\/\s*=>|#\s*=>|\/\/\s*(prints|output)/i.test(fence.code)) shown += 1;
      else if (fence.tag || LABEL.test(before) || LABEL.test(fence.code)) labelled += 1;
    }
    const ci = ciFiles(ctx.subject.root);
    // A step that runs or checks the docs examples: its name or run line says so, or an action input turns a check on.
    const DOCS_STEP = /^\s*-?\s*(name|run):.*\b(readme|docs?|examples?|snippets?|doctests?)\b.*\b(test|check|run|verify|execute|compare)|^\s*-?\s*(name|run):.*\b(test|check|run|verify|execute)\b.*\b(readme|docs? examples|examples|snippets)\b|^\s*-?\s*(name|run):.*\bdoctest|^\s*check:\s*"?true"?\s*$/i;
    const docsLine = ci.flatMap((file) => file.text.split("\n").filter((line) => DOCS_STEP.test(line)).map((line) => `${file.file}: ${line.trim().slice(0, 80)}`))[0];
    const evidence: EvidenceRef[] = [{ kind: "file", summary: `README: ${examples.length} examples; ${shown} show their output, ${labelled} labelled not run, ${examples.length - shown - labelled} neither; CI docs-example step: ${docsLine ?? `none (${ci.map((file) => file.file).join(", ") || "no CI config"})`}` }];
    if (!examples.length) return ctx.unknown("the README has no runnable example", evidence);
    const share = (shown + labelled) / examples.length;
    // Without a shown output there is nothing to compare a run with: most examples must show one. This
    // half reads the README the subject ships, so it is judged on a published package too.
    if (shown < examples.length / 2) return ctx.fail(`${shown} of ${examples.length} README examples show the output a run must match, so most cannot be compared${docsLine ? "" : "; no CI step runs them"}`, evidence);
    if (!docsLine && !ci.length && !carriesRepo(ctx.subject)) return ctx.unknown(`${shown} of ${examples.length} README examples show their output; whether CI runs them: ${REPO_SCOPE}`, evidence);
    if (!docsLine) return ctx.fail(`no CI step runs the documented examples (${shown} of ${examples.length} README examples show an output to compare)`, evidence);
    if (share < 0.9) return ctx.partial(`${shown + labelled} of ${examples.length} examples show their output or are labelled`, evidence);
    return ctx.pass(`${shown} of ${examples.length} README examples show their output and the rest are labelled, and a CI step runs the docs check (bench reads that step; it does not run the examples itself)`, evidence);
  },
  redFixtures: [
    {
      id: "no-shown-output",
      describe: "the README drops every shown output",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFiles(["README.md"], /\nOutput:\n\n```json\n[\s\S]*?```\n/g, "\n", "drop every Output block"));
      },
    },
  ],
});

const BEHAVIORS: Array<{ name: string; test: RegExp }> = [
  { name: "retry", test: /\bretr(y|ies|ied)\b|maxRetries|max_retries/i },
  { name: "timeout", test: /\btimeout|timed? ?out\b/i },
  { name: "cancellation", test: /\babort|\bcancel/i },
  { name: "pagination", test: /\bpaginat|next[_ ]?page|has_more|hasNextPage|\bcursor\b/i },
  { name: "error mapping", test: /\berrors?\b|\b[45]\d\d\b|status/i },
  { name: "redaction", test: /\bredact|\*\*\*\*|\[REDACTED\]|\bmask(ed)?\b/i },
];

export const x3 = defineCriterion({
  id: "docs/X3",
  area: "docs",
  version: 1,
  owner: 9,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("tests/client-behavior.test.ts", 1, "retry, timeout and header behavior tests"), ref.openai("tests/abort-compatibility.test.ts", 1, "cancellation tests")],
  applies(ctx) {
    return sdkTargetsOf(ctx.subject) ? true : { na: "the subject ships no SDK" };
  },
  async run(ctx) {
    const tests = testFiles(ctx.subject.root);
    // A behavior counts when a test case is named for it (test(...), it(...), def test_..., func Test...).
    const names = tests.flatMap((test) => [...test.text.matchAll(/\b(?:test|it|describe|test\.each\([^)]*\))\s*\(\s*(['"`])([^'"`]+)\1|\bdef (test_\w+)|\bfunc (Test\w+)/g)].map((match) => (match[2] ?? match[3] ?? match[4] ?? "").replace(/_/g, " ")));
    const covered = BEHAVIORS.filter((behavior) => names.some((name) => behavior.test.test(name)));
    const missing = BEHAVIORS.filter((behavior) => !covered.includes(behavior)).map((behavior) => behavior.name);
    const evidence: EvidenceRef[] = [{ kind: "file", summary: `${tests.length} test files, ${names.length} named test cases, covering ${covered.length} of ${BEHAVIORS.length} transport behaviors${missing.length ? ` (missing ${missing.join(", ")})` : ""}` }];
    if (!tests.length && !carriesRepo(ctx.subject)) return ctx.unknown(`no tests ship in the package; ${REPO_SCOPE}`, evidence);
    if (covered.length < 3) return ctx.fail(`the shipped tests cover ${covered.length} of ${BEHAVIORS.length} transport behaviors (missing ${missing.join(", ")})`, evidence);
    if (missing.length) return ctx.partial(`the shipped tests cover ${covered.length} of ${BEHAVIORS.length} transport behaviors (missing ${missing.join(", ")})`, evidence);
    return ctx.unknown(`the shipped tests cover all ${BEHAVIORS.length} transport behaviors; whether they catch a mutation of the transport is not measured`, evidence);
  },
  redFixtures: [
    {
      id: "no-behavior-tests",
      describe: "the kit ships a test that only checks the client constructs",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFiles(["tests/*"], /[\s\S]+/, "// constructs the client only\n", "empty the shipped tests"));
      },
    },
  ],
});

function sdkTargetsOf(subject: { manifest?: { packages: { ts?: unknown; python?: unknown; go?: unknown } }; hosts?: Record<string, unknown> }): boolean {
  return Boolean(subject.manifest?.packages.ts || subject.manifest?.packages.python || subject.manifest?.packages.go || subject.hosts?.ts || subject.hosts?.python || subject.hosts?.go);
}

export const testingCriteria = [x1, x2, x3];
