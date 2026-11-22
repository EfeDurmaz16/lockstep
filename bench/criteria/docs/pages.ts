// docs page rows: N1 (every user-visible name is the API's brand, no generator name), DOC1
// (quickstart that installs by registry name, authenticates via env, one real call), DOC4 (a
// per-method reference with examples), AG4 (a runnable MCP server plus a copy-paste client config),
// V2 (a changelog built from the change).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Script } from "../../../src/wirekit/index.js";
import { NO_EGRESS } from "../../calibrate/exemplars.js";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import { replaceInFile, replaceInFiles, writeFile } from "../../core/mutation.js";
import { listFiles } from "../../core/paths.js";
import { runProcess } from "../../core/proc.js";
import type { RoleName } from "../../core/roles.js";
import { requestHeader } from "../../core/wire.js";
import type { EvidenceRef } from "../../core/types.js";
import { noServer } from "../mcp/shape.js";
import { helpText, httpToolsList, startHttp, withMcp } from "../mcp/support.js";
import { carriesRepo, docRoot, DOCS_SCOPE, envNames, markdownFiles, readmeOf } from "./probe.js";
import { ref } from "./refs.js";
import { declarationFiles, fences, importLine, tscCheck, tsPackage, type Fence } from "./support.js";

const GENERATORS = ["lockstep", "stainless", "speakeasy", "fern", "openapi-generator", "openapi generator", "swagger-codegen", "autorest", "kiota"];
const GENERATOR = new RegExp(`\\b(${GENERATORS.map((name) => name.replace(/[-\s]/g, "[-\\s]")).join("|")})\\b`, "i");
const GENERATOR_ENV = /\b(LOCKSTEP|STAINLESS|SPEAKEASY|FERN|KIOTA|AUTOREST)_[A-Z0-9_]+\b/g;
const ATTRIBUTION = /\b(generated|built|made|created)\b[^\n.]*\b(by|with|using)\b/i;

/** User-facing docs and config a reader or their customers see (not maintainer-only files). */
function userDocs(root: string): string[] {
  return listFiles(root).filter((file) => {
    if (file.startsWith("dist/") || file.includes("node_modules")) return false;
    if (/^(MAINTAINING|CONTRIBUTING|CHANGELOG|AGENTS)\.md$/i.test(file)) return false;
    return /\.(md|txt)$/i.test(file) && !file.includes("/");
  });
}

/** Dirs whose code a user of the SDK never runs: tests, CI, maintainer scripts, vendored and build caches. */
const NOT_USER_CODE = /(^|\/)(node_modules|\.git|\.github|ci|tests?|__tests__|ecosystem-tests|scripts|_vendor|vendor|\.venv|venv|__pycache__)(\/|$)/;

/**
 * Code the subject ships to its users, found by extension under the docs root (SDK sources, built
 * output, bins, examples), never by a generator's file names. Test files are left out.
 */
function shippedCode(root: string): string[] {
  const dir = docRoot(root);
  return listFiles(dir, (rel) => NOT_USER_CODE.test(rel))
    .filter((file) => /\.(m?[jt]s|cjs|py|go)$/.test(file) && !/\.map$/.test(file) && !/\.(test|spec)\.m?[jt]s$|(^|\/)test_[^/]+\.py$|_test\.go$/.test(file))
    .map((file) => join(dir, file));
}

// v2: the generator env names in code are looked for in every code file the subject ships (found by
// extension under its docs root), not in two Lockstep file names (mcp.ts, cli.ts), which an exemplar
// never has and a kit could move.
export const n1 = defineCriterion({
  id: "docs/N1",
  area: "docs",
  version: 2,
  owner: 6,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.stripe("src/RequestSender.ts", 522, "the product's own user agent"), ref.openai("src/client.ts", 557, "OPENAI_API_KEY")],
  applies(ctx) {
    return ctx.subject.manifest?.packages.ts || ctx.subject.manifest?.packages.python ? true : { na: "the subject ships no SDK to name" };
  },
  async run(ctx) {
    const evidence: EvidenceRef[] = [];
    const hits: string[] = [];
    // The worst leak: a generator-named env var or name in the README or another user doc, which a
    // user copies into their own code. Those are hard failures.
    for (const file of userDocs(ctx.subject.root)) {
      const text = readFileSync(join(ctx.subject.root, file), "utf8");
      const lines = text.split("\n");
      for (const [index, line] of lines.entries()) {
        if (GENERATOR.test(line) && !ATTRIBUTION.test(line) && !/spec|description|reference environment/i.test(line)) hits.push(`${file}:${index + 1} name`);
        for (const match of line.matchAll(GENERATOR_ENV)) hits.push(`${file}:${index + 1} ${match[0]}`);
      }
    }
    // User agent on the wire names the product, not the generator.
    let ua: string | undefined;
    if (ctx.has("ts") && (ctx.role("get") ?? ctx.role("list"))) {
      const role = (ctx.role("get") ?? ctx.role("list"))!;
      const worker = await ctx.worker("ts");
      const result = await worker.call(role.opKey, role.args, "call", { script: { steps: [{ match: role.match, respond: [role.ok()] }] } });
      ua = result.wire[0] ? requestHeader(result.wire[0]!, "user-agent") : undefined;
      if (ua && GENERATOR.test(ua)) hits.push(`User-Agent ${ua}`);
      evidence.push({ kind: "wire", summary: `User-Agent on the wire: ${ua ?? "none"}` });
    }
    // A softer leak: the generator's env names in code the subject ships (a fallback env var a user can
    // set, read by the SDK, CLI or MCP server).
    const configEnv = new Set<string>();
    const configFiles = new Set<string>();
    const code = shippedCode(ctx.subject.root);
    for (const file of code) {
      const text = readFileSync(file, "utf8");
      for (const match of text.matchAll(GENERATOR_ENV)) {
        configEnv.add(match[0]);
        configFiles.add(file.slice(docRoot(ctx.subject.root).length + 1));
      }
    }
    evidence.push({ kind: "result", summary: `generator leaks in docs and the user agent: ${hits.length}${hits.length ? ` (${hits.slice(0, 4).join(", ")})` : ""}; generator env names in ${code.length} shipped code files: ${[...configEnv].join(", ") || "none"}${configFiles.size ? ` (${[...configFiles].slice(0, 4).join(", ")})` : ""}` });
    if (hits.length) return ctx.fail(`the generator's name or env var reaches ${hits.length} user-visible places (${hits.slice(0, 4).join(", ")})`, evidence);
    if (configEnv.size) return ctx.partial(`user docs and the user agent are branded, but shipped code names the generator env vars ${[...configEnv].join(", ")} (${[...configFiles].slice(0, 3).join(", ")})`, evidence);
    return ctx.pass("every user-visible name is the API's brand, in docs, the user agent and config", evidence);
  },
  redFixtures: [
    {
      id: "generator-env-in-readme",
      describe: "the README tells users to set a generator-named env var",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFiles(["README.md"], /HARBOR_API_KEY/g, "LOCKSTEP_TOKEN", "the README names the generator's env var"));
      },
    },
  ],
});

const TS_FENCE = /^(ts|typescript|tsx|js|javascript|mjs)$/;
const escapeRe = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The names a block imports from the SDK package (default and named imports), plus the package's client export. */
function clientNames(code: string, pkgName: string | undefined, clientExport: string): string[] {
  const names = new Set([clientExport]);
  if (!pkgName) return [...names];
  for (const match of code.matchAll(new RegExp(`import\\s+([^;]+?)\\s+from\\s+["']${escapeRe(pkgName)}["']`, "g"))) {
    const clause = match[1]!;
    const fallback = /^([A-Za-z_$][\w$]*)/.exec(clause)?.[1];
    if (fallback) names.add(fallback);
    for (const part of (/\{([^}]*)\}/.exec(clause)?.[1] ?? "").split(",")) {
      const name = part.trim().split(/\s+as\s+/).pop()?.trim();
      if (name) names.add(name);
    }
  }
  return [...names];
}

/** The first TypeScript or JavaScript block that builds the SDK's client (a block tagged setup counts). */
function quickstartFence(all: Fence[], pkgName: string | undefined, clientExport: string): Fence | undefined {
  return all.find((fence) => TS_FENCE.test(fence.lang) && (fence.tag === "setup" || clientNames(fence.code, pkgName, clientExport).some((name) => new RegExp(`\\bnew\\s+${escapeRe(name)}\\s*\\(`).test(fence.code))));
}

/** Lines a reader copies: not blank, not only a comment. */
function codeLines(code: string): number {
  return code.split("\n").filter((line) => line.trim() && !/^\s*(\/\/|\/\*|\*)/.test(line)).length;
}

/** The block as a module file: the SDK imported by its absolute entry, so tsc and node read the shipped package. */
function runnableSnippet(code: string, ctx: RunContext, entry: string, clientExport: string): string {
  const name = ctx.subject.manifest?.packages.ts?.name;
  let snippet = /^\s*import\s/m.test(code) ? code : `${importLine(ctx.subject)}\n${code}`;
  if (name) snippet = snippet.replace(new RegExp(`from (["'])${escapeRe(name)}\\1`, "g"), `from ${JSON.stringify(entry)}`);
  return snippet.replace(new RegExp(`from (["'])${escapeRe(clientExport.replace(/Client$/, "").toLowerCase())}\\1`, "g"), `from ${JSON.stringify(entry)}`);
}

const QUICKSTART_KEY = "bench-docs-doc1-canary";

/** The packages an install line names, flags dropped and version suffixes taken off (openai@4 is openai, @scope/x@1 is @scope/x). */
function installArgs(code: string): string[] {
  const out: string[] = [];
  for (const line of code.split("\n")) {
    const match = /\b(?:npm|pnpm|yarn|bun)\s+(?:install|add|i)\b(.*)$/.exec(line.replace(/^\s*[$>]\s*/, ""));
    if (!match) continue;
    for (const token of match[1]!.trim().split(/\s+/)) {
      if (!token || token.startsWith("-") || /^[|&;#]/.test(token)) {
        if (/^[|&;#]/.test(token)) break;
        continue;
      }
      out.push(token.replace(/^(@[^/@]+\/[^@]+|[^@]+)@.*$/, "$1"));
    }
  }
  return out;
}

/** The name in package.json of a TypeScript package dir, or undefined. */
function packageName(dir: string): string | undefined {
  try {
    return (JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { name?: string }).name;
  } catch {
    return undefined;
  }
}

/** Answers for whatever the quickstart calls: each role's own 2xx where it matches, else an empty JSON object. */
function quickstartScript(ctx: RunContext): Script {
  const steps: Script["steps"] = [];
  for (const name of ["get", "list", "create", "update", "delete"] as RoleName[]) {
    const role = ctx.role(name);
    if (role) steps.push({ match: role.match, respond: [role.ok()] });
  }
  return { steps, fallback: { status: 200, headers: { "content-type": "application/json" }, body: { json: {} } } };
}

/**
 * Run a quickstart file the way a reader does in a clean shell: only the credential env var set (and
 * the base-URL env var, pointed at the recording server), no network beyond it.
 */
async function runQuickstart(ctx: RunContext, file: string, credential: string | undefined, baseUrl: string): Promise<{ requests: number; credentialSent: boolean; exit: number | null; tail: string }> {
  const server = await ctx.server();
  server.load(quickstartScript(ctx));
  const before = server.exchanges().length;
  const egress = Object.fromEntries(NO_EGRESS.map((pair) => [pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1)]));
  const home = join(ctx.scratch, "home");
  mkdirSync(home, { recursive: true });
  const env: Record<string, string> = { ...egress, HOME: home, ...(credential ? { [credential]: QUICKSTART_KEY } : {}), [baseUrl]: server.url };
  const run = await runProcess(process.execPath, [file], { cwd: dirname(file), env, timeoutMs: 30_000 });
  const wire = server.exchanges().slice(before);
  const credentialSent = wire.some((exchange) => exchange.request.headers.some(([, value]) => value.includes(QUICKSTART_KEY)) || decodeURIComponent(exchange.request.query).includes(QUICKSTART_KEY));
  return { requests: wire.length, credentialSent, exit: run.exit, tail: `${run.stderr}`.trim().split("\n").slice(-1)[0]?.slice(0, 160) ?? "" };
}

// v2: the quickstart is the first block that builds the client export or a name imported from the
// package (v1 asked for a `new <Name>Client` match, Lockstep's own class naming, so `new OpenAI({`
// was missed); the block is run with only the credential env var set and must make a call that
// carries it; the 10-line limit of the rule is counted; the snippet compiles as an ES module.
// v3: "install by registry name" means the package's own name: the install fence is the first one whose
// arguments name the package (the manifest's TypeScript package name, else package.json's), with any
// version suffix taken off. v2 took the first install fence of any package, so a README with no
// `npm install openai` passed on `npm install @aws-sdk/credential-provider-node`. A README that
// installs only other packages has no install for this one (fail); a local-path install stays a gap.
export const doc1 = defineCriterion({
  id: "docs/DOC1",
  area: "docs",
  version: 3,
  owner: 9,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("README.md", 11, "install, env, one call in a few lines"), ref.stripe("README.md", 1, "quickstart")],
  applies(ctx) {
    if (!ctx.subject.manifest?.packages.ts) return { na: "the subject ships no TypeScript SDK for a quickstart" };
    return ctx.role("get") ?? ctx.role("list") ? true : { na: "the API has no simple call for a quickstart" };
  },
  async run(ctx) {
    const doc = readmeOf(ctx.subject.root);
    if (!doc) return ctx.fail("the subject ships no README");
    const pkg = tsPackage(ctx.subject);
    if (!pkg) return ctx.unknown("the manifest names no TypeScript entry to run the quickstart against");
    const name = ctx.subject.manifest?.packages.ts?.name ?? packageName(pkg.dir);
    const all = fences(doc.text);
    const installs = all.filter((fence) => /^(bash|sh|shell|console|zsh)$/.test(fence.lang) && /\b(npm|pnpm|yarn|bun)\s+(install|add|i)\b/.test(fence.code));
    const local = (arg: string) => /^(\.|\/|~|file:|link:|git\+|https?:)/.test(arg) || arg.includes("/path/");
    // The package's own install: the first fence whose arguments name it; else the first local-path install.
    const own = name ? installs.find((fence) => installArgs(fence.code).includes(name)) : undefined;
    const install = own ?? installs.find((fence) => installArgs(fence.code).some(local));
    const first = quickstartFence(all, name, pkg.clientExport);
    const installArg = own ? name! : install ? (installArgs(install.code).find(local) ?? "") : "";
    const byRegistry = Boolean(own);
    const others = installs.flatMap((fence) => installArgs(fence.code)).filter((arg) => !local(arg));
    const evidence: EvidenceRef[] = [{ kind: "file", summary: `install fence for ${name ?? "the package"}: ${install ? install.code.trim().split("\n")[0] : `none${others.length ? ` (the README installs ${[...new Set(others)].slice(0, 3).join(", ")})` : ""}`}; first client block: ${first ? `README line ${first.line}, ${codeLines(first.code)} code lines` : "none"}` }];
    if (!install || !first) return ctx.fail(`${!install ? `no install command for ${name ?? "the package"}${others.length ? ` (the README installs only ${[...new Set(others)].slice(0, 3).join(", ")})` : ""}` : "no TypeScript block that builds the client"} in the README`, evidence);
    // A block that only builds the client makes no call; the reader then needs the next block too.
    const next = all.slice(all.indexOf(first) + 1).find((fence) => TS_FENCE.test(fence.lang) && fence.tag !== "setup");
    const { credential, baseUrl } = envNames(ctx.subject, "ts");
    const dir = join(ctx.scratch, "quickstart");
    mkdirSync(dir, { recursive: true });
    const write = (label: string, code: string): string => {
      const file = join(dir, `${label}.mts`);
      writeFileSync(file, runnableSnippet(code, ctx, pkg.entry, pkg.clientExport));
      return file;
    };
    let used = first.code;
    let needsNext = false;
    let run: Awaited<ReturnType<typeof runQuickstart>> | undefined;
    if (baseUrl) {
      run = await runQuickstart(ctx, write("first", first.code), credential, baseUrl);
      if (!run.requests && next) {
        const both = await runQuickstart(ctx, write("first-and-next", `${first.code}\n${next.code}`), credential, baseUrl);
        if (both.requests) {
          needsNext = true;
          used = `${first.code}\n${next.code}`;
          run = both;
        }
      }
      evidence.push({ kind: "wire", summary: `ran ${needsNext ? "the first block and the next one" : "the first block"} with only ${credential ?? "no credential env var"} and ${baseUrl} set: ${run.requests} request(s), credential from the environment ${run.credentialSent ? "sent" : "not sent"}, exit ${run.exit}${run.exit ? ` (${run.tail})` : ""}` });
    }
    // The block strict-compiles against the shipped declarations.
    const compiles = await tscCheck(ctx.scratch, pkg.dir, { "quickstart.mts": runnableSnippet(used, ctx, pkg.entry, pkg.clientExport) });
    evidence.push({ kind: "typecheck", summary: `the quickstart strict-compiles: ${compiles.ok ? "yes" : `no (${compiles.output.split("\n").find((out) => /error TS/.test(out)) ?? ""})`}` });
    const lines = codeLines(used);
    // When the block cannot be run against a local server, whether it takes the credential from the
    // environment is read from the block: it reads process.env, or builds the client with no credential.
    const staticEnv = /process\.env|Deno\.env|import\.meta\.env/.test(used);
    if (!compiles.ok) return ctx.fail(`the quickstart does not strict-compile against the shipped SDK${byRegistry ? "" : "; install is from a local path, not a registry name"}`, evidence);
    if (run && !run.requests) return ctx.fail(`the quickstart makes no API call when run with only ${credential ?? "the env"} set (exit ${run.exit}${run.tail ? `: ${run.tail}` : ""})`, evidence);
    const gaps = [
      ...(byRegistry ? [] : [`install is from a local path, not a registry name (${installArg || "no package"})`]),
      ...(run && !run.credentialSent ? ["the call does not take its credential from the environment"] : []),
      ...(!run && !staticEnv ? ["the first block does not read the credential from the environment (read, not run)"] : []),
      ...(needsNext ? ["the first block only builds the client; the call is in the next block"] : []),
      ...(lines > 10 ? [`the quickstart is ${lines} code lines, over 10`] : []),
    ];
    if (gaps.length) return ctx.partial(`${gaps.join("; ")}${run ? "" : `; the run was not measured (the manifest names no base-URL env var for TypeScript)`}`, evidence);
    if (!run) return ctx.unknown("the quickstart installs by registry name and compiles, but the manifest names no base-URL env var for TypeScript, so bench cannot run it against a local server", evidence);
    return ctx.pass(`the quickstart installs by registry name, compiles, and run with only ${credential ?? "the env"} set makes ${run.requests} call(s) that carry the credential, in ${lines} code lines`, evidence);
  },
  redFixtures: [
    {
      id: "broken-quickstart",
      describe: "the README quickstart calls a method that does not exist",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("README.md", "const client = new HarborClient({", "const client = new HarborClient({ benchNotAnOption: client.noSuchMethodAtAll(),", "break the quickstart so it does not compile"));
      },
    },
    {
      id: "installs-another-package",
      describe: "the README's only install line installs some other package, never this one",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("README.md", "npm install /path/to/harbor-kit", "npm install left-pad", "install another package instead"));
      },
    },
    {
      id: "quickstart-makes-no-call",
      describe: "the quickstart's call goes nowhere: the first call block after the client is commented out",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("README.md", "const order = await client.orders.create(", "// const order = await client.orders.create(", "the next block makes no call"), replaceInFile("README.md", "console.log(JSON.stringify(order, null, 2));", "// console.log(JSON.stringify(order, null, 2));", "and prints nothing"));
      },
    },
  ],
});

const PLACEHOLDER = /\{\s*\.\.\.\s*\}|["']string["']|["']\w+_1["']|<[a-z_]+>/i;

/** Reference markdown the subject ships: any api.md, and pages under a reference or API docs dir (paths relative to the docs root). */
function referenceDocs(root: string): Array<{ file: string; text: string }> {
  const dir = docRoot(root);
  return markdownFiles(root)
    .filter((file) => /(^|\/)api\.md$/i.test(file) || /(^|\/)(reference|references|api|api[-_]reference|api[-_]docs)\//i.test(file))
    .map((file) => ({ file, text: readFileSync(join(dir, file), "utf8") }));
}

type DocLang = "ts" | "python" | "go";
const LANG_OF: Record<string, DocLang> = { ts: "ts", typescript: "ts", tsx: "ts", js: "ts", javascript: "ts", mjs: "ts", python: "python", py: "python", go: "go", golang: "go" };

/** `@example` blocks in the shipped TypeScript declarations: per-method examples a reader sees on hover. */
function declarationExamples(dir: string): string[] {
  const out: string[] = [];
  for (const file of declarationFiles(dir).filter((path) => !path.includes("node_modules"))) {
    const text = readFileSync(file, "utf8");
    if (!text.includes("@example")) continue;
    for (const comment of text.matchAll(/\/\*\*([\s\S]*?)\*\//g)) {
      const body = comment[1]!.split("\n").map((line) => line.replace(/^\s*\*\s?/, "")).join("\n");
      for (const block of body.matchAll(/@example\b([\s\S]*?)(?=\n@\w|$)/g)) out.push(block[1]!.replace(/```\w*\n?/g, "").trim());
    }
  }
  return out;
}

/**
 * What an example of an operation calls in each language, right after the client variable:
 * `client.orders.create(`, `sc.Orders.Create(`. A longer path that ends the same way (beta.files.list)
 * is another operation.
 */
function callNeedle(row: { ts?: unknown; python?: unknown; go?: unknown }, lang: DocLang): RegExp | undefined {
  const binding = (lang === "ts" ? row.ts : lang === "python" ? row.python : row.go) as { kind?: string; path?: string[]; service?: string; method?: string } | undefined;
  const path = lang === "go" ? (binding?.kind === "go" && binding.service && binding.method ? [binding.service, binding.method] : undefined) : binding?.kind === lang && binding.path?.length ? binding.path : undefined;
  return path ? new RegExp(`(?<![\\w$.])[A-Za-z_$][\\w$]*\\.${path.map(escapeRe).join("\\.")}\\s*\\(`) : undefined;
}

// v2: reference pages are found anywhere under the docs root (api.md, reference or API docs dirs), not
// only at <root>/api.md and <root>/reference/ (Lockstep's layout); examples count per operation and per
// shipped language, from reference fences and from the @example blocks of the shipped declarations
// (where Stainless-made SDKs put them); v1 counted fences on the pages without asking which operation
// they show.
// v3: no api.md and no reference page is decided by what the subject carries, not by who made it: a
// subject that carries its repository (a kit, a composite exemplar) fails on the absence, and only a
// package-only exemplar is unknown (AUTHORING rule 3). v2 said unknown for every exemplar, so the
// composite openai-node with its pages removed was unknown where a kit fails.
export const doc4 = defineCriterion({
  id: "docs/DOC4",
  area: "docs",
  version: 3,
  owner: 9,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("api.md", 43, "method, route, params, return, example"), ref.stripe("README.md", 1, "per-method docs with realistic values")],
  applies(ctx) {
    return ctx.subject.manifest?.operations.length ? true : { na: "the API has no operations to document" };
  },
  async run(ctx) {
    const pages = referenceDocs(ctx.subject.root);
    if (!pages.length) return carriesRepo(ctx.subject) ? ctx.fail("the subject ships no api.md or reference pages") : ctx.unknown(`no api.md or reference pages in the package; ${DOCS_SCOPE}`);
    const operations = ctx.subject.manifest!.operations;
    const docText = pages.map((page) => page.text).join("\n");
    let documented = 0;
    const missing: string[] = [];
    for (const row of operations) {
      const [method, path] = row.key.split("#")[0]!.split(" ");
      const names = [row.docs ? `${row.docs.resource}.${row.docs.method}` : undefined, row.ts?.kind === "ts" ? row.ts.path.join(".") : undefined, `${method} ${path}`].filter((name): name is string => Boolean(name));
      if (names.some((name) => docText.includes(name) || docText.includes(path!))) documented += 1;
      else missing.push(row.key);
    }
    // Examples by language: the reference pages' fences, plus the declarations' @example blocks for TypeScript.
    const examples: Record<DocLang, string[]> = { ts: [], python: [], go: [] };
    for (const fence of fences(docText)) {
      const lang = LANG_OF[fence.lang];
      if (lang) examples[lang].push(fence.code);
    }
    const pkg = tsPackage(ctx.subject);
    const hover = pkg ? declarationExamples(pkg.dir) : [];
    examples.ts.push(...hover);
    const langs = (["ts", "python", "go"] as const).filter((lang) => ctx.has(lang));
    const coverage: string[] = [];
    const short: string[] = [];
    const used = new Set<string>();
    let withExample = 0;
    for (const lang of langs) {
      const rows = operations.filter((row) => callNeedle(row, lang));
      const shown = rows.filter((row) => {
        const needle = callNeedle(row, lang)!;
        const hit = examples[lang].filter((code) => needle.test(code));
        for (const code of hit) used.add(code);
        return hit.length > 0;
      });
      withExample += shown.length;
      coverage.push(`${lang} ${shown.length}/${rows.length}`);
      if (shown.length < rows.length) short.push(`${rows.length - shown.length} of ${rows.length} operations have no ${lang === "ts" ? "TypeScript" : lang === "python" ? "Python" : "Go"} example`);
    }
    const placeholders = [...used].filter((code) => PLACEHOLDER.test(code)).length;
    const evidence: EvidenceRef[] = [
      { kind: "file", summary: `${documented}/${operations.length} operations have a reference entry in ${pages.map((page) => page.file).slice(0, 4).join(", ")}${pages.length > 4 ? ` and ${pages.length - 4} more` : ""}; examples per operation: ${coverage.join(", ") || "no shipped SDK language"} (${hover.length} @example blocks in the declarations); ${used.size} examples shown, ${placeholders} with placeholder values` },
      ...(missing.length ? [{ kind: "text" as const, summary: `undocumented: ${missing.slice(0, 5).join(", ")}` }] : []),
    ];
    if (documented < operations.length && !carriesRepo(ctx.subject)) return ctx.unknown(`${operations.length - documented} of ${operations.length} operations have no entry in the reference pages the package ships; ${DOCS_SCOPE}`, evidence);
    if (documented < operations.length) return ctx.fail(`${operations.length - documented} of ${operations.length} operations have no reference entry`, evidence);
    if (!withExample) return ctx.partial("every operation is listed, but no reference entry or doc comment carries an example that calls it", evidence);
    const gaps = [...short, ...(placeholders ? [`${placeholders} examples use placeholder values ({ ... }, "string", name_1)`] : [])];
    if (gaps.length) return ctx.partial(`every operation has a reference entry; ${gaps.join("; ")}`, evidence);
    return ctx.pass(`all ${operations.length} operations have a reference entry and an example per shipped language with realistic values`, evidence);
  },
  redFixtures: [
    {
      id: "undocumented-operations",
      describe: "the reference pages and api.md are emptied, so operations have no entry",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(
          base,
          writeFile("api.md", "# Harbor API reference\n", "api.md lists no operations"),
          replaceInFiles(["reference/*.md"], /[\s\S]+/, "# reference\n", "blank the reference pages"),
        );
      },
    },
  ],
});

export const ag4 = defineCriterion({
  id: "docs/AG4",
  area: "docs",
  version: 1,
  owner: 7,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.github("README.md", 444, "--toolsets, --read-only"), ref.stripe("README.md", 20, "hosted MCP config")],
  applies: noServer,
  async run(ctx) {
    const evidence: EvidenceRef[] = [];
    // The server starts over stdio and lists tools.
    let stdioTools = 0;
    try {
      stdioTools = await withMcp(ctx, {}, async (session) => (await session.tools()).length);
    } catch (error) {
      return ctx.fail(`the MCP server does not start over stdio: ${error instanceof Error ? error.message.slice(0, 160) : String(error)}`);
    }
    if (!stdioTools) return ctx.fail("the MCP server lists no tools over stdio");
    const help = await helpText(ctx);
    // Streamable HTTP, auth from env, tool filters, read-only mode.
    const http = await startHttp(ctx, help);
    let httpOk = false;
    if (http !== "no-option" && !("failed" in http)) {
      try {
        httpOk = (await httpToolsList(http)).ok;
      } finally {
        await http.close();
      }
    }
    const filters = /--tools\b/.test(help) || /--toolsets\b/.test(help);
    const readOnly = /--read-only\b/.test(help);
    const envAuth = ctx.subject.manifest?.env.mcp?.credential;
    // A copy-paste client config in the README or an MCP doc.
    const docs = listFiles(ctx.subject.root).filter((file) => !file.includes("/") && /\.md$/i.test(file));
    const docText = docs.map((file) => readFileSync(join(ctx.subject.root, file), "utf8")).join("\n");
    const config = /"mcpServers"\s*:/.test(docText) || /claude mcp add/.test(docText);
    evidence.push({ kind: "result", summary: `stdio tools ${stdioTools}, HTTP ${httpOk ? "lists tools" : http === "no-option" ? "not documented" : "failed"}, filters ${filters}, --read-only ${readOnly}, env credential ${envAuth ?? "none"}, client config in docs ${config}` });
    const gaps = [...(httpOk ? [] : ["no working Streamable HTTP transport"]), ...(filters ? [] : ["no --tools/--toolsets filter"]), ...(readOnly ? [] : ["no --read-only mode"]), ...(envAuth ? [] : ["the server takes no credential from the environment"]), ...(config ? [] : ["no copy-paste client config in the README or MCP doc"])];
    if (!config && !filters && !readOnly) return ctx.fail("the kit ships no runnable, documented MCP server", evidence);
    if (gaps.length) return ctx.partial(`the MCP server runs over stdio (${stdioTools} tools); ${gaps.join("; ")}`, evidence);
    return ctx.pass(`the MCP server runs over stdio and HTTP, reads its credential from the environment, has --tools and --read-only, and a copy-paste client config ships`, evidence);
  },
  redFixtures: [
    {
      id: "no-client-config",
      describe: "the MCP server bin exits at start, so no client config can run it",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, writeFile("bin/harbor-mcp.mjs", "#!/usr/bin/env node\nprocess.stderr.write('bench: no server\\n');\nprocess.exit(1);\n", "the MCP server does not start"));
      },
    },
  ],
});

export const pageCriteria = [n1, doc1, doc4, ag4];
