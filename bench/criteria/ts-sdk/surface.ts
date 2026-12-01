// ts-sdk surface rows checked with the real TypeScript compiler or the loaded client: N2 a closed verb
// set (no method named after its namespace or an HTTP verb, no trailing underscore, one verb per
// operation kind); T4 the shipped declarations compile under the strictest consumer settings with
// skipLibCheck off; T6 deprecations in the spec reach the declarations as @deprecated.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import type { OwnedRunContext } from "../../core/context.js";
import { defineCriterion } from "../../core/criterion.js";
import { editJson, replaceInFile, replaceInFiles } from "../../core/mutation.js";
import { repoRoot } from "../../core/paths.js";
import { runProcess, tail } from "../../core/proc.js";
import { roleWhere, type RoleBinding, type RoleName } from "../../core/roles.js";
import { deref, specOperationFor, type SpecModel, type SpecOperation } from "../../core/spec.js";
import type { EvidenceRef, Subject } from "../../core/types.js";
import { ref } from "./refs.js";
import { clientImport, declarationFiles, importPath, tsPackage } from "./support.js";

const HTTP_VERB_NAMES = new Set(["post", "put", "patch", "head", "options"]);
const singular = (word: string) => word.toLowerCase().replace(/ies$/, "y").replace(/s$/, "");
const firstWord = (name: string) => /^[a-z]+/.exec(name)?.[0] ?? name;

export const n2 = defineCriterion({
  id: "ts-sdk/N2",
  area: "ts-sdk",
  // v2: red fixtures retargeted at the native runtime and kit layout of PR 6; run() unchanged.
  version: 2,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.azure("docs/typescript/design.md", 234, "approved verbs and ts-naming-drop-noun"), ref.stripe("src/resources/Customers.ts", 37, "the same verbs on every resource")],
  applies(ctx) {
    if (!ctx.has("ts")) return { na: "the subject has no TypeScript SDK" };
    return (ctx.subject.manifest?.operations ?? []).some((row) => row.ts) ? true : { na: "the manifest has no TypeScript bindings" };
  },
  async run(ctx) {
    const worker = await ctx.worker("ts");
    const loaded = await worker.load((ctx as OwnedRunContext).loadSpec("ts"));
    const missing = new Set(loaded.missing);
    const rows = (ctx.subject.manifest?.operations ?? []).filter((row) => row.ts?.kind === "ts" && !missing.has(row.key));
    if (rows.length === 0) return ctx.unknown("no TypeScript binding resolves on the loaded client");
    const hard: string[] = [];
    const nouns: string[] = [];
    const verbsByKind = new Map<string, Set<string>>();
    for (const row of rows) {
      const path = (row.ts as { path: string[] }).path;
      const method = path[path.length - 1]!;
      const namespace = path.length > 1 ? path[path.length - 2]! : "";
      const dotted = path.join(".");
      if (namespace && (method === namespace || singular(method) === singular(namespace))) hard.push(`${dotted} (named after its namespace)`);
      else if (HTTP_VERB_NAMES.has(method)) hard.push(`${dotted} (an HTTP verb)`);
      else if (/_$/.test(method)) hard.push(`${dotted} (trailing underscore)`);
      else if (namespace && new RegExp(singular(namespace).replace(/[^a-z0-9]/g, ""), "i").test(method.slice(firstWord(method).length))) nouns.push(dotted);
      // The same (method, path shape) should get the same verb in every resource: GET /v1/orders/{id}
      // and GET /v1/customers/{id} share "GET /x/x/{}".
      const [verb, route] = row.key.split("#")[0]!.split(" ");
      const shape = `${verb} ${(route ?? "").split("/").map((segment) => (segment === "" ? "" : /^\{.*\}$/.test(segment) ? "{}" : "x")).join("/")}`;
      // Only item operations (the path ends in a parameter) are compared: collection posts and named
      // actions (send, cancel, verify) are verbs of their own.
      if (["get", "update", "delete"].includes(row.kind) && shape.endsWith("/{}")) verbsByKind.set(shape, new Set([...(verbsByKind.get(shape) ?? []), firstWord(method)]));
    }
    const mixed = [...verbsByKind].filter(([, verbs]) => verbs.size > 1).map(([shape, verbs]) => `${shape}: ${[...verbs].join("/")}`);
    const evidence: EvidenceRef[] = [{ kind: "result", summary: `${rows.length} methods: ${hard.length} named after a namespace, an HTTP verb or with a trailing underscore; ${nouns.length} repeat their resource noun; ${[...verbsByKind].filter(([, verbs]) => verbs.size > 1).length} path shapes with more than one verb` }];
    if (hard.length) return ctx.fail(`${hard.slice(0, 4).join(", ")}`, evidence);
    const gaps: string[] = [];
    if (mixed.length) gaps.push(`one path shape gets several verbs (${mixed.slice(0, 3).join("; ")})`);
    if (nouns.length) gaps.push(`${nouns.length} methods repeat their resource noun (${nouns.slice(0, 3).join(", ")})`);
    if (gaps.length) return ctx.partial(gaps.join("; "), evidence);
    return ctx.pass(`all ${rows.length} methods use a verb, none repeats its namespace, one verb per path shape`, evidence);
  },
  redFixtures: [
    {
      id: "method-named-after-namespace",
      describe: "orders gains a method named orders, bound to GET /v1/orders/{id}",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(
          base,
          replaceInFile("dist/sdk/resources/orders.mjs", "    get(id, options) {", "    orders(id, options) { return this.get(id, options); }\n    get(id, options) {", "add orders.orders"),
          editJson(
            "surface-manifest.v2.json",
            (value) => {
              const manifest = value as { operations: Array<{ key: string; ts?: { path: string[] } }> };
              for (const row of manifest.operations) if (row.key === "GET /v1/orders/{id}" && row.ts) row.ts.path = ["orders", "orders"];
              return manifest;
            },
            "bind GET /v1/orders/{id} to orders.orders",
          ),
        );
      },
    },
  ],
});

const STRICTEST = {
  target: "ES2022",
  module: "NodeNext",
  moduleResolution: "NodeNext",
  strict: true,
  exactOptionalPropertyTypes: true,
  noUncheckedIndexedAccess: true,
  noImplicitOverride: true,
  noPropertyAccessFromIndexSignature: true,
  verbatimModuleSyntax: true,
  noEmit: true,
  skipLibCheck: false,
  types: ["node"],
};

export const t4 = defineCriterion({
  id: "ts-sdk/T4",
  area: "ts-sdk",
  // v2: the consumer imports the client as its declarations export it (clientImport); v1's named import
  // failed with TS1484 on stripe-node, whose CommonJS declarations export the client with export =.
  version: 2,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.anthropic("ecosystem-tests/node-ts-strictest/tsconfig.json", undefined, "strictest consumer settings"), ref.azure("docs/typescript/design.md", 26, "ts-support-ts")],
  applies(ctx) {
    if (!ctx.has("ts")) return { na: "the subject has no TypeScript SDK" };
    return tsPackage(ctx.subject) && declarationFiles(ctx.subject).length ? true : { na: "the package ships no declaration files" };
  },
  async run(ctx) {
    const pkg = tsPackage(ctx.subject)!;
    const root = repoRoot();
    const tsc = join(root, "node_modules", "typescript", "bin", "tsc");
    if (!existsSync(tsc)) return ctx.unknown("typescript is not installed in the repo");
    const imported = await clientImport(ctx.scratch, ctx.subject, "Client");
    if (!imported) return ctx.unknown(`the client class ${pkg.clientExport} cannot be imported from the declarations`);
    writeFileSync(join(ctx.scratch, "consumer.mts"), `import type * as Sdk from ${JSON.stringify(importPath(ctx.scratch, pkg.entry))};\n${imported.line}\nexport type Everything = typeof Sdk;\nexport const client: InstanceType<typeof Client> | undefined = undefined;\n`);
    writeFileSync(join(ctx.scratch, "tsconfig.json"), JSON.stringify({ compilerOptions: { ...STRICTEST, typeRoots: [join(root, "node_modules", "@types")] }, files: ["consumer.mts"] }, null, 2));
    const result = await runProcess(process.execPath, [tsc, "-p", join(ctx.scratch, "tsconfig.json"), "--pretty", "false"], { cwd: ctx.scratch, timeoutMs: 240_000 });
    const lines = result.stdout.split("\n").filter((line) => /error TS\d+/.test(line));
    const inLibrary = lines.filter((line) => !line.startsWith("consumer.mts"));
    const inConsumer = lines.filter((line) => line.startsWith("consumer.mts"));
    const evidence: EvidenceRef[] = [{ kind: "typecheck", summary: `tsc strictest, skipLibCheck false: ${inLibrary.length} errors in the shipped declarations, ${inConsumer.length} in the consumer`, data: inLibrary.slice(0, 8).map((line) => line.replace(ctx.scratch, ".").slice(0, 240)) }];
    if (inConsumer.length) return ctx.unknown(`the consumer did not compile for another reason: ${inConsumer[0]!.slice(0, 200)}`, evidence);
    if (inLibrary.length) return ctx.fail(`${inLibrary.length} errors in the shipped declarations under the strictest settings: ${relative(ctx.scratch, inLibrary[0]!.split("(")[0]!)} ${(/error (TS\d+: .*)/.exec(inLibrary[0]!)?.[1] ?? "").slice(0, 120)}`, evidence);
    if (result.exit !== 0) return ctx.unknown(`tsc exited ${result.exit}: ${tail(result.stdout + result.stderr, 3)}`, evidence);
    return ctx.pass("the shipped declarations compile with strict, exactOptionalPropertyTypes, noUncheckedIndexedAccess, verbatimModuleSyntax and skipLibCheck off (one TypeScript version only)", evidence);
  },
  redFixtures: [
    {
      id: "broken-declaration",
      describe: "the entry declaration names a type that does not exist",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        const file = "dist/sdk/index.d.mts";
        const text = readFileSync(join(base.root, file), "utf8");
        return fx.mutate(base, replaceInFile(file, text, `${text}\nexport declare const benchBroken: BenchNoSuchType;\n`, "a declaration naming a missing type"));
      },
    },
  ],
});

/** How many operations, and how many things in all (operations, parameters, schemas, fields), the spec marks deprecated. */
function deprecations(model: SpecModel | undefined): { operations: number; total: number } | undefined {
  if (!model) return undefined;
  const operations = model.operations.filter((op) => op.deprecated).length;
  let total = 0;
  const seen = new Set<unknown>();
  const walk = (node: unknown): void => {
    if (!node || typeof node !== "object" || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    if ((node as Record<string, unknown>).deprecated === true) total += 1;
    for (const value of Object.values(node as Record<string, unknown>)) walk(value);
  };
  walk(model.root);
  return { operations, total: Math.max(total, operations) };
}

// v2: the deprecations are counted in the spec bench reads (ctx.spec(), AUTHORING rule 10), not in the
// subject's ir.json and an openapi file in its root, so an exemplar with a pinned spec is judged too.
export const t6 = defineCriterion({
  id: "ts-sdk/T6",
  area: "ts-sdk",
  version: 2,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.sentry("develop-docs/sdk/getting-started/standards/api-architecture.mdx", 100, "deprecation lifecycle")],
  applies(ctx) {
    if (!ctx.has("ts")) return { na: "the subject has no TypeScript SDK" };
    const counts = deprecations(ctx.spec());
    if (counts && counts.total === 0) return { na: "the spec deprecates nothing" };
    return true;
  },
  async run(ctx) {
    const counts = deprecations(ctx.spec());
    if (!counts) return ctx.unknown("no spec is pinned for this subject to count deprecations against");
    const tags = declarationFiles(ctx.subject).reduce((sum, file) => sum + (readFileSync(file, "utf8").match(/@deprecated\b/g) ?? []).length, 0);
    // .d.mts and .d.cts often repeat one declaration; count the richer of the ESM set and the whole set.
    const esm = declarationFiles(ctx.subject).filter((file) => file.endsWith(".d.mts")).reduce((sum, file) => sum + (readFileSync(file, "utf8").match(/@deprecated\b/g) ?? []).length, 0);
    const found = Math.max(esm, Math.round(tags / 2));
    const evidence: EvidenceRef[] = [{ kind: "text", summary: `spec: ${counts.operations} deprecated operations, ${counts.total} deprecated things in all; declarations: ${esm} @deprecated tags in .d.mts (${tags} in every declaration file)` }];
    if (counts.operations > 0 && found < counts.operations) return ctx.fail(`${counts.operations} deprecated operations, ${found} @deprecated tags`, evidence);
    if (found < counts.total) return ctx.partial(`deprecated operations are tagged, but ${counts.total - counts.operations} deprecated fields or parameters are not all marked (${found} tags for ${counts.total})`, evidence);
    return ctx.pass(`all ${counts.total} deprecations in the spec carry @deprecated in the declarations`, evidence);
  },
  redFixtures: [
    {
      id: "deprecations-dropped",
      describe: "no declaration carries @deprecated",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "resend" });
        return fx.mutate(base, replaceInFiles(["dist/**/*.d.mts", "dist/**/*.d.cts", "dist/*.d.mts", "dist/*.d.cts"], /@deprecated\b/g, "@bench-removed", "drop every @deprecated tag"));
      },
    },
  ],
});

interface SpecField {
  type?: string;
  enum?: string[];
  nullable: boolean;
}
type SpecObject = { properties: Record<string, SpecField>; required: string[] };

/** The spec's object schema behind an operation's success response (allOf merged, refs followed); undefined when there is none. */
function successObject(model: SpecModel | undefined, op: SpecOperation | undefined): SpecObject | undefined {
  if (!model || !op?.success?.schema) return undefined;
  const out: SpecObject = { properties: {}, required: [] };
  const visit = (raw: unknown, depth: number): boolean => {
    const node = deref(model.root, raw) as Record<string, unknown> | undefined;
    if (!node || typeof node !== "object" || depth > 6) return false;
    let found = false;
    if (Array.isArray(node.allOf)) for (const part of node.allOf) found = visit(part, depth + 1) || found;
    // A union answer (Stripe: anyOf customer, deleted_customer) is read through its first object variant.
    for (const key of ["anyOf", "oneOf"] as const) {
      if (found || node.properties || !Array.isArray(node[key])) continue;
      for (const variant of node[key] as unknown[]) if (visit(variant, depth + 1)) {
        found = true;
        break;
      }
    }
    const props = node.properties && typeof node.properties === "object" ? (node.properties as Record<string, unknown>) : undefined;
    if (props) {
      found = true;
      for (const [name, value] of Object.entries(props)) out.properties[name] = specField(model, value);
      if (Array.isArray(node.required)) out.required.push(...node.required.map(String));
    }
    return found;
  };
  return visit(op.success.schema, 0) ? out : undefined;
}

function specField(model: SpecModel, raw: unknown): SpecField {
  const node = (deref(model.root, raw) ?? {}) as Record<string, unknown>;
  const variants = [...((node.anyOf as unknown[]) ?? []), ...((node.oneOf as unknown[]) ?? [])].map((variant) => (deref(model.root, variant) ?? {}) as Record<string, unknown>);
  const types = Array.isArray(node.type) ? node.type.map(String) : typeof node.type === "string" ? [node.type] : variants.flatMap((variant) => (typeof variant.type === "string" ? [variant.type] : []));
  const nullable = node.nullable === true || types.includes("null") || variants.some((variant) => variant.type === "null");
  const values = Array.isArray(node.enum) ? node.enum : variants.find((variant) => Array.isArray(variant.enum))?.enum;
  const enumValues = Array.isArray(values) ? values.filter((value): value is string => typeof value === "string") : [];
  const type = types.find((name) => name !== "null");
  return { ...(type ? { type } : {}), ...(enumValues.length ? { enum: enumValues } : {}), nullable };
}

/** The spec operation behind a subject's operation key (the role's own reading when it carries one). */
function specOpOf(ctx: { subject: Subject; spec(): SpecModel | undefined }, opKey: string, given?: SpecOperation): SpecOperation | undefined {
  if (given) return given;
  const model = ctx.spec();
  return model ? specOperationFor(model, opKey, new Set((ctx.subject.manifest?.operations ?? []).map((row) => row.key.split("#")[0]!))) : undefined;
}

/**
 * A response enum the row is about: a string field with two or more declared values. A one-value enum is
 * a constant tag (Stripe's `object: "customer"`, the literal a discriminated union needs, rule T3), not a
 * set the server may add to, so it is not what "open by default" asks about.
 */
const isOpenableEnum = (field: SpecField): boolean => (field.type === "string" || field.type === undefined) && (field.enum?.length ?? 0) >= 2;
const hasEnum = (schema: SpecObject | undefined): boolean => Boolean(schema && Object.values(schema.properties).some(isOpenableEnum));

/** The get role, or another get whose spec response has a string enum field (policy rule 6). */
function enumGet(ctx: { subject: Subject; role(name: RoleName): RoleBinding | undefined; spec(): SpecModel | undefined }) {
  return roleWhere(ctx, "get", (opKey, op) => {
    if (op.method !== "get" || op.kind === "list") return false;
    return hasEnum(successObject(ctx.spec(), specOpOf(ctx, opKey)));
  });
}

const access = (path: readonly string[]): string => path.map((part) => `[${JSON.stringify(part)}]`).join("");

/**
 * The head of a consumer file that names the awaited result of the method at `path` as R: the client is
 * imported the way its declarations export it (clientImport: by name, or the default of a CommonJS
 * `export =`), and Field<R, K> is the type of field K on every member of R that has it (a get that
 * answers a union, such as a resource or its deleted form, declares the field on one member only).
 * FIELD_HEAD_LINES lines; a tsc error on one of them is about the consumer file, not about the row.
 */
const FIELD_HEAD_LINES = 4;
function fieldHead(importLine: string, path: readonly string[]): string[] {
  return [
    importLine,
    "type C = InstanceType<typeof Client>;",
    `type R = Awaited<ReturnType<C${access(path)}>>;`,
    "type Field<T, K extends PropertyKey> = T extends unknown ? (K extends keyof T ? T[K] : never) : never;",
  ];
}
/** A line that fails to compile when no member of R declares the field (Field is never), so that case reads as setup, not as a verdict. */
const declaresField = (name: string, field: string): string => `export const ${name}: [Field<R, ${JSON.stringify(field)}>] extends [never] ? never : true = true;`;

function okJson(respond: { body?: unknown }): Record<string, unknown> {
  const body = respond.body as { json?: unknown } | undefined;
  return body?.json && typeof body.json === "object" && !Array.isArray(body.json) ? (body.json as Record<string, unknown>) : {};
}

export const t2 = defineCriterion({
  id: "ts-sdk/T2",
  area: "ts-sdk",
  // v2: picks a get whose response has an enum field (roleWhere) instead of not-applicable on the get role.
  // v3: the response model is the spec's (ctx.spec(), AUTHORING rule 10), not the subject's ir.json, so an
  // exemplar with a pinned spec is judged instead of unknown. A tsc error above the assignment line (the
  // consumer file cannot name the response type) is unknown, not a closed union.
  // v4: the consumer imports the client as its declarations export it (clientImport), as T1, T4, D2, P4 and
  // S1 already do: v3's named import does not compile against a CommonJS `export =` entry (stripe-node:
  // TS2693 'Client' only refers to a type), so the row was unknown there. The field is read on every member
  // of a union answer that declares it (a resource or its deleted form), not by indexing the union. The
  // enum field is one with two or more values: v3 took the first enum of the response, which on Stripe is
  // the constant tag `object: "customer"`, a literal that rule T3 wants closed.
  version: 4,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.stripe("src/shared.ts", 184, "OtherString joined to open enums"), ref.sentry("develop-docs/sdk/getting-started/standards/api-architecture.mdx", 44, "accept new enum values without crashing")],
  applies(ctx) {
    if (!ctx.has("ts")) return { na: "the subject has no TypeScript SDK" };
    const get = enumGet(ctx);
    const schema = get ? successObject(ctx.spec(), specOpOf(ctx, get.opKey, get.spec)) : undefined;
    if (get && schema && !hasEnum(schema)) return { na: "the main call's response has no enum field" };
    return get ? true : { na: "the API has no get operation" };
  },
  async run(ctx) {
    const get = enumGet(ctx)!;
    const schema = successObject(ctx.spec(), specOpOf(ctx, get.opKey, get.spec));
    const pkg = tsPackage(ctx.subject);
    const binding = ctx.subject.manifest?.operations.find((row) => row.key === get.opKey)?.ts;
    if (!schema) return ctx.unknown(ctx.spec() ? `the spec gives ${get.opKey} no object response to read an enum field from` : "no spec is pinned for this subject to read the response's enum fields from");
    if (!pkg || binding?.kind !== "ts") return ctx.unknown(`no TypeScript binding for ${get.opKey}`);
    const field = Object.entries(schema.properties).find(([, node]) => isOpenableEnum(node))![0];
    const evidence: EvidenceRef[] = [];
    // Types: a value the server adds later must be assignable to the field's type.
    const imported = await clientImport(ctx.scratch, ctx.subject, "Client");
    if (!imported) return ctx.unknown("the client class cannot be imported from the declarations, by name or as the default export", evidence);
    const consumer = `${[...fieldHead(imported.line, binding.path), declaresField("declared", field), `export const future: Field<R, ${JSON.stringify(field)}> = "bench_new_value";`].join("\n")}\n`;
    const { tscCheck } = await import("./support.js");
    const typed = await tscCheck(ctx.scratch, consumer);
    if (!typed.ran) return ctx.unknown(typed.output);
    // Only an error on the assignment line (the last) is about the enum; one above it means the consumer
    // file could not even name the response type or the field, which says nothing about the row.
    const setup = typed.errors.find((error) => error.line < FIELD_HEAD_LINES + 2);
    if (setup) return ctx.unknown(`the consumer file could not name the response type of ${binding.path.join(".")}: ${setup.message.slice(0, 140)}`, evidence);
    const typesOpen = typed.errors.length === 0;
    evidence.push({ kind: "typecheck", summary: `tsc: "bench_new_value" assigned to ${field}: ${typesOpen ? "compiles" : typed.errors[0]!.message.slice(0, 140)}` });
    // Runtime: the default client and a validating client both take the new value.
    const ok = get.ok();
    const script = { steps: [{ match: get.match, respond: [{ ...ok, body: { json: { ...okJson(ok), [field]: "bench_new_value" } } }] }] };
    const plain = await ctx.worker("ts");
    const lenient = await plain.call(get.opKey, get.args, "call", { script });
    evidence.push({ kind: "result", summary: `default client: ${lenient.outcome.kind === "value" ? "parsed" : `${lenient.outcome.error.className}: ${lenient.outcome.error.message.slice(0, 100)}`}` });
    if (lenient.outcome.kind === "error") return ctx.fail(`the default client throws ${lenient.outcome.error.className} on a new value of ${field}`, evidence);
    let strictThrows: boolean | undefined;
    const strict = await ctx.worker("ts", { client: { export: pkg.clientExport, options: { validate: true } } }).catch(() => undefined);
    if (strict) {
      const checked = await strict.call(get.opKey, get.args, "call", { script });
      strictThrows = checked.outcome.kind === "error";
      evidence.push({ kind: "result", summary: `validate: true: ${checked.outcome.kind === "value" ? "parsed" : `${checked.outcome.error.className}: ${checked.outcome.error.message.slice(0, 100)}`}` });
    }
    if (!typesOpen && strictThrows) return ctx.fail(`${field} is a closed union in the types and a validating client throws on a new value`, evidence);
    if (!typesOpen) return ctx.partial(`a new value of ${field} parses at runtime, but the type is a closed union`, evidence);
    if (strictThrows) return ctx.partial(`${field} is open in the types, but a validating client throws on a new value`, evidence);
    return ctx.pass(`${field} is open in the types and a new value parses with and without validation`, evidence);
  },
  redFixtures: [
    {
      id: "always-validating",
      describe: "every client validates responses, so a new enum value throws by default",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("dist/sdk/core/client.mjs", "        if (!this.options.validate)\n            return;", "        if (false)\n            return;", "validate every response"));
      },
    },
  ],
});

// v2: the null-versus-undefined half reads the spec's response schema (ctx.spec()), not the subject's
// ir.json. v1 skipped that half without a word wherever the subject had no ir.json (every exemplar) and
// passed on the unknown-field half alone; now a subject with no spec is unknown on it, and so is one whose
// response type the consumer file cannot name (an error above the checked lines is not about the row).
// v3: the consumer imports the client as its declarations export it (clientImport); v2's named import
// does not compile against a CommonJS `export =` entry (stripe-node), so the null-versus-undefined half
// was unknown there. Fields are read on every member of a union answer that declares them.
export const t3 = defineCriterion({
  id: "ts-sdk/T3",
  area: "ts-sdk",
  // v4: red fixtures retargeted at the native runtime and kit layout of PR 6; run() unchanged.
  version: 4,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("README.md", 730, "we do not validate or strip extra properties"), ref.stripe("test/DiscriminatedUnion.spec.ts", undefined, "discriminated unions")],
  applies(ctx) {
    if (!ctx.has("ts")) return { na: "the subject has no TypeScript SDK" };
    return ctx.role("get") ? true : { na: "the API has no get operation" };
  },
  async run(ctx) {
    const get = ctx.role("get")!;
    const pkg = tsPackage(ctx.subject);
    const binding = ctx.subject.manifest?.operations.find((row) => row.key === get.opKey)?.ts;
    if (!pkg || binding?.kind !== "ts") return ctx.unknown(`no TypeScript binding for ${get.opKey}`);
    const evidence: EvidenceRef[] = [];
    const ok = get.ok();
    const script = { steps: [{ match: get.match, respond: [{ ...ok, body: { json: { ...okJson(ok), bench_unknown_field: "kept" } } }] }] };
    const kept = async (overrides: Parameters<typeof ctx.worker>[1] = {}) => {
      const worker = await ctx.worker("ts", overrides);
      const result = await worker.call(get.opKey, get.args, "call", { script });
      return result.outcome.kind === "value" ? JSON.stringify(result.outcome.value).includes("bench_unknown_field") : undefined;
    };
    const plain = await kept();
    const strict = await kept({ client: { export: pkg.clientExport, options: { validate: true } } }).catch(() => undefined);
    evidence.push({ kind: "result", summary: `an unknown response field: default client ${plain === undefined ? "threw" : plain ? "keeps it" : "drops it"}, validating client ${strict === undefined ? "threw or absent" : strict ? "keeps it" : "drops it"}` });
    if (!plain) return ctx.fail("an unknown response field is dropped (or the call throws) with the default client", evidence);
    // null and undefined stay apart: a nullable field takes null, a required non-nullable one does not take undefined.
    const schema = successObject(ctx.spec(), specOpOf(ctx, get.opKey, get.spec));
    if (!schema) {
      if (strict === false) return ctx.partial("unknown fields are kept by default but dropped by a validating client", evidence);
      return ctx.unknown(`unknown fields are kept; whether null and undefined stay apart is not measured (${ctx.spec() ? `the spec gives ${get.opKey} no object response` : "no spec is pinned for this subject"})`, evidence);
    }
    const nullable = Object.entries(schema.properties).find(([name, node]) => node.nullable && schema.properties[name] !== undefined);
    const required = schema.required.find((name) => schema.properties[name] && !schema.properties[name]!.nullable);
    if (nullable || required) {
      const imported = await clientImport(ctx.scratch, ctx.subject, "Client");
      if (!imported) return ctx.unknown("unknown fields are kept; the client class cannot be imported from the declarations, so null versus undefined is not measured", evidence);
      const lines = fieldHead(imported.line, binding.path);
      // One guard line per checked field (it must be declared on the response type), then the checks.
      if (nullable) lines.push(declaresField("declaresNullable", nullable[0]));
      if (required) lines.push(declaresField("declaresRequired", required));
      const checksFrom = lines.length + 1;
      if (nullable) lines.push(`export const takesNull: Field<R, ${JSON.stringify(nullable[0])}> = null;`);
      if (required) lines.push(`// @ts-expect-error a required field does not take undefined\nexport const noUndefined: Field<R, ${JSON.stringify(required)}> = undefined;`);
      const { tscCheck } = await import("./support.js");
      const typed = await tscCheck(ctx.scratch, `${lines.join("\n")}\n`);
      if (!typed.ran) return ctx.unknown(typed.output, evidence);
      const setup = typed.errors.find((error) => error.line < checksFrom);
      if (setup) return ctx.unknown(`unknown fields are kept; the consumer file could not name the response type, so null versus undefined is not measured: ${setup.message.slice(0, 140)}`, evidence);
      evidence.push({ kind: "typecheck", summary: `tsc null vs undefined (${nullable ? `nullable ${nullable[0]}` : "no nullable field"}, ${required ? `required ${required}` : "no required field"}): ${typed.errors.length ? typed.errors[0]!.message.slice(0, 140) : "as the spec says"}` });
      if (typed.errors.length) return ctx.partial(`unknown fields are kept, but the types do not keep null and undefined as the spec does (${typed.errors.some((error) => error.line === checksFrom && nullable) ? `${nullable![0]} is nullable in the spec and its type refuses null` : `${required} is required and its type takes undefined`})`, evidence);
    }
    if (strict === false) return ctx.partial("unknown fields are kept by default but dropped by a validating client", evidence);
    return ctx.pass("unknown response fields are kept, and null and undefined stay apart in the types (discriminated unions are not exercised)", evidence);
  },
  redFixtures: [
    {
      id: "strip-unknown",
      describe: "responses keep only their first two fields",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile(
            "dist/sdk/core/client.mjs",
            "return (op.graphql ? this.graphqlData(op, op.graphql.field, value, sent) : value);",
            'return (op.graphql ? this.graphqlData(op, op.graphql.field, value, sent) : value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).slice(0, 2)) : value);',
            "drop every field after the second",
          ));
      },
    },
  ],
});
