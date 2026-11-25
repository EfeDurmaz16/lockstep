// ts-sdk/T1 (buyer-first): main calls return typed models. Every operation with a typed success
// schema returns that type (never any, unknown or unknown[]), and a consumer that reads a field of the
// main call (the get role) compiles. Checked by tsc, strict, against the shipped declaration files.
import { defineCriterion } from "../../core/criterion.js";
import { replaceInFiles } from "../../core/mutation.js";
import { readIr } from "../../core/roles.js";
import { deref, specOperationFor, type SpecModel } from "../../core/spec.js";
import type { EvidenceRef } from "../../core/types.js";
import { ref } from "./refs.js";
import { clientImport, tscCheck, tsPackage } from "./support.js";

/** Keys of operations whose success schema is typed, from the kit's model; undefined when there is none (an exemplar). */
function typedKeys(root: string): Set<string> | undefined {
  const ir = readIr(root);
  if (!ir) return undefined;
  const out = new Set<string>();
  for (const op of ir.resources.flatMap((resource) => resource.operations)) if (op.success && op.success.kind !== "any") out.add(`${op.method.toUpperCase()} ${op.path}`);
  return out;
}

/**
 * Whether the spec's success response of the operation is one JSON object (not a list operation, whose
 * SDK form may be a page or the unwrapped items): then an SDK method that returns an array does not
 * return "that type". Undefined when the spec does not say.
 */
function answersObject(model: SpecModel | undefined, key: string, keys: ReadonlySet<string>): boolean | undefined {
  if (!model) return undefined;
  const op = specOperationFor(model, key.split("#")[0]!, keys);
  if (!op || op.success?.schema === undefined) return undefined;
  const schema = deref(model.root, op.success.schema) as Record<string, unknown> | undefined;
  if (!schema || typeof schema !== "object") return undefined;
  if (schema.type === "array") return false;
  return schema.type === "object" || (typeof schema.properties === "object" && schema.properties !== null);
}

const access = (path: readonly string[]): string => path.map((part) => `[${JSON.stringify(part)}]`).join("");

export const t1 = defineCriterion({
  id: "ts-sdk/T1",
  area: "ts-sdk",
  // v2: the consumer imports the client the way its declarations export it (clientImport: a named
  // export, or the default of a CommonJS export =); v1 imported it by name and stopped on stripe-node.
  // v3: "returns that type" is read, not only "is typed": an operation that is not a list and whose
  // success response the spec declares as one JSON object must not be declared as returning an array.
  // v2 passed a kit whose chat completion create (JSON, or an event stream when asked) is declared as
  // an array of stream chunks, the defect the regrade report names under T1 and S1.
  version: 3,
  owner: 6,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("api.md", undefined, "client.chat.completions.create(...) -> ChatCompletion")],
  applies(ctx) {
    if (!ctx.has("ts")) return { na: "the subject has no TypeScript SDK" };
    if (!tsPackage(ctx.subject)) return { na: "the manifest names no TypeScript entry and client" };
    return true;
  },
  async run(ctx) {
    const pkg = tsPackage(ctx.subject)!;
    const typed = typedKeys(ctx.subject.root);
    const rows = (ctx.subject.manifest?.operations ?? []).filter((row) => row.ts && (!typed || typed.has(row.key.split("#")[0]!)));
    if (rows.length === 0) return ctx.unknown("no operation with a typed success schema");
    const imported = await clientImport(ctx.scratch, ctx.subject);
    if (!imported) return ctx.unknown(`the client class ${pkg.clientExport} cannot be imported from the declarations, by name or as the default export`);
    const lines = [
      imported.line,
      "type IsAny<T> = 0 extends 1 & T ? true : false;",
      "type Loose<T> = IsAny<T> extends true ? true : unknown extends T ? true : false;",
      "type Bad<T> = Loose<T> extends true ? true : T extends readonly (infer E)[] ? Loose<E> : false;",
      "declare function typed<T>(key: Bad<T> extends true ? never : string): void;",
      "type C = InstanceType<typeof Client>;",
      "declare function shaped<T>(key: [T] extends [readonly unknown[]] ? never : string): void;",
    ];
    const lineOf = new Map<number, string>();
    for (const row of rows) {
      lineOf.set(lines.length + 1, row.key);
      lines.push(`typed<Awaited<ReturnType<C${access(row.ts!.path)}>>>(${JSON.stringify(row.key)});`);
    }
    // The shape half: a non-list operation whose spec response is one JSON object.
    const model = ctx.spec();
    const keys = new Set((ctx.subject.manifest?.operations ?? []).map((row) => row.key.split("#")[0]!));
    const shapeLineOf = new Map<number, string>();
    for (const row of rows) {
      if (row.kind === "list" || row.pageable || answersObject(model, row.key, keys) !== true) continue;
      shapeLineOf.set(lines.length + 1, row.key);
      lines.push(`shaped<Awaited<ReturnType<C${access(row.ts!.path)}>>>(${JSON.stringify(row.key)});`);
    }
    const get = ctx.role("get");
    const getRow = get ? rows.find((row) => row.key === get.opKey) : undefined;
    const body = get?.ok().body;
    const field = body && "json" in body && body.json && typeof body.json === "object" ? Object.keys(body.json as object)[0] : undefined;
    let fieldLine: number | undefined;
    if (getRow && field) {
      lines.push(`declare const main: Awaited<ReturnType<C${access(getRow.ts!.path)}>>;`);
      fieldLine = lines.length + 1;
      lines.push(`void main[${JSON.stringify(field)}];`);
    }
    const result = await tscCheck(ctx.scratch, `${lines.join("\n")}\n`);
    if (!result.ran) return ctx.unknown(result.output);
    const untyped = [...new Set(result.errors.map((error) => lineOf.get(error.line)).filter((key): key is string => Boolean(key)))];
    const fieldBroken = fieldLine !== undefined && result.errors.some((error) => error.line === fieldLine);
    const misshaped = [...new Set(result.errors.map((error) => shapeLineOf.get(error.line)).filter((key): key is string => Boolean(key)))].filter((key) => !untyped.includes(key));
    const other = result.errors.filter((error) => !lineOf.has(error.line) && !shapeLineOf.has(error.line) && error.line !== fieldLine);
    const evidence: EvidenceRef[] = [{ kind: "typecheck", summary: `tsc on ${rows.length} typed operations: ${untyped.length} untyped, ${misshaped.length} of ${shapeLineOf.size} single-object operations declared as an array, nested field ${fieldBroken ? "does not compile" : field ? "compiles" : "not checked"}`, data: result.errors.slice(0, 10) }];
    if (other.length) return ctx.unknown(`the consumer did not compile for another reason: ${other[0]!.message}`, evidence);
    if (misshaped.length) {
      const note = `${misshaped.length} of ${rows.length} typed operations are declared as returning an array where the spec answers one object: ${misshaped.slice(0, 4).join(", ")}${untyped.length ? `; ${untyped.length} return any or unknown` : ""}`;
      return (misshaped.length + untyped.length) * 10 <= rows.length && !fieldBroken ? ctx.partial(note, evidence) : ctx.fail(note, evidence);
    }
    if (untyped.length === 0 && !fieldBroken) return ctx.pass(`all ${rows.length} operations with a typed schema return a typed model${field ? `; main.${field} compiles` : ""}`, evidence);
    if (untyped.length * 10 <= rows.length && !fieldBroken) return ctx.partial(`${untyped.length} of ${rows.length} typed operations return any or unknown: ${untyped.slice(0, 4).join(", ")}`, evidence);
    return ctx.fail(`${untyped.length} of ${rows.length} typed operations return any or unknown${fieldBroken ? `, and main.${field} does not compile` : ""}: ${untyped.slice(0, 4).join(", ")}`, evidence);
  },
  redFixtures: [
    {
      id: "main-calls-unknown",
      describe: "the resource declarations return APIPromise<unknown> for single-object calls",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFiles(["dist/sdk/resources/*.d.mts"], /\): APIPromise<[A-Z][A-Za-z]*>;/g, "): APIPromise<unknown>;", "single-object calls return unknown"));
      },
    },
    {
      id: "object-as-array",
      describe: "the resource declarations return an array of the model for single-object calls",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFiles(["dist/sdk/resources/*.d.mts"], /\): APIPromise<([A-Z][A-Za-z]*)>;/g, "): APIPromise<Array<$1>>;", "single-object calls return an array"));
      },
    },
  ],
});
