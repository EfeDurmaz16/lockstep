// py-sdk config rows: C1 a keyword-only constructor with the standard names; C2 timeouts take a float
// or an httpx.Timeout and both are applied; C3 with_options derives a client and leaves the original
// alone, and no per-call state lives on the shared client; C5 a user httpx client is used, its hooks
// see every attempt, and it is left open when the SDK client closes.
import { join } from "node:path";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import { replaceInFiles, writeFile } from "../../core/mutation.js";
import type { EvidenceRef } from "../../core/types.js";
import { NO_EGRESS } from "./auth.js";
import { ref } from "./refs.js";
import { NO_ARGS, pyBinding, pyPackage, pyWorker, readText, runProbe } from "./support.js";

function callRole(ctx: Pick<RunContext, "role">) {
  return ctx.role("get") ?? ctx.role("list");
}

const STANDARD = ["api_key", "base_url", "timeout", "max_retries", "default_headers", "default_query", "http_client"];

export const c1 = defineCriterion({
  id: "py-sdk/C1",
  area: "py-sdk",
  version: 2,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("src/openai/_client.py", 290, "keyword-only constructor"), ref.azureGuide("docs/python/design.md", 102, "python-client-constructor-form")],
  applies(ctx) {
    if (!ctx.has("python")) return { na: "the subject has no Python SDK" };
    return pyPackage(ctx.subject) ? true : { na: "the manifest names no Python package" };
  },
  async run(ctx) {
    const pkg = pyPackage(ctx.subject)!;
    const worker = await pyWorker(ctx, { probes: { "probe:init": { kind: "signature", path: ["__init__"] } } }, { env: NO_EGRESS, manifestBindings: false });
    const { report, failure } = await runProbe(worker, "probe:init", NO_ARGS);
    if (!report?.ok) return ctx.unknown(`the constructor signature could not be read: ${failure ?? report?.hostArg}`);
    const params = report.params as Array<{ name: string; kind: string }>;
    const positional = params.filter((param) => /POSITIONAL_OR_KEYWORD|POSITIONAL_ONLY/.test(param.kind));
    const names = new Set(params.map((param) => param.name));
    const missing = STANDARD.filter((name) => !names.has(name));
    const evidence: EvidenceRef[] = [{ kind: "result", summary: `${pkg.clientClass ?? "client"}(${params.map((param) => `${/KEYWORD_ONLY/.test(param.kind) ? "*" : ""}${param.name}`).join(", ")}): ${positional.length} positional-or-keyword, standard names missing: ${missing.join(", ") || "none"}` }];
    if (positional.length > 3 && missing.length > 3) return ctx.fail(`${positional.length} positional constructor parameters and ${missing.length} of the standard names missing (${missing.join(", ")})`, evidence);
    const gaps: string[] = [];
    if (positional.length > 1) gaps.push(`${positional.length} parameters can be passed by position (${positional.slice(0, 4).map((param) => param.name).join(", ")})`);
    if (missing.length) gaps.push(`no ${missing.join(", ")}`);
    if (gaps.length) return ctx.partial(gaps.join("; "), evidence);
    return ctx.pass("a keyword-only constructor with api_key, base_url, timeout, max_retries, default_headers, default_query and http_client", evidence);
  },
  redFixtures: [
    {
      id: "positional-constructor",
      describe: "the client constructor takes four positional, non-standard parameters",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        const client = readText(join(base.root, "src/harbor/_client.py")) ?? "";
        const patch = [
          "",
          "# bench red fixture: a positional constructor with non-standard names",
          "_bench_init = HarborClient.__init__",
          "def _bench_positional(self, url=None, key=None, retries=None, wait=None, **kwargs):",
          "    kwargs.setdefault('base_url', url); kwargs.setdefault('api_key', key)",
          "    if retries is not None: kwargs['max_retries'] = retries",
          "    if wait is not None: kwargs['timeout'] = wait",
          "    _bench_init(self, **kwargs)",
          "HarborClient.__init__ = _bench_positional",
          "",
        ].join("\n");
        return fx.mutate(base, writeFile("src/harbor/_client.py", client + patch, "a positional constructor"));
      },
    },
  ],
});

export const c2 = defineCriterion({
  id: "py-sdk/C2",
  area: "py-sdk",
  version: 2,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("src/openai/_constants.py", 7, "Timeout(timeout=600, connect=5.0)"), ref.azureGuide("docs/python/design.md", 267, "python-client-cancellation-sync-methods")],
  applies(ctx) {
    if (!ctx.has("python")) return { na: "the subject has no Python SDK" };
    return callRole(ctx) && pyPackage(ctx.subject)?.clientClass ? true : { na: "no call role or client class" };
  },
  async run(ctx) {
    const role = callRole(ctx)!;
    const binding = pyBinding(ctx, role.opKey);
    const pkg = pyPackage(ctx.subject)!;
    if (!binding) return ctx.unknown(`the manifest has no python binding for ${role.opKey}`);
    const hang = { steps: [{ match: role.match, fault: { kind: "hang" as const, ms: 4_000 }, faultOn: [0, 1, 2], respond: [role.ok()] }] };
    const probes = { "probe:call": { kind: "call" as const, binding } };
    const evidence: EvidenceRef[] = [];

    const plain = await pyWorker(ctx, { probes }, { env: NO_EGRESS });
    const perCall = await runProbe(plain, "probe:call", role.args, { script: hang, options: { maxRetries: 0, timeoutMs: 300 } });
    const callApplied = Boolean(perCall.report && !perCall.report.ok && (perCall.report.ms ?? 9_999) < 2_000);
    evidence.push({ kind: "timing", summary: `per-call timeout 0.3 s against a hung server: ${perCall.report?.name ?? perCall.failure} after ${perCall.report?.ms ?? "?"} ms` });

    let granular: boolean | undefined;
    const object = await pyWorker(ctx, { probes, construct: { clientClass: pkg.clientClass!, httpxTimeout: { timeout: 10, connect: 5, read: 0.3 } } }, { env: NO_EGRESS }).catch((error: unknown) => {
      evidence.push({ kind: "result", summary: `timeout=httpx.Timeout(10, connect=5, read=0.3) refused: ${(error instanceof Error ? error.message : String(error)).slice(0, 160)}` });
      return undefined;
    });
    if (object) {
      const read = await runProbe(object, "probe:call", role.args, { script: hang, options: { maxRetries: 0 } });
      granular = Boolean(read.report && !read.report.ok && (read.report.ms ?? 9_999) < 2_000);
      evidence.push({ kind: "timing", summary: `client timeout=httpx.Timeout(read=0.3) against a hung server: ${read.report?.name ?? read.failure} after ${read.report?.ms ?? "?"} ms` });
    } else granular = false;
    if (!callApplied && !granular) return ctx.fail("neither a per-call float nor a granular httpx.Timeout cuts a hung request short", evidence);
    if (!granular) return ctx.partial("a per-call float timeout works; a granular httpx.Timeout is refused or not applied", evidence);
    if (!callApplied) return ctx.partial("a granular httpx.Timeout works; a per-call float timeout is not applied", evidence);
    return ctx.pass("a per-call float and a granular httpx.Timeout both cut a hung request short", evidence);
  },
  redFixtures: [
    {
      id: "timeouts-ignored",
      describe: "every request waits 30 s whatever the timeout says",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFiles(["src/harbor/_runtime/_async/_client.py", "src/harbor/_runtime/_sync/_client.py"], "timeout = self._timeout if isinstance(options.timeout, NotGiven) else options.timeout", "timeout = 30.0", "ignore every timeout"));
      },
    },
  ],
});

export const c3 = defineCriterion({
  id: "py-sdk/C3",
  area: "py-sdk",
  version: 2,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("src/openai/_client.py", 578, "copy, with_options = copy"), ref.azureGuide("docs/python/design.md", 174, "python-client-immutable")],
  applies(ctx) {
    return ctx.has("python") ? true : { na: "the subject has no Python SDK" };
  },
  async run(ctx) {
    const worker = await pyWorker(ctx, { probes: { "probe:derive": { kind: "derive" } } }, { env: NO_EGRESS, manifestBindings: false });
    const { report, failure } = await runProbe(worker, "probe:derive", NO_ARGS);
    if (!report?.ok) return ctx.unknown(`the client could not be derived: ${failure}`);
    const derived = report.with_options === "ok" || report.copy === "ok";
    const unchanged = JSON.stringify(report.originalBefore) === JSON.stringify(report.originalAfter);
    const state = (report.perCallState as string[]) ?? [];
    const evidence: EvidenceRef[] = [{ kind: "result", summary: `with_options ${String(report.with_options ?? "absent")}, copy ${String(report.copy ?? "absent")}; derived timeout ${JSON.stringify(report.derivedTimeout ?? null)}, original ${JSON.stringify(report.originalBefore)} -> ${JSON.stringify(report.originalAfter)}; per-call state on the client: ${state.join(", ") || "none"}` }];
    if (!derived || report.derivedIsOriginal) return ctx.fail("no with_options() or copy() that returns a new client", evidence);
    if (!unchanged) return ctx.fail("deriving a client changed the original", evidence);
    if (state.length) return ctx.partial(`with_options() derives a new client; the shared client keeps per-call state (${state.join(", ")})`, evidence);
    return ctx.pass("with_options() derives a new client, the original is unchanged, and no per-call state lives on the client", evidence);
  },
  redFixtures: [
    {
      id: "no-derive",
      describe: "with_options and copy are gone",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(
          base,
          replaceInFiles(["src/harbor/_runtime/_async/_client.py", "src/harbor/_runtime/_sync/_client.py"], "    def with_options(self, **overrides: Any) -> Self:", "    def _bench_with_options(self, **overrides: Any) -> Self:", "hide with_options"),
        );
      },
    },
  ],
});

export const c5 = defineCriterion({
  id: "py-sdk/C5",
  area: "py-sdk",
  version: 2,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [
    ref.openai("src/openai/_base_client.py", 970, "_DefaultHttpxClient with limits"),
    ref.anthropic("src/anthropic/_middleware.py", undefined, "middleware once per attempt"),
    ref.httpx("docs/advanced/transports.md", 249, "MockTransport"),
  ],
  applies(ctx) {
    if (!ctx.has("python")) return { na: "the subject has no Python SDK" };
    return callRole(ctx) && pyPackage(ctx.subject)?.clientClass ? true : { na: "no call role or client class" };
  },
  async run(ctx) {
    const role = callRole(ctx)!;
    const binding = pyBinding(ctx, role.opKey);
    const pkg = pyPackage(ctx.subject)!;
    if (!binding) return ctx.unknown(`the manifest has no python binding for ${role.opKey}`);
    const probes = { "probe:call": { kind: "call" as const, binding }, "probe:lifecycle": { kind: "lifecycle" as const } };
    const worker = await pyWorker(ctx, { probes, construct: { clientClass: pkg.clientClass!, userHttpClient: true } }, { env: NO_EGRESS }).catch(() => undefined);
    if (!worker) return ctx.fail("the client does not take a user http_client");
    const call = await runProbe(worker, "probe:call", role.args, { script: { steps: [{ match: role.match, respond: [role.error(503, { retryAfterS: 0 }), role.ok()] }] } });
    const life = await runProbe(worker, "probe:lifecycle", NO_ARGS);
    const events = Number(life.report?.events ?? 0);
    const evidence: EvidenceRef[] = [{ kind: "result", summary: `user http_client: ${call.wire.length} requests on the wire, its request hook saw ${events}; after with-exit the user client is ${life.report?.userClosed ? "closed" : "open"}; context manager ${life.report?.hasEnter ? "yes" : "no"}, async ${life.report?.hasAsyncEnter ? "yes" : "no"}` }];
    if (call.wire.length === 0 || events === 0) return ctx.fail("the user's http_client is accepted but not used", evidence);
    if (life.report?.userClosed) return ctx.fail("closing the SDK client closes the http_client the user passed in", evidence);
    const gaps: string[] = [];
    if (events < call.wire.length) gaps.push(`the user client's hooks saw ${events} of ${call.wire.length} attempts`);
    if (!life.report?.hasEnter) gaps.push("the client is not a context manager");
    if (gaps.length) return ctx.partial(gaps.join("; "), evidence);
    return ctx.pass("a user http_client carries every attempt (its hooks see each one) and stays open when the SDK client closes", evidence);
  },
  redFixtures: [
    {
      id: "closes-user-client",
      describe: "close() closes the user's http client too",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFiles(["src/harbor/_runtime/_async/_client.py", "src/harbor/_runtime/_sync/_client.py"], "        if shared.owns_http and shared.http is not None:\n", "        if shared.http is not None:\n", "close the user's client"));
      },
    },
  ],
});
