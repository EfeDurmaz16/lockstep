// ts-sdk model rows that join the wire with the declarations: E4 modeled errors per operation (a 4xx the
// spec declares is thrown as an SDK error whose declared type reaches the error model's fields without a
// cast, and an undeclared status still lands under the same base); T5 int64 precision (a response int64
// above 2^53 arrives with every digit, and its declared type is not a bare number).
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { OpBinding } from "../../../src/wirekit/index.js";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import { replaceInFile } from "../../core/mutation.js";
import { roleWhere, synth, type RoleBinding, type Schema } from "../../core/roles.js";
import { specOperationFor, synthSchema, type SpecOperation } from "../../core/spec.js";
import type { EvidenceRef } from "../../core/types.js";
import { readDeclarations } from "./decl.js";
import { tsBinding } from "./probe.js";
import { ref } from "./refs.js";
import { errorModels, formattedFields, isDecimal, isInt64 } from "./specread.js";
import { constructPrelude, CONSTRUCT_EXPORT, tsPackage, writeProbeAdapter, type ProbeOutcome } from "./support.js";

const GENERIC = new Set(["Error", "TypeError", "DOMException", "Object", "?"]);

function specOf(ctx: Pick<RunContext, "spec" | "subject">, opKey: string): SpecOperation | undefined {
  const model = ctx.spec();
  if (!model) return undefined;
  const keys = new Set((ctx.subject.manifest?.operations ?? []).map((row) => row.key.split("#")[0]!));
  return specOperationFor(model, opKey, keys);
}

/** The role E4 measures: a get (else list) whose operation declares a 4xx error model; for an exemplar, its get or list. */
function erroringRole(ctx: Pick<RunContext, "spec" | "subject" | "role">): RoleBinding | undefined {
  const model = ctx.spec();
  const declares = (opKey: string): boolean => {
    const op = specOf(ctx, opKey);
    return Boolean(model && op && errorModels(model, op).length);
  };
  if (!model) return ctx.role("get") ?? ctx.role("list");
  return roleWhere(ctx, "get", (opKey) => declares(opKey)) ?? roleWhere(ctx, "list", (opKey) => declares(opKey));
}

/** Field paths of an error body: its top-level keys, or the keys inside a one-key envelope ({ error: {...} }); message is left out. */
function leavesOf(value: unknown): string[][] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 1 && entries[0]![1] && typeof entries[0]![1] === "object" && !Array.isArray(entries[0]![1])) {
    return Object.keys(entries[0]![1] as object).filter((key) => key !== "message").map((key) => [entries[0]![0], key]);
  }
  return entries.map(([key]) => key).filter((key) => key !== "message").map((key) => [key]);
}

/** Where an SDK may put a field of the error model on the error: on a body or error member, or on the error itself. */
function candidates(leaf: string[]): string[][] {
  const tails = leaf.length > 1 ? [leaf, leaf.slice(1)] : [leaf];
  const out = new Map<string, string[]>();
  for (const tail of tails) for (const path of [["body", ...tail], ["error", ...tail], ["data", ...tail], tail]) out.set(path.join("."), path);
  return [...out.values()];
}

export const e4 = defineCriterion({
  id: "ts-sdk/E4",
  area: "ts-sdk",
  version: 1,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [
    ref.aws("supplemental-docs/ERROR_HANDLING.md", 62, "modeled vs unmodeled exceptions"),
    ref.stripe("src/Error.ts", 250, "typed StripeCardError.decline_code"),
    ref.openai("src/core/error.ts", 11, "code, param and type typed on APIError"),
  ],
  applies(ctx) {
    if (!ctx.has("ts")) return { na: "the subject has no TypeScript SDK" };
    if (!tsPackage(ctx.subject)) return { na: "the manifest names no TypeScript entry" };
    const model = ctx.spec();
    if (model && !model.operations.some((op) => errorModels(model, op).length)) return { na: "the spec declares no 4xx error model" };
    return erroringRole(ctx) ? true : { na: "the API has no get or list operation to call" };
  },
  async run(ctx) {
    const role = erroringRole(ctx)!;
    const binding = tsBinding(ctx.subject, role.opKey);
    if (!binding) return ctx.unknown(`the manifest has no TypeScript binding for ${role.opKey}`);
    const model = ctx.spec();
    const op = specOf(ctx, role.opKey);
    // The error model: the spec's declared 4xx schema for this operation (kits), or the API's own error
    // shape from the exemplar's roles (an exemplar carries no spec).
    let status = 400;
    let body: unknown;
    if (model && op) {
      const declared = errorModels(model, op)[0];
      if (!declared) return ctx.unknown(`${role.opKey} declares no 4xx error model`);
      status = declared.status;
      body = synth(synthSchema(model.root, declared.schema) as Schema, {});
    } else body = (role.error(status).body as { json?: unknown } | undefined)?.json;
    const leaves = leavesOf(body);
    if (!leaves.length) return ctx.unknown(`the ${status} error model has no field besides message to read`);

    const adapter = writeProbeAdapter(ctx.scratch, { "probe:call": { binding } }, ctx.subject);
    const worker = await ctx.worker("ts", { adapter, bindings: { "probe:call": { kind: "adapter" } as OpBinding } });
    const fire = async (code: number, json: unknown): Promise<ProbeOutcome> => {
      const result = await worker.call("probe:call", role.args, "call", { script: { steps: [{ match: role.match, respond: [{ status: code, headers: { "content-type": "application/json", "request-id": `req_e4_${code}`, "x-request-id": `req_e4_${code}` }, body: { json } }] }] }, options: { maxRetries: 0 } });
      return result.outcome.kind === "value" ? (result.outcome.value as ProbeOutcome) : { ok: false, name: result.outcome.error.className, message: result.outcome.error.message, chain: [] };
    };
    const modeled = await fire(status, body);
    const unmodeled = await fire(418, (role.error(418).body as { json?: unknown } | undefined)?.json ?? {});
    const evidence: EvidenceRef[] = [{ kind: "result", summary: `${status} with the declared model -> ${modeled.ok ? "no error" : `${modeled.name} (${(modeled.chain ?? []).join(" < ")})`}; 418 -> ${unmodeled.ok ? "no error" : `${unmodeled.name} (${(unmodeled.chain ?? []).join(" < ")})`}` }];
    if (modeled.ok || !modeled.name || GENERIC.has(modeled.name)) return ctx.fail(`a declared ${status} does not throw an SDK error class (${modeled.ok ? "no error" : modeled.name})`, evidence);
    const root = (modeled.chain ?? []).filter((name) => !GENERIC.has(name)).pop();
    const sharedBase = Boolean(root && (unmodeled.chain ?? []).includes(root));

    const paths = leaves.flatMap((leaf) => candidates(leaf));
    const answer = await readDeclarations(ctx, { props: [{ key: "error", typeName: modeled.name, paths }] });
    if ("failed" in answer) return ctx.unknown(answer.failed, evidence);
    const read = answer.props.error;
    if (!read?.found) return ctx.unknown(`the thrown class ${modeled.name} is not found among the exported types (${read?.note ?? "no answer"}), so its declared fields cannot be read`, evidence);
    const typedAt = (path: string[]): string | undefined => read.results.find((entry) => entry.path.join(".") === path.join(".") && entry.type && !entry.loose)?.path.join(".");
    const typed = leaves.map((leaf) => ({ leaf: leaf.join("."), at: candidates(leaf).map(typedAt).find(Boolean) }));
    const reached = typed.filter((entry) => entry.at);
    evidence.push({ kind: "typecheck", summary: `fields of the ${status} model typed on ${modeled.name}: ${typed.map((entry) => `${entry.leaf}${entry.at ? ` at err.${entry.at}` : " (not typed)"}`).join(", ")}` });
    if (reached.length === 0) return ctx.fail(`none of the ${status} model's fields (${leaves.map((leaf) => leaf.join(".")).join(", ")}) is typed on ${modeled.name}: reading them needs a cast`, evidence);
    const gaps: string[] = [];
    if (reached.length < leaves.length) gaps.push(`${leaves.length - reached.length} of ${leaves.length} fields of the ${status} model need a cast (${typed.filter((entry) => !entry.at).map((entry) => entry.leaf).slice(0, 4).join(", ")})`);
    if (!sharedBase) gaps.push(`an undeclared 418 throws ${unmodeled.ok ? "nothing" : unmodeled.name}, not a ${root}`);
    if (gaps.length) return ctx.partial(`${modeled.name} types ${reached.length} of the model's fields; ${gaps.join("; ")}`, evidence);
    return ctx.pass(`a declared ${status} throws ${modeled.name}, whose type reaches every field of the model without a cast, and an undeclared 418 is still a ${root}`, evidence);
  },
  redFixtures: [
    {
      id: "untyped-error-fields",
      describe: "the base error class declares its code and type members as unknown",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "file:bench/criteria/ts-sdk/red/media.yaml" });
        return fx.mutate(
          base,
          replaceInFile("dist/sdk/core/errors.d.mts", "    readonly code?: string;\n    readonly type?: string;", "    readonly code?: unknown;\n    readonly type?: unknown;", "error fields untyped"),
        );
      },
    },
  ],
});

const BIG = "9007199254740993";

const T5_SOURCE = (ctx: RunContext, binding: unknown, field: string) => `// bench ts-sdk/T5: read one int64 field of a response
${constructPrelude(ctx.subject)}${CONSTRUCT_EXPORT}
const BINDING = ${JSON.stringify(binding)};
export async function invoke(ctx) {
  let owner; let fn = ctx.client;
  for (const key of BINDING.path) { owner = fn; fn = fn == null ? undefined : fn[key]; }
  const values = BINDING.args.map((slot) => slot.slot === "path" ? ctx.args.path[slot.name] : ctx.args[slot.slot]);
  try {
    const value = await fn.apply(owner, values);
    const field = value == null ? undefined : value[${JSON.stringify(field)}];
    return { ok: true, type: typeof field, text: field === undefined || field === null ? null : String(field) };
  } catch (error) {
    return { ok: false, name: error && error.constructor ? error.constructor.name : typeof error, message: String(error && error.message).slice(0, 200) };
  }
}
`;

/** A get (else list, create) whose success schema has a top-level int64 field, with that field. */
function int64Role(ctx: Pick<RunContext, "spec" | "subject" | "role">): { role: RoleBinding; field: string } | undefined {
  const model = ctx.spec();
  if (!model) return undefined;
  const fieldOf = (opKey: string): string | undefined => {
    const op = specOf(ctx, opKey);
    return op ? formattedFields(model, op, isInt64)[0] : undefined;
  };
  for (const name of ["get", "list", "create"] as const) {
    const role = roleWhere(ctx, name, (opKey) => Boolean(fieldOf(opKey)));
    const field = role ? fieldOf(role.opKey) : undefined;
    if (role && field) return { role, field };
  }
  return undefined;
}

export const t5 = defineCriterion({
  id: "ts-sdk/T5",
  area: "ts-sdk",
  version: 1,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.stripe("src/V2Coercion.ts", 14, "int64_string fields are never sent as raw JSON numbers"), ref.stripe("src/Decimal.ts", undefined, "Decimal type")],
  applies(ctx) {
    if (!ctx.has("ts")) return { na: "the subject has no TypeScript SDK" };
    const model = ctx.spec();
    if (model && !model.operations.some((op) => formattedFields(model, op, isInt64).length || formattedFields(model, op, isDecimal).length)) return { na: "no response of the spec declares an int64 or decimal field" };
    return true;
  },
  async run(ctx) {
    const model = ctx.spec();
    if (!model) return ctx.unknown("the subject carries no spec, so which response fields are int64 is not known (pin the exemplar's spec)");
    const decimals = model.operations.reduce((count, op) => count + formattedFields(model, op, isDecimal).length, 0);
    const found = int64Role(ctx);
    if (!found) return ctx.unknown(`the spec's int64 response fields are on operations no role can call${decimals ? `; ${decimals} decimal fields are not exercised` : ""}`);
    const { role, field } = found;
    const binding = tsBinding(ctx.subject, role.opKey);
    if (!binding) return ctx.unknown(`the manifest has no TypeScript binding for ${role.opKey}`);
    const ok = role.ok();
    const json = (ok.body as { json?: unknown } | undefined)?.json;
    const shell = json && typeof json === "object" && !Array.isArray(json) ? { ...(json as Record<string, unknown>), [field]: "__BENCH_INT64__" } : { [field]: "__BENCH_INT64__" };
    const text = JSON.stringify(shell).replace('"__BENCH_INT64__"', BIG);
    const adapter = join(ctx.scratch, "t5-adapter.mjs");
    writeFileSync(adapter, T5_SOURCE(ctx, binding, field));
    const worker = await ctx.worker("ts", { adapter, bindings: { "probe:t5": { kind: "adapter" } as OpBinding } });
    const result = await worker.call("probe:t5", role.args, "call", { script: { steps: [{ match: role.match, respond: [{ status: ok.status, headers: { "content-type": "application/json" }, body: { text } }] }] } });
    if (result.outcome.kind !== "value") return ctx.unknown(`the probe failed: ${result.outcome.error.message.slice(0, 200)}`);
    const report = result.outcome.value as { ok: boolean; type?: string; text?: string | null; name?: string; message?: string };
    if (!report.ok) return ctx.unknown(`${role.opKey} threw ${report.name}: ${report.message}`);
    const exact = report.text === BIG;
    const evidence: EvidenceRef[] = [{ kind: "wire", summary: `${role.opKey} answered ${field}: ${BIG} as a JSON number; the SDK returned ${report.type} ${report.text}` }];
    const answer = await readDeclarations(ctx, { props: [{ key: "result", resultOf: binding.path, paths: [[field]] }] });
    const declared = "failed" in answer ? undefined : answer.props.result?.results[0]?.type;
    evidence.push({ kind: "typecheck", summary: `${field} is declared ${declared ?? "(unread)"}` });
    const typedSafe = declared !== undefined && /\b(string|bigint)\b/.test(declared);
    if (!exact) return ctx.fail(`an int64 above 2^53 loses digits: ${field} came back ${report.text}${declared ? `, declared ${declared}` : ""}`, evidence);
    if (declared === undefined) return ctx.unknown(`${field} keeps every digit, but its declared type could not be read`, evidence);
    if (!typedSafe) return ctx.partial(`${field} keeps every digit at runtime, but is declared ${declared}`, evidence);
    if (decimals) return ctx.partial(`${field} keeps every digit and is declared ${declared}; ${decimals} decimal fields are not exercised`, evidence);
    return ctx.pass(`${field} keeps every digit of an int64 above 2^53 and is declared ${declared}`, evidence);
  },
  redFixtures: [
    {
      id: "big-numbers-as-floats",
      describe: "responses parse every long digit string as a float",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "file:bench/criteria/ts-sdk/red/media.yaml" });
        return fx.mutate(
          base,
          replaceInFile("dist/sdk/core/client.mjs", "const okData = JSON.parse(okText);", 'const okData = JSON.parse(okText, (key, value) => typeof value === "string" && /^\\d{16,}$/.test(value) ? Number(value) : value);', "long digit strings become floats"),
        );
      },
    },
  ],
});
