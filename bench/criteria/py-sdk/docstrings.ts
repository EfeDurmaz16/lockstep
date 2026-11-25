// py-sdk docs rows read off the loaded package: D2 every bound method's docstring has a summary, the
// spec's description, Args for every parameter, Returns, Raises and an example, and a runnable sample per
// operation exists sync and async; D3 every model field the spec describes carries that description as
// an attribute docstring; D4 deprecated operations carry the PEP 702 marker, warn at run time and say so
// in the docstring. Docstrings come from inspect on the live client, field docs from the class source.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import { replaceInFiles, writeFile } from "../../core/mutation.js";
import { listFiles } from "../../core/paths.js";
import type { EvidenceRef } from "../../core/types.js";
import { NO_EGRESS } from "./auth.js";
import { ref } from "./refs.js";
import {
  boundMethods,
  docSection,
  methodDocs,
  pyBinding,
  pyPackage,
  pyprojectDir,
  pyWorker,
  rawSpecOperation,
  rawSpecOperations,
  rawSuccessSchema,
  readText,
  runProbe,
  schemaProperties,
  specBoundBinding,
  specOpOf,
  type PyBinding,
} from "./support.js";

const NOTEBOOK = "file:bench/criteria/py-sdk/red/notebook.yaml";

/** The keyword names a binding gives the operation's own parameters. */
function operationKeywords(binding: PyBinding): string[] {
  const kw = binding.kwargs;
  const body = kw.body ? (kw.body.mode === "fields" ? kw.body.fields.map((field) => field.name) : [kw.body.name]) : [];
  return [...kw.path, ...kw.query, ...kw.headers, ...kw.cookies].map((field) => field.name).concat(body);
}

const normal = (text: string) => text.replace(/\s+/g, " ").trim().toLowerCase();

/** Python sample files of a project: examples/, samples/, quickstart*.py (outside the package and the tests). */
export function sampleFiles(project: string, packageDir: string): string[] {
  const own = relative(project, packageDir);
  return listFiles(project, (path) => /(^|\/)(node_modules|dist|go|\.venv|tests?)(\/|$)/.test(path) || (own !== "" && path.startsWith(`${own}/`))).filter(
    (file) => file.endsWith(".py") && (/(^|\/)(examples?|samples?)\//.test(file) || /(^|\/)quickstart[^/]*\.py$/.test(file)),
  );
}

export const d2 = defineCriterion({
  id: "py-sdk/D2",
  area: "py-sdk",
  version: 1,
  owner: 9,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [
    ref.openai("src/openai/resources/batches.py", 71, "summary, description and Args from the spec"),
    ref.gcloud("packages/google-cloud-secret-manager/google/cloud/secretmanager_v1/services/secret_manager_service/client.py", 656, "an embedded sample per method"),
    ref.azureGuide("docs/python/design.md", 769, "python-docstrings-all"),
  ],
  applies(ctx) {
    if (!ctx.has("python")) return { na: "the subject has no Python SDK" };
    return boundMethods(ctx.subject).length ? true : { na: "the manifest binds no Python method" };
  },
  async run(ctx) {
    const methods = boundMethods(ctx.subject);
    const docs = await methodDocs(ctx, methods.map((method) => method.binding.path));
    if (!docs.methods) return ctx.unknown(`docstrings could not be read: ${docs.failure}`);
    const descriptions = new Map(rawSpecOperations(ctx).map((entry) => [entry.key, typeof entry.op.description === "string" ? entry.op.description : undefined]));
    const counts = { summary: 0, description: 0, describable: 0, args: 0, returns: 0, raises: 0, example: 0 };
    const missingArgs: string[] = [];
    const unsummarized: string[] = [];
    for (const [index, method] of docs.methods.entries()) {
      const doc = method.doc ?? "";
      const binding = methods[index]!.binding;
      const first = doc.split("\n")[0]?.trim() ?? "";
      if (first) counts.summary += 1;
      else unsummarized.push(method.path.join("."));
      const described = descriptions.get(methods[index]!.key.split("#")[0]!);
      if (described) {
        counts.describable += 1;
        if (normal(doc).includes(normal(described).slice(0, 40))) counts.description += 1;
      }
      const wanted = operationKeywords(binding);
      const args = docSection(doc, /^(Args|Arguments|Parameters|Params)$/i) ?? "";
      const absent = wanted.filter((name) => !new RegExp(`(^|\\n)\\s*\\*{0,2}${name}\\b\\s*(\\(|:)`).test(args));
      if (absent.length === 0) counts.args += 1;
      else missingArgs.push(`${method.path.join(".")}(${absent.slice(0, 3).join(", ")})`);
      if (docSection(doc, /^(Returns|Return|Yields)$/i)) counts.returns += 1;
      if (docSection(doc, /^(Raises|Exceptions)$/i)) counts.raises += 1;
      if (/(^|\n)\s*(Examples?|Usage):?\s*(\n|$)/.test(doc) || doc.includes(">>>") || doc.includes("```")) counts.example += 1;
    }
    const total = docs.methods.length;
    const evidence: EvidenceRef[] = [{ kind: "text", summary: `${total} bound methods: summary ${counts.summary}, spec description ${counts.description} of ${counts.describable}, Args for every parameter ${counts.args}, Returns ${counts.returns}, Raises ${counts.raises}, example ${counts.example}; Args missing on ${missingArgs.slice(0, 3).join(", ") || "none"}; no summary on ${unsummarized.slice(0, 3).join(", ") || "none"}` }];

    // Samples: one per operation, sync and async, among the project's sample files.
    const pkg = pyPackage(ctx.subject);
    const project = pkg ? pyprojectDir(pkg) : undefined;
    let samples: { sync: number; async: number } | undefined;
    if (project && pkg) {
      const files = sampleFiles(project, pkg.dir).map((file) => readFileSync(join(project, file), "utf8"));
      const call = (method: PyBinding, text: string) => text.includes(`.${method.path.join(".")}(`);
      samples = {
        sync: methods.filter((method) => files.some((text) => call(method.binding, text) && !/\bawait\b/.test(text))).length,
        async: methods.filter((method) => files.some((text) => call(method.binding, text) && /\bawait\b/.test(text))).length,
      };
      evidence.push({ kind: "file", summary: `${files.length} sample files; operations with a sync sample ${samples.sync}, with an async sample ${samples.async}, of ${total}` });
    }

    if (counts.summary * 2 < total) return ctx.fail(`${total - counts.summary} of ${total} bound methods have no docstring summary`, evidence);
    const gaps: string[] = [];
    if (counts.summary < total) gaps.push(`${total - counts.summary} methods have no summary`);
    if (counts.description < counts.describable) gaps.push(`${counts.describable - counts.description} methods leave out the spec's description`);
    if (counts.args < total) gaps.push(`${total - counts.args} methods do not list every parameter under Args`);
    if (counts.returns < total) gaps.push(`${total - counts.returns} have no Returns`);
    if (counts.raises < total) gaps.push(`${total - counts.raises} have no Raises`);
    if (counts.example < total) gaps.push(`${total - counts.example} have no example`);
    if (!samples) gaps.push("the sample files are not part of the subject (the wheel only), so samples were not counted");
    else if (samples.sync < total || samples.async < total) gaps.push(`samples cover ${samples.sync} operations sync and ${samples.async} async, of ${total}`);
    if (gaps.length) return ctx.partial(`every method has a docstring summary${counts.summary < total ? " but some" : ""}; ${gaps.join("; ")}`, evidence);
    return ctx.pass(`every bound method has summary, description, Args, Returns, Raises and an example, and every operation has a sync and an async sample`, evidence);
  },
  redFixtures: [
    {
      id: "no-docstrings",
      describe: "every resource method loses its docstring",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        const init = readText(join(base.root, "src/harbor/__init__.py")) ?? "";
        const patch = [
          "",
          "# bench red fixture: no docstrings on resource methods",
          "def _bench_undocument():",
          "    import importlib as _il, inspect as _insp, pkgutil as _pu",
          "    _res = _il.import_module(__name__ + '.resources')",
          "    for _info in _pu.iter_modules(_res.__path__):",
          "        _mod = _il.import_module(_res.__name__ + '.' + _info.name)",
          "        for _name, _cls in list(vars(_mod).items()):",
          "            if isinstance(_cls, type) and _name.endswith('Resource'):",
          "                for _m, _f in list(vars(_cls).items()):",
          "                    if _insp.isfunction(_f):",
          "                        _f.__doc__ = None",
          "_bench_undocument()",
          "",
        ].join("\n");
        return fx.mutate(base, writeFile("src/harbor/__init__.py", init + patch, "strip the method docstrings"));
      },
    },
  ],
});

type FieldDocs = Array<{ name: string; module: string; fields?: string[]; documented?: string[]; error?: string }>;

/** A role's operation whose JSON response has properties the spec describes (get first, then list). */
function describedRole(ctx: Pick<RunContext, "spec" | "role">) {
  const model = ctx.spec();
  for (const name of ["get", "list", "create"] as const) {
    const role = ctx.role(name);
    const raw = rawSpecOperation(ctx, role);
    if (!role || !raw || !model) continue;
    let schema = rawSuccessSchema(model.root, raw);
    let { properties } = schemaProperties(model.root, schema);
    // A list page: describe its items.
    const data = Object.values(properties).find((value) => value.type === "array" && value.items);
    if (name === "list" && data) {
      schema = data.items;
      properties = schemaProperties(model.root, schema).properties;
    }
    const described = Object.entries(properties).filter(([, value]) => typeof value.description === "string" && value.description.trim()).map(([key]) => key);
    if (described.length) return { role, described, fields: Object.keys(properties) };
  }
  return undefined;
}

export const d3 = defineCriterion({
  id: "py-sdk/D3",
  area: "py-sdk",
  version: 1,
  owner: 9,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("src/openai/types/batch.py", 22, "a docstring under each field")],
  applies(ctx) {
    if (!ctx.has("python")) return { na: "the subject has no Python SDK" };
    if (!(ctx.role("get") ?? ctx.role("list"))) return { na: "the API has no get or list operation" };
    if (ctx.spec() && !describedRole(ctx)) return { na: "the spec describes no field of the get, list or create responses" };
    return true;
  },
  async run(ctx) {
    const pkg = pyPackage(ctx.subject);
    if (!pkg) return ctx.unknown("the manifest names no Python package");
    const specified = ctx.spec() ? describedRole(ctx) : undefined;
    const role = specified?.role ?? (ctx.role("get") ?? ctx.role("list"))!;
    const binding = pyBinding(ctx, role.opKey);
    if (!binding) return ctx.unknown(`the manifest has no python binding for ${role.opKey}`);
    const worker = await pyWorker(ctx, { probes: { "probe:call": { kind: "call", binding, fieldDocs: { package: pkg.module.split(".")[0]! } } } }, { env: NO_EGRESS });
    const { report, failure } = await runProbe(worker, "probe:call", role.args, { script: { steps: [{ match: role.match, respond: [role.ok()] }] } });
    if (!report?.ok) return ctx.unknown(`the main call did not return: ${failure ?? `${report?.name}: ${String(report?.str).slice(0, 120)}`}`);
    const classes = ((report.fieldDocs as FieldDocs | undefined) ?? []).filter((entry) => entry.fields?.length);
    const evidence: EvidenceRef[] = [{ kind: "result", summary: `${classes.length} model classes reached from ${binding.path.join(".")}: ${classes.slice(0, 4).map((entry) => `${entry.name} ${entry.documented!.length}/${entry.fields!.length} documented`).join(", ") || "none"}` }];
    if (!classes.length) return ctx.fail(`${binding.path.join(".")} returns ${report.type} and names no model class of the package`, evidence);

    if (specified) {
      // The classes that stand for the response schema: they hold most of its fields.
      const owners = classes.filter((entry) => specified.fields.filter((field) => entry.fields!.includes(field)).length * 2 >= specified.fields.length);
      if (!owners.length) return ctx.fail(`no model class holds the fields of ${role.opKey}'s response`, evidence);
      const wanted = owners.length * specified.described.length;
      const have = owners.reduce((sum, entry) => sum + specified.described.filter((field) => entry.documented!.includes(field)).length, 0);
      evidence.push({ kind: "result", summary: `the spec describes ${specified.described.length} fields; ${have} of ${wanted} field docstrings across ${owners.map((entry) => entry.name).join(", ")}` });
      if (have === 0) return ctx.fail(`none of the ${specified.described.length} fields the spec describes carries a docstring (${owners.map((entry) => entry.name).join(", ")})`, evidence);
      if (have < wanted) return ctx.partial(`${have} of ${wanted} described fields carry a docstring`, evidence);
      return ctx.pass(`every described field carries its description (${owners.map((entry) => entry.name).join(", ")})`, evidence);
    }
    // No spec (an exemplar): every field of the returned models must carry a docstring for a pass.
    const fields = classes.reduce((sum, entry) => sum + entry.fields!.length, 0);
    const documented = classes.reduce((sum, entry) => sum + entry.documented!.length, 0);
    if (documented === fields) return ctx.pass(`all ${fields} fields of ${classes.map((entry) => entry.name).join(", ")} carry a docstring`, evidence);
    if (documented === 0) return ctx.fail(`none of the ${fields} fields of the returned models carries a docstring`, evidence);
    return ctx.partial(`${documented} of ${fields} fields carry a docstring; without a pinned spec bench cannot tell whether the spec describes the others`, evidence);
  },
  redFixtures: [
    {
      id: "no-field-docs",
      describe: "the generated types lose every field docstring",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: NOTEBOOK });
        const file = "src/notebook_api/types/__init__.py";
        const text = readText(join(base.root, file)) ?? "";
        const stripped = text.replace(/^(\s+[A-Za-z_]\w*: .+\n)\s+"""[\s\S]*?"""\n/gm, "$1");
        return fx.mutate(base, writeFile(file, `${stripped}\n# bench red fixture: no field docstrings\n`, "strip the field docstrings"));
      },
    },
  ],
});

/** Bound operations the spec marks deprecated, with their binding. */
function deprecatedOperations(ctx: RunContext): Array<{ key: string; binding: PyBinding }> {
  const bound = new Map(boundMethods(ctx.subject).map((method) => [method.key.split("#")[0]!, method.binding]));
  return rawSpecOperations(ctx)
    .filter((entry) => entry.op.deprecated === true && bound.has(entry.key))
    .map((entry) => ({ key: entry.key, binding: bound.get(entry.key)! }));
}

export const d4 = defineCriterion({
  id: "py-sdk/D4",
  area: "py-sdk",
  version: 2,
  owner: 9,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("src/openai/resources/files.py", 331, "@typing_extensions.deprecated(...)")],
  applies(ctx) {
    if (!ctx.has("python")) return { na: "the subject has no Python SDK" };
    const model = ctx.spec();
    if (model && !model.operations.some((op) => op.deprecated)) return { na: "the spec deprecates no operation" };
    return true;
  },
  async run(ctx) {
    if (!ctx.spec()) return ctx.unknown("no pinned spec says which operations are deprecated");
    const deprecated = deprecatedOperations(ctx);
    if (!deprecated.length) return ctx.unknown("the spec deprecates operations the manifest does not bind for Python");
    const docs = await methodDocs(ctx, deprecated.map((entry) => entry.binding.path));
    if (!docs.methods) return ctx.unknown(`docstrings could not be read: ${docs.failure}`);
    const marked = docs.methods.filter((method) => method.deprecated).length;
    const noted = docs.methods.filter((method) => /deprecat/i.test(method.doc ?? "")).length;

    // Run time: call a deprecated operation that is a role, and record the warnings.
    let warned: boolean | undefined;
    const evidence: EvidenceRef[] = [];
    // v2: when no role's operation is deprecated, the first deprecated operation the manifest binds is
    // called through a binding built from the spec (v1 left the run-time warning unchecked there).
    const roleCall = (["delete", "get", "list", "create", "update"] as const).flatMap((name) => {
      const role = ctx.role(name);
      const entry = role ? deprecated.find((candidate) => candidate.key === role.opKey.split("#")[0]) : undefined;
      return role && entry ? [{ role, entry }] : [];
    })[0];
    const like = ctx.role("get") ?? ctx.role("list") ?? ctx.role("create");
    const specCall = !roleCall && like ? deprecated.flatMap((entry) => { const role = specBoundBinding(ctx, entry.key, like); return role && !specOpOf(ctx, entry.key)?.body?.required ? [{ role, entry }] : []; })[0] : undefined;
    for (const { role, entry } of [roleCall ?? specCall].filter((call) => call !== undefined)) {
      const worker = await pyWorker(ctx, { probes: { "probe:call": { kind: "call", binding: entry.binding, warnings: true } } }, { env: NO_EGRESS });
      const { report } = await runProbe(worker, "probe:call", role.args, { script: { steps: [{ match: role.match, respond: [role.ok()] }] }, options: { maxRetries: 0 } });
      const caught = (report?.warnings as string[] | undefined) ?? [];
      warned = caught.some((line) => /^(DeprecationWarning|PendingDeprecationWarning|FutureWarning)\b/.test(line));
      evidence.push({ kind: "result", summary: `calling ${entry.binding.path.join(".")}: ${caught.length ? caught.slice(0, 2).join(" | ") : "no warning"}` });
    }
    const total = docs.methods.length;
    evidence.unshift({ kind: "text", summary: `${total} deprecated operations bound (${deprecated.map((entry) => entry.binding.path.join(".")).join(", ")}): PEP 702 marker on ${marked}, docstring says deprecated on ${noted}` });
    // v2: the row's test is the marker and the warning (pyright reportDeprecated fires; a
    // DeprecationWarning is captured). With neither, the row fails even when a docstring carries the
    // word, which is the spec's own description copied through (v1 gave partial for that alone).
    if (marked === 0 && !warned) return ctx.fail(noted === 0 ? `none of the ${total} deprecated operations is marked, warns or says so in its docstring` : `none of the ${total} deprecated operations carries @deprecated or warns when called (${noted} docstrings repeat the spec's deprecation note)`, evidence);
    const gaps: string[] = [];
    if (marked < total) gaps.push(`${total - marked} have no @deprecated marker`);
    if (noted < total) gaps.push(`${total - noted} docstrings do not say deprecated`);
    if (warned === false) gaps.push("a call raises no DeprecationWarning");
    if (warned === undefined) gaps.push("no deprecated operation is a role bench can call, so the run-time warning was not checked");
    if (gaps.length) return ctx.partial(gaps.join("; "), evidence);
    return ctx.pass(`every deprecated operation is marked with @deprecated, warns when called and says so in its docstring`, evidence);
  },
  redFixtures: [
    {
      id: "deprecation-hidden",
      describe: "the deprecated delete loses any marker, warning and docstring note",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: NOTEBOOK });
        return fx.mutate(base, replaceInFiles(["src/notebook_api/resources/*.py"], /(@typing_extensions\.deprecated\([^\n]*\)\n\s*)|(\bwarnings\.warn\([^\n]*\)\n)|([Dd]eprecated[^\n]*)|(Archive notes instead\.)/g, "", "remove every deprecation trace"));
      },
    },
  ],
});

void readdirSync;
