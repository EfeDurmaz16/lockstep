// py-sdk naming rows: N2 (buyer-first) method names are verbs, never the resource's own name or an HTTP
// verb, and short; N3 (buyer-first) one model class per schema, named after it, with no duplicate
// shapes; N1 PEP 8 public names and no builtin shadowing; N5 one obvious way per operation (a small
// public surface beside the resources). Read from the loaded client and package, not from source text.
import { join } from "node:path";
import type { OwnedRunContext } from "../../core/context.js";
import { defineCriterion } from "../../core/criterion.js";
import { editJson, replaceInFile, writeFile } from "../../core/mutation.js";
import { specModelOf } from "../../core/roles.js";
import type { SpecModel } from "../../core/spec.js";
import type { EvidenceRef } from "../../core/types.js";
import { NO_EGRESS } from "./auth.js";
import { ref } from "./refs.js";
import { NO_ARGS, pyPackage, pyWorker, readText, runProbe, schemaTypes, specDeref } from "./support.js";

export const VERBS = new Set(
  (
    "list create retrieve get update delete remove cancel add send search upload download stream verify validate confirm capture refund archive unarchive " +
    "restore publish unpublish enable disable activate deactivate start stop pause resume close open approve reject submit assign unassign attach detach " +
    "mark set unset reset rotate revoke invite accept decline retry rerun run execute test check count export import sync merge move copy clone replace " +
    "fetch lookup find query generate compute estimate preview render transfer pay charge void finalize issue apply register unregister subscribe " +
    "unsubscribe follow unfollow star unstar lock unlock block unblock link unlink connect disconnect claim complete schedule trigger notify poll watch " +
    "share unshare upsert edit modify change rename reply forward install uninstall deploy redeploy rollback build release request respond review grant " +
    "deny dismiss suspend unsuspend reactivate refresh exchange sign login logout authorize authenticate convert compare translate transcribe embed " +
    "moderate classify score rank summarize evaluate simulate calculate reorder sort tag untag label unlabel pin unpin hide unhide mute unmute report " +
    "flag lift raise resolve reopen batch bulk duplicate replay resend redeliver ping wake verify inspect describe show read write " +
    "create_or_update append prepend increment decrement toggle"
  ).split(/\s+/),
);
const HTTP_VERBS = new Set(["get_", "post", "put", "patch", "head", "options"]);

function words(name: string): string[] {
  return name.split("_").filter(Boolean);
}
function singular(word: string): string {
  return word.replace(/ies$/, "y").replace(/s$/, "");
}

export const n2 = defineCriterion({
  id: "py-sdk/N2",
  area: "py-sdk",
  version: 2,
  owner: 6,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [
    ref.azureGuide("docs/python/design.md", 182, "python-client-service-verbs, python-paged-prefix"),
    ref.stripe("README.md", 72, "client.v1.customers.retrieve(...)"),
  ],
  applies(ctx) {
    if (!ctx.has("python")) return { na: "the subject has no Python SDK" };
    return (ctx.subject.manifest?.operations ?? []).some((row) => row.python) ? true : { na: "the manifest has no python bindings" };
  },
  async run(ctx) {
    const owned = ctx as OwnedRunContext;
    const worker = await ctx.worker("python", { env: NO_EGRESS });
    const loaded = await worker.load(owned.loadSpec("python", { env: NO_EGRESS }));
    const missing = new Set(loaded.missing);
    const rows = (ctx.subject.manifest?.operations ?? []).filter((row) => row.python?.kind === "python" && !missing.has(row.key));
    if (rows.length === 0) return ctx.unknown(`no python binding resolves on the loaded client (${loaded.missing.length} missing)`);
    const sameAsResource: string[] = [];
    const nonVerb: string[] = [];
    const tooLong: string[] = [];
    const httpVerb: string[] = [];
    for (const row of rows) {
      const path = (row.python as { path: string[] }).path;
      const method = path[path.length - 1]!;
      const resource = path.length > 1 ? path[path.length - 2]! : "";
      const dotted = path.join(".");
      if (resource && (method === resource || singular(method) === singular(resource))) sameAsResource.push(dotted);
      else if (HTTP_VERBS.has(method)) httpVerb.push(dotted);
      else if (!VERBS.has(words(method)[0] ?? "")) nonVerb.push(dotted);
      if (method.length > 30) tooLong.push(dotted);
    }
    const evidence: EvidenceRef[] = [
      { kind: "result", summary: `${rows.length} methods resolved on the client (${loaded.missing.length} bindings missing): ${sameAsResource.length} equal their resource, ${httpVerb.length} are HTTP verbs, ${nonVerb.length} start with no verb, ${tooLong.length} over 30 characters` },
      ...(sameAsResource.length || httpVerb.length || nonVerb.length || tooLong.length ? [{ kind: "result" as const, summary: [...sameAsResource, ...httpVerb, ...nonVerb, ...tooLong].slice(0, 8).join(", ") }] : []),
    ];
    if (sameAsResource.length || httpVerb.length) return ctx.fail(`${[...sameAsResource, ...httpVerb].slice(0, 4).join(", ")}: a method named after its resource or an HTTP verb does not say what it does`, evidence);
    if (nonVerb.length || tooLong.length) return ctx.partial(`${nonVerb.length} methods start with no verb${nonVerb.length ? ` (${nonVerb.slice(0, 3).join(", ")})` : ""}, ${tooLong.length} are over 30 characters${tooLong.length ? ` (${tooLong.slice(0, 2).join(", ")})` : ""}`, evidence);
    return ctx.pass(`all ${rows.length} methods are verbs, none repeats its resource, none is over 30 characters`, evidence);
  },
  redFixtures: [
    {
      id: "method-named-after-resource",
      describe: "orders.get is renamed orders.orders",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(
          base,
          replaceInFile("src/harbor/resources/orders/__init__.py", "    def get(self, id: str, **request_options", "    def orders(self, id: str, **request_options", "rename orders.get to orders.orders"),
          editJson(
            "surface-manifest.v2.json",
            (value) => {
              const manifest = value as { operations: Array<{ key: string; python?: { path: string[] } }> };
              for (const row of manifest.operations) if (row.key === "GET /v1/orders/{id}" && row.python) row.python.path = ["orders", "orders"];
              return manifest;
            },
            "bind GET /v1/orders/{id} to orders.orders",
          ),
        );
      },
    },
  ],
});

/**
 * Component schemas some operation returns (directly, as a list item, or as a page row), read from the
 * spec (v2: bench's own reading of the spec file, never the kit's ir.json). The top schema of a
 * response is opened one level, so the named objects it holds count too; a named object deeper
 * down counts but is not opened. Undefined when no spec is pinned.
 */
function returnedSchemas(model: SpecModel | undefined): string[] | undefined {
  if (!model || !model.root || typeof model.root !== "object") return undefined;
  const root = model.root as Record<string, unknown>;
  const prefixes = ["#/components/schemas/", "#/definitions/"];
  const out = new Set<string>();
  const isJson = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
  const isObjectSchema = (node: Record<string, unknown>): boolean => schemaTypes(node).includes("object") || isJson(node.properties) || Array.isArray(node.allOf);
  // Property schemas as written (refs kept, so a named property counts as named), through allOf members.
  const rawProperties = (node: unknown, hops = 0): unknown[] => {
    if (!isJson(node) || hops > 8) return [];
    const own = isJson(node.properties) ? Object.values(node.properties) : [];
    return [...own, ...(Array.isArray(node.allOf) ? node.allOf.flatMap((member) => rawProperties(specDeref(root, member), hops + 1)) : [])];
  };
  const visit = (schema: unknown, depth: number): void => {
    if (!isJson(schema) || depth > 3) return;
    const ref = typeof schema.$ref === "string" ? schema.$ref : undefined;
    const prefix = ref ? prefixes.find((candidate) => ref.startsWith(candidate)) : undefined;
    const target = ref ? specDeref(root, schema) : schema;
    if (!isJson(target)) return;
    if (prefix && isObjectSchema(target)) {
      out.add(ref!.slice(prefix.length));
      if (depth > 0) return;
    }
    if (schemaTypes(target).includes("array") || isJson(target.items)) visit(target.items, depth + 1);
    else if (isObjectSchema(target)) for (const value of rawProperties(target)) visit(value, depth + 1);
  };
  for (const op of model.operations) visit(op.success?.schema, 0);
  return [...out].filter((name) => /^[A-Za-z][A-Za-z0-9]*$/.test(name)).sort();
}

interface ClassInfo {
  name: string;
  module: string;
  kind: "pydantic" | "typeddict" | "class";
  fields: string[];
  exposedAs: string[];
}

export const n3 = defineCriterion({
  id: "py-sdk/N3",
  area: "py-sdk",
  // v2: the returned schemas are read from the spec, not the kit's ir.json, so a pinned spec serves an exemplar too.
  version: 2,
  owner: 6,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [
    ref.openai("src/openai/types/batch.py", 22, "class Batch(BaseModel)"),
    ref.openai("src/openai/types/batch_create_params.py", 13, "class BatchCreateParams(TypedDict, total=False)"),
  ],
  applies(ctx) {
    if (!ctx.has("python")) return { na: "the subject has no Python SDK" };
    if (!pyPackage(ctx.subject)) return { na: "the manifest names no Python package" };
    const schemas = returnedSchemas(ctx.spec());
    if (schemas && schemas.length === 0) return { na: "no operation returns a named object schema" };
    return true;
  },
  async run(ctx) {
    const pkg = pyPackage(ctx.subject)!;
    const schemas = returnedSchemas(ctx.spec());
    if (!schemas) return ctx.unknown("no pinned spec to name the schema classes against");
    // v2: a class anywhere in the package (its types subpackage imported) counts when its name is the
    // schema's name the PEP 8 way (case and separators aside: AdminApiKey is AdminAPIKey), not only an
    // exact name exported at the top or from <pkg>.types (Lockstep's own layout).
    const worker = await pyWorker(ctx, { probes: { "probe:introspect": { kind: "introspect", module: pkg.module, schemas, deep: true } } }, { env: NO_EGRESS, manifestBindings: false });
    const { report, failure } = await runProbe(worker, "probe:introspect", NO_ARGS);
    if (!report?.ok) return ctx.unknown(`the package could not be introspected: ${failure ?? report?.str}`);
    const found = report.schemas as Record<string, { where: string; kind: string; how?: string } | null>;
    const named = schemas.filter((name) => found[name]);
    const byNameOnly = named.filter((name) => found[name]?.how !== "exact");
    const classes = (report.classes as ClassInfo[]).filter((entry) => entry.kind === "pydantic" && entry.fields.length >= 2);
    const byShape = new Map<string, ClassInfo[]>();
    for (const entry of classes) byShape.set(entry.fields.join(","), [...(byShape.get(entry.fields.join(",")) ?? []), entry]);
    const duplicates = [...byShape.values()].filter((group) => group.length > 1);
    const redundant = duplicates.reduce((sum, group) => sum + group.length - 1, 0);
    const evidence: EvidenceRef[] = [
      { kind: "result", summary: `${named.length} of ${schemas.length} returned schemas have a class of the same name${byNameOnly.length ? ` (${byNameOnly.length} by PEP 8 casing or outside the top and types modules, such as ${byNameOnly.slice(0, 2).map((name) => `${name} as ${found[name]!.how!.replace(/^name /, "")}`).join(", ")})` : ""}; ${schemas.filter((name) => !found[name]).slice(0, 6).join(", ") || "none"} missing` },
      { kind: "result", summary: `${classes.length} model classes, ${redundant} redundant: ${duplicates.slice(0, 3).map((group) => group.map((entry) => entry.name).join(" = ")).join("; ") || "none"}` },
    ];
    if (named.length * 10 < schemas.length * 9) return ctx.fail(`${schemas.length - named.length} of ${schemas.length} returned schemas have no class named after them (${schemas.filter((name) => !found[name]).slice(0, 4).join(", ")})${redundant ? `, and ${redundant} model classes repeat another's fields` : ""}`, evidence);
    if (redundant) return ctx.partial(`every returned schema has a class of its name, but ${redundant} model classes repeat another's fields`, evidence);
    return ctx.pass(`all ${schemas.length} returned schemas have one class named after them and no model repeats another's fields`, evidence);
  },
  redFixtures: [
    {
      id: "schema-classes-gone-and-a-duplicate",
      describe: "the classes named after schemas are removed and a model with another's fields is added",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        const names = returnedSchemas(specModelOf(base)) ?? [];
        const init = readText(join(base.root, "src/harbor/__init__.py")) ?? "";
        const patch = [
          "",
          "# bench red fixture: no class named after a schema, and one model that repeats another's fields",
          "def _bench_n3():",
          "    import sys as _sys",
          "    import pydantic as _pd",
          `    for _n in ${JSON.stringify(names)}:`,
          "        for _k, _m in list(_sys.modules.items()):",
          "            if _m is not None and (_k == __name__ or _k.startswith(__name__ + '.')) and _n in vars(_m):",
          "                delattr(_m, _n)",
          "    _types = _sys.modules.get(__name__ + '.types')",
          "    for _name, _cls in list(vars(_types).items()) if _types else []:",
          "        if isinstance(_cls, type) and issubclass(_cls, _pd.BaseModel) and _cls is not _pd.BaseModel and len(_cls.model_fields) >= 2:",
          "            setattr(_types, 'BenchCopyOf' + _name, type('BenchCopyOf' + _name, (_cls,), {'__module__': _types.__name__}))",
          "            break",
          "_bench_n3()",
          "",
        ].join("\n");
        return fx.mutate(base, writeFile("src/harbor/__init__.py", init + patch, "remove schema-named classes and add a duplicate model"));
      },
    },
  ],
});

const PASCAL = /^[A-Z][A-Za-z0-9]*$/;
const CAMEL = /[a-z][A-Z]/;

export const n1 = defineCriterion({
  id: "py-sdk/N1",
  area: "py-sdk",
  version: 1,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [
    ref.azureGuide("docs/python/implementation.md", 354, "python-codestyle-vars-naming"),
    ref.openai("src/openai/_exceptions.py", 111, "class APITimeoutError(APIConnectionError), no builtin shadowed"),
  ],
  applies(ctx) {
    if (!ctx.has("python")) return { na: "the subject has no Python SDK" };
    return pyPackage(ctx.subject) ? true : { na: "the manifest names no Python package" };
  },
  async run(ctx) {
    const pkg = pyPackage(ctx.subject)!;
    const probes = { "probe:members": { kind: "members" as const, module: pkg.module }, "probe:introspect": { kind: "introspect" as const, module: pkg.module } };
    const worker = await pyWorker(ctx, { probes }, { env: NO_EGRESS, manifestBindings: false });
    const members = await runProbe(worker, "probe:members", NO_ARGS);
    const intro = await runProbe(worker, "probe:introspect", NO_ARGS);
    if (!members.report?.ok || !intro.report?.ok) return ctx.unknown(`the client could not be introspected: ${members.failure ?? intro.failure}`);
    const client = members.report.client as Array<{ name: string; kind: string }>;
    const resources = members.report.resources as Record<string, string[]>;
    const clientCamel = client.filter((entry) => entry.kind === "method" && CAMEL.test(entry.name)).map((entry) => entry.name);
    const camelBy = Object.entries(resources).map(([name, methods]) => [name, methods.filter((method) => CAMEL.test(method))] as const).filter(([, methods]) => methods.length > 0);
    const shadows = intro.report.shadows as string[];
    const exported = (intro.report.all as string[] | null) ?? (intro.report.public as string[]);
    const badTypes = (intro.report.classes as ClassInfo[]).filter((entry) => entry.exposedAs.some((path) => path === `${pkg.module}.${entry.name}`) && exported.includes(entry.name) && !PASCAL.test(entry.name)).map((entry) => entry.name);
    const evidence: EvidenceRef[] = [
      { kind: "result", summary: `client camelCase methods: ${clientCamel.length}; namespaces with camelCase methods: ${camelBy.map(([name, methods]) => `${name} (${methods.length})`).join(", ") || "none"}; builtin shadows: ${shadows.join(", ") || "none"}; non-PascalCase exported classes: ${badTypes.join(", ") || "none"}` },
    ];
    if (shadows.length) return ctx.fail(`the package exports names that shadow builtins: ${shadows.join(", ")}`, evidence);
    if (clientCamel.length || camelBy.length > 1 || badTypes.length) return ctx.fail(`public camelCase or non-PascalCase names: ${[...clientCamel.map((name) => `client.${name}`), ...camelBy.map(([name]) => `client.${name}.*`), ...badTypes].slice(0, 5).join(", ")}`, evidence);
    if (camelBy.length === 1) return ctx.partial(`snake_case everywhere except one namespace, client.${camelBy[0]![0]}, with ${camelBy[0]![1].length} camelCase methods (${camelBy[0]![1].slice(0, 3).join(", ")})`, evidence);
    return ctx.pass("snake_case callables, PascalCase types, no builtin shadowed", evidence);
  },
  redFixtures: [
    {
      id: "camel-case-on-the-client",
      describe: "the client gains a public camelCase method",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        const client = readText(join(base.root, "src/harbor/_client.py")) ?? "";
        return fx.mutate(base, writeFile("src/harbor/_client.py", `${client}\n\nHarborClient.listEverything = lambda self, *args, **kwargs: None  # bench red fixture\n`, "a camelCase method on the client"));
      },
    },
  ],
});

/** Public members of the client a user may use; the standard few are allowed beside the resources. */
const SURFACE_TARGET = 8;

export const n5 = defineCriterion({
  id: "py-sdk/N5",
  area: "py-sdk",
  // v2: a resource namespace of the SDK (an attribute whose class is defined in the SDK's resources
  // subpackage) is a resource whether or not a bound operation reaches it; v1
  // counted the unbound namespaces of a partly bound exemplar (openai-python) as extra members.
  version: 2,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("src/openai/_client.py", 345, "resources are cached_property; little else is public")],
  applies(ctx) {
    if (!ctx.has("python")) return { na: "the subject has no Python SDK" };
    return pyPackage(ctx.subject) ? true : { na: "the manifest names no Python package" };
  },
  async run(ctx) {
    const pkg = pyPackage(ctx.subject)!;
    const roots = new Set((ctx.subject.manifest?.operations ?? []).flatMap((row) => (row.python?.kind === "python" && row.python.path.length > 1 ? [row.python.path[0]!] : [])));
    const worker = await pyWorker(ctx, { probes: { "probe:members": { kind: "members", module: pkg.module } } }, { env: NO_EGRESS, manifestBindings: false });
    const { report, failure } = await runProbe(worker, "probe:members", NO_ARGS);
    if (!report?.ok) return ctx.unknown(`the client could not be introspected: ${failure ?? report?.str}`);
    const client = report.client as Array<{ name: string; kind: string; module?: string }>;
    const top = pkg.module.split(".")[0]!;
    // A namespace's class lives in the SDK's resources subpackage (openai.resources.chat, harbor.resources.orders);
    // a helper object such as a raw-response wrapper or the HTTP config does not.
    const namespace = (entry: { name: string; kind: string; module?: string }): boolean => {
      const parts = (entry.module ?? "").split(".");
      // A namespace may hold only sub-namespaces (client.audio.speech), so methods are not required.
      return entry.kind === "attribute" && parts[0] === top && parts.includes("resources");
    };
    const resources = client.filter((entry) => roots.has(entry.name) || namespace(entry)).map((entry) => entry.name);
    const extra = client.filter((entry) => !resources.includes(entry.name)).map((entry) => entry.name);
    const evidence: EvidenceRef[] = [{ kind: "result", summary: `${resources.length} resource namespaces (${roots.size} bound); ${extra.length} other public members: ${extra.join(", ")}` }];
    if (extra.length > SURFACE_TARGET * 2) return ctx.fail(`${extra.length} public members beside the resources (target ${SURFACE_TARGET} or fewer): ${extra.slice(0, 6).join(", ")}, ...`, evidence);
    if (extra.length > SURFACE_TARGET) return ctx.partial(`${extra.length} public members beside the resources, target ${SURFACE_TARGET} or fewer: ${extra.join(", ")}`, evidence);
    return ctx.pass(`${extra.length} public members beside the resources: ${extra.join(", ")}`, evidence);
  },
  redFixtures: [
    {
      id: "many-client-members",
      describe: "the client gains ten public attributes",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        const client = readText(join(base.root, "src/harbor/_client.py")) ?? "";
        const extra = Array.from({ length: 10 }, (_, index) => `HarborClient.bench_extra_${index} = ${index}  # bench red fixture`).join("\n");
        return fx.mutate(base, writeFile("src/harbor/_client.py", `${client}\n\n${extra}\n`, "ten more public client attributes"));
      },
    },
  ],
});
