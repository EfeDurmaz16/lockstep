// py-sdk model rows: T4 response enums are open, so a value the server adds later never raises, with
// strict validation on or off; T5 formats map to Python types (date-time to datetime, date to date).
// The spec (bench's own reading, never the subject's model) names the enum field and the date-time field
// of the main call's response; the server sends values.
import type { OwnedRunContext } from "../../core/context.js";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import { replaceInFiles, writeFile } from "../../core/mutation.js";
import { roleWhere, type RoleBinding } from "../../core/roles.js";
import type { EvidenceRef } from "../../core/types.js";
import { join } from "node:path";
import { NO_EGRESS } from "./auth.js";
import { ref } from "./refs.js";
import { boundMethods, PLAIN_DICTS_PATCH, pyBinding, pyWorker, readText, runProbe, schemaTypes, specBoundBinding, specField, specOpOf } from "./support.js";

type Node = Record<string, unknown>;
const isString = (node: Node): boolean => schemaTypes(node).includes("string") || (schemaTypes(node).length === 0 && Array.isArray(node.enum));
const ENUM = (node: Node): boolean => {
  const values = Array.isArray(node.enum) ? node.enum.filter((value) => value !== null) : [];
  return isString(node) && values.length > 0 && values.every((value) => typeof value === "string");
};
const isDate = (node: Node): boolean => isString(node) && (node.format === "date-time" || node.format === "date");
/** T5 v4: a nullable date (anyOf or oneOf of one date string and null, the OpenAPI 3.1 way) is a date field too. */
const DATE = (node: Node): boolean => {
  if (isDate(node)) return true;
  for (const key of ["anyOf", "oneOf"] as const) {
    const variants = Array.isArray(node[key]) ? (node[key] as unknown[]).filter((entry): entry is Node => Boolean(entry) && typeof entry === "object" && !Array.isArray(entry)) : [];
    const rest = variants.filter((variant) => variant.type !== "null");
    if (variants.length && rest.length === 1 && isDate(rest[0]!)) return true;
  }
  return false;
};
/** The format of a date field, seen through a nullable wrapper. */
function dateFormat(node: Node): string {
  if (typeof node.format === "string") return node.format;
  for (const key of ["anyOf", "oneOf"] as const) for (const variant of Array.isArray(node[key]) ? (node[key] as Node[]) : []) if (variant && typeof variant.format === "string") return variant.format;
  return "date-time";
}

/** The first field of a role's (or an operation key's) 2xx response that passes test, read from the spec. */
function responseField(ctx: Pick<RunContext, "spec">, roleOrKey: RoleBinding | string, test: (node: Node) => boolean): { name: string; node: Node } | undefined {
  const model = ctx.spec();
  const op = specOpOf(ctx, roleOrKey);
  return model && op?.success?.schema !== undefined ? specField(model.root, op.success.schema, test) : undefined;
}

/**
 * The get role, or another get of the API whose response has the field the row needs (policy rule 6:
 * not-applicable only when no operation has one). v3: the field is read from the spec, not the kit's model.
 */
function mainRole(ctx: Pick<RunContext, "role" | "subject" | "spec">, test: (node: Node) => boolean) {
  const role = roleWhere(ctx, "get", (opKey, op) => op.method === "get" && op.kind !== "list" && Boolean(responseField(ctx, opKey, test)));
  // T5 v4: an exemplar's roles.json is taken as written, so roleWhere keeps its get role. When that
  // role's response lacks the field, another GET the exemplar's bindings name (fewest path parameters
  // first, no list) whose spec response has it is bound from the spec, as roleWhere does on a kit.
  if (!role || ctx.subject.kind !== "exemplar" || !ctx.spec() || responseField(ctx, role, test)) return role;
  const other = boundMethods(ctx.subject)
    .map((method) => ({ method, op: specOpOf(ctx, method.key.split("#")[0]!) }))
    .filter((entry) => entry.op?.method === "GET" && /\{[^}]+\}$/.test(entry.op.path) && Boolean(responseField(ctx, entry.method.key.split("#")[0]!, test)))
    .sort((a, b) => a.op!.params.filter((param) => param.in === "path").length - b.op!.params.filter((param) => param.in === "path").length)[0];
  return (other && specBoundBinding(ctx, other.method.key, role)) ?? role;
}

/** Not-applicable when the spec gives no get of the API the field (roleWhere looked at every get of a kit). */
function fieldApplies(ctx: Pick<RunContext, "has" | "role" | "subject" | "spec">, test: (node: Node) => boolean, what: string): true | { na: string } {
  if (!ctx.has("python")) return { na: "the subject has no Python SDK" };
  const role = mainRole(ctx, test);
  if (!role) return { na: "the API has no get operation" };
  // An exemplar can call only the operations its bindings name, so a missing field there is unknown, not n/a.
  if (ctx.subject.kind !== "exemplar" && ctx.spec() && specOpOf(ctx, role) && !responseField(ctx, role, test)) return { na: `no get operation's response has ${what}` };
  return true;
}

function bodyJson(respond: { body?: unknown }): Record<string, unknown> | undefined {
  const body = respond.body as { json?: unknown } | undefined;
  return body?.json && typeof body.json === "object" && !Array.isArray(body.json) ? (body.json as Record<string, unknown>) : undefined;
}

/** Client options that turn strict response validation on, most specific first. */
const STRICT_OPTIONS = [{ validate: true }, { strict_response_validation: true }, { _strict_response_validation: true }];

export const t4 = defineCriterion({
  id: "py-sdk/T4",
  area: "py-sdk",
  // v2: picks a get whose response has an enum field (roleWhere) instead of not-applicable on the get role.
  // v3: the enum field is read from the spec, not the kit's ir.json, so a pinned spec serves an exemplar too.
  version: 4,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.stripe("README.md", 300, "open vs closed enums"), ref.azureGuide("docs/python/design.md", 528, "python-models-enum-string")],
  applies(ctx) {
    return fieldApplies(ctx, ENUM, "an enum field");
  },
  async run(ctx) {
    const role = mainRole(ctx, ENUM)!;
    const binding = pyBinding(ctx, role.opKey);
    if (!binding) return ctx.unknown(`the manifest has no python binding for ${role.opKey}`);
    if (!ctx.spec()) return ctx.unknown("no pinned spec to find an enum field of the main call's response in");
    const found = responseField(ctx, role, ENUM);
    if (!found) return ctx.unknown(`the spec gives the response of ${role.opKey} no enum field, and bench can call no other get of this subject`);
    const field = found.name;
    const ok = role.ok();
    const script = { steps: [{ match: role.match, respond: [{ ...ok, body: { json: { ...bodyJson(ok), [field]: "bench_new_value" } } }] }] };
    const probes = { "probe:call": { kind: "call" as const, binding, types: [[field]] } };
    const evidence: EvidenceRef[] = [];
    const plain = await pyWorker(ctx, { probes }, { env: NO_EGRESS });
    const lenient = await runProbe(plain, "probe:call", role.args, { script });
    evidence.push({ kind: "result", summary: `default client, ${field}="bench_new_value": ${lenient.report?.ok ? "parsed" : `${lenient.report?.name}: ${String(lenient.report?.str).slice(0, 120)}`}` });
    if (!lenient.report?.ok) return ctx.fail(`a new value of ${field} raises ${lenient.report?.name ?? lenient.failure} with the default client`, evidence);

    const spec = (ctx as OwnedRunContext).loadSpec("python");
    for (const options of STRICT_OPTIONS) {
      const worker = await ctx
        .worker("python", { env: NO_EGRESS, client: { ...(spec.client ?? {}), options: { ...(spec.client?.options ?? {}), ...options } } })
        .catch(() => undefined);
      if (!worker) continue;
      const result = await worker.call(role.opKey, role.args, "call", { script });
      const name = Object.keys(options)[0];
      evidence.push({ kind: "result", summary: `${name}=True, ${field}="bench_new_value": ${result.outcome.kind === "value" ? "parsed" : `${result.outcome.error.className}: ${result.outcome.error.message.slice(0, 120)}`}` });
      if (result.outcome.kind === "error" && result.outcome.error.isSdkError) return ctx.fail(`with ${name}=True a new value of ${field} raises ${result.outcome.error.className}`, evidence);
      return ctx.pass(`a new value of ${field} parses with the default client and with ${name}=True`, evidence);
    }
    return ctx.pass(`a new value of ${field} parses (the client has no strict validation option to try)`, evidence);
  },
  redFixtures: [
    {
      id: "always-strict",
      describe: "every call validates its response strictly, so a new enum value raises",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFiles(["src/harbor/_runtime/_async/_client.py", "src/harbor/_runtime/_sync/_client.py"], "built = validate_type(value, cast_to) if self._strict else construct_type(value, cast_to)", "built = validate_type(value, cast_to)", "validate every response"));
      },
    },
  ],
});

export const t5 = defineCriterion({
  id: "py-sdk/T5",
  area: "py-sdk",
  // v2: picks a get whose response has a date or date-time field (roleWhere) instead of not-applicable on the get role.
  // v3: the date field is read from the spec, not the kit's ir.json, so a pinned spec serves an exemplar too.
  // v4: a nullable date (anyOf of a date string and null) counts as a date field, and on an exemplar
  // any GET its bindings name is tried, not only the get role (v3 stopped at "bench can call no other
  // get" on openai-python, whose spec has one date field, on another get).
  version: 4,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.azurePython("sdk/keyvault/azure-keyvault-secrets/azure/keyvault/secrets/_models.py", 110, "def created_on(self) -> Optional[datetime]")],
  applies(ctx) {
    return fieldApplies(ctx, DATE, "a date-time or date field");
  },
  async run(ctx) {
    const role = mainRole(ctx, DATE)!;
    const binding = pyBinding(ctx, role.opKey);
    if (!binding) return ctx.unknown(`the manifest has no python binding for ${role.opKey}`);
    if (!ctx.spec()) return ctx.unknown("no pinned spec to find a date-time field of the main call's response in");
    const found = responseField(ctx, role, DATE);
    if (!found) return ctx.unknown(`the spec gives the response of ${role.opKey} no date-time or date field, and bench can call no other get of this subject`);
    const field = found.name;
    const format = dateFormat(found.node);
    const ok = role.ok();
    const value = format === "date" ? "2026-11-18" : "2026-11-18T10:20:30Z";
    const worker = await pyWorker(ctx, { probes: { "probe:call": { kind: "call", binding, types: [[field]] } } }, { env: NO_EGRESS });
    const { report, failure } = await runProbe(worker, "probe:call", role.args, { script: { steps: [{ match: role.match, respond: [{ ...ok, body: { json: { ...bodyJson(ok), [field]: value } } }] }] } });
    if (!report?.ok) return ctx.unknown(`the main call did not return: ${failure ?? report?.str}`);
    const type = (report.valueTypes as Record<string, string> | undefined)?.[field] ?? "?";
    const evidence: EvidenceRef[] = [{ kind: "result", summary: `${field} (format ${format}) = ${JSON.stringify(value)} comes back as ${type}` }];
    const wanted = format === "date" ? /^datetime\.date$/ : /^datetime\.datetime$/;
    if (!wanted.test(type)) return ctx.fail(`${field} has format ${format} but comes back as ${type}`, evidence);
    return ctx.pass(`${field} (format ${format}) comes back as ${type}`, evidence);
  },
  redFixtures: [
    {
      id: "plain-dicts",
      describe: "on an API with date-time fields, every resource method returns a plain JSON dict",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "file:bench/criteria/py-sdk/red/dates.yaml" });
        const pkg = base.manifest?.packages.python;
        const init = join(pkg?.importRoot ?? "src", pkg?.module ?? "datebook", "__init__.py");
        return fx.mutate(base, writeFile(init, (readText(join(base.root, init)) ?? "") + PLAIN_DICTS_PATCH, "resource methods return plain dicts"));
      },
    },
  ],
});
