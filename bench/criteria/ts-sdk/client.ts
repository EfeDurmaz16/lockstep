// ts-sdk config, packaging, telemetry and versioning rows: C1 derived clients and per-request
// overrides; C2 an escape hatch for undocumented endpoints that keeps auth and retries; C3 package
// hygiene (exports, metadata, a clean tarball, source maps); O1 the user agent names the package and
// its version; O5 request ids on success without shared per-call state; V2 VERSION matches the package.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import { editJson, replaceInFile } from "../../core/mutation.js";
import { listFiles } from "../../core/paths.js";
import { runProcess } from "../../core/proc.js";
import type { EvidenceRef, Subject } from "../../core/types.js";
import { requestHeader } from "../../core/wire.js";
import { tsBinding } from "./probe.js";
import { ref } from "./refs.js";
import { constructPrelude, CONSTRUCT_EXPORT, optionDialect, packageRootOf, resolveConditions, rootExport, tsPackage } from "./support.js";

function callRole(ctx: Pick<RunContext, "role">) {
  return ctx.role("get") ?? ctx.role("list");
}

/** The TS package root (the nearest package.json above the entry that names a package) and its manifest. */
export function packageJson(subject: Subject): { dir: string; json: Record<string, unknown> } | undefined {
  const pkg = tsPackage(subject);
  if (!pkg) return undefined;
  const dir = packageRootOf(pkg.entry);
  if (!dir) return undefined;
  return { dir, json: JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as Record<string, unknown> };
}

function adapterFile(scratch: string, name: string, source: string): string {
  const path = join(scratch, name);
  writeFileSync(path, source);
  return path;
}

const C1_SOURCE = (subject: Subject, binding: unknown) => `// bench ts-sdk/C1
${constructPrelude(subject)}
const BINDING = ${JSON.stringify(binding)};
const RETRIES = ${JSON.stringify(optionDialect(subject).retries)};
let saved;
export function construct(ctx) {
  saved = ctx;
  return benchConstruct(ctx);
}
async function call(client, args, opts) {
  let owner; let fn = client;
  for (const key of BINDING.path) { owner = fn; fn = fn == null ? undefined : fn[key]; }
  const values = BINDING.args.map((slot) => slot.slot === "path" ? args.path[slot.name] : args[slot.slot]);
  try { await fn.apply(owner, [...values, ...(opts ? [opts] : [])]); return "ok"; } catch (error) { return String(error && error.message).slice(0, 160); }
}
export async function invoke(ctx) {
  const out = {};
  out.withOptions = typeof ctx.client.withOptions === "function";
  if (out.withOptions) {
    const derived = ctx.client.withOptions({ headers: { "x-bench-derived": "1" }, defaultHeaders: { "x-bench-derived": "1" } });
    out.derivedDiffers = derived !== ctx.client;
    out.derived = await call(derived, ctx.args);
    out.original = await call(ctx.client, ctx.args);
  }
  out.perRequest = await call(ctx.client, ctx.args, { headers: { "x-bench-request": "1" }, query: { bench_q: "1" } });
  try { benchConstruct(saved, { [RETRIES]: -1 }); out.validated = false; } catch { out.validated = true; }
  return out;
}
`;

export const c1 = defineCriterion({
  id: "ts-sdk/C1",
  area: "ts-sdk",
  // v2: constructs as the subject is built (constructPrelude) and tries an invalid value of the SDK's own
  // retry-count option (optionDialect), not new Client({ baseUrl, maxRetries: -1 }) on every SDK.
  // v3: red fixtures retargeted at the native runtime and kit layout of PR 6; run() unchanged.
  version: 3,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [
    ref.openai("src/client.ts", 695, "withOptions(options: Partial<ClientOptions>)"),
    ref.anthropic("src/client.ts", 805, "defaultHeaders, defaultQuery, fetchOptions"),
  ],
  applies(ctx) {
    if (!ctx.has("ts")) return { na: "the subject has no TypeScript SDK" };
    return callRole(ctx) && tsPackage(ctx.subject) ? true : { na: "the API has no get or list operation to call" };
  },
  async run(ctx) {
    const role = callRole(ctx)!;
    const binding = tsBinding(ctx.subject, role.opKey);
    if (!binding) return ctx.unknown(`the manifest has no TypeScript binding for ${role.opKey}`);
    const adapter = adapterFile(ctx.scratch, "c1-adapter.mjs", C1_SOURCE(ctx.subject, binding));
    const worker = await ctx.worker("ts", { adapter, bindings: { "probe:c1": { kind: "adapter" } } });
    const result = await worker.call("probe:c1", role.args, "call", { script: { steps: [{ match: role.match, respond: [role.ok()] }] } });
    if (result.outcome.kind !== "value") return ctx.unknown(`the probe failed: ${result.outcome.error.message.slice(0, 200)}`);
    const report = result.outcome.value as { withOptions: boolean; derivedDiffers?: boolean; derived?: string; original?: string; perRequest: string; validated: boolean };
    const derivedHeader = result.wire.filter((exchange) => requestHeader(exchange, "x-bench-derived") === "1").length;
    const perHeader = result.wire.some((exchange) => requestHeader(exchange, "x-bench-request") === "1");
    const perQuery = result.wire.some((exchange) => new URLSearchParams(exchange.request.query).get("bench_q") === "1");
    const evidence: EvidenceRef[] = [{ kind: "wire", summary: `withOptions ${report.withOptions ? `derived client sent x-bench-derived on ${derivedHeader} request(s), the original on none` : "absent"}; per-request header ${perHeader ? "sent" : "not sent"}, query ${perQuery ? "sent" : "not sent"}; ${optionDialect(ctx.subject).retries} -1 ${report.validated ? "refused at construction" : "accepted"}` }];
    const gaps: string[] = [];
    if (!report.withOptions || !report.derivedDiffers || derivedHeader !== 1) gaps.push("no withOptions() that derives a client and leaves the original alone");
    if (!perHeader) gaps.push("per-request headers are not sent");
    if (!perQuery) gaps.push("per-request query is not sent");
    if (!report.validated) gaps.push("invalid options are not refused at construction");
    if (gaps.length === 4) return ctx.fail(gaps.join("; "), evidence);
    if (gaps.length) return ctx.partial(gaps.join("; "), evidence);
    return ctx.pass("withOptions() derives a client, per-request headers and query are sent, and invalid options are refused at construction", evidence);
  },
  redFixtures: [
    {
      id: "no-overrides",
      describe: "no withOptions, per-request headers and query ignored, options not validated",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(
          base,
          replaceInFile("dist/sdk/core/client.mjs", "    withOptions(options) {", "    benchHiddenWithOptions(options) {", "no withOptions"),
          replaceInFile("dist/sdk/core/client.mjs", "            setHeaders(headers, options.headers);\n", "", "per-request headers ignored"),
          replaceInFile("dist/sdk/core/client.mjs", "for (const [name, value] of Object.entries(options.query ?? {}))\n            extra.push(", "for (const [name, value] of Object.entries({}))\n            extra.push(", "per-request query ignored"),
        );
      },
    },
  ],
});

const C2_SOURCE = (subject: Subject) => `// bench ts-sdk/C2: an undeclared path through the client's generic method
${constructPrelude(subject)}${CONSTRUCT_EXPORT}
const PATH = "/bench/undocumented";
export async function invoke(ctx) {
  const client = ctx.client;
  // The generic method under the names and calling conventions the exemplars document:
  // call(method, path, params), get(path, { query }), request({ method, path, query }),
  // rawRequest(method, path) (stripe-node, which takes a GET's query in the path).
  const tries = [
    ["call", () => client.call("GET", PATH, { query: { a: "1" } })],
    ["get", () => client.get(PATH, { query: { a: "1" } })],
    ["request", () => client.request({ method: "get", path: PATH, query: { a: "1" } })],
    ["rawRequest", () => client.rawRequest("GET", PATH + "?a=1")],
  ];
  for (const [name, run] of tries) {
    if (typeof client[name] !== "function") continue;
    try { const value = await run(); return { method: name, ok: true, value: value ?? null }; }
    catch (error) { if (error && error.constructor && error.constructor.name === "TypeError") continue; return { method: name, ok: false, name: error && error.constructor ? error.constructor.name : typeof error }; }
  }
  return { method: null };
}
`;

export const c2 = defineCriterion({
  id: "ts-sdk/C2",
  area: "ts-sdk",
  // v2: also tries rawRequest(method, path, params), the name stripe-node documents for the escape hatch
  // (the gold control caught v1 looking for its own method names only), and constructs as the subject is built.
  // v3: red fixtures retargeted at the native runtime and kit layout of PR 6; run() unchanged.
  version: 3,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("README.md", 691, "client.post('/some/path', { body, query })"), ref.stripe("README.md", 615, "stripe.rawRequest(...)")],
  applies(ctx) {
    return ctx.has("ts") ? true : { na: "the subject has no TypeScript SDK" };
  },
  async run(ctx) {
    const adapter = adapterFile(ctx.scratch, "c2-adapter.mjs", C2_SOURCE(ctx.subject));
    const worker = await ctx.worker("ts", { adapter, bindings: { "probe:c2": { kind: "adapter" } } });
    const respond = (status: number) => ({ status, headers: { "content-type": "application/json", ...(status >= 500 ? { "retry-after": "0", connection: "close" } : {}) }, body: { json: status >= 500 ? { error: "busy" } : { ok: true } } });
    const result = await worker.call("probe:c2", { path: {}, query: {}, headers: {}, cookies: {} }, "call", { script: { steps: [{ match: { pathPattern: "/bench/undocumented$" }, respond: [respond(503), respond(200)] }] } });
    if (result.outcome.kind !== "value") return ctx.unknown(`the probe failed: ${result.outcome.error.message.slice(0, 200)}`);
    const report = result.outcome.value as { method: string | null; ok?: boolean; name?: string };
    const hits = result.wire.filter((exchange) => exchange.request.path.endsWith("/bench/undocumented"));
    const authed = hits.some((exchange) => /bench-canary/.test(JSON.stringify(exchange.request.headers) + exchange.request.query));
    const query = hits.some((exchange) => new URLSearchParams(exchange.request.query).get("a") === "1");
    const evidence: EvidenceRef[] = [{ kind: "wire", summary: `client.${report.method ?? "(none)"}(): ${hits.length} requests to the undeclared path, credential ${authed ? "sent" : "not sent"}, query ${query ? "kept" : "dropped"}, ${report.ok ? "value" : report.name ?? "no call"}` }];
    if (!report.method || hits.length === 0) return ctx.fail("no public method sends a request to a path the spec does not declare", evidence);
    const gaps: string[] = [];
    if (!authed) gaps.push("the credential is not sent");
    if (hits.length < 2) gaps.push("a 503 is not retried");
    if (!query) gaps.push("the query is dropped");
    if (!report.ok) gaps.push(`the call ends in ${report.name}`);
    if (gaps.length) return ctx.partial(`client.${report.method}() reaches an undeclared path; ${gaps.join("; ")}`, evidence);
    return ctx.pass(`client.${report.method}() reaches an undeclared path with the credential, the query and the retry policy`, evidence);
  },
  redFixtures: [
    {
      id: "no-escape-hatch",
      describe: "the generic request() method is gone",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("dist/sdk/core/client.mjs", "    request(method, path, input = {}, options = {}) {", "    benchHiddenRequest(method, path, input = {}, options = {}) {", "remove request()"));
      },
    },
  ],
});

export const c3 = defineCriterion({
  id: "ts-sdk/C3",
  area: "ts-sdk",
  version: 2,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [
    ref.sentry("develop-docs/sdk/getting-started/philosophy/index.mdx", 11, "Dependencies Cost"),
    ref.anthropic("ecosystem-tests/tree-shaking/check.mjs", 1, "tree-shaking check"),
    ref.openai("package.json", 58, "publint"),
  ],
  applies(ctx) {
    if (!ctx.has("ts")) return { na: "the subject has no TypeScript SDK" };
    return packageJson(ctx.subject) ? true : { na: "no package.json above the TypeScript entry" };
  },
  async run(ctx) {
    const { dir, json } = packageJson(ctx.subject)!;
    const evidence: EvidenceRef[] = [];
    // v2: the "." entry is exports["."] or, when exports' keys are conditions, exports itself
    // (stripe-node); "types first" is read the way TypeScript resolves: with the types condition on,
    // the ESM (import) and the CJS (require) paths must each reach a declaration file before a JS file.
    const exportsRoot = rootExport(json.exports);
    const isDeclaration = (file: string | undefined): boolean => Boolean(file && /\.d\.[cm]?ts$/.test(file));
    const esmTypes = resolveConditions(exportsRoot, ["types", "import", "node"]);
    const cjsTypes = resolveConditions(exportsRoot, ["types", "require", "node"]);
    const exportsOk = exportsRoot !== undefined && isDeclaration(esmTypes) && isDeclaration(cjsTypes);
    if (!exportsOk) return ctx.fail(`package.json "exports" does not reach a declaration file first for both ESM and CJS (import: ${esmTypes ?? "none"}, require: ${cjsTypes ?? "none"})`, [{ kind: "file", summary: JSON.stringify(exportsRoot ?? null).slice(0, 200) }]);
    const issues: string[] = [];
    for (const field of ["license", "repository", "homepage"]) if (!json[field]) issues.push(`no ${field}`);
    const deps = Object.keys((json.dependencies as Record<string, string> | undefined) ?? {});
    if (deps.length > 2) issues.push(`${deps.length} runtime dependencies`);
    if (json.sideEffects !== false) issues.push("sideEffects is not false");
    const dev = Object.keys((json.devDependencies as Record<string, string> | undefined) ?? {}).filter((name) => /pyright|mypy|black|ruff/i.test(name));
    if (dev.length) issues.push(`non-JavaScript tools in devDependencies (${dev.join(", ")})`);
    const packed = await runProcess("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], { cwd: dir, timeoutMs: 120_000, env: { npm_config_cache: join(ctx.scratch, "npm-cache"), npm_config_update_notifier: "false" } });
    let files: string[] | undefined;
    try {
      files = (JSON.parse(packed.stdout) as Array<{ files: Array<{ path: string }> }>)[0]?.files.map((file) => file.path);
    } catch {
      files = undefined;
    }
    if (!files) return ctx.unknown(`npm pack --dry-run did not list the tarball: ${(packed.stderr || packed.stdout).slice(0, 200)}`, evidence);
    const stray = files.filter((file) => /(^|\/)(tests?|__tests__)\/|(^|\/)[^/]*manifest[^/]*\.json$|\.spec\.|\.test\./i.test(file));
    if (stray.length) issues.push(`the tarball ships non-runtime files (${stray.slice(0, 4).join(", ")})`);
    const maps = files.filter((file) => file.endsWith(".map")).length || listFiles(join(dir, "dist")).filter((file) => file.endsWith(".map")).length;
    if (maps === 0) issues.push("no source maps");
    evidence.push({ kind: "file", summary: `package.json exports types-first; tarball ${files.length} files, ${maps} source maps; ${issues.length ? issues.join("; ") : "no issue"}` });
    if (issues.length) return ctx.partial(`exports are typed; ${issues.join("; ")}`, evidence);
    return ctx.pass(`types-first exports, license, repository and homepage, ${deps.length} runtime dependencies, sideEffects false, source maps, and only runtime files in the tarball`, evidence);
  },
  redFixtures: [
    {
      id: "untyped-exports",
      describe: "package.json loses its exports map",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(
          base,
          editJson(
            "package.json",
            (value) => {
              const pkg = value as Record<string, unknown>;
              delete pkg.exports;
              return pkg;
            },
            "drop the exports map",
          ),
        );
      },
    },
  ],
});

/** What a key of a JSON platform header reports, by name. */
const PLATFORM_KINDS: Array<[string, RegExp]> = [
  ["language", /^(lang|language)$/],
  ["package-version", /^(bindings_version|package_version|sdk_version|version)$/],
  ["os", /^(os|platform|uname)$/],
  ["arch", /^(arch|platform|uname)$/],
  ["runtime", /^(runtime|engine)$/],
  ["runtime-version", /^(runtime_version|lang_version|node_version)$/],
];

export const o1 = defineCriterion({
  id: "ts-sdk/O1",
  area: "ts-sdk",
  // v2: counts platform data sent as keys of one JSON header (the gold control caught v1 reading only
  // x-*-lang style header names, which stripe-node's X-Stripe-Client-User-Agent does not use).
  // v3: red fixtures retargeted at the native runtime and kit layout of PR 6; run() unchanged.
  version: 3,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("src/internal/detect-platform.ts", 51, "X-Stainless-Lang, -Package-Version, -OS, -Arch, -Runtime, -Runtime-Version"), ref.stripe("src/RequestSender.ts", 471, "X-Stripe-Client-User-Agent")],
  applies(ctx) {
    if (!ctx.has("ts")) return { na: "the subject has no TypeScript SDK" };
    return callRole(ctx) && packageJson(ctx.subject) ? true : { na: "no call role or no package.json" };
  },
  async run(ctx) {
    const role = callRole(ctx)!;
    const { json } = packageJson(ctx.subject)!;
    const worker = await ctx.worker("ts");
    const result = await worker.call(role.opKey, role.args, "call", { script: { steps: [{ match: role.match, respond: [role.ok()] }] } });
    const request = result.wire[0];
    if (!request) return ctx.unknown("the call sent nothing");
    const agent = requestHeader(request, "user-agent") ?? "";
    const name = String(json.name ?? "").replace(/^@/, "");
    const version = String(json.version ?? "");
    const platform = request.request.headers.map(([key]) => key).filter((key) => /^x-[a-z0-9-]*-(lang|os|arch|runtime|runtime-version|package-version)$/.test(key));
    // v2: platform data may travel as one JSON header (stripe-node's X-Stripe-Client-User-Agent:
    // {"lang":"node","platform":...}); its keys count by what they say, not by the header's name.
    for (const [key, value] of request.request.headers) {
      if (platform.includes(key) || !value.trim().startsWith("{")) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(value);
      } catch {
        continue;
      }
      if (!parsed || typeof parsed !== "object") continue;
      const keys = Object.keys(parsed as object).map((name) => name.toLowerCase());
      const kinds = PLATFORM_KINDS.filter(([, pattern]) => keys.some((name) => pattern.test(name))).map(([kind]) => kind);
      if (kinds.length >= 3) platform.push(...kinds.map((kind) => `${key}.${kind}`));
    }
    const evidence: EvidenceRef[] = [{ kind: "wire", summary: `user-agent ${JSON.stringify(agent)}; platform headers: ${platform.join(", ") || "none"}` }];
    const named = agent.toLowerCase().includes(name.toLowerCase().split("/").pop()!) && agent.includes(version);
    if (!named) return ctx.fail(`the user agent ${JSON.stringify(agent)} does not name the package ${json.name} and its version ${version}`, evidence);
    if (platform.length < 3) return ctx.partial(`the user agent names ${json.name} ${version}; no platform headers (language, OS, arch, runtime)`, evidence);
    return ctx.pass(`the user agent names ${json.name} ${version} and ${platform.length} platform headers are sent`, evidence);
  },
  redFixtures: [
    {
      id: "anonymous-agent",
      describe: "the user agent names neither the package nor its version",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("dist/sdk/core/constants.mjs", /userAgent: "[^"]*",/, 'userAgent: "sdk",', "an anonymous user agent"));
      },
    },
  ],
});

const O5_SOURCE = (subject: Subject, binding: unknown) => `// bench ts-sdk/O5: request ids on success, two concurrent calls
${constructPrelude(subject)}${CONSTRUCT_EXPORT}
const BINDING = ${JSON.stringify(binding)};
function start(client, args) {
  let owner; let fn = client;
  for (const key of BINDING.path) { owner = fn; fn = fn == null ? undefined : fn[key]; }
  const values = BINDING.args.map((slot) => slot.slot === "path" ? args.path[slot.name] : args[slot.slot]);
  return fn.apply(owner, values);
}
function onValue(value) {
  if (!value || typeof value !== "object") return null;
  for (const key of ["_request_id", "requestId", "_requestId", "request_id"]) { try { if (typeof value[key] === "string") return value[key]; } catch {} }
  // The response metadata attached to the returned object itself (stripe-node's lastResponse on the result).
  try { if (value.lastResponse && typeof value.lastResponse.requestId === "string") return value.lastResponse.requestId; } catch {}
  return null;
}
export async function invoke(ctx) {
  const slow = start(ctx.client, ctx.args);
  await new Promise((resolve) => setTimeout(resolve, 50));
  const fast = start(ctx.client, ctx.args);
  const viaWith = [];
  const values = await Promise.all([slow, fast].map(async (promised, index) => {
    if (typeof promised.withResponse === "function") { try { const full = await promised.withResponse(); viaWith[index] = full.requestId ?? full.request_id ?? null; return full.data; } catch (error) { viaWith[index] = "error: " + String(error && error.message).slice(0, 80); } }
    return promised;
  }));
  const last = ctx.client.lastResponse;
  return { onValue: values.map(onValue), viaWith, sharedLast: last && typeof last === "object" ? (last.requestId ?? null) : undefined };
}
`;

export const o5 = defineCriterion({
  id: "ts-sdk/O5",
  area: "ts-sdk",
  // v2: constructs as the subject is built, and reads the id from response metadata on the result
  // object (stripe-node's result.lastResponse.requestId), which the rule's exemplar names.
  // v3: red fixtures retargeted at the native runtime and kit layout of PR 6; run() unchanged.
  version: 3,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("README.md", 464, "_request_id on every object response"), ref.stripe("src/RequestSender.ts", 280, "lastResponse on the returned object")],
  applies(ctx) {
    if (!ctx.has("ts")) return { na: "the subject has no TypeScript SDK" };
    return ctx.role("get") ? true : { na: "the API has no get operation" };
  },
  async run(ctx) {
    const get = ctx.role("get")!;
    const binding = tsBinding(ctx.subject, get.opKey);
    if (!binding) return ctx.unknown(`the manifest has no TypeScript binding for ${get.opKey}`);
    const adapter = adapterFile(ctx.scratch, "o5-adapter.mjs", O5_SOURCE(ctx.subject, binding));
    const worker = await ctx.worker("ts", { adapter, bindings: { "probe:o5": { kind: "adapter" } } });
    const ok = get.ok();
    const slow = { ...ok, delayMs: 400, headers: { ...(ok.headers ?? {}), "x-request-id": "req_slow", "request-id": "req_slow" } };
    const fast = { ...ok, headers: { ...(ok.headers ?? {}), "x-request-id": "req_fast", "request-id": "req_fast" } };
    const result = await worker.call("probe:o5", get.args, "call", { script: { steps: [{ match: get.match, respond: [slow, fast] }] } });
    if (result.outcome.kind !== "value") return ctx.unknown(`the probe failed: ${result.outcome.error.message.slice(0, 200)}`);
    const report = result.outcome.value as { onValue: Array<string | null>; viaWith: Array<string | null>; sharedLast?: string | null };
    const evidence: EvidenceRef[] = [{ kind: "result", summary: `ids on the results ${JSON.stringify(report.onValue)}, through withResponse ${JSON.stringify(report.viaWith)}, client.lastResponse ${JSON.stringify(report.sharedLast ?? null)}` }];
    const own = JSON.stringify(report.onValue) === JSON.stringify(["req_slow", "req_fast"]);
    const through = JSON.stringify(report.viaWith) === JSON.stringify(["req_slow", "req_fast"]);
    const shared = report.sharedLast !== undefined && report.sharedLast !== null;
    if (!own && !through) return ctx.fail("a successful result gives no way to read its own request id", evidence);
    const gaps: string[] = [];
    if (!own) gaps.push("the result objects carry no request id (only withResponse() does)");
    if (shared) gaps.push(`the client keeps a shared lastResponse (it says ${report.sharedLast} after two concurrent calls)`);
    if (gaps.length) return ctx.partial(gaps.join("; "), evidence);
    return ctx.pass("each result carries its own request id and the client keeps no shared last-response state", evidence);
  },
  redFixtures: [
    {
      id: "no-request-id",
      describe: "successful results lose their request id",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("dist/sdk/core/client.mjs", "requestId: requestIdOf(this.constants, outcome.response.headers)", "requestId: null", "no request id is read"));
      },
    },
  ],
});

export const v2 = defineCriterion({
  id: "ts-sdk/V2",
  area: "ts-sdk",
  version: 3,
  owner: 8,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.stripe("src/RequestSender.ts", 474, "Stripe-Version pinned per release"), ref.azure("docs/typescript/design.md", 147, "ts-service-versions-use-latest")],
  applies(ctx) {
    if (!ctx.has("ts")) return { na: "the subject has no TypeScript SDK" };
    return packageJson(ctx.subject) && tsPackage(ctx.subject) ? true : { na: "no package.json above the TypeScript entry" };
  },
  async run(ctx) {
    const { json } = packageJson(ctx.subject)!;
    const pkg = tsPackage(ctx.subject)!;
    // v2: VERSION may live on the main entry or on the package's own `version` subpath beside it
    // (openai-node exports it from openai/version; the gold control caught v1 reading the main entry only).
    // v3: or as a static version constant on the client class (stripe-node's Stripe.PACKAGE_VERSION): the
    // rule is that the SDK knows its own version; the exported name VERSION was openai-node's.
    const entryUrl = new URL(`file://${pkg.entry}`).href;
    const adapter = adapterFile(
      ctx.scratch,
      "v2-adapter.mjs",
      `${constructPrelude(ctx.subject)}${CONSTRUCT_EXPORT}export async function invoke() { const mod = await import(${JSON.stringify(entryUrl)}); let v = mod.VERSION ?? mod.version ?? null; if (v === null) { for (const sub of ["./version.mjs", "./version.js"]) { try { const m = await import(new URL(sub, ${JSON.stringify(entryUrl)}).href); v = m.VERSION ?? m.version ?? null; if (v !== null) break; } catch {} } } if (v === null) { const C = benchClientClass(mod); for (const key of ["VERSION", "PACKAGE_VERSION", "version"]) { if (C && typeof C[key] === "string") { v = C[key]; break; } } } return { VERSION: v }; }\n`,
    );
    const worker = await ctx.worker("ts", { adapter, bindings: { "probe:v2": { kind: "adapter" } } });
    const result = await worker.call("probe:v2", { path: {}, query: {}, headers: {}, cookies: {} }, "call");
    if (result.outcome.kind !== "value") return ctx.unknown(`the probe failed: ${result.outcome.error.message.slice(0, 200)}`);
    const exported = (result.outcome.value as { VERSION: unknown }).VERSION;
    const evidence: EvidenceRef[] = [{ kind: "result", summary: `VERSION ${JSON.stringify(exported)}; package.json ${String(json.version)}` }];
    if (exported !== json.version) return ctx.fail(`the package exports VERSION ${JSON.stringify(exported)}, not ${String(json.version)}`, evidence);
    // A header-versioned API: a required version header must be sent without the caller giving it.
    const role = callRole(ctx);
    const versionHeader = role ? Object.keys(role.args.headers).find((name) => /version/i.test(name)) : undefined;
    if (role && versionHeader) {
      const worker2 = await ctx.worker("ts");
      const headers = { ...role.args.headers };
      delete headers[versionHeader];
      const sent = await worker2.call(role.opKey, { ...role.args, headers }, "call", { script: { steps: [{ match: role.match, respond: [role.ok()] }] } });
      const pinned = sent.wire[0] ? requestHeader(sent.wire[0], versionHeader) : undefined;
      evidence.push({ kind: "wire", summary: `${versionHeader} with no caller value: ${pinned ?? "not sent"}` });
      if (!pinned) return ctx.partial(`VERSION matches; the API is versioned by ${versionHeader} but the SDK does not pin it`, evidence);
    }
    return ctx.pass(`VERSION ${String(exported)} matches package.json${versionHeader ? ` and ${versionHeader} is pinned` : "; the API declares no version header"}`, evidence);
  },
  redFixtures: [
    {
      id: "stale-version",
      describe: "VERSION disagrees with package.json",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("dist/sdk/core/options.mjs", /export const VERSION = "[^"]*";/, 'export const VERSION = "9.9.9-bench";', "a stale VERSION"));
      },
    },
  ],
});
