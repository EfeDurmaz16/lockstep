// go-sdk error rows. E1 (buyer-first): a non-2xx answer is one exported error type that errors.As
// finds, with the status, the raw body, the request ID, the code and the message. Read the way a
// customer reads it: a consumer program built against the module calls the get (or list) role against
// the recording server, which answers 404 in the API's own error shape.
import type { Respond } from "../../../src/wirekit/index.js";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import { replaceInFile } from "../../core/mutation.js";
import type { RoleBinding } from "../../core/roles.js";
import type { EvidenceRef } from "../../core/types.js";
import { ref } from "./refs.js";
import type { GoProbeCall, GoProbeResult } from "./goprobe.js";
import { goBindingFor, goModule, goProbe, goReady, probeArgs, type GoBinding, type GoReady } from "./support.js";

const REQUEST_ID = "req_bench_e1";

/** The code-like value the error body carries, when it has one (code, type, error as a string). */
function bodyCode(body: unknown): string | undefined {
  if (!body || typeof body !== "object") return undefined;
  const record = body as Record<string, unknown>;
  for (const key of ["code", "error_code", "type"]) if (typeof record[key] === "string" && record[key]) return record[key] as string;
  if (typeof record.error === "string" && record.error) return record.error;
  if (record.error && typeof record.error === "object") return bodyCode(record.error);
  return undefined;
}

export function errorRole(ctx: { role(name: "get" | "list"): RoleBinding | undefined }): RoleBinding | undefined {
  return ctx.role("get") ?? ctx.role("list");
}

// v3: the request ID counts only as the value of a field of the error (RequestID, or a field of a
// struct it holds, such as LastResponse.RequestID), as in v1 and as the rule names it. v2 also took any
// field whose text contained the id, which a dump of the response header map satisfies, so an error that
// never reads the id passed. An id reachable only through the headers the error carries is a gap.
export const e1 = defineCriterion({
  id: "go-sdk/E1",
  area: "go-sdk",
  version: 4,
  owner: 6,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [
    ref.openai("internal/apierror/apierror.go", 16, "Error struct: Code, Message, Param, Type, StatusCode, Request, Response"),
    ref.stripe("error.go", 432, "HTTPStatusCode, RequestID"),
    ref.azure("sdk/azcore/internal/exported/response_error.go", 109, "ErrorCode, StatusCode, RawResponse"),
  ],
  applies(ctx) {
    if (!goModule(ctx.subject)) return { na: "the subject has no Go SDK" };
    return errorRole(ctx) ? true : { na: "the API has no get or list operation to call" };
  },
  async run(ctx: RunContext) {
    const ready = await goReady(ctx);
    if ("unknown" in ready) return ctx.unknown(ready.unknown);
    const role = errorRole(ctx)!;
    const binding = goBindingFor(ctx.subject, role.opKey);
    if (!binding) return ctx.unknown(`the manifest has no Go binding for ${role.opKey}`);
    const server = await ctx.server();
    const respond = role.error(404, { requestId: REQUEST_ID });
    const body = respond.body && "json" in respond.body ? respond.body.json : undefined;
    server.load({ steps: [{ match: role.match, respond: [respond] }] });
    const probed = await goProbe(ctx, ready.mod, ready.scan, [{ id: "e1", service: binding.service, method: binding.method, args: probeArgs(binding, role.args.path), baseUrl: server.url, apiKey: "bench-canary-e1", maxRetries: 0 }]);
    if (!probed.results) return ctx.unknown(probed.error ?? "the probe did not run");
    const result = probed.results[0];
    if (!result) return ctx.unknown("the probe printed no result");
    if (result.setup) return ctx.unknown(`the probe could not call ${binding.service}.${binding.method}: ${result.setup}`);
    if (result.panic) return ctx.fail(`the call panicked on a 404: ${result.panic.slice(0, 160)}`);
    const evidence: EvidenceRef[] = [{ kind: "wire", summary: `${role.opKey} answered 404 with ${JSON.stringify(body)?.slice(0, 120)} and request id ${REQUEST_ID}` }];
    if (result.ok || !result.err) return ctx.fail("a 404 returned no error", evidence);
    const err = result.err;
    evidence.push({ kind: "result", summary: `error ${err.type}: ${err.error.slice(0, 160)}; errors.As matched ${err.asTypes.join(", ") || "nothing"}` });
    if (err.asTypes.length === 0) return ctx.fail(`a 404 is ${err.type}; errors.As finds no exported error type of the package`, evidence);
    // Fields by name, one level into struct pointers ("Response.StatusCode"): the status may sit on the
    // error itself (StatusCode, HTTPStatusCode) or on the *http.Response it carries.
    const fields = err.fields;
    const values = Object.values(fields);
    evidence.push({ kind: "result", summary: `fields: ${Object.entries(fields).filter(([name]) => !name.includes(".")).map(([name, value]) => `${name}=${value.slice(0, 40)}`).join(", ")}` });
    const status = Object.entries(fields).find(([name, value]) => /status/i.test(name.split(".").pop() ?? "") && value === "404");
    if (!status) return ctx.fail(`errors.As finds ${err.asTypes[0]} but no status field of it (or of the response it carries) holds 404`, evidence);
    const gaps: string[] = [];
    const raw = body === undefined ? undefined : JSON.stringify(body);
    if (raw && !values.some((value) => value.replace(/\s+/g, "") === raw.replace(/\s+/g, ""))) gaps.push("no field holds the raw body");
    // The request ID counts as a field that holds it, not as text inside a header map the error carries.
    if (!values.includes(REQUEST_ID)) gaps.push(values.some((value) => value.includes(REQUEST_ID)) ? "no field holds the request ID (it is only inside the response headers the error carries)" : "the request ID is not on the error");
    const code = bodyCode(body);
    if (code && !values.includes(code)) gaps.push(`the body's code ${code} is not on the error`);
    if (raw?.includes("bench error 404") && !values.some((value) => value.includes("bench error 404") && !value.includes("{"))) gaps.push("no field holds the body's message");
    if (gaps.length) return ctx.partial(`${err.asTypes[0]} with StatusCode 404 is found by errors.As, but ${gaps.join("; ")}`, evidence);
    const checked = [`${status[0]} 404`, "the raw body", "the request ID", ...(code ? ["the code"] : []), ...(raw?.includes("bench error 404") ? ["the message"] : [])];
    return ctx.pass(`errors.As finds ${err.asTypes[0]} with ${checked.join(", ")}`, evidence);
  },
  redFixtures: [
    {
      id: "string-error",
      describe: "a non-2xx answer becomes a plain string error (errors.New of the message)",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("go/internal/runtime/client.go", "\t\treturn nil, res.StatusCode, apiErr\n", "\t\treturn nil, res.StatusCode, errors.New(apiErr.Error())\n", "return a string error"));
      },
    },
  ],
});

/** Load one script and run one probe call of the role's binding; one probe process per call. */
export async function probeOnce(ctx: RunContext, ready: GoReady, role: RoleBinding, binding: GoBinding, respond: Respond[], call: Partial<GoProbeCall> = {}, delayMs?: number): Promise<GoProbeResult | { error: string }> {
  const server = await ctx.server();
  server.load({ steps: [{ match: role.match, respond, ...(delayMs ? { delayMs } : {}) }] });
  const probed = await goProbe(ctx, ready.mod, ready.scan, [{ id: "p", service: binding.service, method: binding.method, args: probeArgs(binding, role.args.path), baseUrl: server.url, apiKey: "bench-canary-go", maxRetries: 0, ...call }]);
  if (!probed.results?.[0]) return { error: probed.error ?? "the probe printed no result" };
  return probed.results[0];
}

/** A Respond whose JSON body echoes text in its human message fields, the way a server echoes input. */
function withText(respond: Respond, text: string): Respond {
  const body = respond.body && "json" in respond.body && respond.body.json && typeof respond.body.json === "object" ? (respond.body.json as Record<string, unknown>) : {};
  const echo = (node: Record<string, unknown>): Record<string, unknown> => Object.fromEntries(Object.entries(node).map(([key, value]) => [key, /^(message|detail|description|error_description|title)$/i.test(key) && typeof value === "string" ? `invalid key ${text}` : value && typeof value === "object" && !Array.isArray(value) ? echo(value as Record<string, unknown>) : value]));
  return { ...respond, body: { json: { ...echo(body), message: `invalid key ${text}` } } };
}

const SECRET = "bench-canary-SECRET-e2";

export const e2 = defineCriterion({
  id: "go-sdk/E2",
  area: "go-sdk",
  version: 2,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("internal/apierror/apierror.go", 41, "Error returns a status summary safe for logging; LogValue at 71"), ref.stripe("error.go", 475, "redact() sets ClientSecret to REDACTED")],
  applies(ctx) {
    if (!goModule(ctx.subject)) return { na: "the subject has no Go SDK" };
    return errorRole(ctx) ? true : { na: "the API has no get or list operation to call" };
  },
  async run(ctx) {
    const ready = await goReady(ctx);
    if ("unknown" in ready) return ctx.unknown(ready.unknown);
    const role = errorRole(ctx)!;
    const binding = goBindingFor(ctx.subject, role.opKey);
    if (!binding) return ctx.unknown(`the manifest has no Go binding for ${role.opKey}`);
    const result = await probeOnce(ctx, ready, role, binding, [withText(role.error(401), SECRET)], { apiKey: SECRET });
    if ("error" in result) return ctx.unknown(result.error);
    if (result.setup) return ctx.unknown(result.setup);
    if (!result.err) return ctx.fail("a 401 returned no error");
    const err = result.err;
    const where = { "Error() and %v": err.error.includes(SECRET), "%+v": err.plusV.includes(SECRET), slog: err.slog.includes(SECRET), "%#v": err.hashV.includes(SECRET) };
    const evidence: EvidenceRef[] = [{ kind: "result", summary: `the key and the response body both hold a canary; it appears in: ${Object.entries(where).filter(([, hit]) => hit).map(([name]) => name).join(", ") || "none"}` }];
    if (where["Error() and %v"] || where.slog) return ctx.fail(`the secret reaches ${where["Error() and %v"] ? "Error()" : "slog output"} of the error`, evidence);
    if (where["%+v"] || where["%#v"]) return ctx.partial(`Error() and slog are safe, but ${where["%+v"] ? "%+v" : "%#v"} prints the secret`, evidence);
    return ctx.pass("neither the credential nor the response body reaches Error(), %v, %+v, %#v or slog", evidence);
  },
  redFixtures: [
    {
      id: "body-in-error-string",
      describe: "Error() prints the raw response body",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("go/internal/runtime/errors.go", "\tif e.Method != \"\" {\n\t\tb.WriteString(strings.ToUpper(e.Method))", "\tb.WriteString(string(e.Body))\n\tif e.Method != \"\" {\n\t\tb.WriteString(strings.ToUpper(e.Method))", "put the body in Error()"));
      },
    },
  ],
});

const CLASSES: Array<[number, RegExp]> = [
  [400, /BadRequest|InvalidRequest/],
  [401, /Unauthorized|Unauthenticated|Authentication/],
  [403, /Forbidden|PermissionDenied/],
  [404, /NotFound/],
  [409, /Conflict/],
  [422, /Unprocessable|Validation|Invalid/],
  [429, /RateLimit|TooManyRequests/],
  [500, /ServerError|Internal|Server/],
];

// v2: the 429 also carries the rate-limit headers real APIs send with it (X-RateLimit-Remaining: 0 and a
// reset time, as GitHub does), so an SDK that classes a 429 by those headers (go-github's RateLimitError)
// is read the way its API would answer. The bar is unchanged: a helper or a type per status class, and a
// typed Retry-After on the 429.
export const e3 = defineCriterion({
  id: "go-sdk/E3",
  area: "go-sdk",
  version: 3,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.github("github/github.go", 1865, "type RateLimitError struct"), ref.anthropic("api.md", undefined, "RateLimitError, NotFoundError, PermissionError")],
  applies(ctx) {
    if (!goModule(ctx.subject)) return { na: "the subject has no Go SDK" };
    return errorRole(ctx) ? true : { na: "the API has no get or list operation to call" };
  },
  async run(ctx) {
    const ready = await goReady(ctx);
    if ("unknown" in ready) return ctx.unknown(ready.unknown);
    const role = errorRole(ctx)!;
    const binding = goBindingFor(ctx.subject, role.opKey);
    if (!binding) return ctx.unknown(`the manifest has no Go binding for ${role.opKey}`);
    const evidence: EvidenceRef[] = [];
    const missing: string[] = [];
    let retryAfter: string | undefined;
    for (const [status, name] of CLASSES) {
      const respond = role.error(status, status === 429 ? { retryAfterS: 7 } : {});
      const limited: Respond = status === 429 ? { ...respond, headers: { ...(respond.headers ?? {}), "x-ratelimit-limit": "5000", "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 7) } } : respond;
      const result = await probeOnce(ctx, ready, role, binding, [limited]);
      if ("error" in result) return ctx.unknown(result.error);
      if (result.setup) return ctx.unknown(result.setup);
      const err = result.err;
      const hits = err ? [...Object.entries(err.predicates).filter(([, on]) => on).map(([pred]) => pred), ...err.asTypes, err.type] : [];
      const typed = hits.some((hit) => name.test(hit));
      evidence.push({ kind: "result", summary: `${status}: ${typed ? hits.filter((hit) => name.test(hit)).join(", ") : `no typed class (${hits.join(", ") || "no error"})`}` });
      if (!typed) missing.push(String(status));
      if (status === 429 && err) retryAfter = Object.entries(err.fields).find(([field, value]) => /retry/i.test(field) && /^7000ms$|^7s$|^7$/.test(value))?.[1];
    }
    if (retryAfter === undefined) missing.push("a typed Retry-After on 429");
    if (missing.length > 4) return ctx.fail(`statuses are not distinguishable without the string: ${missing.join(", ")}`, evidence);
    if (missing.length) return ctx.partial(`most statuses have a predicate or type; missing: ${missing.join(", ")}`, evidence);
    return ctx.pass("400, 401, 403, 404, 409, 422, 429 and 5xx each have a predicate or type, and a 429 carries a typed Retry-After", evidence);
  },
  redFixtures: [
    {
      id: "no-predicates",
      describe: "the Is* helpers always answer false and the Retry-After field is dropped",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(
          base,
          replaceInFile("go/internal/runtime/errors.go", "\tif errors.As(err, &apiErr) {\n\t\treturn apiErr.Kind\n\t}", "\tif errors.As(err, &apiErr) {\n\t\treturn \"\"\n\t}", "every Is* predicate answers false"),
          replaceInFile("go/internal/runtime/client.go", "\t\tRetryAfter: retryDelayHeader(contract.Retry, res.Header),\n", "\t\tRetryAfter: 0,\n", "drop RetryAfter"),
        );
      },
    },
  ],
});

export const e4 = defineCriterion({
  id: "go-sdk/E4",
  area: "go-sdk",
  version: 3,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("README.md", 981, "transport failures are returned unwrapped: *url.Error wrapping *net.OpError")],
  applies(ctx) {
    if (!goModule(ctx.subject)) return { na: "the subject has no Go SDK" };
    return errorRole(ctx) ? true : { na: "the API has no get or list operation to call" };
  },
  async run(ctx) {
    const ready = await goReady(ctx);
    if ("unknown" in ready) return ctx.unknown(ready.unknown);
    const role = errorRole(ctx)!;
    const binding = goBindingFor(ctx.subject, role.opKey);
    if (!binding) return ctx.unknown(`the manifest has no Go binding for ${role.opKey}`);
    const refused = await probeOnce(ctx, ready, role, binding, [role.ok()], { baseUrl: "http://127.0.0.1:9" });
    if ("error" in refused) return ctx.unknown(refused.error);
    if (refused.setup) return ctx.unknown(`the probe could not build the client: ${refused.setup}`);
    const cancelled = await probeOnce(ctx, ready, role, binding, [role.ok()], { cancelAfterMs: 200 }, 3_000);
    if ("error" in cancelled) return ctx.unknown(cancelled.error);
    if (cancelled.setup) return ctx.unknown(`the probe could not build the client: ${cancelled.setup}`);
    const evidence: EvidenceRef[] = [
      { kind: "result", summary: `refused connection: ${refused.err ? `${refused.err.type}, chain ${refused.err.chain.join(" < ")}, errors.As API types ${refused.err.asTypes.join(", ") || "none"}` : "no error"}` },
      { kind: "result", summary: `cancel 200 ms into a 3 s stall: after ${cancelled.elapsedMs} ms, ${cancelled.err ? `errors.Is(context.Canceled) ${cancelled.err.isCanceled}` : "no error"}` },
    ];
    const problems: string[] = [];
    if (!refused.err) problems.push("a refused connection returned no error");
    else if (refused.err.asTypes.length) problems.push(`a refused connection is reported as ${refused.err.asTypes[0]}, the API error type`);
    if (!cancelled.err?.isCanceled) problems.push("a cancelled call does not match context.Canceled");
    if (problems.length === 2) return ctx.fail(problems.join("; "), evidence);
    if (problems.length) return ctx.partial(problems.join("; "), evidence);
    return ctx.pass("a transport failure is not the API error type, and a cancelled call matches errors.Is(context.Canceled)", evidence);
  },
  redFixtures: [
    {
      id: "transport-as-api-error",
      describe: "transport failures come back as an APIError with status 0 and lose their cause",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("go/option.go", "type APIError = runtime.APIError\n", "type APIError struct {\n\tMethod string\n\tRoute  string\n}\n\n// Error implements error.\nfunc (e *APIError) Error() string { return e.Method + \" \" + e.Route }\n", "a package APIError with no status and no cause"),
          replaceInFile("go/client.go", "\top, in = bodyless(op, in)\n\treturn c.runtime.Call(ctx, op, in, out, opts...)\n", "\top, in = bodyless(op, in)\n\terr := c.runtime.Call(ctx, op, in, out, opts...)\n\tif kind := runtime.KindOf(err); kind == runtime.KindConnection || kind == runtime.KindTimeout || kind == runtime.KindAborted {\n\t\treturn &APIError{Method: op.Method, Route: op.Path}\n\t}\n\treturn err\n", "wrap transport errors as APIError"));
      },
    },
  ],
});

export const criteria = [e1, e2, e3, e4];
