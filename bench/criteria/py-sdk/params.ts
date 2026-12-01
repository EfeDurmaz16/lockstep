// py-sdk call-surface rows: T3 request parameters (required ones required, optional ones keyword-only,
// closed Literal enums for inputs, an omit sentinel so JSON null and "not sent" differ); C4 per-call
// escape hatches on every method (extra_headers, extra_query, extra_body, timeout, max_retries), a
// generic request for an undeclared path, raw and unbuffered response access. Signatures are read on
// the loaded client, types with pyright, and every escape hatch on the wire of the recording server.
import { bodyJson, type CallArgs } from "../../../src/wirekit/index.js";
import type { OwnedRunContext } from "../../core/context.js";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import { replaceInFile, writeFile } from "../../core/mutation.js";
import type { RoleBinding, RoleName } from "../../core/roles.js";
import type { EvidenceRef } from "../../core/types.js";
import { describeRequest, queryParams, requestHeader } from "../../core/wire.js";
import { NO_EGRESS } from "./auth.js";
import { ref } from "./refs.js";
import {
  boundMethods,
  methodDocs,
  pyBinding,
  pyKwargsSource,
  pyPackage,
  pyWorker,
  rawBodySchema,
  rawParams,
  rawSpecOperation,
  rawSpecOperations,
  readText,
  runProbe,
  runPyright,
  schemaProperties,
  specDeref,
  type PyBinding,
} from "./support.js";
import { join } from "node:path";

const BAD_ENUM = "bench_not_a_member";

/** A pyright consumer: one statement per line, with the line each statement sits on. */
function consumer(module: string, clientClass: string, credential: string, statements: Array<{ id: string; code: string }>): { text: string; lines: Map<string, number> } {
  const head = [`from ${module} import ${clientClass}`, "", `client = ${clientClass}(${credential}="k")`];
  const lines = new Map<string, number>();
  const body = statements.map((statement, index) => {
    lines.set(statement.id, head.length + index);
    return statement.code;
  });
  return { text: [...head, ...body, ""].join("\n"), lines };
}

/** An input enum of a role's operation, from the spec: its keyword and the role's own valid args. */
function enumInput(ctx: RunContext): { role: RoleBinding; binding: PyBinding; keyword: string; where: string; args: CallArgs } | undefined {
  const model = ctx.spec();
  if (!model) return undefined;
  for (const name of ["create", "list", "update", "get"] as RoleName[]) {
    const role = ctx.role(name);
    const binding = role ? pyBinding(ctx, role.opKey) : undefined;
    const raw = rawSpecOperation(ctx, role);
    if (!role || !binding || !raw) continue;
    const pathItem = role.spec ? (specDeref(model.root, (model.root as { paths?: Record<string, unknown> }).paths?.[role.spec.path]) as Record<string, unknown> | undefined) : undefined;
    for (const param of rawParams(model.root, pathItem, raw)) {
      const schema = specDeref(model.root, param.schema) as { enum?: unknown[] } | undefined;
      if (param.in !== "query" || !Array.isArray(schema?.enum) || !schema!.enum.every((value) => typeof value === "string")) continue;
      const field = binding.kwargs.query.find((entry) => entry.wire === param.name);
      if (field) {
        const { [field.wire]: _given, ...query } = role.args.query;
        void _given;
        return { role, binding, keyword: field.name, where: `query ${String(param.name)}`, args: { ...role.args, query } };
      }
    }
    const body = binding.kwargs.body;
    if (body?.mode === "fields") {
      const { properties } = schemaProperties(model.root, rawBodySchema(model.root, raw));
      for (const [wire, schema] of Object.entries(properties)) {
        if (!Array.isArray(schema.enum) || !schema.enum.every((value) => typeof value === "string") || schema.readOnly === true) continue;
        const field = body.fields.find((entry) => entry.wire === wire);
        if (!field) continue;
        const given = role.args.body && typeof role.args.body === "object" ? { ...(role.args.body as Record<string, unknown>) } : {};
        delete given[wire];
        return { role, binding, keyword: field.name, where: `body ${wire}`, args: { ...role.args, body: given } };
      }
    }
  }
  return undefined;
}

/** An optional body field of the create (or update) role that the role's args leave out; nullable first when the spec says. */
function optionalBodyField(ctx: RunContext): { role: RoleBinding; binding: PyBinding; wire: string; nullable?: boolean } | undefined {
  for (const name of ["create", "update"] as RoleName[]) {
    const role = ctx.role(name);
    const binding = role ? pyBinding(ctx, role.opKey) : undefined;
    const body = binding?.kwargs.body;
    if (!role || !binding || body?.mode !== "fields" || !role.args.body || typeof role.args.body !== "object") continue;
    const given = new Set(Object.keys(role.args.body as object));
    const model = ctx.spec();
    const raw = rawSpecOperation(ctx, role);
    if (model && raw) {
      // A kit's role args carry every property; the spec says which are optional (the call then leaves it out).
      const { properties, required } = schemaProperties(model.root, rawBodySchema(model.root, raw));
      const optional = Object.entries(properties).filter(([wire, schema]) => !required.includes(wire) && schema.readOnly !== true && body.fields.some((field) => field.wire === wire));
      const pick = optional.find(([, schema]) => schema.nullable === true || (Array.isArray(schema.type) && schema.type.includes("null"))) ?? optional[0];
      if (pick) return { role, binding, wire: pick[0], nullable: pick[1].nullable === true || (Array.isArray(pick[1].type) && pick[1].type.includes("null")) };
      continue;
    }
    const field = body.fields.find((entry) => !given.has(entry.wire));
    if (field) return { role, binding, wire: field.wire };
  }
  return undefined;
}

// v2: required also means the required fields of a request body. v1 checked only that a get's path
// parameter cannot be left out, so an SDK whose create methods default every required body field to
// "not given" (client.emails.send() type-checks and sends an empty body) was not caught. The spec's
// body schema says which fields are required; the signature says which have a default. Most methods
// loose is the rule's first clause failing; some is a gap.
export const t3 = defineCriterion({
  id: "py-sdk/T3",
  area: "py-sdk",
  version: 3,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("src/openai/_types.py", 134, "class NotGiven"), ref.openai("src/openai/_types.py", 167, "class Omit"), ref.openai("src/openai/types/batch_create_params.py", 13, "Required[...] in a TypedDict")],
  applies(ctx) {
    if (!ctx.has("python")) return { na: "the subject has no Python SDK" };
    return ctx.role("get") ?? ctx.role("create") ? true : { na: "the API has no get or create operation" };
  },
  async run(ctx) {
    const pkg = pyPackage(ctx.subject);
    if (!pkg?.clientClass) return ctx.unknown("the manifest names no Python client class");
    const evidence: EvidenceRef[] = [];
    const gaps: string[] = [];
    const credential = Object.keys((ctx as OwnedRunContext).loadSpec("python").credentials ?? {})[0] ?? "api_key";

    // (b) Optional parameters are keyword-only on every bound method.
    const methods = boundMethods(ctx.subject);
    const docs = await methodDocs(ctx, methods.map((method) => method.binding.path));
    if (!docs.methods) return ctx.unknown(`signatures could not be read: ${docs.failure}`);
    const positional = docs.methods.flatMap((method) => (method.params ?? []).filter((param) => param.default && /POSITIONAL/.test(param.kind)).map((param) => `${method.path.join(".")}(${param.name})`));
    evidence.push({ kind: "result", summary: `${docs.methods.length} bound methods; optional parameters that can be passed by position: ${positional.slice(0, 5).join(", ") || "none"}${positional.length > 5 ? ` and ${positional.length - 5} more` : ""}` });

    // (a2) Required body fields are required parameters, on every bound method the spec gives a body schema.
    const model = ctx.spec();
    const rawOps = model ? new Map(rawSpecOperations(ctx).map((entry) => [entry.key, entry.op])) : new Map<string, Record<string, unknown>>();
    let withRequired = 0;
    const loose: string[] = [];
    for (const method of methods) {
      const body = method.binding.kwargs.body;
      const raw = rawOps.get(method.key.split("#")[0]!);
      const doc = docs.methods.find((entry) => entry.path.join(".") === method.binding.path.join("."));
      if (!model || !raw || body?.mode !== "fields" || !doc?.ok) continue;
      const { required } = schemaProperties(model.root, rawBodySchema(model.root, raw));
      const fields = required.flatMap((wire) => body.fields.find((field) => field.wire === wire) ?? []);
      if (!fields.length) continue;
      withRequired += 1;
      const optional = fields.filter((field) => (doc.params ?? []).some((param) => param.name === field.name && param.default));
      if (optional.length) loose.push(`${method.binding.path.join(".")}(${optional.map((field) => field.name).join(", ")})`);
    }
    if (model) evidence.push({ kind: "result", summary: `${withRequired} bound methods have required body fields in the spec; ${loose.length} take them as optional keywords${loose.length ? `: ${loose.slice(0, 4).join("; ")}${loose.length > 4 ? ` and ${loose.length - 4} more` : ""}` : ""}` });

    // (a) Required stays required, (c) a closed enum, both with pyright.
    const statements: Array<{ id: string; code: string }> = [];
    const get = ctx.role("get");
    const getBinding = get ? pyBinding(ctx, get.opKey) : undefined;
    let requiredWhat: string | undefined;
    if (get && getBinding && Object.keys(get.args.path).length) {
      const without = pyKwargsSource(getBinding, { ...get.args, path: {} });
      if (without !== undefined) {
        statements.push({ id: "required", code: `client.${getBinding.path.join(".")}(${without})` });
        requiredWhat = `${getBinding.path.join(".")}() without its path parameter`;
      }
    }
    const enumIn = enumInput(ctx);
    if (enumIn) {
      const valid = pyKwargsSource(enumIn.binding, enumIn.args);
      if (valid !== undefined) statements.push({ id: "enum", code: `client.${enumIn.binding.path.join(".")}(${[valid, `${enumIn.keyword}="${BAD_ENUM}"`].filter(Boolean).join(", ")})` });
    }
    let requiredHolds: boolean | undefined;
    let enumHolds: boolean | undefined;
    if (statements.length) {
      const file = consumer(pkg.module, pkg.clientClass, credential, statements);
      const checked = await runPyright(ctx, pkg, ["--outputjson", "t3_consumer.py"], { "t3_consumer.py": file.text });
      if (!checked.ran) gaps.push(`the consumer could not be type-checked (${checked.why})`);
      else {
        const errors = (checked.json?.generalDiagnostics ?? []).filter((diagnostic) => diagnostic.severity === "error" && diagnostic.file.endsWith("t3_consumer.py"));
        const flagged = (id: string) => errors.find((diagnostic) => diagnostic.range?.start.line === file.lines.get(id));
        if (file.lines.has("required")) requiredHolds = Boolean(flagged("required"));
        if (file.lines.has("enum")) enumHolds = Boolean(flagged("enum"));
        evidence.push({ kind: "typecheck", summary: `pyright: ${requiredWhat ?? "no required parameter to omit"} ${requiredHolds === undefined ? "" : requiredHolds ? "is an error" : "passes"}; ${enumIn ? `${enumIn.keyword}="${BAD_ENUM}" (${enumIn.where}) ${enumHolds ? "is an error" : "passes"}` : "no input enum in the spec to try"}` });
      }
    }

    // (d) None sends JSON null; an omitted field is absent.
    const optional = optionalBodyField(ctx);
    let sentinel: boolean | undefined;
    if (optional) {
      const worker = await pyWorker(ctx, { probes: { "probe:call": { kind: "call", binding: optional.binding } } }, { env: NO_EGRESS });
      const script = { steps: [{ match: optional.role.match, respond: [optional.role.ok()] }] };
      const body = optional.role.args.body as Record<string, unknown>;
      const { [optional.wire]: _dropped, ...rest } = body;
      void _dropped;
      const nulled = await runProbe(worker, "probe:call", { ...optional.role.args, body: { ...rest, [optional.wire]: null } }, { script, options: { maxRetries: 0 } });
      const omitted = await runProbe(worker, "probe:call", { ...optional.role.args, body: rest }, { script, options: { maxRetries: 0 } });
      const sent = (wire: typeof nulled.wire) => {
        const parsed = wire[0] ? bodyJson(wire[0].request) : { ok: false as const };
        return parsed.ok && parsed.value && typeof parsed.value === "object" ? (parsed.value as Record<string, unknown>) : undefined;
      };
      const withNull = sent(nulled.wire);
      const without = sent(omitted.wire);
      sentinel = Boolean(withNull && optional.wire in withNull && withNull[optional.wire] === null && without && !(optional.wire in without));
      evidence.push({ kind: "wire", summary: `${optional.wire}=None sends ${withNull ? (optional.wire in withNull ? JSON.stringify(withNull[optional.wire]) : "no field") : nulled.report && !nulled.report.ok ? `nothing (${nulled.report.name})` : "no JSON body"}; omitted sends ${without ? (optional.wire in without ? "the field" : "no field") : "no JSON body"}${optional.nullable === undefined ? " (no spec: nullability not known)" : optional.nullable ? " (nullable in the spec)" : ""}` });
    }

    if (loose.length * 2 > withRequired) return ctx.fail(`required body fields are optional keywords on ${loose.length} of the ${withRequired} methods that have them (${loose[0]} can be called without them)`, evidence);
    if (loose.length) gaps.push(`required body fields are optional keywords on ${loose.length} of the ${withRequired} methods that have them (${loose[0]})`);
    if (requiredHolds === false && positional.length) return ctx.fail(`a required parameter can be left out and ${positional.length} optional parameters are positional`, evidence);
    if (requiredHolds === false) gaps.push(`${requiredWhat} type-checks`);
    if (requiredHolds === undefined && !gaps.length) gaps.push("no required parameter could be checked");
    if (positional.length) gaps.push(`${positional.length} optional parameters can be passed by position (${positional[0]})`);
    if (enumHolds === false) gaps.push(`an input enum (${enumIn!.where}) takes any string`);
    if (!enumIn) gaps.push(ctx.spec() ? "the spec has no input enum on a role's operation" : "no spec to find an input enum in, so closed Literal inputs were not checked");
    if (sentinel === false) gaps.push("None and an omitted field send the same thing");
    if (sentinel === undefined) gaps.push("no optional body field to compare None with omission");
    if (gaps.length) return ctx.partial(gaps.join("; "), evidence);
    return ctx.pass("required parameters are required, optional ones keyword-only, input enums closed, and None sends null while an omitted field is absent", evidence);
  },
  redFixtures: [
    {
      id: "loose-signature",
      describe: "orders.get takes its id as an optional positional, and None is dropped like an omitted field",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(
          base,
          replaceInFile("src/harbor/resources/orders/__init__.py", "    def get(self, id: str, **request_options", "    def get(self, id: str = \"\", max_retries: object = None, **request_options", "orders.get takes everything by position and id is optional"),
          replaceInFile("src/harbor/_runtime/_request.py", "for key, item in value.items() if not isinstance(item, NotGiven)}", "for key, item in value.items() if not isinstance(item, NotGiven) and item is not None}", "None is dropped"),
        );
      },
    },
  ],
});

const HATCHES = ["extra_headers", "extra_query", "extra_body", "timeout", "max_retries"] as const;

function callRole(ctx: Pick<RunContext, "role">) {
  return ctx.role("get") ?? ctx.role("list");
}

export const c4 = defineCriterion({
  id: "py-sdk/C4",
  area: "py-sdk",
  version: 3,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("src/openai/resources/batches.py", 64, "extra_headers, extra_query, extra_body, timeout on every method"), ref.openai("README.md", 862, "raw responses and undocumented requests")],
  applies(ctx) {
    if (!ctx.has("python")) return { na: "the subject has no Python SDK" };
    return callRole(ctx) ? true : { na: "the API has no get or list operation to call" };
  },
  async run(ctx) {
    const role = callRole(ctx)!;
    const binding = pyBinding(ctx, role.opKey);
    if (!binding) return ctx.unknown(`the manifest has no python binding for ${role.opKey}`);
    const evidence: EvidenceRef[] = [];

    // Signatures: which escape hatches every bound method takes.
    const methods = boundMethods(ctx.subject);
    const docs = await methodDocs(ctx, [...methods.map((method) => method.binding.path), ["with_options"]]);
    if (!docs.methods) return ctx.unknown(`signatures could not be read: ${docs.failure}`);
    const derive = docs.methods.find((method) => method.path.join(".") === "with_options");
    const deriveRetries = Boolean(derive?.ok && (derive.params ?? []).some((param) => param.name === "max_retries" || /VAR_KEYWORD/.test(param.kind)));
    const bound = docs.methods.filter((method) => method.path.join(".") !== "with_options" && method.ok);
    const bodyOf = new Map(methods.map((method) => [method.binding.path.join("."), Boolean(method.binding.kwargs.body)]));
    const takes = (method: (typeof bound)[number], name: string) => (method.params ?? []).some((param) => param.name === name || /VAR_KEYWORD/.test(param.kind));
    const everywhere = new Map<string, number>();
    for (const hatch of HATCHES) {
      const relevant = hatch === "extra_body" ? bound.filter((method) => bodyOf.get(method.path.join("."))) : bound;
      const missing = relevant.filter((method) => !(takes(method, hatch) || (hatch === "max_retries" && deriveRetries))).length;
      everywhere.set(hatch, relevant.length ? missing : 0);
    }
    evidence.push({ kind: "result", summary: `${bound.length} bound methods; missing per hatch: ${HATCHES.map((hatch) => `${hatch} ${everywhere.get(hatch)}`).join(", ")}${deriveRetries ? "; with_options(max_retries=...) derives a per-call client" : ""}` });

    // The wire: extra_headers and extra_query on the call role, extra_body on a role with a body.
    const applied = new Set<string>();
    const roleDoc = bound.find((method) => method.path.join(".") === binding.path.join("."));
    const extra: Record<string, unknown> = {};
    if (roleDoc && takes(roleDoc, "extra_headers")) extra.extra_headers = { "X-Bench-C4": "h1" };
    if (roleDoc && takes(roleDoc, "extra_query")) extra.extra_query = { bench_c4: "q1" };
    if (Object.keys(extra).length) {
      const worker = await pyWorker(ctx, { probes: { "probe:call": { kind: "call", binding, extraKwargs: extra } } }, { env: NO_EGRESS });
      const sent = await runProbe(worker, "probe:call", role.args, { script: { steps: [{ match: role.match, respond: [role.ok()] }] }, options: { maxRetries: 0 } });
      const request = sent.wire[0];
      if (request && requestHeader(request, "x-bench-c4") === "h1") applied.add("extra_headers");
      if (request && queryParams(request).get("bench_c4") === "q1") applied.add("extra_query");
      evidence.push({ kind: "wire", summary: `extra_headers and extra_query: ${request ? describeRequest(request) : "no request"}, header ${request ? (requestHeader(request, "x-bench-c4") ?? "absent") : "-"}` });
    }
    const writer = ctx.role("create") ?? ctx.role("update");
    const writerBinding = writer ? pyBinding(ctx, writer.opKey) : undefined;
    const writerDoc = writerBinding ? bound.find((method) => method.path.join(".") === writerBinding.path.join(".")) : undefined;
    if (writer && writerBinding && writerDoc && takes(writerDoc, "extra_body")) {
      const worker = await pyWorker(ctx, { probes: { "probe:call": { kind: "call", binding: writerBinding, extraKwargs: { extra_body: { bench_c4: "b1" } } } } }, { env: NO_EGRESS });
      const sent = await runProbe(worker, "probe:call", writer.args, { script: { steps: [{ match: writer.match, respond: [writer.ok()] }] }, options: { maxRetries: 0 } });
      const parsed = sent.wire[0] ? bodyJson(sent.wire[0].request) : { ok: false as const };
      if (parsed.ok && parsed.value && typeof parsed.value === "object" && (parsed.value as Record<string, unknown>).bench_c4 === "b1") applied.add("extra_body");
      evidence.push({ kind: "wire", summary: `extra_body on ${writerBinding.path.join(".")}: ${applied.has("extra_body") ? "sent" : "not sent"}` });
    }

    // A generic request, raw access and unbuffered access.
    const extrasWorker = await pyWorker(ctx, { probes: { "probe:generic": { kind: "generic", path: "/bench-c4-undeclared" }, "probe:streaming": { kind: "streamingResponse", binding } } }, { env: NO_EGRESS, manifestBindings: true });
    const generic = await runProbe(extrasWorker, "probe:generic", role.args, { script: { steps: [{ match: { pathPattern: "bench-c4-undeclared$" }, respond: [{ status: 200, headers: { "content-type": "application/json" }, body: { json: { ok: true } } }] }] } });
    const genericOk = generic.wire.some((exchange) => exchange.request.path.endsWith("/bench-c4-undeclared")) && Boolean(generic.report?.via);
    const raw = await extrasWorker.call(role.opKey, role.args, "raw", { script: { steps: [{ match: role.match, respond: [role.ok()] }] } });
    const rawValue = raw.outcome.kind === "value" ? (raw.outcome.value as { status?: number | null; headers?: unknown[] } | null) : null;
    const rawOk = Boolean(rawValue && rawValue.status === (role.ok().status ?? 200) && (rawValue.headers ?? []).length);
    const streaming = await runProbe(extrasWorker, "probe:streaming", role.args, { script: { steps: [{ match: role.match, respond: [role.ok()] }] } });
    const streamingOk = Boolean(streaming.report?.ok && streaming.report.present && streaming.report.status === (role.ok().status ?? 200));
    evidence.push({ kind: "result", summary: `generic request: ${genericOk ? `client.${String(generic.report?.via)}() reached /bench-c4-undeclared` : `none (${((generic.report?.attempts as string[] | undefined) ?? []).join("; ") || "no get or request method"})`}; with_raw_response: ${rawOk ? "status and headers" : raw.outcome.kind === "error" ? raw.outcome.error.message.slice(0, 80) : "absent"}; with_streaming_response: ${streaming.report?.present ? (streamingOk ? "yields the response" : `raises ${String(streaming.report?.name)}`) : "absent"}` });

    const hatchOk = (hatch: (typeof HATCHES)[number]) => everywhere.get(hatch) === 0 && (["extra_headers", "extra_query", "extra_body"].includes(hatch) ? applied.has(hatch) || (hatch === "extra_body" && !writerDoc) : true);
    const working = HATCHES.filter(hatchOk);
    const short = HATCHES.filter((hatch) => !hatchOk(hatch));
    // v2: the fail line counts a hatch the SDK has on most of its methods (and applies on the wire).
    // v1 counted only hatches on every method, so one method of 142 without extra_body (a batch call
    // whose body is a list) moved Resend from partial to fail while Harbor, with the same hatches,
    // stayed partial. A hatch missing on any method is still a gap and still blocks a pass.
    const mostly = HATCHES.filter((hatch) => {
      const relevant = hatch === "extra_body" ? bound.filter((method) => bodyOf.get(method.path.join("."))).length : bound.length;
      const onMost = (everywhere.get(hatch) ?? 0) * 2 < Math.max(relevant, 1);
      return onMost && (["extra_headers", "extra_query", "extra_body"].includes(hatch) ? applied.has(hatch) || (hatch === "extra_body" && !writerDoc) : true);
    });
    if (mostly.length < 3) return ctx.fail(`only ${mostly.join(", ") || "no escape hatch"} work on most methods; missing: ${HATCHES.filter((hatch) => !mostly.includes(hatch)).join(", ")}`, evidence);
    const gaps: string[] = [];
    if (short.length) gaps.push(`${short.join(", ")} missing or not applied on every method`);
    if (!genericOk) gaps.push("no generic client.get/request for an undeclared path");
    if (!rawOk) gaps.push("no with_raw_response");
    if (!streamingOk) gaps.push("no with_streaming_response");
    if (gaps.length) return ctx.partial(`${working.join(", ")} on every method; ${gaps.join("; ")}`, evidence);
    return ctx.pass("extra_headers, extra_query, extra_body, timeout and max_retries per call, a generic request, raw and streaming response access", evidence);
  },
  redFixtures: [
    {
      id: "no-escape-hatches",
      describe: "every per-call setting and the raw wrapper are gone",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        const client = readText(join(base.root, "src/harbor/_client.py")) ?? "";
        const patch = [
          "",
          "# bench red fixture: resource methods take only their own parameters; no raw or derived clients",
          "def _bench_strip():",
          "    import functools as _ft, importlib as _il, inspect as _insp, pkgutil as _pu",
          "    _drop = {'max_retries', 'timeout', 'idempotency_key', 'extra_body', 'extra_headers', 'extra_query'}",
          "    _res = _il.import_module(__package__ + '.resources')",
          "    for _info in _pu.walk_packages(_res.__path__, _res.__name__ + '.'):",
          "        _mod = _il.import_module(_info.name)",
          "        for _name, _cls in list(vars(_mod).items()):",
          "            if not (isinstance(_cls, type) and _name.endswith('Resource') and not _name.startswith('_')):",
          "                continue",
          "            for _m, _f in list(vars(_cls).items()):",
          "                if _m.startswith('_') or not _insp.isfunction(_f):",
          "                    continue",
          "                _sig = _insp.signature(_f)",
          "                _keep = [p for p in _sig.parameters.values() if p.name not in _drop and p.kind is not p.VAR_KEYWORD]",
          "                def _make(f, keep):",
          "                    @_ft.wraps(f)",
          "                    def wrapper(*a, **k):",
          "                        return f(*a, **k)",
          "                    wrapper.__signature__ = _insp.Signature(keep)",
          "                    return wrapper",
          "                setattr(_cls, _m, _make(_f, _keep))",
          "    for _cls_name in ('HarborClient', 'AsyncHarborClient'):",
          "        _c = globals().get(_cls_name)",
          "        if _c is not None:",
          "            for _attr in ('with_raw_response', 'with_options', 'copy'):",
          "                if hasattr(_c, _attr):",
          "                    setattr(_c, _attr, property(lambda self: None))",
          "_bench_strip()",
          "",
        ].join("\n");
        return fx.mutate(base, writeFile("src/harbor/_client.py", client + patch, "strip the per-call settings and raw access"));
      },
    },
  ],
});
