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
import { readIr, roleWhere } from "../../core/roles.js";
import type { EvidenceRef } from "../../core/types.js";
import { ref } from "./refs.js";
import { clientImport, declarationFiles, importPath, tsPackage } from "./support.js";

const HTTP_VERB_NAMES = new Set(["post", "put", "patch", "head", "options"]);
const singular = (word: string) => word.toLowerCase().replace(/ies$/, "y").replace(/s$/, "");
const firstWord = (name: string) => /^[a-z]+/.exec(name)?.[0] ?? name;

export const n2 = defineCriterion({
  id: "ts-sdk/N2",
  area: "ts-sdk",
  version: 1,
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
          replaceInFile("dist/sdk/resources/orders.mjs", "    get(id, opts) {", "    orders(id, opts) { return this.get(id, opts); }\n    get(id, opts) {", "add orders.orders"),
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

/** How many operations, and how many things in all, the spec marks deprecated. */
function deprecations(root: string): { operations: number; total: number } | undefined {
  const ir = readIr(root) as unknown as { resources: Array<{ operations: Array<{ deprecated?: boolean }> }> } | undefined;
  const spec = ["openapi.yaml", "openapi.yml", "openapi.json"].map((name) => join(root, name)).find((path) => existsSync(path));
  if (!ir || !spec) return undefined;
  const operations = ir.resources.flatMap((resource) => resource.operations).filter((op) => op.deprecated).length;
  const total = (readFileSync(spec, "utf8").match(/["']?deprecated["']?\s*:\s*true/g) ?? []).length;
  return { operations, total: Math.max(total, operations) };
}

export const t6 = defineCriterion({
  id: "ts-sdk/T6",
  area: "ts-sdk",
  version: 1,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.sentry("develop-docs/sdk/getting-started/standards/api-architecture.mdx", 100, "deprecation lifecycle")],
  applies(ctx) {
    if (!ctx.has("ts")) return { na: "the subject has no TypeScript SDK" };
    const counts = deprecations(ctx.subject.root);
    if (counts && counts.total === 0) return { na: "the spec deprecates nothing" };
    return true;
  },
  async run(ctx) {
    const counts = deprecations(ctx.subject.root);
    if (!counts) return ctx.unknown("the subject carries no spec and model to count deprecations against");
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

/** The kit model's object schema behind a role's operation. */
function successObject(root: string, opKey: string): Extract<import("../../core/roles.js").Schema, { kind: "object" }> | undefined {
  const ir = readIr(root);
  if (!ir) return undefined;
  const [method, path] = opKey.split("#")[0]!.split(" ");
  const op = ir.resources.flatMap((resource) => resource.operations).find((candidate) => candidate.method.toUpperCase() === method && candidate.path === path);
  let node = op?.success;
  if (node?.kind === "ref") node = ir.schemas[node.name];
  return node?.kind === "object" ? node : undefined;
}

/** The get role, or another get whose response has a string enum field (policy rule 6). */
function enumGet(ctx: { subject: import("../../core/types.js").Subject; role(name: import("../../core/roles.js").RoleName): import("../../core/roles.js").RoleBinding | undefined }) {
  return roleWhere(ctx, "get", (opKey, op) => {
    if (op.method !== "get" || op.kind === "list") return false;
    const schema = successObject(ctx.subject.root, opKey);
    return Boolean(schema && Object.values(schema.properties).some((node) => node.kind === "string" && node.enum?.length));
  });
}

const access = (path: readonly string[]): string => path.map((part) => `[${JSON.stringify(part)}]`).join("");

function okJson(respond: { body?: unknown }): Record<string, unknown> {
  const body = respond.body as { json?: unknown } | undefined;
  return body?.json && typeof body.json === "object" && !Array.isArray(body.json) ? (body.json as Record<string, unknown>) : {};
}

export const t2 = defineCriterion({
  id: "ts-sdk/T2",
  area: "ts-sdk",
  // v2: picks a get whose response has an enum field (roleWhere) instead of not-applicable on the get role.
  version: 2,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.stripe("src/shared.ts", 184, "OtherString joined to open enums"), ref.sentry("develop-docs/sdk/getting-started/standards/api-architecture.mdx", 44, "accept new enum values without crashing")],
  applies(ctx) {
    if (!ctx.has("ts")) return { na: "the subject has no TypeScript SDK" };
    const get = enumGet(ctx);
    const schema = get ? successObject(ctx.subject.root, get.opKey) : undefined;
    if (get && schema && !Object.values(schema.properties).some((node) => node.kind === "string" && node.enum?.length)) return { na: "the main call's response has no enum field" };
    return get ? true : { na: "the API has no get operation" };
  },
  async run(ctx) {
    const get = enumGet(ctx)!;
    const schema = successObject(ctx.subject.root, get.opKey);
    const pkg = tsPackage(ctx.subject);
    const binding = ctx.subject.manifest?.operations.find((row) => row.key === get.opKey)?.ts;
    if (!schema || !pkg || binding?.kind !== "ts") return ctx.unknown("no model of the main call's response, or no TypeScript binding for it");
    const field = Object.entries(schema.properties).find(([, node]) => node.kind === "string" && node.enum?.length)![0];
    const evidence: EvidenceRef[] = [];
    // Types: a value the server adds later must be assignable to the field's type.
    const consumer = `import { ${pkg.clientExport} as Client } from ${JSON.stringify(importPath(ctx.scratch, pkg.entry))};\ntype C = InstanceType<typeof Client>;\ntype R = Awaited<ReturnType<C${access(binding.path)}>>;\nexport const future: R[${JSON.stringify(field)}] = "bench_new_value";\n`;
    const { tscCheck } = await import("./support.js");
    const typed = await tscCheck(ctx.scratch, consumer);
    if (!typed.ran) return ctx.unknown(typed.output);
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

export const t3 = defineCriterion({
  id: "ts-sdk/T3",
  area: "ts-sdk",
  version: 1,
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
    const schema = successObject(ctx.subject.root, get.opKey);
    const nullable = schema ? Object.entries(schema.properties).find(([, node]) => (node as { nullable?: boolean }).nullable) : undefined;
    const required = schema ? schema.required.find((name) => !(schema.properties[name] as { nullable?: boolean } | undefined)?.nullable) : undefined;
    if (schema && (nullable || required)) {
      const lines = [`import { ${pkg.clientExport} as Client } from ${JSON.stringify(importPath(ctx.scratch, pkg.entry))};`, "type C = InstanceType<typeof Client>;", `type R = Awaited<ReturnType<C${access(binding.path)}>>;`];
      if (nullable) lines.push(`export const takesNull: R[${JSON.stringify(nullable[0])}] = null;`);
      if (required) lines.push(`// @ts-expect-error a required field does not take undefined\nexport const noUndefined: R[${JSON.stringify(required)}] = undefined;`);
      const { tscCheck } = await import("./support.js");
      const typed = await tscCheck(ctx.scratch, `${lines.join("\n")}\n`);
      if (!typed.ran) return ctx.unknown(typed.output, evidence);
      evidence.push({ kind: "typecheck", summary: `tsc null vs undefined (${nullable ? `nullable ${nullable[0]}` : "no nullable field"}, ${required ? `required ${required}` : "no required field"}): ${typed.errors.length ? typed.errors[0]!.message.slice(0, 140) : "as the spec says"}` });
      if (typed.errors.length) return ctx.partial("unknown fields are kept, but null and undefined are not kept apart in the types", evidence);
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
        return fx.mutate(base, replaceInFile("dist/sdk/core/client.mjs", "                            return finish(okData);", "                            return finish(okData && typeof okData === \"object\" && !Array.isArray(okData) ? Object.fromEntries(Object.entries(okData).slice(0, 2)) : okData);", "drop every field after the second"));
      },
    },
  ],
});
