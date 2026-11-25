// go-sdk docs rows. D1 (buyer-first): every exported symbol has a doc comment (pkg.go.dev is the first
// page a Go buyer reads), the package has a package comment, and deprecated operations say
// `Deprecated:`. D2 (buyer-first): the Go README's quickstart compiles (and, when the SDK reads a base
// URL env var, runs against the recording server), and the README covers install, Go version, errors
// with errors.As, retries, timeouts, pagination, uploads, raw responses, undocumented requests,
// middleware and versioning. D2 v2 takes the first fence that builds a client as the quickstart, a
// snippet as well as a package main program (most SDK READMEs show snippets), not the first program.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import { replaceInFile, replaceInFiles, writeFile } from "../../core/mutation.js";
import { runProcess, tail } from "../../core/proc.js";
import { readIr } from "../../core/roles.js";
import type { EvidenceRef } from "../../core/types.js";
import { parseOperationKey } from "../../../src/match/key.js";
import { ref } from "./refs.js";
import { bindingMethod, docWithDirectives, namesRoute, consumerGoMod, goBindings, goMissing, goModule, goReady, goScan, offlineGap, opsScript, provisionGoDeps, runGo, serviceFields, type GoModule } from "./support.js";

/** Every non-local host goes to a dead proxy while a quickstart runs, so it can never reach a real API. */
const NO_EGRESS_ENV: Record<string, string> = { HTTP_PROXY: "http://127.0.0.1:9", HTTPS_PROXY: "http://127.0.0.1:9", ALL_PROXY: "http://127.0.0.1:9", NO_PROXY: "127.0.0.1,localhost,::1" };

export const d1 = defineCriterion({
  id: "go-sdk/D1",
  area: "go-sdk",
  version: 2,
  owner: 9,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.github("github/repos.go", 283, "doc with Deprecated:, GitHub API docs link and //meta:operation"), ref.anthropic("model.go", 70, "documented error codes and statuses")],
  applies(ctx) {
    return goModule(ctx.subject) ? true : { na: "the subject has no Go SDK" };
  },
  async run(ctx) {
    const ready = await goReady(ctx);
    if ("unknown" in ready) return ctx.unknown(ready.unknown);
    const scan = ready.scan;
    const exportedTypes = new Set(scan.decls.filter((decl) => decl.kind === "type" && decl.exported).map((decl) => decl.name));
    const symbols = scan.decls.filter((decl) => decl.exported && (decl.kind !== "method" || exportedTypes.has(decl.recv ?? "")));
    const bare = symbols.filter((decl) => !decl.doc.trim());
    const share = symbols.length ? (symbols.length - bare.length) / symbols.length : 0;
    const pkgDoc = scan.files.some((file) => !file.test && file.pkgDoc);
    const evidence: EvidenceRef[] = [{ kind: "text", summary: `${symbols.length - bare.length} of ${symbols.length} exported symbols documented; package comment ${pkgDoc ? "present" : "absent"}` }];
    for (const decl of bare.slice(0, 5)) evidence.push({ kind: "text", summary: `undocumented: ${decl.kind} ${decl.recv ? `${decl.recv}.` : ""}${decl.name} (${decl.file}:${decl.line})` });
    // Operation docs: the route, and Deprecated: where the API marks the operation deprecated.
    const ir = readIr(ctx.subject.root);
    const ops = ir?.resources.flatMap((resource) => resource.operations) ?? [];
    let routed = 0;
    let operations = 0;
    const deprecatedMissing: string[] = [];
    for (const { key, binding } of goBindings(ctx.subject)) {
      const decl = bindingMethod(scan, ready.clientType, binding);
      if (!decl) continue;
      operations += 1;
      const parsed = parseOperationKey(key.split("#")[0]!);
      if (parsed && namesRoute(docWithDirectives(decl), parsed.method, parsed.path)) routed += 1;
      const op = ops.find((candidate) => candidate.method.toUpperCase() === parsed?.method && candidate.path === parsed?.path) as { deprecated?: boolean } | undefined;
      if (op?.deprecated && !/^Deprecated:/m.test(decl.doc)) deprecatedMissing.push(`${binding.service}.${binding.method}`);
    }
    evidence.push({ kind: "text", summary: `${routed} of ${operations} operation docs name their route (evidence only); ${deprecatedMissing.length} deprecated operations lack Deprecated:` });
    if (share < 0.8) return ctx.fail(`only ${Math.round(share * 100)}% of exported symbols have a doc comment`, evidence);
    const problems: string[] = [];
    if (share < 0.99) problems.push(`${bare.length} of ${symbols.length} exported symbols have no doc comment`);
    if (!pkgDoc) problems.push("no package comment");
    if (deprecatedMissing.length) problems.push(`deprecated operations without Deprecated: ${deprecatedMissing.slice(0, 3).join(", ")}`);
    if (problems.length) return ctx.partial(problems.join("; "), evidence);
    return ctx.pass(`${symbols.length - bare.length} of ${symbols.length} exported symbols are documented, with a package comment`, evidence);
  },
  redFixtures: [
    {
      id: "comments-stripped",
      describe: "doc comments are stripped from the model and service files",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFiles(["go/models.go", "go/orders.go", "go/customers.go", "go/types.go", "go/errors.go", "go/client.go"], /^[ \t]*\/\/(?! Code generated).*\n/gm, "", "drop every comment line"));
      },
    },
  ],
});

/** README topics of D2: name, then a test over the README text. */
const TOPICS: Array<[string, RegExp]> = [
  ["install with go get", /go get /],
  ["Go version requirement", /\bGo 1\.\d+|\bgo 1\.\d+|requires? Go|Go version/i],
  ["request fields, optional and null", /\bnull\b|Nullable|optional (field|param)|omitted|unset field|zero[- ]value/i],
  ["responses", /respons/i],
  ["errors with errors.As", /errors\.As/],
  ["retries", /retr(y|ies)/i],
  ["timeouts", /timeout|deadline/i],
  ["pagination", /paginat|AutoPaging|iterat/i],
  ["file uploads", /upload|multipart|io\.Reader/i],
  ["raw response", /raw response|WithResponseInto|\*http\.Response/i],
  ["undocumented requests", /undocumented|custom request|\.Do\(ctx/i],
  ["middleware", /middleware|RoundTripper|http\.?client|transport/i],
  ["versioning policy", /semantic version|semver|versioning policy|breaking change/i],
];

function goReadme(subject: { root: string }, moduleDir: string): { path: string; text: string } | undefined {
  for (const path of [join(moduleDir, "README.md"), join(subject.root, "README.md")]) {
    if (!existsSync(path)) continue;
    const text = readFileSync(path, "utf8");
    if (/```go\b/.test(text)) return { path, text };
  }
  return undefined;
}

/** The import specs a Go fence declares (`import "x"`, `import ( ... )`) and the fence without them. */
function fenceImports(fence: string): { specs: string[]; body: string } {
  const specs: string[] = [];
  let body = fence.replace(/^import\s*\(([\s\S]*?)\)[ \t]*$/gm, (_match, inner: string) => {
    for (const line of inner.split("\n")) {
      const spec = line.replace(/\/\/.*$/, "").trim();
      if (spec) specs.push(spec);
    }
    return "";
  });
  body = body.replace(/^import\s+((?:[\w.]+\s+)?"[^"]+")[ \t]*$/gm, (_match, spec: string) => {
    specs.push(spec.trim());
    return "";
  });
  return { specs, body };
}

const STD_IMPORTS = ["context", "fmt", "log", "os", "time", "errors", "io", "strings", "net/http"];
/** Names a snippet may leave for the reader to fill in with a string (a key, a token, an ID). */
const PLACEHOLDER = /(key|token|secret|id)$/i;

interface Quickstart {
  /** A complete program, or a snippet bench wrapped into one. */
  source: string;
  snippet: boolean;
  /** Identifiers the snippet assumes the reader defines, given a placeholder string. */
  assumed: string[];
  /** Why the snippet could not be made into a program (an identifier of unknown type it assumes). */
  open?: string;
  error?: string;
  binary?: string;
}

/**
 * The README quickstart, built: the first Go fence that builds a client. A complete program (package
 * main) builds as written. A snippet (statements, as most SDK READMEs show) is wrapped in func main with
 * the imports its earlier import-only fences and its own lines declare, plus the standard packages it
 * names. Then it is compiled until the only errors left are about the wrapping: an unused import is
 * dropped, a declared-and-unused variable gets "_ = x", and a free identifier named for a key, token or ID
 * becomes a placeholder string. Any other error is the snippet's own.
 */
async function buildQuickstart(ctx: RunContext, mod: GoModule & { module: string }, fences: string[], pkgName: string): Promise<Quickstart | undefined> {
  const index = fences.findIndex((fence) => new RegExp(`\\b${mod.constructorName}\\(`).test(fence));
  if (index < 0) return undefined;
  const fence = fences[index]!;
  const dir = join(ctx.scratch, "quickstart");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "go.mod"), consumerGoMod("benchquickstart", mod.module, mod.dir, mod.goDirective ?? "1.22"));
  const complete = /^package main\b/m.test(fence) && /func main\(\)/.test(fence);
  let specs: string[] = [];
  let body = "";
  if (!complete) {
    const own = fenceImports(fence);
    const earlier = fences.slice(0, index).map(fenceImports).filter((entry) => !entry.body.trim()).flatMap((entry) => entry.specs);
    specs = [...new Set([...earlier, ...own.specs])];
    body = own.body;
    if (/^func\s/m.test(body)) return { source: fence, snippet: true, assumed: [], open: "the quickstart fence declares funcs, so it is neither a program nor a list of statements" };
    for (const std of STD_IMPORTS) if (new RegExp(`\\b${std.split("/").pop()}\\.`).test(body) && !specs.some((spec) => spec.endsWith(`"${std}"`))) specs.push(JSON.stringify(std));
    if (mod.importPath && new RegExp(`\\b${pkgName}\\.`).test(body) && !specs.some((spec) => spec.endsWith(`"${mod.importPath}"`))) specs.push(JSON.stringify(mod.importPath));
  }
  const assumed: string[] = [];
  const unused: string[] = [];
  const program = (): string =>
    complete
      ? fence
      : `package main\n\nimport (\n${specs.map((spec) => `\t${spec}`).join("\n")}\n)\n\nfunc main() {\n${assumed.map((name) => `\t${name} := "bench-placeholder"\n`).join("")}${body}\n${unused.map((name) => `\t_ = ${name}\n`).join("")}}\n`;
  for (let round = 0; round < 8; round += 1) {
    writeFileSync(join(dir, "main.go"), program());
    const build = await runGo(["build", "-o", join(dir, "quickstart"), "."], dir, { cacheDir: ctx.cacheDir });
    const output = `${build.stdout}\n${build.stderr}`;
    if (build.exit === 0) return { source: program(), snippet: !complete, assumed, binary: join(dir, "quickstart") };
    if (complete) return { source: fence, snippet: false, assumed, error: tail(output, 6).replace(/\n/g, "; ") };
    let fixed = false;
    for (const match of output.matchAll(/"([^"]+)" imported and not used/g)) {
      const before = specs.length;
      specs = specs.filter((spec) => !spec.endsWith(`"${match[1]}"`));
      fixed ||= specs.length < before;
    }
    for (const match of output.matchAll(/declared and not used: (\w+)/g)) if (!unused.includes(match[1]!)) (unused.push(match[1]!), (fixed = true));
    const undefinedNames = [...new Set([...output.matchAll(/undefined: (\w+)/g)].map((match) => match[1]!))];
    for (const name of undefinedNames) {
      if (!PLACEHOLDER.test(name)) return { source: program(), snippet: true, assumed, open: `the snippet assumes ${name}, whose type bench cannot know` };
      if (!assumed.includes(name)) (assumed.push(name), (fixed = true));
    }
    if (!fixed) return { source: program(), snippet: true, assumed, error: tail(output, 6).replace(/\n/g, "; ") };
  }
  return { source: program(), snippet: true, assumed, error: "the snippet did not settle into a program in 8 rounds" };
}

// v3: two README topics are matched in the words other SDKs use for them. Request fields: "optional
// parameters", "unset fields", "zero-value" (go-github README: "pointer values ... distinguishing between
// unset fields and those set to a zero-value"). Middleware: any way to hand the SDK an HTTP client
// (stripe-go README: stripe.NewBackends(httpClient)); v2 knew only the option name WithHTTPClient.
export const d2 = defineCriterion({
  id: "go-sdk/D2",
  area: "go-sdk",
  version: 3,
  owner: 9,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("README.md", 16, "Installation, Requirements, Usage, Request fields, Errors, Timeouts, File uploads, Retries, raw response, custom requests, Middleware, Semantic versioning")],
  applies(ctx) {
    return goModule(ctx.subject) ? true : { na: "the subject has no Go SDK" };
  },
  async run(ctx) {
    const missing = goMissing();
    if (missing) return ctx.unknown(missing);
    const mod = goModule(ctx.subject)!;
    const readme = goReadme(ctx.subject, mod.dir);
    if (!readme) return ctx.fail("there is no README with a Go code block");
    const evidence: EvidenceRef[] = [{ kind: "file", summary: `Go README: ${readme.path.slice(ctx.subject.root.length + 1) || readme.path}` }];
    const fences = [...readme.text.matchAll(/```go\n([\s\S]*?)```/g)].map((match) => match[1]!);
    if (!mod.module) return ctx.fail("the Go SDK has no go.mod, so the quickstart cannot import it", evidence);
    const deps = await provisionGoDeps(ctx.cacheDir, mod.dir);
    if (deps.error) return ctx.unknown(deps.error, evidence);
    const scanned = await goScan(ctx.cacheDir, mod.pkgDir);
    const built = await buildQuickstart(ctx, mod as GoModule & { module: string }, fences, scanned.scan?.package ?? "");
    if (!built) return ctx.fail(`none of ${fences.length} Go blocks builds a client with ${mod.constructorName}, so there is no quickstart`, evidence);
    evidence.push({ kind: "exit", summary: `${built.snippet ? `the quickstart is a snippet, wrapped in func main${built.assumed.length ? ` with ${built.assumed.join(", ")} as placeholder strings` : ""}` : "the quickstart is a complete program"}: ${built.binary ? "it compiles" : `it does not compile: ${(built.open ?? built.error ?? "").slice(0, 200)}`}` });
    // A quickstart that imports a module outside the SDK's own pinned dependencies (an OAuth helper the
    // README tells the reader to go get) cannot be built offline: that is unknown, not a broken example.
    // So is a snippet that leans on a name whose type bench cannot guess.
    const gap = built.binary ? undefined : offlineGap(built.error ?? "");
    if (gap) return ctx.unknown(`the README quickstart could not be built: ${gap}`, evidence);
    if (built.open) return ctx.unknown(`the README quickstart could not be made a program: ${built.open}`, evidence);
    if (!built.binary) return ctx.fail(`the README quickstart does not compile: ${built.error?.slice(0, 160)}`, evidence);
    const env = ctx.subject.manifest?.env.go;
    // Running needs the SDK pointed at the recording server through its base URL env var; without one
    // the quickstart would call the real API, so it is not run and the row rests on the compile.
    if (!env?.baseUrl) {
      evidence.push({ kind: "exit", summary: "not run: the SDK reads no base URL env var, so the quickstart cannot be pointed at the recording server" });
      const absent = TOPICS.filter(([, test]) => !test.test(readme.text)).map(([name]) => name);
      evidence.push({ kind: "text", summary: `README topics missing: ${absent.join(", ") || "none"}` });
      if (absent.length) return ctx.partial(`the quickstart compiles; the README lacks ${absent.join(", ")}`, evidence);
      return ctx.pass("the quickstart compiles (not run: no base URL env var), and every README topic is covered", evidence);
    }
    const server = await ctx.server();
    server.load({ steps: opsScript(ctx.subject), fallback: { status: 200, headers: { "content-type": "application/json" }, body: { json: {} } } });
    const before = server.exchanges().length;
    const run = await runProcess(built.binary, [], { cwd: ctx.scratch, timeoutMs: 60_000, env: { [env.baseUrl]: server.url, ...(env.credential ? { [env.credential]: "bench-canary-d2" } : {}), ...NO_EGRESS_ENV } });
    const requests = server.exchanges().length - before;
    evidence.push({ kind: "exit", summary: `quickstart run: exit ${run.exit}, ${requests} requests reached the recording server${run.exit ? `; ${tail(run.stderr, 2).replace(/\n/g, " ")}` : ""}` });
    if (run.exit !== 0 || requests === 0) return ctx.fail(`the README quickstart compiles but does not run against the API (exit ${run.exit}, ${requests} requests)`, evidence);
    const absent = TOPICS.filter(([, test]) => !test.test(readme.text)).map(([name]) => name);
    evidence.push({ kind: "text", summary: `README topics missing: ${absent.join(", ") || "none"}` });
    if (absent.length) return ctx.partial(`the quickstart runs; the README lacks ${absent.join(", ")}`, evidence);
    return ctx.pass("the quickstart compiles and runs against the API, and every README topic is covered", evidence);
  },
  redFixtures: [
    {
      id: "quickstart-does-not-compile",
      describe: "the README quickstart calls a function that does not exist",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("go/README.md", "func main() {\n", "func main() {\n\tbenchUndefinedCall()\n", "call an undefined function"));
      },
    },
  ],
});

export const d3 = defineCriterion({
  id: "go-sdk/D3",
  area: "go-sdk",
  version: 2,
  owner: 9,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.anthropic("api.md", undefined, "every type and method with pkg.go.dev links"), ref.azure("sdk/azcore/example_test.go", undefined, "introduction.md:625 examples in examples_test.go with Output:")],
  applies(ctx) {
    if (!goModule(ctx.subject)) return { na: "the subject has no Go SDK" };
    return goBindings(ctx.subject).length ? true : { na: "the manifest binds no Go operation" };
  },
  async run(ctx) {
    const ready = await goReady(ctx);
    if ("unknown" in ready) return ctx.unknown(ready.unknown);
    const withTests = await goScan(ctx.cacheDir, ready.mod.pkgDir, { tests: true });
    const examples = (withTests.scan?.decls ?? []).filter((decl) => decl.kind === "func" && /^Example/.test(decl.name)).map((decl) => decl.name);
    const services = serviceFields(ready.scan, ready.clientType);
    const exampled = services.filter((service) => examples.some((name) => name.startsWith(`Example${service.type}`) || name.startsWith(`Example${service.field}`)));
    const index = [join(ready.mod.dir, "api.md"), join(ready.mod.dir, "README.md"), join(ctx.subject.root, "api.md")].filter(existsSync).map((path) => readFileSync(path, "utf8")).join("\n");
    const bindings = goBindings(ctx.subject);
    const indexed = bindings.filter(({ binding }) => index.includes(`${binding.service}.${binding.method}`));
    const types = ready.scan.decls.filter((decl) => decl.kind === "type" && decl.exported);
    const typed = types.filter((decl) => new RegExp(`\\b${decl.name}\\b`).test(index));
    const evidence: EvidenceRef[] = [{ kind: "text", summary: `${exampled.length} of ${services.length} services have an Example; the index names ${indexed.length} of ${bindings.length} operation methods and ${typed.length} of ${types.length} exported types` }];
    if (exampled.length === 0 && indexed.length === 0) return ctx.fail("no Example per resource and no index of the Go methods", evidence);
    const problems: string[] = [];
    if (exampled.length < services.length) problems.push(`${services.length - exampled.length} services have no Example`);
    if (indexed.length < bindings.length) problems.push(`${bindings.length - indexed.length} operation methods are missing from the index`);
    if (typed.length < types.length * 0.9) problems.push(`the index names only ${typed.length} of ${types.length} exported types`);
    if (problems.length) return ctx.partial(problems.join("; "), evidence);
    return ctx.pass("one Example per service, and an index of every Go method and type", evidence);
  },
  redFixtures: [
    {
      id: "no-examples-no-index",
      describe: "the examples are gone and the README lists no Go methods",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(
          base,
          writeFile("go/example_test.go", "package harbor_test\n", "drop the examples"),
          replaceInFiles(["go/README.md", "api.md"], /\b(Customers|Orders|Health|Shipments)\.(\w+)/g, "$1 $2", "unlink the method names"),
        );
      },
    },
  ],
});

export const criteria = [d1, d2, d3];
