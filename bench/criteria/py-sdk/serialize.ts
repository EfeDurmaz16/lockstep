// py-sdk/T6: models serialize and inspect well: to_dict(), to_json(), model_fields_set that tells a null
// field from a missing one, and a repr with the type name and a key field, cut near 1024 characters.
// The main call's default return value is read through the probe adapter: once with one optional field
// sent as null and another left out, once with a long string field.
import { join } from "node:path";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import { writeFile } from "../../core/mutation.js";
import type { EvidenceRef } from "../../core/types.js";
import { NO_EGRESS } from "./auth.js";
import { ref } from "./refs.js";
import { PLAIN_DICTS_PATCH, pyBinding, pyWorker, readText, respondJson, runProbe, schemaProperties, schemaTypes, specOpOf } from "./support.js";

const REPR_BUDGET = 1_200;

function callRole(ctx: Pick<RunContext, "role">) {
  return ctx.role("get") ?? ctx.role("list");
}

interface Serialized {
  type: string;
  to_dict: { type: string; plain: unknown; isDict: boolean } | { error: string } | null;
  to_json: { type: string; parsed: unknown } | { error: string } | null;
  model_fields_set: string[] | null;
  repr: string;
  reprLen: number;
}

/** Every key of want is in got with the same JSON value. */
function covers(got: unknown, want: Record<string, unknown>): boolean {
  if (!got || typeof got !== "object" || Array.isArray(got)) return false;
  return Object.entries(want).every(([key, value]) => key in (got as Record<string, unknown>) && JSON.stringify((got as Record<string, unknown>)[key]) === JSON.stringify(value));
}

/** Client options that make an SDK return its model classes when the default return value is a plain dict. */
const MODEL_OPTIONS: Array<Record<string, unknown>> = [{ validate: true }, { strict_response_validation: true }];

// v2: when the default return value has none of the helpers (a plain dict), the SDK's model mode is
// tried (a client built with validate=True) and its models are judged, with the plain default named as
// a gap. v1 stopped at the dict and failed an SDK that does have models behind an option; the rubric
// row grades that state PARTIAL (rubric-py-sdk.md, T6: "With validate=True, pydantic model_dump and a
// full repr exist. No to_dict or to_json; default dicts have none of it").
export const t6 = defineCriterion({
  id: "py-sdk/T6",
  area: "py-sdk",
  version: 2,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [
    ref.openai("src/openai/_models.py", 170, "to_dict"),
    ref.openai("src/openai/_models.py", 208, "to_json"),
    ref.azureGuide("docs/python/implementation.md", 101, "python-models-repr and python-models-repr-length"),
  ],
  applies(ctx) {
    if (!ctx.has("python")) return { na: "the subject has no Python SDK" };
    const role = callRole(ctx);
    if (!role) return { na: "the API has no get or list operation" };
    const json = respondJson(role.ok());
    return json && typeof json === "object" && !Array.isArray(json) ? true : { na: "the main call returns no JSON object" };
  },
  async run(ctx) {
    const role = callRole(ctx)!;
    const binding = pyBinding(ctx, role.opKey);
    if (!binding) return ctx.unknown(`the manifest has no python binding for ${role.opKey}`);
    const ok = role.ok();
    const body = respondJson(ok) as Record<string, unknown>;
    const keys = Object.keys(body).filter((key) => /^[a-z_][a-z0-9_]*$/i.test(key));
    // Fields to send as null and to leave out: optional ones by the spec, the body's own first and then any
    // other optional property of the response schema (a nullable one first for null); without a spec, two
    // fields of the body other than the first.
    const model = ctx.spec();
    const schema = specOpOf(ctx, role)?.success?.schema;
    let optional = keys.slice(1);
    let nullable = new Set<string>();
    if (model && schema !== undefined) {
      const { properties, required } = schemaProperties(model.root, schema);
      const open = (key: string) => !required.includes(key) && /^[a-z_][a-z0-9_]*$/i.test(key);
      nullable = new Set(Object.keys(properties).filter((key) => properties[key]!.nullable === true || schemaTypes(properties[key]!).includes("null")));
      optional = [...keys.filter(open), ...Object.keys(properties).filter((key) => open(key) && !keys.includes(key))];
    }
    const nulled = optional.find((key) => nullable.has(key)) ?? optional[0];
    const dropped = optional.find((key) => key !== nulled);
    const sent: Record<string, unknown> = { ...body };
    if (nulled) sent[nulled] = null;
    if (dropped) delete sent[dropped];
    const longKey = keys.find((key) => typeof body[key] === "string" && key !== keys[0]) ?? keys.find((key) => typeof body[key] === "string");
    const long = longKey ? { ...body, [longKey]: "x".repeat(4_000) } : undefined;
    const idValue = Object.values(body).find((value) => typeof value === "string" && value.length >= 3) as string | undefined;

    const probes = { "probe:call": { kind: "call" as const, binding, serialize: true } };
    const script = { steps: [{ match: role.match, respond: [{ ...ok, body: { json: sent } }] }] };
    let worker = await pyWorker(ctx, { probes }, { env: NO_EGRESS });
    const first = await runProbe(worker, "probe:call", role.args, { script });
    if (!first.report) return ctx.unknown(`the probe did not run: ${first.failure}`);
    if (!first.report.ok) return ctx.unknown(`the main call raised ${first.report.name}: ${String(first.report.str).slice(0, 160)}`);
    const judge = (ser: Serialized) => {
      const toDict = Boolean(ser.to_dict && !("error" in ser.to_dict) && ser.to_dict.isDict && covers(ser.to_dict.plain, sent));
      const toJson = Boolean(ser.to_json && !("error" in ser.to_json) && ser.to_json.type === "str" && covers(ser.to_json.parsed, sent));
      const fieldsSet = ser.model_fields_set;
      const tellsApart = Boolean(fieldsSet && nulled && dropped && fieldsSet.includes(nulled) && !fieldsSet.includes(dropped));
      const reprNames = ser.repr.includes(ser.type) && (!idValue || ser.repr.includes(idValue));
      const summary = `${ser.type}: to_dict ${ser.to_dict ? ("error" in ser.to_dict ? ser.to_dict.error : toDict ? "matches the body" : "differs from the body") : "absent"}; to_json ${ser.to_json ? ("error" in ser.to_json ? ser.to_json.error : toJson ? "matches" : "differs") : "absent"}; model_fields_set ${fieldsSet ? `has ${nulled ?? "-"} (null) ${fieldsSet.includes(nulled ?? "") ? "yes" : "no"}, ${dropped ?? "-"} (missing) ${fieldsSet.includes(dropped ?? "") ? "yes" : "no"}` : "absent"}; repr ${JSON.stringify(ser.repr.slice(0, 160))}`;
      return { ser, toDict, toJson, fieldsSet, tellsApart, reprNames, summary };
    };
    const evidence: EvidenceRef[] = [];
    let judged = judge(first.report.serialize as Serialized);
    evidence.push({ kind: "result", summary: judged.summary });
    const plainDefault = !judged.toDict && !judged.toJson && !judged.fieldsSet;
    let modelMode: string | undefined;
    let nullRejected = false;
    if (plainDefault) {
      // A model mode that validates may reject the null bench sends for a field the spec does not make
      // nullable; the helpers are then read on a body with that field left out as well.
      const { [nulled ?? ""]: _nulledValue, ...withoutNull } = sent;
      void _nulledValue;
      const noNullScript = { steps: [{ match: role.match, respond: [{ ...ok, body: { json: withoutNull } }] }] };
      search: for (const options of MODEL_OPTIONS) {
        const name = Object.keys(options)[0]!;
        const modelWorker = await pyWorker(ctx, { probes }, { env: NO_EGRESS, clientOptions: options }).catch(() => undefined);
        if (!modelWorker) continue;
        for (const [attempt, attemptScript] of [["null sent", script], ["null left out", noNullScript]] as const) {
          const again = await runProbe(modelWorker, "probe:call", role.args, { script: attemptScript }).catch(() => undefined);
          if (!again?.report?.ok) {
            evidence.push({ kind: "result", summary: `with ${name}=True (${attempt}): ${again?.report ? `${again.report.name}: ${String(again.report.str).slice(0, 140)}` : (again?.failure ?? "the host did not take the option")}` });
            if (!again?.report) continue search;
            continue;
          }
          const candidate = judge(again.report.serialize as Serialized);
          evidence.push({ kind: "result", summary: `with ${name}=True (${attempt}), ${candidate.summary}` });
          if (!candidate.toDict && !candidate.toJson && !candidate.fieldsSet) continue search;
          judged = candidate;
          worker = modelWorker;
          modelMode = name;
          nullRejected = attempt === "null left out";
          break search;
        }
      }
    }
    const { ser, toDict, toJson, fieldsSet, tellsApart, reprNames } = judged;

    let short: boolean | undefined;
    if (long) {
      const second = await runProbe(worker, "probe:call", role.args, { script: { steps: [{ match: role.match, respond: [{ ...ok, body: { json: long } }] }] } });
      const length = (second.report?.serialize as Serialized | undefined)?.reprLen;
      short = length !== undefined && length <= REPR_BUDGET;
      evidence.push({ kind: "result", summary: `repr with a 4000-character ${longKey}: ${length ?? "?"} characters (budget about ${REPR_BUDGET})` });
    }
    if (!toDict && !toJson && !fieldsSet) return ctx.fail(`the default return value (${ser.type}) has no to_dict(), no to_json() and no model_fields_set`, evidence);
    const gaps: string[] = [];
    if (modelMode) gaps.push(`the default return value (${(first.report.serialize as Serialized).type}) has none of it; the model returned with ${modelMode}=True is judged`);
    if (!toDict) gaps.push("no to_dict() that returns the body");
    if (!toJson) gaps.push("no to_json() that returns the body");
    if (!nulled || !dropped) gaps.push("the response has too few optional fields to tell null from missing");
    else if (nullRejected) gaps.push(`a null ${nulled} is rejected with ${modelMode}=True, so null against missing was not compared`);
    else if (!tellsApart) gaps.push(`model_fields_set does not tell a null ${nulled} from a missing ${dropped}`);
    if (!reprNames) gaps.push("repr does not show the type name and a key field");
    if (short === false) gaps.push(`repr of a large model is not cut near 1024 characters`);
    if (short === undefined) gaps.push("no string field to make the repr long");
    if (gaps.length) return ctx.partial(`${ser.type}: ${gaps.join("; ")}`, evidence);
    return ctx.pass(`${ser.type} has to_dict(), to_json(), a model_fields_set that tells null from missing, and a short repr naming its type`, evidence);
  },
  redFixtures: [
    {
      id: "plain-dicts",
      describe: "every resource method returns a plain dict",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        const init = readText(join(base.root, "src/harbor/__init__.py")) ?? "";
        return fx.mutate(base, writeFile("src/harbor/__init__.py", init + PLAIN_DICTS_PATCH, "resource methods return plain dicts"));
      },
    },
  ],
});
