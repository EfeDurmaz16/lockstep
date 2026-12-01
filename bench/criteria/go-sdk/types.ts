// go-sdk types and parameters rows. T1 (buyer-first): operation methods take and return exported
// structs with JSON tags, not any; the module builds with the real toolchain. T2 (buyer-first): every
// query, header and cookie parameter of the spec reaches the wire through the method, checked one
// parameter at a time through the bench Go driver (gocall.ts).
import { defineCriterion, type ApplyContext } from "../../core/criterion.js";
import { replaceInFile, replaceInFiles } from "../../core/mutation.js";
import { readIr, synth, type IrOperation, type RoleBinding } from "../../core/roles.js";
import type { EvidenceRef } from "../../core/types.js";
import { queryParams } from "../../core/wire.js";
import { parseOperationKey } from "../../../src/match/key.js";
import { tail } from "../../core/proc.js";
import { ref } from "./refs.js";
import { goCall, goRun } from "./gocall.js";
import { apiModel, goTypeNames } from "./apimodel.js";
import { bareType, bindingMethod, goBindingFor, goBindings, goMissing, goModule, goProbe, goReady, opsScript, probeArgs, runGo, typeDecl } from "./support.js";
import { probeOnce } from "./errors.js";

/** Why a row that reads the API's own model says unknown on a subject that pins none (exemplars today). */
const NO_SPEC = "the subject pins no API spec or model, so the spec's parameters, nullable fields, enums and dates cannot be listed (pin the exemplar's spec to measure this row)";

const UNTYPED = /(^|[^.\w])(any|interface\{\})(\W|$)|map\[string\](any|interface\{\})|json\.RawMessage/;

function opOf(ops: IrOperation[], key: string): IrOperation | undefined {
  const [base, id] = key.split("#");
  const parsed = parseOperationKey(base!);
  return ops.find((op) => op.method.toUpperCase() === parsed?.method && op.path === parsed?.path && (!id || op.id === id));
}

export const t1 = defineCriterion({
  id: "go-sdk/T1",
  area: "go-sdk",
  version: 2,
  owner: 6,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.stripe("README.md", 56, "CustomerCreateParams{...} then sc.V1Customers.Create(ctx, params)"), ref.stripe("paymentintent.go", 10651, "Amount int64 `json:\"amount\"`")],
  applies(ctx) {
    if (!goModule(ctx.subject)) return { na: "the subject has no Go SDK" };
    return goBindings(ctx.subject).length ? true : { na: "the manifest binds no Go operation" };
  },
  async run(ctx) {
    const ready = await goReady(ctx);
    if ("unknown" in ready) return ctx.unknown(ready.unknown);
    const build = await runGo(["build", "./..."], ready.mod.dir, { cacheDir: ctx.cacheDir });
    const evidence: EvidenceRef[] = [{ kind: "exit", summary: `go build ./... exit ${build.exit}` }];
    // goReady fetched every module the go.mod pins; a build that still needs another module imports a
    // package its own go.mod does not require, which is the module's defect.
    if (build.exit !== 0) return ctx.fail(`the Go module does not build: ${tail(build.stderr, 3).replace(/\n/g, "; ")}`, evidence);
    const untyped: string[] = [];
    let methods = 0;
    for (const { key, binding } of goBindings(ctx.subject)) {
      const decl = bindingMethod(ready.scan, ready.clientType, binding);
      if (!decl) continue;
      methods += 1;
      const types = [...(decl.params ?? []).slice(1).filter((param) => !param.type.startsWith("...")).map((param) => param.type), ...(decl.results ?? []).filter((type) => type !== "error")];
      const bad = types.filter((type) => UNTYPED.test(type));
      if (bad.length) untyped.push(`${binding.service}.${binding.method} (${key}): ${bad.join(", ")}`);
    }
    evidence.push({ kind: "text", summary: `${methods} operation methods scanned, ${untyped.length} with any, interface{}, map[string]any or json.RawMessage in the signature` });
    for (const line of untyped.slice(0, 5)) evidence.push({ kind: "text", summary: line });
    if (methods === 0) return ctx.unknown("no manifest binding resolved to a method in the scanned package", evidence);
    // The get role's result is a named struct with JSON tags.
    const get = ctx.role("get");
    const getBinding = get ? goBindings(ctx.subject).find((entry) => entry.key === get.opKey)?.binding : undefined;
    const getDecl = getBinding ? bindingMethod(ready.scan, ready.clientType, getBinding) : undefined;
    const resultType = getDecl?.results?.[0] ? typeDecl(ready.scan, bareType(getDecl.results[0])) : undefined;
    if (getDecl) evidence.push({ kind: "text", summary: `get returns ${getDecl.results?.join(", ")}${resultType ? `; ${resultType.name} has ${resultType.fields?.filter((field) => /json:"/.test(field.tag ?? "")).length ?? 0} JSON-tagged fields` : ""}` });
    const share = untyped.length / methods;
    if (share > 0.25) return ctx.fail(`${untyped.length} of ${methods} operation methods are untyped at the signature`, evidence);
    if (untyped.length) return ctx.partial(`${untyped.length} of ${methods} operation methods are untyped at the signature: ${untyped[0]}`, evidence);
    if (getDecl && (!resultType || resultType.typeKind !== "struct" || !resultType.fields?.some((field) => /json:"/.test(field.tag ?? "")))) return ctx.partial(`the get operation returns ${getDecl.results?.[0]}, not a struct with JSON tags`, evidence);
    return ctx.pass(`${methods} operation methods take and return typed values; the module builds`, evidence);
  },
  redFixtures: [
    {
      id: "methods-return-any",
      describe: "service methods return any instead of their response structs",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFiles(["go/customers.go", "go/orders.go", "go/shipments.go", "go/health.go"], /(func \(s \*\w+Service\) \w+\([^)]*\)) \((?:\*|\[\])?\w+, error\) \{/g, "$1 (any, error) {", "every operation returns any"));
      },
    },
  ],
});

// v3: the parameters are those of the API model (apimodel.ts): the kit's ir.json, or on a subject without
// one (an exemplar) the spec its lock entry pins, read by bench. v2 looked only for ir.json and said
// "the subject pins no API spec or model" on stripe-go and go-github although the lock pinned both specs.
// A parameter the spec gives alternatives for (anyOf) is tried in each form, and a deepObject parameter
// counts as sent when name[...] is on the wire (Stripe's expand[0], created[gt]).
export const t2 = defineCriterion({
  id: "go-sdk/T2",
  area: "go-sdk",
  version: 4,
  owner: 6,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.github("github/repos.go", 294, "List(ctx, user string, opts *RepositoryListOptions)"), ref.azure("sdk/azcore/policy/policy.go", undefined, "introduction.md:229 required params after ctx, :233 an options struct for the rest")],
  applies(ctx) {
    if (!goModule(ctx.subject)) return { na: "the subject has no Go SDK" };
    const ir = apiModel(ctx);
    // A kit without a model has nothing to read. An exemplar's parameters are its pinned spec's
    // (apimodel.ts); one that pins no spec runs and says unknown instead of not-applicable.
    if (!ir) return ctx.subject.kind === "exemplar" ? true : { na: "the subject carries no API model to list the parameters from" };
    const ops = ir.resources.flatMap((resource) => resource.operations);
    const any = goBindings(ctx.subject).some(({ key }) => {
      const op = opOf(ops, key);
      return op && op.queryParams.length + op.headerParams.length + op.cookieParams.length > 0;
    });
    return any ? true : { na: "no operation declares a query, header or cookie parameter" };
  },
  run: goRun(async (ctx) => {
    const missing = goMissing();
    if (missing) return ctx.unknown(missing);
    const ir = apiModel(ctx);
    if (!ir) return ctx.unknown(NO_SPEC);
    const ops = ir.resources.flatMap((resource) => resource.operations);
    const ready = await goReady(ctx);
    if ("unknown" in ready) return ctx.unknown(ready.unknown);
    const steps = opsScript(ctx.subject);
    const unreachable: string[] = [];
    let total = 0;
    let calls = 0;
    for (const { key, binding } of goBindings(ctx.subject)) {
      const op = opOf(ops, key);
      if (!op) continue;
      const pathArgs = Object.fromEntries(binding.pathArgs.map((arg) => [arg.wire, arg.scalar === "string" ? `${arg.wire}_1` : 1]));
      const params = [...op.queryParams.map((param) => ({ ...param, in: "query" as const })), ...op.headerParams.map((param) => ({ ...param, in: "header" as const })), ...op.cookieParams.map((param) => ({ ...param, in: "cookie" as const }))].filter((param) => !/^idempotency-key$/i.test(param.name));
      for (const param of params) {
        if (calls >= 300) break;
        total += 1;
        // A parameter the spec gives alternatives for (Stripe's created: a range object or an integer) is
        // tried in each form until one reaches the wire.
        const forms = param.example !== undefined ? [param.example] : param.schema.kind === "union" && param.schema.variants.length ? param.schema.variants.map((variant) => synth(variant, ir.schemas, 0, param.name)) : [synth(param.schema, ir.schemas, 0, param.name)];
        // The spec's deepObject style writes a member or an element as name[key]=value.
        const bracket = (param as { style?: string }).style === "deepObject";
        const onWire = (name: string): boolean => name === param.name || (bracket && name.startsWith(`${param.name}[`));
        let sent = false;
        let last = "";
        for (const value of forms) {
          calls += 1;
          const args = {
            path: pathArgs,
            query: param.in === "query" ? { [param.name]: value } : {},
            headers: param.in === "header" ? { [param.name]: String(value) } : {},
            cookies: param.in === "cookie" ? { [param.name]: value } : {},
            ...(binding.body && op.body ? { body: synth(op.body, ir.schemas) } : {}),
          };
          const result = await goCall(ctx, ready, key, args, "call", { script: { steps }, client: { maxRetries: 0 }, binding });
          const exchange = result.wire[0];
          sent = Boolean(
            exchange &&
              (param.in === "query"
                ? [...queryParams(exchange).keys()].some(onWire)
                : param.in === "header"
                  ? exchange.request.headers.some(([name]) => name === param.name.toLowerCase())
                  : exchange.request.headers.some(([name, cookie]) => name === "cookie" && cookie.includes(`${param.name}=`))),
          );
          if (sent) break;
          last = result.outcome.kind === "error" && !exchange ? ` (${result.outcome.error.className}: ${result.outcome.error.message.slice(0, 90)})` : "";
        }
        if (!sent) unreachable.push(`${key} ${param.in} ${param.name}${last}`);
      }
    }
    const evidence: EvidenceRef[] = [{ kind: "wire", summary: `${total - unreachable.length} of ${total} query, header and cookie parameters reached the wire` }];
    for (const line of unreachable.slice(0, 6)) evidence.push({ kind: "wire", summary: `unreachable: ${line}` });
    if (total === 0) return ctx.unknown("no parameter could be tried", evidence);
    if (unreachable.length === 0) return ctx.pass(`every one of ${total} query, header and cookie parameters reaches the wire`, evidence);
    if (unreachable.length / total <= 0.05) return ctx.partial(`${unreachable.length} of ${total} parameters cannot be sent: ${unreachable[0]}`, evidence);
    return ctx.fail(`${unreachable.length} of ${total} parameters cannot be sent: ${unreachable.slice(0, 3).join("; ")}`, evidence);
  }),
  redFixtures: [
    {
      id: "filter-unreachable",
      describe: "the list params struct keeps a filter field but never puts it on the wire",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("go/orders.go", /(\tStatus\s+\*StatusParam\s+)`json:"status,omitempty"`/, '$1`json:"-"`', "drop the status filter from the query"));
      },
    },
  ],
});

// v3: the nullable body field is looked for in the API model (apimodel.ts), so on an exemplar it is the
// pinned spec's. v2 said unknown on every subject without ir.json.
// v4: not-applicable only when the whole pinned spec has no write with a nullable string body field.
// When the spec has one and no bound create or update carries it, the row is unknown (not bound): v3 read
// only the bound roles and called go-github not-applicable although the GitHub spec has 37 such writes.
export const t3 = defineCriterion({
  id: "go-sdk/T3",
  area: "go-sdk",
  version: 5,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.anthropic("packages/param/option.go", 10, "Opt[T] with omitted, null and included"), ref.openai("README.md", 691, "omitzero, api:\"required\", param.Null[T]()")],
  applies(ctx) {
    if (!goModule(ctx.subject)) return { na: "the subject has no Go SDK" };
    if (!apiModel(ctx) && ctx.subject.kind === "exemplar") return ctx.role("create") || ctx.role("update") ? true : { na: "the API has no create or update operation" };
    const target = nullableTarget(ctx);
    if (target) return true;
    return unboundNullableWrites(ctx).length ? true : { na: "no write operation has a nullable body field" };
  },
  run: goRun(async (ctx) => {
    const missing = goMissing();
    if (missing) return ctx.unknown(missing);
    if (!apiModel(ctx)) return ctx.unknown(NO_SPEC);
    const target = nullableTarget(ctx);
    if (!target) {
      const unbound = unboundNullableWrites(ctx);
      return ctx.unknown(unbound.length ? `${unbound.length} write operations of the spec have a nullable string body field (${unbound.slice(0, 2).join(", ")}), and no bound create or update carries one` : "no write operation has a nullable body field");
    }
    const { role, field } = target;
    const ready = await goReady(ctx);
    if ("unknown" in ready) return ctx.unknown(ready.unknown);
    const script = { steps: [{ match: role.match, respond: [role.ok()] }] };
    const base = { ...(role.args.body as Record<string, unknown>) };
    const send = async (body: Record<string, unknown>) => {
      const result = await goCall(ctx, ready, role.opKey, { ...role.args, body }, "call", { script, client: { maxRetries: 0 } });
      const exchange = result.wire[0];
      const parsed = exchange ? (JSON.parse(Buffer.from(exchange.request.bodyBase64, "base64").toString("utf8") || "null") as Record<string, unknown> | null) : undefined;
      return { result, parsed };
    };
    const omittedBody = { ...base };
    delete omittedBody[field];
    const omitted = await send(omittedBody);
    const nulled = await send({ ...base, [field]: null });
    const zero = await send({ ...base, [field]: "" });
    const evidence: EvidenceRef[] = [
      { kind: "wire", summary: `${field} omitted: ${JSON.stringify(omitted.parsed)?.slice(0, 120)}` },
      { kind: "wire", summary: `${field} null: ${JSON.stringify(nulled.parsed)?.slice(0, 120)}` },
      { kind: "wire", summary: `${field} "": ${JSON.stringify(zero.parsed)?.slice(0, 120)}` },
    ];
    if (!omitted.parsed || !nulled.parsed || !zero.parsed) return ctx.unknown(`a write did not reach the wire (${[omitted, nulled, zero].map((entry) => (entry.result.outcome.kind === "error" ? entry.result.outcome.error.message.slice(0, 60) : "ok")).join("; ")})`, evidence);
    const problems: string[] = [];
    if (field in omitted.parsed) problems.push(`an omitted ${field} is sent as ${JSON.stringify(omitted.parsed[field])}`);
    if (!(field in nulled.parsed) || nulled.parsed[field] !== null) problems.push(`an explicit null ${field} is not sent as null`);
    if (zero.parsed[field] !== "") problems.push(`a zero-value ${field} is not sent as ""`);
    // Null and omitted are the PATCH distinction the row is about; a wrong zero value alone is partial.
    if (problems.some((problem) => !problem.startsWith("a zero-value"))) return ctx.fail(problems.join("; "), evidence);
    if (problems.length) return ctx.partial(problems.join("; "), evidence);
    return ctx.pass(`omitted, null and "" for ${field} reach the wire as three different bodies`, evidence);
  }),
  redFixtures: [
    {
      id: "null-is-omitted",
      describe: "an explicit null marshals the same as an absent field",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("go/internal/runtime/opt.go", "func (o Opt[T]) IsZero() bool { return o.state == optAbsent }", "func (o Opt[T]) IsZero() bool { return o.state != optSet }", "null counts as absent"));
      },
    },
  ],
});

/** Write operations of the pinned spec (POST, PUT, PATCH) whose JSON body has a nullable string field, as "KEY field". */
function unboundNullableWrites(ctx: ApplyContext): string[] {
  const spec = ctx.spec();
  if (!spec) return [];
  const isObj = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
  const resolve = (value: unknown, depth = 0): Record<string, unknown> | undefined => {
    if (!isObj(value) || depth > 6) return undefined;
    if (typeof value.$ref === "string" && value.$ref.startsWith("#/")) {
      let node: unknown = spec.root;
      for (const part of value.$ref.slice(2).split("/")) node = isObj(node) ? node[decodeURIComponent(part.replace(/~1/g, "/").replace(/~0/g, "~"))] : undefined;
      return resolve(node, depth + 1);
    }
    return value;
  };
  const nullableString = (value: unknown): boolean => {
    const field = resolve(value);
    if (!field) return false;
    const types = Array.isArray(field.type) ? field.type.map(String) : typeof field.type === "string" ? [field.type] : [];
    return types.includes("string") && (field.nullable === true || types.includes("null"));
  };
  const found: string[] = [];
  for (const op of spec.operations) {
    if (!["POST", "PUT", "PATCH"].includes(op.method)) continue;
    const body = resolve(op.body?.schema);
    const props = body && isObj(body.properties) ? body.properties : undefined;
    const field = props ? Object.keys(props).find((name) => nullableString(props[name])) : undefined;
    if (field) found.push(`${op.key} ${field}`);
  }
  return found;
}

function nullableTarget(ctx: ApplyContext): { role: RoleBinding; field: string } | undefined {
  for (const name of ["update", "create"] as const) {
    const role = ctx.role(name);
    const body = role?.args.body;
    if (!role || !body || typeof body !== "object") continue;
    const model = apiModel(ctx);
    const op = opOf(model?.resources.flatMap((resource) => resource.operations) ?? [], role.opKey);
    const schema = op?.body;
    const props = schema?.kind === "object" ? schema.properties : schema?.kind === "ref" ? (() => { const named = model?.schemas[schema.name]; return named?.kind === "object" ? named.properties : undefined; })() : undefined;
    const field = props ? Object.entries(props).find(([, inner]) => (inner as { nullable?: boolean }).nullable && inner.kind === "string")?.[0] : undefined;
    if (field) return { role, field };
  }
  return undefined;
}

// v2: run through the bench Go driver, and "reachable" reads what a caller can reach on the decoded
// value: its JSON encoding, its exported fields three levels deep (a raw body kept as []byte, stripe-go's
// LastResponse.RawJSON) and its getters (RawJSON(), ExtraFields()), not only a MarshalJSON that re-emits
// extra members.
export const t4 = defineCriterion({
  id: "go-sdk/T4",
  area: "go-sdk",
  version: 3,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("README.md", 1328, "RawJSON() and ExtraFields()"), ref.anthropic("packages/respjson/respjson.go", 1, "Field.Valid() and Field.Raw()")],
  applies(ctx) {
    if (!goModule(ctx.subject)) return { na: "the subject has no Go SDK" };
    const get = ctx.role("get");
    return get && get.ok().body && "json" in get.ok().body! ? true : { na: "the API has no get operation with a JSON object response" };
  },
  run: goRun(async (ctx) => {
    const ready = await goReady(ctx);
    if ("unknown" in ready) return ctx.unknown(ready.unknown);
    const get = ctx.role("get")!;
    if (!goBindingFor(ctx.subject, get.opKey)) return ctx.unknown(`the manifest has no Go binding for ${get.opKey}`);
    const ok = get.ok();
    const body = (ok.body as { json: unknown }).json;
    if (!body || typeof body !== "object" || Array.isArray(body)) return ctx.unknown("the get response is not a JSON object");
    const changed: Record<string, unknown> = { ...(body as Record<string, unknown>), bench_new_field: { nested: 1 } };
    const enumField = enumProperty(ctx, get.opKey);
    if (enumField) changed[enumField] = "bench_unknown_variant";
    const result = await goCall(ctx, ready, get.opKey, get.args, "call", { script: { steps: [{ match: get.match, respond: [{ ...ok, body: { json: changed } }] }] }, client: { maxRetries: 0 }, deep: true });
    const text = result.outcome.kind === "value" ? JSON.stringify(result.outcome.value) ?? "" : "";
    const reach = [text, ...Object.values(result.probe.valueFields ?? {}), JSON.stringify(result.probe.accessors ?? {})];
    const where = (needle: string): string | undefined => {
      if (text.includes(needle)) return "the value's JSON";
      const field = Object.entries(result.probe.valueFields ?? {}).find(([, value]) => value.includes(needle))?.[0];
      if (field) return `field ${field}`;
      const getter = Object.entries(result.probe.accessors ?? {}).find(([, value]) => JSON.stringify(value).includes(needle))?.[0];
      return getter ? `getter ${getter}` : undefined;
    };
    const evidence: EvidenceRef[] = [{ kind: "result", summary: `response with an unknown field${enumField ? ` and an unknown ${enumField} value` : ""}: ${result.outcome.kind === "error" ? `${result.outcome.error.className}: ${result.outcome.error.message.slice(0, 120)}` : `${text.slice(0, 120)}; bench_new_field reachable through ${where("bench_new_field") ?? "nothing"}`}` }];
    if (result.outcome.kind === "error") return ctx.fail("a response with a new field or enum value does not decode", evidence);
    const problems: string[] = [];
    if (!reach.some((value) => value.includes("bench_new_field"))) problems.push("the unknown field is not reachable after decode (not in the value's JSON, its fields or its getters)");
    if (enumField && !reach.some((value) => value.includes("bench_unknown_variant"))) problems.push(`the unknown ${enumField} value is lost`);
    if (problems.length) return ctx.partial(`it decodes, but ${problems.join("; ")}`, evidence);
    return ctx.pass(enumField ? `an unknown field and an unknown ${enumField} value decode without error and stay reachable (${where("bench_new_field")})` : `an unknown field decodes without error and stays reachable (${where("bench_new_field")})`, evidence);
  }),
  redFixtures: [
    {
      id: "strict-decoder",
      describe: "the model decoder rejects members the description does not declare",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("go/internal/runtime/decode.go", "\tdec.UseNumber()\n\tif err := dec.Decode(out); err != nil {", "\tdec.UseNumber()\n\tdec.DisallowUnknownFields()\n\tif err := dec.Decode(out); err != nil {", "reject unknown members"));
      },
    },
  ],
});

function enumProperty(ctx: { subject: { root: string } }, opKey: string): string | undefined {
  const ir = readIr(ctx.subject.root);
  const op = opOf(ir?.resources.flatMap((resource) => resource.operations) ?? [], opKey);
  let schema = op?.success;
  if (schema?.kind === "ref") schema = ir?.schemas[schema.name];
  if (schema?.kind !== "object") return undefined;
  return Object.entries(schema.properties).find(([, inner]) => inner.kind === "string" && Boolean(inner.enum?.length))?.[0];
}

const BIG = "9007199254740993";

export const t5 = defineCriterion({
  id: "go-sdk/T5",
  area: "go-sdk",
  version: 3,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.stripe("paymentintent.go", 10651, "Amount int64")],
  applies(ctx) {
    if (!goModule(ctx.subject)) return { na: "the subject has no Go SDK" };
    return readIr(ctx.subject.root) || ctx.role("get") ? true : { na: "the subject carries no API model and no get operation to read integer fields from" };
  },
  async run(ctx) {
    const ready = await goReady(ctx);
    if ("unknown" in ready) return ctx.unknown(ready.unknown);
    const ir = readIr(ctx.subject.root);
    let integers = 0;
    const floats: string[] = [];
    const get = ctx.role("get");
    const getBinding = get ? goBindingFor(ctx.subject, get.opKey) : undefined;
    const okBody = get ? (get.ok().body as { json?: unknown } | undefined)?.json : undefined;
    if (ir) {
      // The model's integer properties, matched to the Go struct of the same schema by JSON tag.
      for (const [name, schema] of Object.entries(ir.schemas)) {
        if (schema.kind !== "object") continue;
        const goType = typeDecl(ready.scan, name.replace(/[^A-Za-z0-9]/g, "").replace(/^./, (char) => char.toUpperCase()));
        if (!goType?.fields) continue;
        for (const [prop, inner] of Object.entries(schema.properties)) {
          if (inner.kind !== "integer") continue;
          const field = goType.fields.find((candidate) => new RegExp(`json:"${prop}[,"]`).test(candidate.tag ?? ""));
          if (!field) continue;
          integers += 1;
          if (/float/.test(field.type)) floats.push(`${goType.name}.${field.name} ${field.type}`);
        }
      }
    } else if (getBinding && okBody && typeof okBody === "object") {
      // No model: the integer members of the get operation's own sample response, matched by JSON tag
      // to the struct its Go method returns (and the structs of its object members, one level down).
      const decl = bindingMethod(ready.scan, ready.clientType, getBinding);
      const walk = (value: unknown, typeName: string | undefined, depth: number): void => {
        const goType = typeName ? typeDecl(ready.scan, typeName) : undefined;
        if (!goType?.fields || !value || typeof value !== "object" || Array.isArray(value) || depth > 2) return;
        for (const [key, member] of Object.entries(value as Record<string, unknown>)) {
          const field = goType.fields.find((candidate) => new RegExp(`json:"${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[,"]`).test(candidate.tag ?? ""));
          if (!field) continue;
          if (typeof member === "number" && Number.isInteger(member)) {
            integers += 1;
            if (/float/.test(field.type)) floats.push(`${goType.name}.${field.name} ${field.type}`);
          } else if (member && typeof member === "object" && !Array.isArray(member)) walk(member, bareType(field.type), depth + 1);
        }
      };
      walk(okBody, decl?.results?.[0] ? bareType(decl.results[0]) : undefined, 0);
    }
    const evidence: EvidenceRef[] = [{ kind: "text", summary: `${integers} integer fields found in Go models (${ir ? "from the model" : "from the get operation's sample response"}); ${floats.length} are floats${floats.length ? `: ${floats.slice(0, 4).join(", ")}` : ""}` }];
    // 2^53 + 1 in the get response's first integer member, decoded by the SDK in a Go consumer and
    // encoded back by encoding/json (which keeps int64 exact): the value must come back unchanged.
    const intField = okBody && typeof okBody === "object" && !Array.isArray(okBody) ? Object.entries(okBody as Record<string, unknown>).find(([, value]) => typeof value === "number" && Number.isInteger(value))?.[0] : undefined;
    if (get && getBinding && intField) {
      const json = JSON.stringify(okBody).replace(new RegExp(`"${intField}":-?\\d+(\\.\\d+)?`), `"${intField}":${BIG}`);
      const result = await probeOnce(ctx, ready, get, getBinding, [{ status: get.ok().status, headers: { "content-type": "application/json" }, body: { text: json } }]);
      if ("error" in result) return ctx.unknown(result.error, evidence);
      if (result.setup) return ctx.unknown(`the probe could not call ${getBinding.service}.${getBinding.method}: ${result.setup}`, evidence);
      const back = result.value ? new RegExp(`"${intField}":(-?[0-9.e+]+)`).exec(result.value)?.[1] : undefined;
      evidence.push({ kind: "result", summary: `${intField} = 2^53 + 1 on the wire: ${result.err ? `${result.err.type}: ${result.err.error.slice(0, 100)}` : `decoded and re-encoded as ${back ?? "(not found in the result)"}`}` });
      if (result.err) floats.push(`${intField} = 2^53 + 1 did not decode (${result.err.error.slice(0, 60)})`);
      else if (back !== undefined && back !== BIG) floats.push(`${intField} = 2^53 + 1 came back as ${back}`);
    }
    if (integers === 0) return ctx.unknown("no integer field could be matched to a Go model field", evidence);
    if (floats.length) return ctx.fail(`${floats.length} integer fields are not exact: ${floats.slice(0, 3).join(", ")}`, evidence);
    return ctx.pass(`all ${integers} integer fields matched to Go models are integer types${intField ? ", and 2^53 + 1 round-trips exactly" : ""}`, evidence);
  },
  redFixtures: [
    {
      id: "integer-as-float",
      describe: "an integer amount field is a float64",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("go/models_orders.go", /Total(\s+)int64/, "Total$1float64", "Order.Total becomes float64"));
      },
    },
  ],
});

export const t7 = defineCriterion({
  id: "go-sdk/T7",
  area: "go-sdk",
  version: 3,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("internal/requestconfig/requestconfig.go", 42, "encodePathParam maps . and .. to %2E and %2E%2E"), ref.anthropic("model.go", 56, "missing required model_id parameter")],
  applies(ctx) {
    if (!goModule(ctx.subject)) return { na: "the subject has no Go SDK" };
    const get = ctx.role("get");
    return get && Object.keys(get.args.path).length ? true : { na: "the API has no get operation with a path parameter" };
  },
  async run(ctx) {
    // A consumer program built against the package calls the get operation with each path value; the
    // recording server answers every request 404 and keeps the path the SDK sent.
    const ready = await goReady(ctx);
    if ("unknown" in ready) return ctx.unknown(ready.unknown);
    const get = ctx.role("get")!;
    const binding = goBindingFor(ctx.subject, get.opKey);
    if (!binding) return ctx.unknown(`the manifest has no Go binding for ${get.opKey}`);
    const name = Object.keys(get.args.path)[0]!;
    const server = await ctx.server();
    server.load({ steps: [], fallback: { status: 404, headers: { "content-type": "application/json" }, body: { json: {} } } });
    const call = async (value: string) => {
      const before = server.exchanges().length;
      const probed = await goProbe(ctx, ready.mod, ready.scan, [{ id: "t7", service: binding.service, method: binding.method, args: probeArgs(binding, { ...get.args.path, [name]: value }), baseUrl: server.url, apiKey: "bench-canary-t7", maxRetries: 0 }]);
      return { probed, result: probed.results?.[0], wire: server.exchanges().slice(before) };
    };
    const evidence: EvidenceRef[] = [];
    const problems: string[] = [];
    const empty = await call("");
    if (!empty.result) return ctx.unknown(empty.probed.error ?? "the probe did not run");
    if (empty.result.setup) return ctx.unknown(`the probe could not build the client: ${empty.result.setup}`);
    evidence.push({ kind: "wire", summary: `${name}="": ${empty.wire.length} requests, ${empty.result.err ? empty.result.err.error.slice(0, 80) : "no error"}` });
    if (empty.wire.length || !empty.result.err) problems.push(`an empty ${name} is sent (${empty.wire.map((exchange) => exchange.request.path).join(", ")}) instead of failing before any I/O`);
    for (const [value, expect] of [["..", /%2E%2E/i], [".", /%2E(?![0-9A-F])/i], ["a/b", /a%2Fb/i], ["c?x=1", /c%3Fx(%3D|=)1/i]] as const) {
      const result = await call(value);
      const path = result.wire[0]?.request.path ?? "";
      evidence.push({ kind: "wire", summary: `${name}=${JSON.stringify(value)}: ${path || "no request"}` });
      if (!result.wire.length) problems.push(`${name}=${JSON.stringify(value)} was refused`);
      else if (!expect.test(path)) problems.push(`${name}=${JSON.stringify(value)} is sent as ${path}`);
    }
    if (problems.length >= 3) return ctx.fail(problems.join("; "), evidence);
    if (problems.length) return ctx.partial(problems.join("; "), evidence);
    return ctx.pass(`an empty ${name} fails before any I/O; ., .., / and ? are escaped in the path`, evidence);
  },
  redFixtures: [
    {
      id: "raw-path-values",
      describe: "path values are pasted into the URL unescaped",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("go/internal/runtime/path.go", "func escapeComponent(value string) string {\n", "func escapeComponent(value string) string {\n\tif value != \"\" {\n\t\treturn value\n\t}\n", "no escaping"));
      },
    },
  ],
});

// v3: enums and dates are those of the API model (apimodel.ts), so on an exemplar they are the pinned
// spec's. A schema name is matched to a Go type as written or in PascalCase (payment_intent is
// PaymentIntent); v2 only dropped the separators, which matches the names Lockstep emits and few others.
// A field whose type is a struct embedding time.Time counts as time.Time.
export const t6 = defineCriterion({
  id: "go-sdk/T6",
  area: "go-sdk",
  version: 4,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.stripe("customer.go", 45, "type CustomerTaxExempt string with prefixed constants"), ref.anthropic("message.go", 11617, "union AsAny() returns nil for an unknown type")],
  applies(ctx) {
    if (!goModule(ctx.subject)) return { na: "the subject has no Go SDK" };
    return apiModel(ctx) || ctx.subject.kind === "exemplar" ? true : { na: "the subject carries no API model to read enums and dates from" };
  },
  async run(ctx) {
    const ready = await goReady(ctx);
    if ("unknown" in ready) return ctx.unknown(ready.unknown);
    const ir = apiModel(ctx);
    if (!ir) return ctx.unknown(NO_SPEC);
    let enums = 0;
    let dates = 0;
    const untypedEnums: string[] = [];
    const noValues: string[] = [];
    const stringDates: string[] = [];
    const goName = goTypeNames;
    // A named struct that embeds time.Time (go-github's Timestamp) is a time.Time to its caller: every
    // method and the value itself are promoted.
    const embedsTime = (name: string): boolean => Boolean(typeDecl(ready.scan, name)?.fields?.some((field) => field.embedded && field.type === "time.Time"));
    for (const [name, schema] of Object.entries(ir.schemas)) {
      if (schema.kind !== "object") continue;
      const goType = goName(name).map((candidate) => typeDecl(ready.scan, candidate)).find((decl) => decl?.fields);
      if (!goType?.fields) continue;
      for (const [prop, inner] of Object.entries(schema.properties)) {
        const field = goType.fields.find((candidate) => new RegExp(`json:"${prop}[,"]`).test(candidate.tag ?? ""));
        if (!field) continue;
        const bare = bareType(field.type.replace(/^Nullable\[(.*)\]$/, "$1"));
        if (inner.kind === "string" && inner.enum?.length) {
          enums += 1;
          if (bare === "string") untypedEnums.push(`${goType.name}.${field.name}`);
          else if (!ready.scan.decls.some((decl) => decl.kind === "func" && decl.name === `${bare}Values`)) noValues.push(bare);
        }
        if (inner.kind === "string" && (inner.format === "date-time" || inner.format === "date")) {
          dates += 1;
          if (!/time\.Time/.test(field.type) && !embedsTime(bare)) stringDates.push(`${goType.name}.${field.name} ${field.type}`);
        }
      }
    }
    const evidence: EvidenceRef[] = [
      { kind: "text", summary: `${enums} enum fields: ${untypedEnums.length} plain string${untypedEnums.length ? ` (${untypedEnums.slice(0, 3).join(", ")})` : ""}, ${new Set(noValues).size} typed without Values()` },
      { kind: "text", summary: `${dates} date or date-time fields: ${stringDates.length} not time.Time${stringDates.length ? ` (${stringDates.slice(0, 3).join(", ")})` : ""}` },
    ];
    if (enums + dates === 0) return ctx.unknown("no enum or date field could be matched to a Go model field", evidence);
    if (enums && untypedEnums.length > enums / 2) return ctx.fail(`${untypedEnums.length} of ${enums} enum fields are plain strings`, evidence);
    const problems: string[] = [];
    if (untypedEnums.length) problems.push(`${untypedEnums.length} enum fields are plain strings`);
    if (noValues.length) problems.push(`enum types without a Values() func: ${[...new Set(noValues)].slice(0, 3).join(", ")}`);
    if (stringDates.length) problems.push(`${stringDates.length} of ${dates} date fields are not time.Time`);
    if (problems.length) return ctx.partial(problems.join("; "), evidence);
    return ctx.pass(`${enums} enum fields are typed constants with Values(), and ${dates} date fields are time.Time`, evidence);
  },
  redFixtures: [
    {
      id: "enums-as-strings",
      describe: "enum fields are plain strings",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFiles(["go/models_*.go"], /^(\t\w+\s+)(\*?)(?:Opt\[)?(\w+Param)\]?(\s+`json)/gm, "$1$2string$4", "enum fields become string"));
      },
    },
  ],
});

export const criteria = [t1, t2, t3, t4, t5, t6, t7];
