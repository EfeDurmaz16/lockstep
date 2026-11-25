// py-sdk rows about what a failure says: E3 the declared error body is parsed onto the exception as
// typed attributes and every method's docstring has a Raises section for its documented statuses; G2
// failures explain themselves (a stable machine code, a human message, a fix hint: which env var for a
// missing credential, which key for a 401, which parameter for a repeated cursor). Every error is
// scripted on the recording server and read through the probe adapter.
import { WirekitError } from "../../../src/wirekit/index.js";
import type { OwnedRunContext } from "../../core/context.js";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import { replaceInFile, replaceInFiles, writeFile } from "../../core/mutation.js";
import type { EvidenceRef } from "../../core/types.js";
import { credentialCandidates } from "../../facts/credential-env.js";
import { NO_EGRESS } from "./auth.js";
import { ref } from "./refs.js";
import { roleWhere, type RoleBinding } from "../../core/roles.js";
import { boundMethods, docSection, documentedErrorStatuses, methodDocs, pagedArgs, pyBinding, pyPackage, pyWorker, rawSpecOperation, rawSpecOperations, readText, repeatScript, respondJson, runProbe, type PyBinding, type PyReport } from "./support.js";
import { join } from "node:path";

const NOTEBOOK = "file:bench/criteria/py-sdk/red/notebook.yaml";
const BUILTIN = new Set(["Exception", "BaseException", "RuntimeError", "ValueError", "TypeError", "OSError", "IOError", "KeyError", "LookupError", "AttributeError", "object"]);

function callRole(ctx: Pick<RunContext, "role">) {
  return ctx.role("get") ?? ctx.role("list");
}

/** String leaves of a JSON body (length 3 or more), with their dotted paths. */
function stringLeaves(node: unknown, skip: Set<string>, path: string[] = []): Array<[string, string]> {
  if (typeof node === "string") return node.length >= 3 && !skip.has(node) ? [[path.join("."), node]] : [];
  if (Array.isArray(node)) return [];
  if (node && typeof node === "object") return Object.entries(node as Record<string, unknown>).flatMap(([key, value]) => stringLeaves(value, skip, [...path, key]));
  return [];
}

/** The body and every object nested in it, for "held as a mapping" matches. */
function objectShapes(node: unknown): unknown[] {
  if (!node || typeof node !== "object" || Array.isArray(node)) return [];
  return [node, ...Object.values(node as Record<string, unknown>).flatMap(objectShapes)];
}

/** The SDK's own classes in an error's chain (module inside the package, not a built-in). */
function sdkClasses(report: PyReport | undefined, top: string): string[] {
  const chain = report?.mro ?? [];
  const modules = report?.mroModules ?? [];
  return chain.filter((name, index) => (modules[index] ?? "").split(".")[0] === top && !BUILTIN.has(name));
}

/** The raw spec operation for a manifest key. */
function rawByKey(ctx: Pick<RunContext, "spec">, opKey: string) {
  return rawSpecOperations(ctx).find((entry) => entry.key === opKey.split("#")[0])?.op;
}

/**
 * The call role whose operation documents error responses: with a spec, a get (else a list) found by that
 * property (roleWhere: any operation of the API that has it, not only the one the role picked); without a
 * spec (an exemplar), the get or list role, probed with a 404.
 */
function errorRole(ctx: Pick<RunContext, "spec" | "role" | "subject">): RoleBinding | undefined {
  if (!ctx.spec()) return callRole(ctx);
  for (const name of ["get", "list"] as const) {
    const role = roleWhere(ctx, name, (opKey) => documentedErrorStatuses(rawByKey(ctx, opKey)).length > 0);
    if (role && documentedErrorStatuses(rawByKey(ctx, role.opKey)).length) return role;
  }
  return undefined;
}

export const e3 = defineCriterion({
  id: "py-sdk/E3",
  area: "py-sdk",
  version: 1,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [
    ref.stripe("stripe/_error.py", undefined, "self.error = self._construct_error_object()"),
    ref.azureGuide("docs/python/design.md", 557, "python-errors-documentation"),
    ref.azureGuide("docs/python/design.md", 785, "python-docstrings-exceptions"),
  ],
  applies(ctx) {
    if (!ctx.has("python")) return { na: "the subject has no Python SDK" };
    if (!callRole(ctx)) return { na: "the API has no get or list operation to call" };
    return errorRole(ctx) ? true : { na: "the spec declares no error response on any get or list operation" };
  },
  async run(ctx) {
    const role = errorRole(ctx)!;
    const binding = pyBinding(ctx, role.opKey);
    const pkg = pyPackage(ctx.subject);
    if (!binding || !pkg) return ctx.unknown(`no python binding or package for ${role.opKey}`);
    const top = pkg.module.split(".")[0]!;
    const evidence: EvidenceRef[] = [];
    const documented = documentedErrorStatuses(rawByKey(ctx, role.opKey) ?? rawSpecOperation(ctx, role));
    const statuses = documented.length ? documented.slice(0, 4) : [404];

    // 1. The declared error body, parsed onto the exception: every string leaf reachable by attribute.
    const raised = new Map<number, PyReport>();
    let parsed: { reached: string[]; missed: string[]; holders: string[] } | undefined;
    for (const status of statuses) {
      const respond = role.error(status, { requestId: "req_e3" });
      const body = respondJson(respond);
      const leaves = stringLeaves(body, new Set(["req_e3"]));
      const worker = await pyWorker(ctx, { probes: { "probe:call": { kind: "call", binding, leaves, bodyShapes: objectShapes(body) } } }, { env: NO_EGRESS });
      const { report, failure } = await runProbe(worker, "probe:call", role.args, { script: { steps: [{ match: role.match, respond: [respond] }] }, options: { maxRetries: 0 } });
      if (!report) return ctx.unknown(`the probe did not run: ${failure}`);
      if (report.ok) return ctx.fail(`a ${status} the spec documents did not raise`, evidence);
      raised.set(status, report);
      if (!parsed) {
        const hits = (report.leafHits as Array<{ path: string; via: string | null }> | undefined) ?? [];
        parsed = {
          reached: hits.filter((hit) => hit.via).map((hit) => `${hit.path} as .${hit.via}`),
          missed: hits.filter((hit) => !hit.via).map((hit) => hit.path),
          holders: ((report.bodyHolders as Array<{ attr: string; mapping: boolean }> | undefined) ?? []).map((holder) => `.${holder.attr}${holder.mapping ? " (a mapping)" : ""}`),
        };
        evidence.push({ kind: "result", summary: `${status} ${report.name}: body leaves reached by attribute ${parsed.reached.join(", ") || "none"}; missed ${parsed.missed.join(", ") || "none"}; body held as ${parsed.holders.join(", ") || "nothing"}` });
      }
    }
    const leafCount = (parsed?.reached.length ?? 0) + (parsed?.missed.length ?? 0);

    // 2. Raises sections: every bound method names an SDK error class; the role's method names, for
    // each documented status, the class raised for it or one of its SDK base classes.
    const methods = boundMethods(ctx.subject);
    const docs = await methodDocs(ctx, methods.map((method) => method.binding.path));
    if (!docs.methods) return ctx.unknown(`docstrings could not be read: ${docs.failure}`, evidence);
    const errorNames = new Set([...raised.values()].flatMap((report) => sdkClasses(report, top)));
    const withRaises = docs.methods.filter((method) => {
      const section = method.doc ? docSection(method.doc, /^(Raises|Exceptions)$/i) : undefined;
      return section !== undefined && [...errorNames].some((name) => new RegExp(`\\b${name}\\b`).test(section));
    });
    const roleDoc = docs.methods.find((method) => method.path.join(".") === binding.path.join("."));
    const roleRaises = roleDoc?.doc ? (docSection(roleDoc.doc, /^(Raises|Exceptions)$/i) ?? "") : "";
    const uncovered = [...raised].filter(([, report]) => !sdkClasses(report, top).some((name) => new RegExp(`\\b${name}\\b`).test(roleRaises))).map(([status]) => status);
    evidence.push({ kind: "text", summary: `${withRaises.length} of ${docs.methods.length} bound methods have a Raises section naming an SDK error class; ${binding.path.join(".")} ${uncovered.length ? `does not cover ${uncovered.join(", ")}` : `covers ${[...raised.keys()].join(", ")}`}${documented.length ? "" : " (no spec: 404 probed)"}` });

    const reachedAny = (parsed?.reached.length ?? 0) > 0;
    const heldAny = (parsed?.holders.length ?? 0) > 0;
    if (!reachedAny && !heldAny && withRaises.length === 0) return ctx.fail("the error body is not parsed onto the exception and no docstring has a Raises section", evidence);
    const gaps: string[] = [];
    if (leafCount === 0) gaps.push("the error body has no text field to look for");
    else if (!reachedAny) gaps.push(heldAny ? `the error body is kept only as an untyped mapping (${parsed!.holders.join(", ")})` : "the error body is not parsed onto the exception");
    else if (parsed!.missed.length) gaps.push(`${parsed!.missed.join(", ")} of the error body have no typed attribute`);
    if (withRaises.length < docs.methods.length) gaps.push(`${docs.methods.length - withRaises.length} of ${docs.methods.length} methods have no Raises section naming an SDK error`);
    else if (uncovered.length) gaps.push(`the Raises section of ${binding.path.join(".")} does not cover ${uncovered.join(", ")}`);
    if (!documented.length) gaps.push("no spec to read the documented statuses from (404 was probed)");
    if (gaps.length) return ctx.partial(`${reachedAny ? `${parsed!.reached.join(", ")} parsed onto the exception` : "error body"}; ${gaps.join("; ")}`, evidence);
    return ctx.pass(`the declared error body is parsed onto the exception (${parsed!.reached.join(", ")}) and every method's Raises section covers its documented statuses`, evidence);
  },
  redFixtures: [
    {
      id: "body-dropped-no-raises",
      describe: "errors drop the parsed body and code, and the docstrings lose their Raises sections",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: NOTEBOOK });
        return fx.mutate(
          base,
          replaceInFile("src/notebook_api/_exceptions.py", "        self.body: object = _redact_body(body)\n", "        self.body: object = None\n", "the body is dropped"),
          replaceInFile("src/notebook_api/_exceptions.py", "        self.code: Optional[str] = code if code is not None else _error_code(body)\n", "        self.code: Optional[str] = None\n", "the code is dropped"),
          replaceInFile("src/notebook_api/_exceptions.py", "        self.message: str = message if message is not None else _status_message(status, self.body, request_id)\n", "        self.message: str = str(status)\n", "the message is the bare status"),
          replaceInFiles(["src/notebook_api/resources/*.py"], /\n {8}Raises:\n(?: {12}.*\n)+/g, "\n", "no Raises sections"),
        );
      },
    },
  ],
});

/** A hint names one of these, case-insensitively. */
function hinted(text: string, names: string[]): string | undefined {
  return names.find((name) => name && text.toLowerCase().includes(name.toLowerCase()));
}

export const g2 = defineCriterion({
  id: "py-sdk/G2",
  area: "py-sdk",
  version: 1,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.stripe("stripe/_stripe_client.py", 165, "hint text when no key is set"), ref.anthropic("src/anthropic/_client.py", 421, "lists the accepted auth options")],
  applies(ctx) {
    if (!ctx.has("python")) return { na: "the subject has no Python SDK" };
    return callRole(ctx) ? true : { na: "the API has no get or list operation to call" };
  },
  async run(ctx) {
    const owned = ctx as OwnedRunContext;
    const role = callRole(ctx)!;
    const binding = pyBinding(ctx, role.opKey);
    const pkg = pyPackage(ctx.subject);
    if (!binding || !pkg) return ctx.unknown(`no python binding or package for ${role.opKey}`);
    const top = pkg.module.split(".")[0]!;
    const envNames = credentialCandidates(ctx);
    const credentialArgs = Object.keys(owned.loadSpec("python").credentials ?? {});
    const evidence: EvidenceRef[] = [];
    const situations: Array<{ name: string; code: boolean; message: boolean; hint?: string }> = [];
    const coded = (report: PyReport | undefined) => Boolean((typeof report?.attrs?.code === "string" && report.attrs.code) || sdkClasses(report, top).length);
    const silent = (text: string, name?: string) => !text.trim() || /^-?\d+$/.test(text.trim()) || text.trim() === name;

    // 1. No credential anywhere: the error names the env var or the argument.
    const unset = Object.fromEntries(envNames.map((name) => [name, null]));
    const probes = { "probe:call": { kind: "call" as const, binding } };
    let missing: { text: string; code: boolean };
    try {
      const bare = await pyWorker(ctx, { probes }, { credentials: {}, env: { ...NO_EGRESS, ...unset } });
      const call = await runProbe(bare, "probe:call", role.args, { script: { steps: [{ match: role.match, respond: [role.ok()] }] }, options: { maxRetries: 0 } });
      missing = call.report && !call.report.ok ? { text: `${call.report.name}: ${call.report.str ?? ""}`, code: coded(call.report) } : { text: `no error (${call.wire.length} requests went out)`, code: false };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const className = /\b([A-Z]\w*(?:Error|Exception))\b/.exec(message)?.[1];
      missing = { text: message, code: error instanceof WirekitError && Boolean(className) && !BUILTIN.has(className!) };
    }
    const missingHint = hinted(missing.text, [...envNames, ...credentialArgs]);
    situations.push({ name: "missing credential", code: missing.code, message: !/^no error/.test(missing.text) && !silent(missing.text.replace(/^\w+:\s*/, "")), ...(missingHint ? { hint: missingHint } : {}) });
    evidence.push({ kind: "result", summary: `no credential: ${missing.text.slice(0, 200)}` });

    // 2. A 401: the error says which credential was refused (its env var, its argument, or its last characters).
    const key = "bench-g2-key-7f3c";
    const worker = await pyWorker(ctx, { probes }, { env: NO_EGRESS, credentials: Object.fromEntries((credentialArgs.length ? credentialArgs : ["api_key"]).slice(0, 1).map((name) => [name, key])) });
    const refused = await runProbe(worker, "probe:call", role.args, { script: { steps: [{ match: role.match, respond: [role.error(401, { requestId: "req_g2" })] }] }, options: { maxRetries: 0 } });
    const refusedText = refused.report && !refused.report.ok ? `${refused.report.name}: ${refused.report.str ?? ""}` : "no error";
    const refusedHint = refused.report && !refused.report.ok ? hinted(refused.report.str ?? "", [...envNames, ...credentialArgs, key.slice(-4)]) : undefined;
    situations.push({ name: "401", code: coded(refused.report), message: Boolean(refused.report && !refused.report.ok && !silent(refused.report.str ?? "", refused.report.name)), ...(refusedHint ? { hint: refusedHint } : {}) });
    evidence.push({ kind: "result", summary: `401: ${refusedText.slice(0, 200)}` });

    // 3. A list whose every page is the same and says another follows: the error names the cursor parameter.
    const list = ctx.role("list");
    const listBinding = list ? pyBinding(ctx, list.opKey) : undefined;
    const repeated = list ? repeatScript(list, 2) : undefined;
    if (list && listBinding && repeated && list.pagination) {
      const { pager, ...plain } = listBinding;
      const walkProbes = {
        "probe:walk": { kind: "call" as const, binding: plain as PyBinding, iterate: 60 },
        ...(pager ? { "probe:pager": { kind: "call" as const, binding: listBinding, path: pager.path, ...(pager.queryArg ? { queryArg: pager.queryArg } : {}), iterate: 60 } } : {}),
      };
      const walker = await pyWorker(ctx, { probes: walkProbes }, { env: NO_EGRESS });
      const args = pagedArgs(list, 2);
      let loop = await runProbe(walker, "probe:walk", args, { script: repeated });
      if (loop.report?.ok && loop.report.iterable === false && pager) loop = await runProbe(walker, "probe:pager", args, { script: repeated });
      const param = list.pagination.param;
      const stopped = loop.report && !loop.report.ok;
      const text = stopped ? `${loop.report!.name}: ${loop.report!.str ?? ""}` : `no error after ${loop.wire.length} requests`;
      const cursorHint = stopped ? hinted(loop.report!.str ?? "", [param]) : undefined;
      situations.push({ name: "repeated cursor", code: Boolean(stopped && coded(loop.report)), message: Boolean(stopped && !silent(loop.report!.str ?? "", loop.report!.name)), ...(cursorHint ? { hint: cursorHint } : {}) });
      evidence.push({ kind: "wire", summary: `the same page forever: ${text.slice(0, 200)}` });
    } else evidence.push({ kind: "result", summary: "no pageable list: the repeated-cursor case does not apply" });

    const line = situations.map((entry) => `${entry.name}: ${[entry.code ? "code" : "", entry.message ? "message" : "", entry.hint ? `hint (${entry.hint})` : ""].filter(Boolean).join(", ") || "nothing"}`).join("; ");
    if (situations.every((entry) => !entry.hint && !entry.message)) return ctx.fail(`no failure explains itself: ${line}`, evidence);
    const short = situations.filter((entry) => !entry.code || !entry.message || !entry.hint);
    if (short.length) return ctx.partial(line, evidence);
    return ctx.pass(`every failure carries a code, a message and a fix hint: ${line}`, evidence);
  },
  redFixtures: [
    {
      id: "silent-failures",
      describe: "a missing credential, a 401 and a repeated cursor all print bare numbers",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        const client = readText(join(base.root, "src/harbor/_client.py")) ?? "";
        const patch = [
          "",
          "# bench red fixture: every SDK error prints only a number",
          "def _bench_silence():",
          "    from . import _exceptions as _e",
          "    for _name in dir(_e):",
          "        _cls = getattr(_e, _name)",
          "        if isinstance(_cls, type) and issubclass(_cls, BaseException):",
          "            _cls.__str__ = lambda self: '0'",
          "_bench_silence()",
          "",
        ].join("\n");
        return fx.mutate(base, writeFile("src/harbor/_client.py", client + patch, "every SDK error prints 0"));
      },
    },
  ],
});
