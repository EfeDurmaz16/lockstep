// py-sdk telemetry and version rows: L1 the user agent names the package, its version and Python, and
// each retry carries an attempt counter; L2 standard logging under the package's logger name, an env
// switch, request lines with timing, no secrets; L3 request ids on success objects and on errors;
// V1 __version__ equals the distribution's version and feeds the user agent.
import { join } from "node:path";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import { replaceInFile, replaceInFiles } from "../../core/mutation.js";
import type { EvidenceRef } from "../../core/types.js";
import { requestHeader } from "../../core/wire.js";
import { NO_EGRESS } from "./auth.js";
import { ref } from "./refs.js";
import { brandPrefix, NO_ARGS, pyBinding, pyPackage, pyprojectDir, pyWorker, readText, runProbe, wheelHeader, wheelOf } from "./support.js";

function callRole(ctx: Pick<RunContext, "role">) {
  return ctx.role("get") ?? ctx.role("list");
}

function projectMeta(root: string | undefined): { name?: string; version?: string } {
  const text = root ? (readText(join(root, "pyproject.toml")) ?? "") : "";
  const section = /\[project\]([\s\S]*?)(\n\[|$)/.exec(text)?.[1] ?? "";
  return { ...(/^\s*name\s*=\s*"([^"]+)"/m.exec(section)?.[1] ? { name: /^\s*name\s*=\s*"([^"]+)"/m.exec(section)![1] } : {}), ...(/^\s*version\s*=\s*"([^"]+)"/m.exec(section)?.[1] ? { version: /^\s*version\s*=\s*"([^"]+)"/m.exec(section)![1] } : {}) };
}

export const v1 = defineCriterion({
  id: "py-sdk/V1",
  area: "py-sdk",
  version: 2,
  owner: 8,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("src/openai/_version.py", 1, '__version__ = "3.52.0"  # x-release-please-version')],
  applies(ctx) {
    if (!ctx.has("python")) return { na: "the subject has no Python SDK" };
    return pyPackage(ctx.subject) ? true : { na: "the manifest names no Python package" };
  },
  async run(ctx) {
    const pkg = pyPackage(ctx.subject)!;
    // v2: a published wheel has no pyproject.toml; its distribution version is the METADATA Version.
    const wheel = wheelOf(pkg);
    const wheelName = wheel ? wheelHeader(wheel, "Name") : undefined;
    const wheelVersion = wheel ? wheelHeader(wheel, "Version") : undefined;
    const meta: { name?: string; version?: string } = pyprojectDir(pkg) ? projectMeta(pyprojectDir(pkg)) : { ...(wheelName ? { name: wheelName } : {}), ...(wheelVersion ? { version: wheelVersion } : {}) };
    const worker = await pyWorker(ctx, { probes: { "probe:introspect": { kind: "introspect", module: pkg.module } } }, { env: NO_EGRESS });
    const { report, failure } = await runProbe(worker, "probe:introspect", NO_ARGS);
    if (!report?.ok) return ctx.unknown(`the package could not be introspected: ${failure}`);
    const version = report.version as string | null;
    const evidence: EvidenceRef[] = [{ kind: "result", summary: `${pkg.module}.__version__ ${JSON.stringify(version)}; distribution ${meta.name ?? "?"} ${meta.version ?? "?"}` }];
    if (!version) return ctx.fail(`${pkg.module} has no __version__`, evidence);
    if (meta.version && version !== meta.version) return ctx.fail(`__version__ ${version} is not the distribution's ${meta.version}`, evidence);
    const role = callRole(ctx);
    if (role) {
      const call = await worker.call(role.opKey, role.args, "call", { script: { steps: [{ match: role.match, respond: [role.ok()] }] } });
      const agent = call.wire[0] ? (requestHeader(call.wire[0], "user-agent") ?? "") : "";
      evidence.push({ kind: "wire", summary: `user-agent ${JSON.stringify(agent)}` });
      if (!agent.includes(version)) return ctx.partial(`__version__ ${version} matches the distribution, but the user agent does not carry it`, evidence);
    }
    if (!meta.version) return ctx.partial(`__version__ is ${version}; no pyproject or wheel METADATA version to compare it with`, evidence);
    return ctx.pass(`__version__ ${version} equals the distribution version and the user agent carries it`, evidence);
  },
  redFixtures: [
    {
      id: "stale-version",
      describe: "__version__ disagrees with the distribution",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("src/harbor/_version.py", /__version__ = "[^"]*"/, '__version__ = "9.9.9"', "a stale __version__"));
      },
    },
  ],
});

/** A header present on retries whose values count attempts. */
function attemptHeader(wire: Array<{ request: { headers: Array<[string, string]> } }>): string | undefined {
  const names = new Set(wire.flatMap((exchange) => exchange.request.headers.map(([name]) => name)));
  for (const name of names) {
    const values = wire.map((exchange) => exchange.request.headers.find(([key]) => key === name)?.[1]);
    const later = values.slice(1);
    if (later.length && later.every((value) => value !== undefined && /^\d+$/.test(value)) && new Set(later).size === later.length) return name;
  }
  return undefined;
}

export const l1 = defineCriterion({
  id: "py-sdk/L1",
  area: "py-sdk",
  version: 3,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [
    ref.openai("src/openai/_base_client.py", 832, "user agent"),
    ref.openai("src/openai/_base_client.py", 551, "x-stainless-retry-count"),
    ref.botocore("botocore/handlers.py", 1096, "amz-sdk-invocation-id, amz-sdk-request"),
  ],
  applies(ctx) {
    if (!ctx.has("python")) return { na: "the subject has no Python SDK" };
    return callRole(ctx) ? true : { na: "the API has no get or list operation to call" };
  },
  async run(ctx) {
    const role = callRole(ctx)!;
    const pkg = pyPackage(ctx.subject);
    const meta = projectMeta(pkg ? pyprojectDir(pkg) : undefined);
    const worker = await ctx.worker("python", { env: NO_EGRESS });
    const call = await worker.call(role.opKey, role.args, "call", { script: { steps: [{ match: role.match, respond: [role.error(503, { retryAfterS: 0 }), role.error(503, { retryAfterS: 0 }), role.ok()] }] } });
    const agent = call.wire[0] ? (requestHeader(call.wire[0], "user-agent") ?? "") : "";
    const header = attemptHeader(call.wire);
    const evidence: EvidenceRef[] = [{ kind: "wire", summary: `user-agent ${JSON.stringify(agent)}; ${call.wire.length} attempts, attempt header ${header ?? "none"}` }];
    if (!call.wire.length) return ctx.unknown("the call sent nothing");
    const name = (meta.name ?? pkg?.module ?? brandPrefix(ctx.subject) ?? "").toLowerCase();
    // v2: the rule's own example is the brand (`Harbor/Python 0.1.0`), so the distribution name, the
    // import name or the brand's first word counts; v1 asked for the distribution name verbatim and
    // failed `OpenAI/Python 2.3.0` for the dist openai-api (calibration: the regrade graded it PARTIAL).
    const squash = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]/g, "");
    const candidates = [meta.name, pkg?.module, brandPrefix(ctx.subject)].filter((value): value is string => Boolean(value));
    const forms = new Set(candidates.flatMap((value) => [squash(value), squash(value.split(/[-_\s]/)[0] ?? "")]).filter((value) => value.length >= 2));
    const named = forms.size > 0 && [...forms].some((form) => squash(agent).includes(form)) && (!meta.version || agent.includes(meta.version));
    if (!named) return ctx.fail(`the user agent ${JSON.stringify(agent)} does not name the package ${name} and its version`, evidence);
    const gaps: string[] = [];
    if (!/python/i.test(agent)) gaps.push("the user agent does not say Python");
    if (call.wire.length >= 2 && !header) gaps.push("retries carry no attempt counter header");
    if (gaps.length) return ctx.partial(`the user agent names ${name}; ${gaps.join("; ")}`, evidence);
    return ctx.pass(`the user agent names ${name}, its version and Python, and every retry carries ${header}`, evidence);
  },
  redFixtures: [
    {
      id: "anonymous-agent",
      describe: "the user agent names neither the package nor its version",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("src/harbor/_runtime/_constants.py", /"userAgent": "[^"]*",/, '"userAgent": "python-sdk",', "an anonymous user agent"));
      },
    },
  ],
});

const SECRET = "bench-secret-l2-41ac";

export const l2 = defineCriterion({
  id: "py-sdk/L2",
  area: "py-sdk",
  version: 2,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.anthropic("src/anthropic/_utils/_logs.py", 4, 'getLogger("anthropic"), ANTHROPIC_LOG'), ref.stripe("stripe/_util.py", 34, "STRIPE_LOG")],
  applies(ctx) {
    if (!ctx.has("python")) return { na: "the subject has no Python SDK" };
    return callRole(ctx) && pyPackage(ctx.subject) ? true : { na: "the API has no get or list operation to call" };
  },
  async run(ctx) {
    const role = callRole(ctx)!;
    const binding = pyBinding(ctx, role.opKey);
    const pkg = pyPackage(ctx.subject)!;
    if (!binding) return ctx.unknown(`the manifest has no python binding for ${role.opKey}`);
    const top = pkg.module.split(".")[0]!;
    const ok = { steps: [{ match: role.match, respond: [role.ok()] }] };
    const credentials = { api_key: SECRET };
    const evidence: EvidenceRef[] = [];

    // Root logger at DEBUG: records from the package's own logger, a request line, no secret.
    const debug = await pyWorker(ctx, { probes: { "probe:logged": { kind: "call", binding, logs: true } } }, { env: NO_EGRESS, credentials });
    const loud = await runProbe(debug, "probe:logged", role.args, { script: ok });
    const lines = loud.report?.logs ?? [];
    const own = lines.filter((line) => new RegExp(`^\\w+ ${top}(\\.|:)`).test(line));
    evidence.push({ kind: "text", summary: `root at DEBUG: ${lines.length} records, ${own.length} from logger ${top}: ${own.slice(0, 2).join(" | ").slice(0, 200)}` });
    if (own.length === 0) return ctx.fail(`with the root logger at DEBUG the SDK logs nothing under ${top}`, evidence);
    const gaps: string[] = [];
    if (lines.some((line) => line.includes(SECRET))) gaps.push("a log record carries the credential");
    if (!own.some((line) => /\b(GET|POST|PUT|PATCH|DELETE)\b/.test(line))) gaps.push("no request line");
    if (!own.some((line) => /\d+(\.\d+)?\s*(ms|s)\b/.test(line))) gaps.push("no per-request timing");

    // The env switch: the root logger stays at WARNING, <PREFIX>_LOG=debug alone turns the SDK's logs on.
    const prefix = brandPrefix(ctx.subject);
    if (prefix) {
      const quiet = await pyWorker(ctx, { probes: { "probe:logged": { kind: "call", binding, logs: true, logsKeepLevel: true } } }, { env: { ...NO_EGRESS, [`${prefix}_LOG`]: "debug" }, credentials });
      const switched = await runProbe(quiet, "probe:logged", role.args, { script: ok });
      const count = (switched.report?.logs ?? []).filter((line) => new RegExp(`^\\w+ ${top}(\\.|:)`).test(line)).length;
      evidence.push({ kind: "text", summary: `${prefix}_LOG=debug with the root logger untouched: ${count} records from ${top}` });
      if (count === 0) gaps.push(`${prefix}_LOG=debug does not turn logging on`);
    } else gaps.push("no API prefix to name the env switch");
    if (gaps.length) return ctx.partial(`the SDK logs under ${top}; ${gaps.join("; ")}`, evidence);
    return ctx.pass(`the SDK logs request lines with timing under ${top}, ${prefix}_LOG switches it on, and no secret is logged`, evidence);
  },
  redFixtures: [
    {
      id: "silent",
      describe: "the SDK never logs a request",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFiles(["src/harbor/_runtime/_async/_client.py", "src/harbor/_runtime/_sync/_client.py"], 'self._logger.debug("%s %s -> %d', '(lambda *_args: None)("%s %s -> %d', "no request log line"));
      },
    },
  ],
});

export const l3 = defineCriterion({
  id: "py-sdk/L3",
  area: "py-sdk",
  version: 3,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.anthropic("src/anthropic/_models.py", 193, "_request_id on every object"), ref.openai("README.md", 727, "request IDs")],
  applies(ctx) {
    if (!ctx.has("python")) return { na: "the subject has no Python SDK" };
    return callRole(ctx) ? true : { na: "the API has no get or list operation to call" };
  },
  async run(ctx) {
    const role = callRole(ctx)!;
    const binding = pyBinding(ctx, role.opKey);
    if (!binding) return ctx.unknown(`the manifest has no python binding for ${role.opKey}`);
    const worker = await pyWorker(ctx, { probes: { "probe:call": { kind: "call", binding, attrs: [["_request_id"], ["request_id"]] } } }, { env: NO_EGRESS });
    const ok = role.ok();
    const withId = { ...ok, headers: { ...(ok.headers ?? {}), "x-request-id": "req_l3_ok", "request-id": "req_l3_ok" } };
    const success = await runProbe(worker, "probe:call", role.args, { script: { steps: [{ match: role.match, respond: [withId] }] } });
    const failure = await runProbe(worker, "probe:call", role.args, { script: { steps: [{ match: role.match, respond: [role.error(404, { requestId: "req_l3_err" })] }] }, options: { maxRetries: 0 } });
    // v2: the probe now reports the value an attribute holds; v1 looked for the id in the result's dump,
    // which never holds a private attribute, so openai-python's FileObject._request_id read as absent.
    const onSuccess = (success.report?.access ?? []).some((entry) => entry.ok && entry.value === "req_l3_ok") || JSON.stringify(success.report?.value ?? {}).includes("req_l3_ok");
    const onError = failure.report?.attrs?.request_id === "req_l3_err";
    const evidence: EvidenceRef[] = [{ kind: "result", summary: `success ${success.report?.type}: request id ${onSuccess ? "on the object" : "absent"}; error ${failure.report?.name}: request_id ${JSON.stringify(failure.report?.attrs?.request_id ?? null)}` }];
    if (!onSuccess && !onError) return ctx.fail("neither success objects nor errors carry the request id", evidence);
    if (!onSuccess) return ctx.partial("errors carry request_id; success objects do not (_request_id)", evidence);
    if (!onError) return ctx.partial("success objects carry the request id; errors do not", evidence);
    return ctx.pass("success objects and errors both carry the request id", evidence);
  },
  redFixtures: [
    {
      id: "no-request-id",
      describe: "the SDK never reads the request id header",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("src/harbor/_runtime/_response.py", "        if value:\n            return value\n    return None", "        if False:\n            return value\n    return None", "no request id"));
      },
    },
  ],
});
