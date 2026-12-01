// ts-sdk error rows beyond E1: E2 the error payload is complete and machine-usable (status and server
// text in the message, the request id from the header the API uses, a retryable flag, a JSON form);
// E3 error identity survives two copies of the SDK (the CJS build next to the ESM one).
import { existsSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { OpBinding } from "../../../src/wirekit/index.js";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import { replaceInFile } from "../../core/mutation.js";
import type { EvidenceRef, Subject } from "../../core/types.js";
import { tsBinding, tsProbe, tsWorker } from "./probe.js";
import { ref } from "./refs.js";
import { constructPrelude, packageBuilds, tsPackage } from "./support.js";

function callRole(ctx: Pick<RunContext, "role">) {
  return ctx.role("get") ?? ctx.role("list");
}

function stringLeaves(node: unknown, out: string[] = []): string[] {
  if (typeof node === "string" && node.length >= 3) out.push(node);
  else if (node && typeof node === "object") for (const value of Object.values(node as Record<string, unknown>)) stringLeaves(value, out);
  return out;
}

export const e2 = defineCriterion({
  id: "ts-sdk/E2",
  area: "ts-sdk",
  // v3: red fixtures retargeted at the native runtime and kit layout of PR 6; run() unchanged.
  version: 3,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [
    ref.openai("src/core/error.ts", 11, "status, headers, error, code, param, type, requestID"),
    ref.vercelAi("packages/provider/src/errors/api-call-error.ts", 28, "isRetryable from 408, 409, 429, 5xx"),
  ],
  applies(ctx) {
    if (!ctx.has("ts")) return { na: "the subject has no TypeScript SDK" };
    return callRole(ctx) ? true : { na: "the API has no get or list operation to call" };
  },
  async run(ctx) {
    const role = callRole(ctx)!;
    const binding = tsBinding(ctx.subject, role.opKey);
    if (!binding) return ctx.unknown(`the manifest has no TypeScript binding for ${role.opKey}`);
    const worker = await tsWorker(ctx, { probes: { "probe:call": { binding } } });
    const evidence: EvidenceRef[] = [];
    const notFound = role.error(404);
    const body = (notFound.body as { json?: unknown } | undefined)?.json;
    // Only the request-id header (no x-request-id), as several APIs send it.
    const onlyRequestId = { ...notFound, headers: { ...(notFound.headers ?? {}), "request-id": "req_e2_only" } };
    const one = await tsProbe(worker, "probe:call", role.args, { script: { steps: [{ match: role.match, respond: [onlyRequestId] }] }, options: { maxRetries: 0 } });
    if (!one.report) return ctx.unknown(`the probe did not run: ${one.failure}`);
    if (one.report.ok) return ctx.fail("a 404 did not throw", evidence);
    const message = one.report.message ?? "";
    evidence.push({ kind: "result", summary: `404: ${one.report.name}: ${JSON.stringify(message.slice(0, 120))}; requestId ${JSON.stringify(one.report.requestId ?? null)}; retryable ${String(one.report.retryable)}; JSON ${String(one.report.stringified ?? "").slice(0, 160)}` });
    if (!message.includes("404")) return ctx.fail(`the error message does not carry the status: ${JSON.stringify(message.slice(0, 100))}`, evidence);
    const gaps: string[] = [];
    const leaves = stringLeaves(body);
    if (leaves.length && !leaves.some((leaf) => message.includes(leaf))) gaps.push("the message drops the server's text");
    // v2: the API's request-id header is not declared to bench, so the id may come from request-id or
    // x-request-id (openai-node reads x-request-id, the header its API sends; the gold control caught v1
    // asking for request-id alone).
    let idReport = one.report;
    let idValue = "req_e2_only";
    if (one.report.requestId !== "req_e2_only") {
      const onlyX = { ...notFound, headers: { ...(notFound.headers ?? {}), "x-request-id": "req_e2_x" } };
      const two = await tsProbe(worker, "probe:call", role.args, { script: { steps: [{ match: role.match, respond: [onlyX] }] }, options: { maxRetries: 0 } });
      evidence.push({ kind: "result", summary: `x-request-id alone: requestId ${JSON.stringify(two.report?.requestId ?? null)}` });
      if (two.report?.requestId === "req_e2_x") {
        idReport = two.report;
        idValue = "req_e2_x";
      } else gaps.push("the request id is read from neither a request-id nor an x-request-id header");
    }
    const unavailable = await tsProbe(worker, "probe:call", role.args, { script: { steps: [{ match: role.match, respond: [role.error(503)] }] }, options: { maxRetries: 0 } });
    const bad = await tsProbe(worker, "probe:call", role.args, { script: { steps: [{ match: role.match, respond: [role.error(400)] }] }, options: { maxRetries: 0 } });
    evidence.push({ kind: "result", summary: `retryable: 503 ${String(unavailable.report?.retryable)}, 400 ${String(bad.report?.retryable)}` });
    if (unavailable.report?.retryable !== true || bad.report?.retryable !== false) gaps.push("no retryable flag that is true on 503 and false on 400");
    const json = idReport.stringified ?? "";
    if (!json.includes("404") || !json.includes(idValue)) gaps.push("JSON.stringify(error) does not show the status and request id");
    const code = body && typeof body === "object" ? ((body as { code?: unknown; error?: { code?: unknown } }).code ?? (body as { error?: { code?: unknown } }).error?.code) : undefined;
    if (typeof code === "string" && one.report.code !== code) gaps.push(`the body's code ${code} is not on error.code`);
    if (gaps.length) return ctx.partial(`the message carries the status; ${gaps.join("; ")}`, evidence);
    return ctx.pass(`status and server text in the message, the request id from ${idValue === "req_e2_x" ? "x-request-id" : "request-id"}, a retryable flag, and a JSON form`, evidence);
  },
  redFixtures: [
    {
      id: "message-without-status",
      describe: "the error message drops the status",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("dist/sdk/core/errors.mjs", "const head = code ? `${status} ${code}` : String(status);", 'const head = code ? `${code}` : "error";', "the message drops the status"));
      },
    },
  ],
});

/**
 * The build of the package the host does not load: the CJS build when the host loads the ESM entry
 * (openai-node, Lockstep kits), the ESM build when it loads the CJS one (stripe-node). v2: read from
 * the exports conditions (exports["."] or exports itself), not from exports["."].require alone.
 */
function otherBuild(subject: Subject): { path: string; kind: "cjs" | "esm" } | undefined {
  const pkg = tsPackage(subject);
  const builds = packageBuilds(subject);
  if (!pkg || !builds?.esm || !builds.cjs) return undefined;
  const loaded = realpathSync(pkg.entry);
  if (existsSync(builds.cjs) && realpathSync(builds.cjs) !== loaded && existsSync(builds.esm) && realpathSync(builds.esm) === loaded) return { path: builds.cjs, kind: "cjs" };
  if (existsSync(builds.esm) && realpathSync(builds.esm) !== loaded && existsSync(builds.cjs) && realpathSync(builds.cjs) === loaded) return { path: builds.esm, kind: "esm" };
  return undefined;
}

function dualAdapter(scratch: string, other: { path: string; kind: "cjs" | "esm" }, subject: Subject, binding: OpBinding): string {
  const path = join(scratch, "dual-adapter.mjs");
  writeFileSync(
    path,
    `// bench ts-sdk/E3: one call through the client the host loads, one through the package's other build, compared by class
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
${constructPrelude(subject)}
const BINDING = ${JSON.stringify(binding)};
let saved;
export function construct(ctx) {
  saved = ctx;
  return benchConstruct(ctx);
}
async function failure(client, args) {
  let owner; let fn = client;
  for (const key of BINDING.path) { owner = fn; fn = fn == null ? undefined : fn[key]; }
  const values = BINDING.args.map((slot) => slot.slot === "path" ? args.path[slot.name] : args[slot.slot]);
  try { await fn.apply(owner, [...values, { maxRetries: 0 }]); return undefined; } catch (error) { return error; }
}
function sdkClasses(error) {
  const out = [];
  let proto = Object.getPrototypeOf(error);
  while (proto && proto !== Error.prototype && proto !== Object.prototype) { out.push(proto.constructor); proto = Object.getPrototypeOf(proto); }
  return out;
}
export async function invoke(ctx) {
  const otherModule = ${JSON.stringify(other.kind)} === "cjs" ? createRequire(import.meta.url)(${JSON.stringify(other.path)}) : await import(pathToFileURL(${JSON.stringify(other.path)}).href);
  const otherClient = benchConstruct({ ...saved, module: otherModule });
  const fromEsm = await failure(ctx.client, ctx.args);
  const fromCjs = await failure(otherClient, ctx.args);
  if (!fromEsm || !fromCjs) return { ran: false };
  const classes = sdkClasses(fromEsm);
  const base = classes[classes.length - 1];
  const own = classes[0];
  return {
    ran: true,
    esm: own.name,
    cjs: fromCjs.constructor.name,
    base: base.name,
    instanceofBase: fromCjs instanceof base,
    instanceofOwn: fromCjs instanceof own,
    isInstanceBase: typeof base.isInstance === "function" ? Boolean(base.isInstance(fromCjs)) : null,
    isInstanceOwn: typeof own.isInstance === "function" ? Boolean(own.isInstance(fromCjs)) : null,
  };
}
`,
  );
  return path;
}

export const e3 = defineCriterion({
  id: "ts-sdk/E3",
  area: "ts-sdk",
  // v2: the second copy is whichever build the host does not load, read from the exports conditions
  // (stripe-node's exports have no "." key and the host loads its CJS build), and both clients are built
  // as the subject is built (constructPrelude). v1 said not-applicable on stripe-node.
  version: 2,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [
    ref.vercelAi("packages/provider/src/errors/ai-sdk-error.ts", 5, "Symbol.for brand plus static isInstance"),
    ref.smithy("packages/core/src/submodules/client/smithy-client/exceptions.ts", 61, "static [Symbol.hasInstance]"),
  ],
  applies(ctx) {
    if (!ctx.has("ts")) return { na: "the subject has no TypeScript SDK" };
    if (!callRole(ctx)) return { na: "the API has no get or list operation to call" };
    return otherBuild(ctx.subject) ? true : { na: "the package ships one module format only, so there is no second copy" };
  },
  async run(ctx) {
    const role = callRole(ctx)!;
    const binding = tsBinding(ctx.subject, role.opKey);
    const other = otherBuild(ctx.subject)!;
    if (!binding) return ctx.unknown(`the manifest has no TypeScript binding for ${role.opKey}`);
    const adapter = dualAdapter(ctx.scratch, other, ctx.subject, binding);
    const worker = await ctx.worker("ts", { adapter, bindings: { "probe:dual": { kind: "adapter" } } });
    const result = await worker.call("probe:dual", role.args, "call", { script: { steps: [{ match: role.match, respond: [role.error(404, { requestId: "req_e3" })] }] } });
    if (result.outcome.kind !== "value") return ctx.unknown(`the dual-package probe failed: ${result.outcome.error.message.slice(0, 200)}`);
    const report = result.outcome.value as { ran: boolean; esm: string; cjs: string; base: string; instanceofBase: boolean; instanceofOwn: boolean; isInstanceBase: boolean | null; isInstanceOwn: boolean | null };
    if (!report.ran) return ctx.unknown("one of the two builds did not throw on a 404");
    const evidence: EvidenceRef[] = [{ kind: "result", summary: `CJS ${report.cjs} vs ESM ${report.esm} (base ${report.base}): instanceof ${report.instanceofOwn}/${report.instanceofBase}, isInstance ${String(report.isInstanceOwn)}/${String(report.isInstanceBase)}` }];
    if (report.instanceofBase && report.instanceofOwn) return ctx.pass(`an error from the CJS build is instanceof the ESM ${report.esm} and ${report.base}`, evidence);
    if (report.isInstanceBase && report.isInstanceOwn) return ctx.pass(`instanceof fails across the builds, but static isInstance recognizes the CJS error as ESM ${report.esm} and ${report.base}`, evidence);
    if (report.isInstanceBase || report.instanceofBase) return ctx.partial(`the CJS error is recognized as the ESM base ${report.base} but not as ${report.esm}`, evidence);
    return ctx.fail(`an error thrown by the CJS build is not recognized by the ESM classes (no instanceof, no isInstance)`, evidence);
  },
  redFixtures: [
    {
      id: "no-cross-copy-identity",
      describe: "the cross-copy brand check is gone from isInstance",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(
          base,
          replaceInFile("dist/sdk/core/errors.mjs", "return Array.isArray(lineage) && lineage.includes(this.name);", "return false && Array.isArray(lineage) && lineage.includes(this.name);", "isInstance ignores the shared brand (ESM)"),
        );
      },
    },
  ],
});
