// ts-sdk/T1 (buyer-first): main calls return typed models. Every operation with a typed success
// schema returns that type (never any, unknown or unknown[]), and a consumer that reads a field of the
// main call (the get role) compiles. Checked by tsc, strict, against the shipped declaration files.
import { defineCriterion } from "../../core/criterion.js";
import { replaceInFiles } from "../../core/mutation.js";
import { readIr } from "../../core/roles.js";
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

const access = (path: readonly string[]): string => path.map((part) => `[${JSON.stringify(part)}]`).join("");

export const t1 = defineCriterion({
  id: "ts-sdk/T1",
  area: "ts-sdk",
  // v2: the consumer imports the client the way its declarations export it (clientImport: a named
  // export, or the default of a CommonJS export =); v1 imported it by name and stopped on stripe-node.
  version: 2,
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
    ];
    const lineOf = new Map<number, string>();
    for (const row of rows) {
      lineOf.set(lines.length + 1, row.key);
      lines.push(`typed<Awaited<ReturnType<C${access(row.ts!.path)}>>>(${JSON.stringify(row.key)});`);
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
    const other = result.errors.filter((error) => !lineOf.has(error.line) && error.line !== fieldLine);
    const evidence: EvidenceRef[] = [{ kind: "typecheck", summary: `tsc on ${rows.length} typed operations: ${untyped.length} untyped, nested field ${fieldBroken ? "does not compile" : field ? "compiles" : "not checked"}`, data: result.errors.slice(0, 10) }];
    if (other.length) return ctx.unknown(`the consumer did not compile for another reason: ${other[0]!.message}`, evidence);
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
  ],
});
