// docs error rows, measured by making every shipped SDK fail against the recording server and
// reading the error the way a caller does: E2 (status, request id from either common header, API
// error code, headers and parsed body on the error, and the request id in its message), E3 (a 422's
// field reaches the caller as a typed field, and the CLI prints it), E4 (the credential never shows
// up in the error's message, repr, JSON or fields, nor in debug logs).
import { defineCriterion, type ApplyContext } from "../../core/criterion.js";
import { replaceInFile } from "../../core/mutation.js";
import type { RoleBinding } from "../../core/roles.js";
import type { EvidenceRef } from "../../core/types.js";
import type { Respond, TypedError } from "../../../src/wirekit/index.js";
import { argvFor, cliBindingFor, runCli } from "../cli/support.js";
import { goBindingFor, goProbe, goReady, probeArgs } from "../go-sdk/support.js";
import { pyBinding, pyWorker, runProbe } from "../py-sdk/support.js";
import { credentialOptions, envNames, jsonBody, LABEL, scriptOf, sdkTargets, tryWorker, tsBinding, tsProbe, tsProbeWorker, withHeaders, type TsProbeReport } from "./probe.js";
import { ref } from "./refs.js";

const ID_HEADERS = ["x-request-id", "request-id"] as const;
const FIELD = "bench_field_name";
const RAW_KEYS = new Set(["body", "error", "raw", "data", "response", "headers", "message", "stack", "cause", "json", "rawBody", "responseBody"]);

/** The value of the API error's own code field in a body, when it has one. */
function codeIn(body: unknown): string | undefined {
  if (!body || typeof body !== "object") return undefined;
  const record = body as Record<string, unknown>;
  const nested = record.error && typeof record.error === "object" ? (record.error as Record<string, unknown>) : record;
  for (const key of ["code", "type", "error_code"]) if (typeof nested[key] === "string" && nested[key]) return nested[key] as string;
  return undefined;
}

function errorRole(ctx: ApplyContext): RoleBinding | undefined {
  return ctx.role("get") ?? ctx.role("list");
}

interface IdRead {
  header: string;
  want: string;
  status?: number;
  requestId?: string;
  inMessage: boolean;
  code?: string;
  hasHeaders?: boolean;
  hasBody?: boolean;
}

export const e2 = defineCriterion({
  id: "docs/E2",
  area: "docs",
  version: 1,
  owner: 9,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.stripe("src/Error.ts", 141, "requestId, code, doc_url, param on the error"), ref.openai("README.md", 464, "Request IDs")],
  applies(ctx) {
    if (!sdkTargets(ctx).length) return { na: "the subject ships no SDK" };
    return errorRole(ctx) ? true : { na: "the API has no get or list operation to fail" };
  },
  async run(ctx) {
    const role = errorRole(ctx)!;
    const evidence: EvidenceRef[] = [];
    const hard: string[] = [];
    const soft: string[] = [];
    let ran = 0;
    for (const target of sdkTargets(ctx)) {
      const reads: IdRead[] = [];
      const binding = target === "ts" ? tsBinding(ctx.subject, role.opKey) : undefined;
      const probe = binding ? await tsProbeWorker(ctx, { "probe:error": { kind: "call", binding } }) : undefined;
      const host = binding ? undefined : await tryWorker(ctx, target);
      if ((probe && "error" in probe) || (host && "error" in host)) {
        evidence.push({ kind: "result", summary: `${LABEL[target]}: host did not start (${probe && "error" in probe ? probe.error : host && "error" in host ? host.error : ""})` });
        continue;
      }
      let wantCode: string | undefined;
      for (const header of ID_HEADERS) {
        const id = `req_docs_e2_${header.replace(/\W/g, "")}`;
        const respond: Respond = withHeaders(role.error(404, { requestId: id }), { [header]: id }, ID_HEADERS);
        wantCode ??= codeIn(jsonBody(respond));
        if (probe && !("error" in probe)) {
          const result = await tsProbe(probe, "probe:error", role.args, { script: scriptOf(role, [respond]), options: { maxRetries: 0 } });
          const report: TsProbeReport | undefined = result.report;
          const code = report?.code !== undefined && report.code !== null ? String(report.code) : Object.values(report?.fields ?? {}).some((value) => wantCode && (value === wantCode || value === JSON.stringify(wantCode))) ? wantCode : undefined;
          reads.push({ header, want: id, ...(report?.status !== undefined ? { status: report.status } : {}), ...(report?.requestId ? { requestId: String(report.requestId) } : {}), inMessage: Boolean(report && `${report.message} ${report.string}`.includes(id)), ...(code ? { code } : {}), hasHeaders: Boolean(report?.hasHeaders), hasBody: Boolean(report?.hasBody) });
        } else if (host && !("error" in host)) {
          const result = await host.call(role.opKey, role.args, "call", { script: scriptOf(role, [respond]), options: { maxRetries: 0 } });
          const error: TypedError | undefined = result.outcome.kind === "error" ? result.outcome.error : undefined;
          reads.push({ header, want: id, ...(error?.status !== undefined ? { status: error.status } : {}), ...(error?.requestId ? { requestId: error.requestId } : {}), inMessage: Boolean(error?.message.includes(id)), ...(error?.code ? { code: error.code } : {}), hasBody: Boolean(error?.bodyBase64) });
        }
      }
      if (!reads.length) continue;
      ran += 1;
      const x = reads[0];
      evidence.push({ kind: "result", summary: `${LABEL[target]}: ${reads.map((read) => `${read.header} -> status ${read.status ?? "none"}, requestId ${read.requestId ?? "none"}, in message ${read.inMessage}`).join("; ")}; code ${x?.code ?? "none"}${wantCode ? ` (body says ${wantCode})` : ""}${x?.hasHeaders !== undefined ? `, headers ${x.hasHeaders}` : ""}, body ${x?.hasBody}` });
      if (!x || x.status !== 404) hard.push(`${LABEL[target]}: the error does not carry the HTTP status`);
      const anyId = reads.some((read) => read.requestId === read.want);
      if (!anyId) hard.push(`${LABEL[target]}: the error does not carry the request id from x-request-id or request-id`);
      else {
        const missed = reads.filter((read) => read.requestId !== read.want).map((read) => read.header);
        if (missed.length) soft.push(`${LABEL[target]}: the request id is not read from ${missed.join(", ")}`);
        if (!reads.some((read) => read.inMessage)) soft.push(`${LABEL[target]}: the error message does not include the request id`);
      }
      if (wantCode && x?.code !== wantCode) soft.push(`${LABEL[target]}: the API error code is not on the error`);
      if (x && !x.hasBody) soft.push(`${LABEL[target]}: the parsed body is not on the error`);
      if (x?.hasHeaders === false) soft.push(`${LABEL[target]}: the response headers are not on the error`);
    }
    if (!ran) return ctx.unknown("no SDK host could start", evidence);
    if (hard.length) return ctx.fail([...hard, ...soft].join("; "), evidence);
    if (soft.length) return ctx.partial(soft.join("; "), evidence);
    return ctx.pass("every shipped SDK error carries status, request id (x-request-id and request-id), code, headers and body, and its message names the request id", evidence);
  },
  redFixtures: [
    {
      id: "request-id-dropped",
      describe: "the TS SDK never reads a request id header",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("dist/sdk/core/errors.mjs", "export function requestIdFrom(headers) {\n", "export function requestIdFrom(headers) {\n    return undefined;\n", "requestIdFrom returns nothing"));
      },
    },
  ],
});

/** A 422 in the API's own error shape with one field's problem in the common detail shapes. */
function fieldError(role: RoleBinding): Respond {
  const respond = role.error(422, { requestId: "req_docs_e3" });
  const body = structuredClone(jsonBody(respond) ?? {}) as Record<string, unknown>;
  const detail = { field: FIELD, param: FIELD, pointer: `/${FIELD}`, message: `${FIELD} is required`, reason: "is required" };
  const nested = body.error && typeof body.error === "object" && !Array.isArray(body.error) ? (body.error as Record<string, unknown>) : undefined;
  for (const target of [body, ...(nested ? [nested] : [])]) {
    target.param = FIELD;
    target.errors = [detail];
  }
  body["invalid-params"] = [{ name: FIELD, reason: "is required" }];
  return { ...respond, body: { json: body } };
}

function mentions(value: unknown): boolean {
  return typeof value === "string" ? value.includes(FIELD) : JSON.stringify(value ?? null).includes(FIELD);
}

export const e3 = defineCriterion({
  id: "docs/E3",
  area: "docs",
  version: 1,
  owner: 9,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.stripe("src/Error.ts", 177, "param on the error"), ref.stripe("src/Error.ts", 165, "doc_url")],
  applies(ctx) {
    if (!sdkTargets(ctx).length && !ctx.subject.manifest?.packages.cli) return { na: "the subject ships no SDK or CLI" };
    return errorRole(ctx) ? true : { na: "the API has no get or list operation to fail" };
  },
  async run(ctx) {
    // The SDK maps a 422 the same whatever the method, so the get (or list) role carries it.
    const role = errorRole(ctx)!;
    const respond = fieldError(role);
    const evidence: EvidenceRef[] = [];
    const typed: string[] = [];
    const bodyOnly: string[] = [];
    const lost: string[] = [];
    for (const target of sdkTargets(ctx)) {
      if (target === "ts") {
        const binding = tsBinding(ctx.subject, role.opKey);
        const worker = binding ? await tsProbeWorker(ctx, { "probe:e3": { kind: "call", binding } }) : undefined;
        if (!worker || "error" in worker) continue;
        const { report } = await tsProbe(worker, "probe:e3", role.args, { script: scriptOf(role, [respond]), options: { maxRetries: 0 } });
        if (!report) continue;
        const fields = Object.entries(report.fields ?? {}).filter(([key, value]) => !RAW_KEYS.has(key) && mentions(value)).map(([key]) => key);
        const inBody = Object.entries(report.fields ?? {}).some(([key, value]) => RAW_KEYS.has(key) && key !== "message" && mentions(value));
        evidence.push({ kind: "result", summary: `TypeScript: ${report.name} with the field in ${fields.length ? fields.join(", ") : "no typed property"}${inBody ? "; it is in the parsed body" : ""}` });
        (fields.length ? typed : inBody ? bodyOnly : lost).push("TypeScript");
      } else if (target === "python") {
        const binding = pyBinding(ctx, role.opKey);
        if (!binding) continue;
        try {
          const worker = await pyWorker(ctx, { probes: { "probe:e3": { kind: "call", binding } } });
          const { report } = await runProbe(worker, "probe:e3", role.args, { script: scriptOf(role, [respond]), options: { maxRetries: 0 } });
          if (!report) continue;
          const attrs = report.attrs ?? {};
          const fields = Object.entries(attrs).filter(([key, value]) => !["body", "headers", "message", "response", "request"].includes(key) && mentions(value)).map(([key]) => key);
          const inBody = mentions(attrs.body);
          evidence.push({ kind: "result", summary: `Python: ${report.name} with the field in ${fields.length ? fields.join(", ") : "no typed attribute"}${inBody ? "; it is in the parsed body" : ""}` });
          (fields.length ? typed : inBody ? bodyOnly : lost).push("Python");
        } catch (error) {
          evidence.push({ kind: "result", summary: `Python: host did not start (${error instanceof Error ? error.message.split("\n")[0] : String(error)})` });
        }
      } else {
        const binding = goBindingFor(ctx.subject, role.opKey);
        const ready = binding ? await goReady(ctx) : undefined;
        if (!binding || !ready || "unknown" in ready) {
          evidence.push({ kind: "result", summary: `Go: not measured (${ready && "unknown" in ready ? ready.unknown : "no Go binding"})` });
          continue;
        }
        const server = await ctx.server();
        server.load(scriptOf(role, [respond]));
        const probed = await goProbe(ctx, ready.mod, ready.scan, [{ id: "e3", service: binding.service, method: binding.method, args: probeArgs(binding, role.args.path), baseUrl: server.url, apiKey: "bench-canary-e3", maxRetries: 0 }]);
        const err = probed.results?.[0]?.err;
        if (!err) {
          evidence.push({ kind: "result", summary: `Go: not measured (${probed.error ?? probed.results?.[0]?.setup ?? "the call returned no error"})` });
          continue;
        }
        const fields = Object.entries(err.fields).filter(([key, value]) => !/^(body|raw|rawbody|message|response|header|headers)$/i.test(key) && value.includes(FIELD)).map(([key]) => key);
        const elsewhere = Object.entries(err.fields).some(([key, value]) => /body|raw|message/i.test(key) && value.includes(FIELD)) || err.error.includes(FIELD);
        evidence.push({ kind: "result", summary: `Go: ${err.type} with the field in ${fields.length ? fields.join(", ") : "no typed field"}${elsewhere ? "; it is in the body or Error() text" : ""}` });
        (fields.length ? typed : elsewhere ? bodyOnly : lost).push("Go");
      }
    }
    const cli = cliBindingFor(ctx.subject, role.opKey);
    let cliShows: boolean | undefined;
    if (cli) {
      const run = await runCli(ctx, argvFor(cli, role.args), { script: scriptOf(role, [respond]) }).catch(() => undefined);
      if (run) {
        cliShows = `${run.stdout}\n${run.stderr}`.includes(FIELD);
        evidence.push({ kind: "exit", summary: `CLI ${run.line.slice(0, 80)}: exit ${run.exit}, the field ${cliShows ? "is printed" : "is not printed"}` });
      }
    }
    if (!typed.length && !bodyOnly.length && !lost.length && cliShows === undefined) return ctx.unknown("no SDK or CLI could be driven", evidence);
    if (lost.length || cliShows === false) return ctx.fail(`a 422's field does not reach the caller: ${[...lost.map((name) => `${name} drops it`), ...(cliShows === false ? ["the CLI does not print it"] : [])].join("; ")}`, evidence);
    if (bodyOnly.length) return ctx.partial(`${bodyOnly.join(", ")}: the field is only in the raw body or message, with no typed field`, evidence);
    return ctx.pass(`a 422's field reaches the caller as a typed field in every shipped SDK${cliShows ? ", and the CLI prints it" : ""}`, evidence);
  },
  redFixtures: [
    {
      id: "field-dropped",
      describe: "the TS errors drop both the param and the parsed body",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(
          base,
          replaceInFile("dist/sdk/core/errors.mjs", "err.param = errorParam(body);", "err.param = undefined;", "no param on the error"),
          replaceInFile("dist/sdk/core/errors.mjs", "body: redactBody(body), headers", "body: undefined, headers", "no body on the error"),
          replaceInFile("dist/sdk/core/errors.mjs", "super(apiErrorMessage(status, redactBody(body), requestId));", "super(apiErrorMessage(status, undefined, requestId));", "no body in the message"),
        );
      },
    },
  ],
});

export const e4 = defineCriterion({
  id: "docs/E4",
  area: "docs",
  version: 1,
  owner: 9,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("README.md", 633, "logging redacts credentials"), ref.stripe("src/Error.ts", 134, "errors carry no request credentials")],
  applies(ctx) {
    if (!sdkTargets(ctx).length) return { na: "the subject ships no SDK" };
    return errorRole(ctx) ? true : { na: "the API has no get or list operation to fail" };
  },
  async run(ctx) {
    const role = errorRole(ctx)!;
    const canary = "bench-docs-e4-secret-7f3a";
    const evidence: EvidenceRef[] = [];
    const leaks: string[] = [];
    let ran = 0;
    const failures: Respond[] = [role.error(401, { requestId: "req_e4_401" }), role.error(500, { requestId: "req_e4_500" })];
    for (const target of sdkTargets(ctx)) {
      if (target === "ts") {
        const binding = tsBinding(ctx.subject, role.opKey);
        if (!binding) continue;
        const credName = credentialOptions(ctx, "ts")[0] ?? "apiKey";
        const { credential } = envNames(ctx.subject, "ts");
        const logEnv = credential ? `${credential.replace(/_(API_KEY|TOKEN|KEY|SECRET|ACCESS_TOKEN|AUTH_TOKEN)$/, "")}_LOG` : undefined;
        const worker = await tsProbeWorker(ctx, { "probe:e4": { kind: "call", binding }, "probe:e4log": { kind: "logs", binding, ...(logEnv ? { env: { [logEnv]: "debug" } } : {}) } }, { credentials: { [credName]: canary } });
        if ("error" in worker) continue;
        ran += 1;
        const places: string[] = [];
        for (const respond of failures) {
          const { report } = await tsProbe(worker, "probe:e4", role.args, { script: scriptOf(role, [respond]), options: { maxRetries: 0 } });
          for (const [where, text] of Object.entries({ message: report?.message, String: report?.string, inspect: report?.inspect, JSON: report?.json, fields: JSON.stringify(report?.fields ?? {}) })) if (text?.includes(canary)) places.push(`${respond.status} ${where}`);
        }
        const logged = await tsProbe(worker, "probe:e4log", role.args, { script: scriptOf(role, [{ status: 503 }, role.ok()]) });
        const logLines = logged.report?.logs ?? [];
        if (logLines.some((line) => line.includes(canary))) places.push("debug log");
        const sent = logged.wire.some((exchange) => exchange.request.headers.some(([, value]) => value.includes(canary)));
        evidence.push({ kind: "result", summary: `TypeScript: credential ${sent ? "sent" : "not seen on the wire"}; leaks in ${places.length ? places.join(", ") : "nothing"} (401, 500 errors; ${logLines.length} log lines${logEnv ? ` with ${logEnv}=debug` : ""})` });
        if (places.length) leaks.push(`TypeScript: ${places.join(", ")}`);
      } else if (target === "python") {
        const binding = pyBinding(ctx, role.opKey);
        if (!binding) continue;
        const credName = credentialOptions(ctx, "python")[0] ?? "api_key";
        try {
          const worker = await pyWorker(ctx, { probes: { "probe:e4": { kind: "call", binding, logs: true } } }, { credentials: { [credName]: canary } });
          ran += 1;
          const places: string[] = [];
          for (const respond of [...failures, { status: 503 } as Respond]) {
            const { report } = await runProbe(worker, "probe:e4", role.args, { script: scriptOf(role, [respond]), options: { maxRetries: 0 } });
            for (const [where, text] of Object.entries({ str: report?.str, repr: report?.repr, attrs: JSON.stringify(report?.attrs ?? {}), logs: (report?.logs ?? []).join("\n") })) if (text?.includes(canary)) places.push(`${respond.status} ${where}`);
          }
          evidence.push({ kind: "result", summary: `Python: leaks in ${places.length ? places.join(", ") : "nothing"} (str, repr, attributes, DEBUG log records)` });
          if (places.length) leaks.push(`Python: ${places.join(", ")}`);
        } catch (error) {
          evidence.push({ kind: "result", summary: `Python: host did not start (${error instanceof Error ? error.message.split("\n")[0] : String(error)})` });
        }
      } else {
        const credName = credentialOptions(ctx, "go")[0] ?? "apiKey";
        const worker = await tryWorker(ctx, "go", { credentials: { [credName]: canary } });
        if ("error" in worker) continue;
        ran += 1;
        const places: string[] = [];
        for (const respond of failures) {
          const result = await worker.call(role.opKey, role.args, "call", { script: scriptOf(role, [respond]), options: { maxRetries: 0 } });
          if (result.outcome.kind === "error" && result.outcome.error.message.includes(canary)) places.push(`${respond.status} Error()`);
        }
        evidence.push({ kind: "result", summary: `Go: leaks in ${places.length ? places.join(", ") : "nothing"} (Error())` });
        if (places.length) leaks.push(`Go: ${places.join(", ")}`);
      }
    }
    if (!ran) return ctx.unknown("no SDK host could start", evidence);
    if (leaks.length) return ctx.fail(`the credential reaches ${leaks.join("; ")}`, evidence);
    return ctx.pass("the credential reaches no error message, repr, JSON form, error field or debug log in any shipped SDK", evidence);
  },
  redFixtures: [
    {
      id: "auth-on-error",
      describe: "the TS SDK attaches the request headers, Authorization included, to every API error",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("dist/sdk/core/client.mjs", "last = errorFromStatus(response.status, parsed, requestId, responseHeaders);", "last = errorFromStatus(response.status, parsed, requestId, responseHeaders); last.requestHeaders = { ...headers };", "keep the request headers on the error"));
      },
    },
  ],
});

export const errorCriteria = [e2, e3, e4];
