// docs type rows. T2 reads what an editor shows: the TypeScript language service's hover for every
// bound method, for the fields of a response and (v2) for the described path and query parameters of
// the role operations, compared with the spec's own descriptions, plus the deprecation marker each
// language uses on the spec's deprecated operations. T3 changes a response the
// way an API evolves (a new field, a new value in a string field) and calls every SDK, then asks tsc
// whether the new value is assignable to the field's type. T4 sends null and an omitted field and
// reads both back, in every SDK.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { defineCriterion, type ApplyContext, type RunContext } from "../../core/criterion.js";
import { listFiles } from "../../core/paths.js";
import { replaceInFile, replaceInFiles } from "../../core/mutation.js";
import type { RoleBinding } from "../../core/roles.js";
import { resolvePointer, type SpecModel, type SpecOperation } from "../../core/spec.js";
import type { EvidenceRef } from "../../core/types.js";
import type { Respond } from "../../../src/wirekit/index.js";
import { clientPrelude, filler, hover } from "./hover.js";
import { bindingFor, jsonBody, LABEL, scriptOf, sdkTargets, tryWorker, tsBinding, tsEntry } from "./probe.js";
import { ref } from "./refs.js";
import { tscCheck } from "./support.js";

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => Boolean(value) && typeof value === "object" && !Array.isArray(value);

/** The spec's operation object (summary, description) for a model operation. */
function specOpObject(model: SpecModel, op: SpecOperation): Json | undefined {
  const paths = (model.root as { paths?: Record<string, Record<string, unknown>> }).paths ?? {};
  const item = paths[op.path] ?? Object.entries(paths).find(([path]) => op.path.endsWith(path))?.[1];
  const value = item?.[op.method.toLowerCase()];
  return isObject(value) ? value : undefined;
}

function deref(model: SpecModel, schema: unknown, depth = 0): Json | undefined {
  if (!isObject(schema) || depth > 6) return undefined;
  if (typeof schema.$ref === "string") return deref(model, resolvePointer(model.root, schema.$ref), depth + 1);
  return schema;
}

/** Properties of the success schema of an operation (one level, $refs followed). */
function successProperties(model: SpecModel, op: SpecOperation): Record<string, Json> {
  const schema = deref(model, op.success?.schema);
  const out: Record<string, Json> = {};
  for (const [name, value] of Object.entries((schema?.properties as Json | undefined) ?? {})) {
    const resolved = deref(model, value);
    if (resolved) out[name] = { ...resolved, ...(isObject(value) && typeof value.description === "string" ? { description: value.description } : {}) };
  }
  return out;
}

/** The path and query parameters of an operation that the spec describes (the operation's own, then the path item's). */
function describedParams(model: SpecModel, op: SpecOperation): Array<{ name: string; description: string }> {
  const paths = (model.root as { paths?: Record<string, Record<string, unknown>> }).paths ?? {};
  const item = paths[op.path] ?? Object.entries(paths).find(([path]) => op.path.endsWith(path))?.[1];
  const out: Array<{ name: string; description: string }> = [];
  for (const list of [specOpObject(model, op)?.parameters, item?.parameters]) {
    if (!Array.isArray(list)) continue;
    for (const raw of list) {
      const param = deref(model, raw);
      if (!param || (param.in !== "path" && param.in !== "query") || typeof param.name !== "string" || typeof param.description !== "string" || !param.description.trim()) continue;
      const name = param.name;
      if (!out.some((entry) => entry.name === name)) out.push({ name, description: param.description });
    }
  }
  return out;
}

/**
 * Consumer types that find a parameter property through every overload of a method: the tuple of each
 * overload's parameters, then the members of parameter P (null and undefined dropped) that have key K.
 * Parameters<> alone reads the last overload only, which on an overloaded list method is the
 * options-only form.
 */
const PARAM_TYPES = `type BenchOverloads<T> = T extends { (...a: infer A1): unknown; (...a: infer A2): unknown; (...a: infer A3): unknown; (...a: infer A4): unknown } ? A1 | A2 | A3 | A4 : T extends (...a: infer A) => unknown ? A : never;
type BenchHas<V, K extends string> = V extends unknown ? (K extends keyof V ? V : never) : never;
type BenchParamWith<T, P extends number, K extends string> = BenchOverloads<T> extends infer A ? (A extends readonly unknown[] ? BenchHas<NonNullable<A[P]>, K> : never) : never;
`;

const camel = (name: string): string => name.replace(/[_-]+([A-Za-z0-9])/g, (_, letter: string) => letter.toUpperCase());

const firstWords = (text: string, count = 6): string =>
  text
    .replace(/[`*_[\]()]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .slice(0, count)
    .join(" ")
    .toLowerCase();

const norm = (text: string): string => text.replace(/[`*_[\]()]/g, " ").replace(/\s+/g, " ").trim().toLowerCase();

/** Source files of a Python or Go SDK, for a deprecation marker next to a bound method. */
function sourceText(dir: string, ext: string): string {
  if (!existsSync(dir)) return "";
  return listFiles(dir, (rel) => /(^|\/)(node_modules|\.git|tests?|__pycache__)(\/|$)/.test(rel))
    .filter((file) => file.endsWith(ext) && !file.endsWith("_test.go"))
    .map((file) => readFileSync(join(dir, file), "utf8"))
    .join("\n");
}

/** Python: a def named name whose docstring or body warns DeprecationWarning (or uses @deprecated). */
function pyDeprecated(source: string, name: string): boolean {
  const pattern = new RegExp(`(@(typing_extensions\\.)?deprecated\\([^)]*\\)\\s*\\n\\s*)?(async\\s+)?def ${name}\\(([\\s\\S]{0,3000}?)(?=\\n\\s*(async\\s+)?def |\\nclass |$)`, "g");
  for (const match of source.matchAll(pattern)) if (match[1] || /DeprecationWarning|\.\. deprecated::/.test(match[4] ?? "")) return true;
  return false;
}

/** Go: a `// Deprecated:` paragraph in the doc comment of a func named name. */
function goDeprecated(source: string, name: string): boolean {
  return new RegExp(`//\\s*Deprecated:[^\\n]*\\n(//[^\\n]*\\n)*func \\([^)]*\\) ${name}\\(`).test(source);
}

/**
 * The text an editor shows for a symbol: its doc comment and, on a deprecated symbol, the text of its
 * @deprecated tag (v2: a field the spec marks deprecated often carries the spec's description there,
 * "@deprecated Deprecated. The current status of the file, ...", and the hover prints it).
 */
function shown(result: { doc: string; tags: Array<{ name: string; text: string }> } | undefined): string {
  if (!result) return "";
  return [result.doc, ...result.tags.filter((tag) => tag.name === "deprecated").map((tag) => tag.text)].join(" ");
}

export const t2 = defineCriterion({
  id: "docs/T2",
  area: "docs",
  version: 2,
  owner: 9,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("src/resources/files.ts", 386, "@deprecated on a deprecated method"), ref.openai("api.md", 43, "every method documented")],
  applies(ctx) {
    if (!ctx.has("ts")) return { na: "the subject ships no TypeScript SDK (hover docs are read through the TypeScript language service)" };
    return ctx.subject.manifest?.operations.some((row) => row.ts) ? true : { na: "the manifest binds no TypeScript operation" };
  },
  async run(ctx) {
    const pkg = tsEntry(ctx.subject);
    if (!pkg) return ctx.unknown("the TypeScript package entry is unknown");
    const rows = (ctx.subject.manifest?.operations ?? []).filter((row) => row.ts?.kind === "ts");
    const exprs = rows.map((row) => `client.${(row.ts as { path: string[] }).path.join(".")}`);
    const get = ctx.role("get");
    const getBinding = get ? tsBinding(ctx.subject, get.opKey) : undefined;
    const sample = get ? jsonBody(get.ok()) : undefined;
    const fieldNames = isObject(sample) ? Object.keys(sample).filter((name) => /^[A-Za-z_$][\w$]*$/.test(name)).slice(0, 12) : [];
    const fieldExprs = getBinding ? fieldNames.map((name) => `(null as unknown as Awaited<ReturnType<typeof client.${getBinding.path.join(".")}>>).${name}`) : [];
    const model = ctx.spec();
    // v2: the rule names params too. For the operations the roles use, every path and query parameter
    // the spec describes is looked for where an editor shows it: as a property of one of the method's
    // first three parameter types (a params object), by its wire name or its camelCase form, or in
    // the method's own doc comment and @param tags (a positional parameter).
    const paramSlots: Array<{ opKey: string; name: string; want: string; method: number; start: number; count: number }> = [];
    const paramExprs: string[] = [];
    if (model) {
      const seen = new Set<string>();
      for (const name of ["list", "get", "create", "update", "delete"] as const) {
        const role = ctx.role(name);
        if (!role || seen.has(role.opKey)) continue;
        seen.add(role.opKey);
        const method = rows.findIndex((row) => row.key === role.opKey);
        const op = model.operations.find((candidate) => candidate.key === role.opKey.split("#")[0]);
        if (method < 0 || !op) continue;
        for (const param of describedParams(model, op).slice(0, 6)) {
          const start = paramExprs.length;
          for (const position of [0, 1, 2]) for (const key of new Set([param.name, camel(param.name)])) if (/^[A-Za-z_$][\w$]*$/.test(key)) paramExprs.push(`(null as unknown as BenchParamWith<typeof ${exprs[method]}, ${position}, ${JSON.stringify(key)}>).${key}`);
          paramSlots.push({ opKey: role.opKey, name: param.name, want: param.description, method, start, count: paramExprs.length - start });
        }
      }
    }
    const hovered = await hover(ctx.scratch, `${clientPrelude(pkg.entry, pkg.clientExport)}${PARAM_TYPES}`, [...exprs, ...fieldExprs, ...paramExprs]);
    if (!hovered.results) return ctx.unknown(hovered.error ?? "the language service gave no hover");
    const methods = hovered.results.slice(0, exprs.length);
    const fields = hovered.results.slice(exprs.length, exprs.length + fieldExprs.length);
    const params = hovered.results.slice(exprs.length + fieldExprs.length);
    const evidence: EvidenceRef[] = [];
    const resolved = methods.filter((result) => result.found);
    const documented = resolved.filter((result) => !filler(shown(result)));
    // Agreement with the spec, where the spec describes the operation.
    let described = 0;
    let agreeing = 0;
    const disagree: string[] = [];
    const deprecatedOps: Array<{ key: string; ts: boolean; python?: boolean; go?: boolean }> = [];
    if (model) {
      const pySource = ctx.has("python") && ctx.subject.manifest?.packages.python ? sourceText(join(ctx.subject.root, ctx.subject.manifest.packages.python.importRoot), ".py") : "";
      const goSource = ctx.has("go") && ctx.subject.manifest?.packages.go ? sourceText(join(ctx.subject.root, ctx.subject.manifest.packages.go.dir), ".go") : "";
      for (const [index, row] of rows.entries()) {
        const op = model.operations.find((candidate) => candidate.key === row.key.split("#")[0]);
        if (!op) continue;
        const object = specOpObject(model, op);
        // v2: the spec's text for an operation is its description or its summary; a hover that carries
        // either agrees. v1 compared with the summary alone whenever the spec had one, so an SDK that
        // shows the description of an operation the spec also gives a summary ("List files" beside
        // "Returns a list of files.") was counted as missing the spec's text.
        const texts = [object?.description, object?.summary].filter((value): value is string => typeof value === "string" && value.trim().length > 0);
        if (texts.length) {
          described += 1;
          const doc = norm(shown(methods[index]));
          if (texts.some((text) => doc.includes(firstWords(text)))) agreeing += 1;
          else disagree.push(row.key);
        }
        if (op.deprecated) {
          const py = bindingFor(ctx.subject, row.key, "python");
          const go = bindingFor(ctx.subject, row.key, "go");
          deprecatedOps.push({
            key: row.key,
            ts: Boolean(methods[index]?.tags.some((tag) => tag.name === "deprecated")),
            ...(py?.kind === "python" && pySource ? { python: pyDeprecated(pySource, py.path[py.path.length - 1]!) } : {}),
            ...(go?.kind === "go" && goSource ? { go: goDeprecated(goSource, go.method) } : {}),
          });
        }
      }
      // Field descriptions of the get response, against the spec's property descriptions.
      if (get && getBinding) {
        const op = model.operations.find((candidate) => candidate.key === get.opKey.split("#")[0]);
        const props = op ? successProperties(model, op) : {};
        for (const [index, name] of fieldNames.entries()) {
          const want = props[name]?.description;
          if (typeof want !== "string" || !want.trim()) continue;
          described += 1;
          if (norm(shown(fields[index])).includes(firstWords(want))) agreeing += 1;
          else disagree.push(`${get.opKey} field ${name}`);
        }
      }
    }
    // Parameter descriptions of the role operations, against the spec's.
    let paramsDescribed = 0;
    let paramsShown = 0;
    for (const slot of paramSlots) {
      described += 1;
      paramsDescribed += 1;
      const want = firstWords(slot.want);
      const method = methods[slot.method];
      const inMethod = norm([method?.doc ?? "", ...(method?.tags ?? []).filter((tag) => tag.name === "param").map((tag) => tag.text)].join(" ")).includes(want);
      const inProperty = params.slice(slot.start, slot.start + slot.count).some((result) => result.found && norm(shown(result)).includes(want));
      if (inMethod || inProperty) {
        agreeing += 1;
        paramsShown += 1;
      } else disagree.push(`${slot.opKey} param ${slot.name}`);
    }
    const fieldDocs = fields.filter((result) => result.found && !filler(shown(result))).length;
    evidence.push({ kind: "typecheck", summary: `hover on ${methods.length} bound methods: ${resolved.length} resolve, ${documented.length} carry a description; ${fields.length} response fields of the get role: ${fieldDocs} documented${paramsDescribed ? `; ${paramsShown} of ${paramsDescribed} described path and query parameters of the role operations show their description` : ""}` });
    if (model) evidence.push({ kind: "typecheck", summary: `${agreeing} of ${described} spec descriptions show in the hover${disagree.length ? ` (missing: ${disagree.slice(0, 8).join(", ")})` : ""}; ${deprecatedOps.length} deprecated operations: ${deprecatedOps.map((op) => `${op.key} ts ${op.ts}${op.python !== undefined ? ` python ${op.python}` : ""}${op.go !== undefined ? ` go ${op.go}` : ""}`).slice(0, 4).join("; ") || "none"}` });
    if (!resolved.length) return ctx.unknown("no bound method resolved in the language service", evidence);
    const undocumented = resolved.length - documented.length;
    if (documented.length < resolved.length / 2) return ctx.fail(`${undocumented} of ${resolved.length} bound methods show no description in the editor`, evidence);
    const unmarked = deprecatedOps.filter((op) => !op.ts || op.python === false || op.go === false);
    const gaps: string[] = [];
    if (undocumented) gaps.push(`${undocumented} of ${resolved.length} bound methods show no description`);
    if (model && described && agreeing < described) gaps.push(`${described - agreeing} of ${described} spec descriptions do not reach the hover`);
    if (unmarked.length) gaps.push(`${unmarked.length} of ${deprecatedOps.length} deprecated operations miss a marker (${unmarked.slice(0, 3).map((op) => `${op.key}: ${[!op.ts ? "TS @deprecated" : "", op.python === false ? "Python DeprecationWarning" : "", op.go === false ? "Go // Deprecated:" : ""].filter(Boolean).join(", ")}`).join("; ")})`);
    if (gaps.length) return ctx.partial(gaps.join("; "), evidence);
    if (!model) return ctx.unknown(`every bound method and response field shows a description, but no spec is pinned for this subject, so agreement with the spec and the deprecation markers are not measured`, evidence);
    return ctx.pass(`every bound method, response field and described parameter shows the spec's description in the editor${deprecatedOps.length ? `, and all ${deprecatedOps.length} deprecated operations carry the marker of each language` : " (the spec deprecates no bound operation)"}`, evidence);
  },
  redFixtures: [
    {
      id: "no-doc-comments",
      describe: "the TS declarations lose every doc comment",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFiles(["dist/sdk/**/*.d.mts", "dist/*.d.mts"], /\/\*\*[\s\S]*?\*\//g, "", "strip every JSDoc block"));
      },
    },
  ],
});

/** String fields of a response sample (top level). */
function stringFields(sample: unknown): Array<[string, string]> {
  return isObject(sample) ? (Object.entries(sample).filter(([name, value]) => typeof value === "string" && /^[A-Za-z_$][\w$]*$/.test(name) && !/^(id|object|url|href)$/i.test(name)) as Array<[string, string]>) : [];
}

/** Fields of the get response the spec declares as a string enum (kits). */
function specEnums(ctx: ApplyContext, role: RoleBinding): string[] {
  const model = ctx.spec();
  const op = model?.operations.find((candidate) => candidate.key === role.opKey.split("#")[0]);
  if (!model || !op) return [];
  return Object.entries(successProperties(model, op))
    .filter(([, schema]) => Array.isArray(schema.enum) && schema.enum.every((value) => typeof value === "string"))
    .map(([name]) => name);
}

const NEW_VALUE = "bench_new_value";
const NEW_FIELD = "bench_new_field";

export const t3 = defineCriterion({
  id: "docs/T3",
  area: "docs",
  version: 1,
  owner: 9,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("src/resources/shared.ts", 432, "(string & {}) keeps an enum open"), ref.stripe("README.md", 168, "open enums")],
  applies(ctx) {
    if (!sdkTargets(ctx).length) return { na: "the subject ships no SDK" };
    const get = ctx.role("get");
    return get && isObject(jsonBody(get.ok())) ? true : { na: "the API has no get operation with an object response" };
  },
  async run(ctx) {
    const role = ctx.role("get")!;
    const sample = jsonBody(role.ok()) as Json;
    const evidence: EvidenceRef[] = [];
    // Types (TypeScript): which string fields take a value outside the set they were built with.
    const closed: string[] = [];
    const open: string[] = [];
    const pkg = tsEntry(ctx.subject);
    const binding = tsBinding(ctx.subject, role.opKey);
    const candidates = stringFields(sample);
    if (ctx.has("ts") && pkg && binding && candidates.length) {
      const prelude = clientPrelude(pkg.entry, pkg.clientExport);
      const typeOf = `Awaited<ReturnType<typeof client.${binding.path.join(".")}>>`;
      const known = candidates.map(([name, value], index) => `const known_${index}: ${typeOf}[${JSON.stringify(name)}] = ${JSON.stringify(value)};`);
      const fresh = candidates.map(([name], index) => `const fresh_${index}: ${typeOf}[${JSON.stringify(name)}] = ${JSON.stringify(NEW_VALUE)};`);
      const consumer = `${prelude}${known.join("\n")}\n${fresh.join("\n")}\nexport {};\n`;
      const checked = await tscCheck(ctx.scratch, pkg.dir, { "open.mts": consumer });
      const errorLines = new Set([...checked.output.matchAll(/open\.mts\((\d+),\d+\): error/g)].map((match) => Number(match[1])));
      const preludeLines = prelude.split("\n").length - 1;
      for (const [index, [name]] of candidates.entries()) {
        const knownLine = preludeLines + 1 + index;
        const freshLine = preludeLines + 1 + candidates.length + index;
        if (errorLines.has(knownLine)) continue;
        (errorLines.has(freshLine) ? closed : open).push(name);
      }
      evidence.push({ kind: "typecheck", summary: `tsc over ${candidates.length} string fields of the get response: ${closed.length ? `closed (a new value does not compile): ${closed.join(", ")}` : "none closed"}; open: ${open.join(", ") || "none"}` });
    }
    // Behavior: a new field and a new value in every closed or enum field; every SDK must return both.
    const changed = new Set([...closed, ...specEnums(ctx, role)].filter((name) => typeof sample[name] === "string"));
    if (!changed.size && candidates[0]) changed.add(candidates[0][0]);
    const evolved: Json = { ...sample, [NEW_FIELD]: "added later" };
    for (const name of changed) evolved[name] = NEW_VALUE;
    const respond: Respond = { ...role.ok(), body: { json: evolved } };
    const broken: string[] = [];
    let ran = 0;
    for (const target of sdkTargets(ctx)) {
      const worker = await tryWorker(ctx, target);
      if ("error" in worker) {
        evidence.push({ kind: "result", summary: `${LABEL[target]}: host did not start (${worker.error})` });
        continue;
      }
      ran += 1;
      const result = await worker.call(role.opKey, role.args, "call", { script: scriptOf(role, [respond]) });
      if (result.outcome.kind === "error") {
        broken.push(`${LABEL[target]}: the evolved response throws ${result.outcome.error.className}`);
        evidence.push({ kind: "result", summary: `${LABEL[target]}: ${result.outcome.error.className}: ${result.outcome.error.message.slice(0, 120)}` });
        continue;
      }
      const value = result.outcome.value as Json | null;
      const kept = isObject(value) && value[NEW_FIELD] === "added later";
      const values = [...changed].filter((name) => isObject(value) && value[name] === NEW_VALUE);
      evidence.push({ kind: "result", summary: `${LABEL[target]}: a new field ${kept ? "kept" : "dropped"}; new values kept in ${values.length} of ${changed.size} fields (${[...changed].join(", ")})` });
      if (!kept) broken.push(`${LABEL[target]}: an unknown response field is dropped`);
      if (values.length < changed.size) broken.push(`${LABEL[target]}: a new value in ${[...changed].filter((name) => !values.includes(name)).join(", ")} is lost`);
    }
    if (!ran && !closed.length && !open.length) return ctx.unknown("no SDK host could start", evidence);
    if (broken.length) return ctx.fail(broken.join("; "), evidence);
    if (closed.length) return ctx.partial(`calls survive a new field and new values, but ${closed.length} response fields are typed as a closed set (${closed.join(", ")}): a new value does not compile`, evidence);
    return ctx.pass(`every SDK keeps an unknown field and a new value, and the response fields' types accept a new value (union variants were not probed: the get response declares none bench could vary)`, evidence);
  },
  redFixtures: [
    {
      id: "throws-on-new-value",
      describe: "the TS SDK validates every response strictly, so a new value or field throws",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("dist/sdk/core/client.mjs", "constructor(options = {}) {\n", "constructor(options = {}) {\n        options = { ...options, validate: true, strictResponseValidation: true };\n", "turn on strict response validation by default"));
      },
    },
  ],
});

/** The first two keys of an object body (a field to null, a field to omit), skipping ids. */
function twoKeys(body: unknown): [string, string | undefined] | undefined {
  if (!isObject(body)) return undefined;
  const keys = Object.keys(body).filter((name) => !/^id$/i.test(name));
  return keys.length ? [keys[0]!, keys[1]] : undefined;
}

export const t4 = defineCriterion({
  id: "docs/T4",
  area: "docs",
  version: 1,
  owner: 9,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openaiPy("README.md", 850, "model_fields_set tells omitted from null"), ref.openaiGo("README.md", 721, "param.Null[T]()")],
  applies(ctx) {
    if (!sdkTargets(ctx).length) return { na: "the subject ships no SDK" };
    const write = ctx.role("update") ?? ctx.role("create");
    return write && twoKeys(write.args.body) ? true : { na: "the API has no write with an object body" };
  },
  async run(ctx: RunContext) {
    const write = (ctx.role("update") ?? ctx.role("create"))!;
    const [nullKey, omitKey] = twoKeys(write.args.body)!;
    const body = { ...(write.args.body as Json), [nullKey]: null };
    if (omitKey) delete body[omitKey];
    const get = ctx.role("get");
    const sample = get ? jsonBody(get.ok()) : undefined;
    const readKeys = twoKeys(sample);
    const evidence: EvidenceRef[] = [];
    const broken: string[] = [];
    const soft: string[] = [];
    let ran = 0;
    for (const target of sdkTargets(ctx)) {
      const worker = await tryWorker(ctx, target);
      if ("error" in worker) {
        evidence.push({ kind: "result", summary: `${LABEL[target]}: host did not start (${worker.error})` });
        continue;
      }
      ran += 1;
      const sent = await worker.call(write.opKey, { ...write.args, body }, "call", { script: scriptOf(write, [write.ok()]), options: { maxRetries: 0 } });
      const wireBody = sent.wire[0] ? Buffer.from(sent.wire[0].request.bodyBase64, "base64").toString("utf8") : "";
      let parsed: Json | undefined;
      try {
        parsed = JSON.parse(wireBody) as Json;
      } catch {
        parsed = undefined;
      }
      const nullSent = isObject(parsed) && nullKey in parsed && parsed[nullKey] === null;
      const omitAbsent = !omitKey || (isObject(parsed) && !(omitKey in parsed));
      const strayNulls = isObject(parsed) ? Object.entries(parsed).filter(([name, value]) => value === null && name !== nullKey).map(([name]) => name) : [];
      let readBack = "not read";
      if (get && readKeys && isObject(sample)) {
        const [nullField, gone] = readKeys;
        const answer: Json = { ...sample, [nullField]: null };
        if (gone) delete answer[gone];
        const read = await worker.call(get.opKey, get.args, "call", { script: scriptOf(get, [{ ...get.ok(), body: { json: answer } }]) });
        const value = read.outcome.kind === "value" ? read.outcome.value : undefined;
        const nullKept = isObject(value) && nullField in value && value[nullField] === null;
        const goneAbsent = !gone || (isObject(value) && (!(gone in value) || value[gone] === undefined));
        readBack = `response: ${nullField} null ${nullKept ? "kept" : "lost"}, ${gone ?? "(none)"} omitted ${goneAbsent ? "stays absent" : "comes back as a value"}`;
        if (!nullKept || !goneAbsent) soft.push(`${LABEL[target]}: a response cannot tell null from omitted`);
      }
      evidence.push({ kind: "wire", summary: `${LABEL[target]}: request ${sent.wire.length ? `${nullKey}: null ${nullSent ? "sent" : "not sent"}, ${omitKey ?? "(no second field)"} ${omitAbsent ? "absent" : "present"}${strayNulls.length ? `, stray nulls ${strayNulls.join(", ")}` : ""}` : `not sent (${sent.outcome.kind === "error" ? sent.outcome.error.message.slice(0, 80) : "no request"})`}; ${readBack}` });
      if (!sent.wire.length) broken.push(`${LABEL[target]}: a body with a null field was not sent`);
      else if (!nullSent || !omitAbsent || strayNulls.length) broken.push(`${LABEL[target]}: ${!nullSent ? "an explicit null is dropped" : !omitAbsent ? "an omitted field is sent" : `omitted fields go out as null (${strayNulls.join(", ")})`}`);
    }
    if (!ran) return ctx.unknown("no SDK host could start", evidence);
    if (broken.length) return ctx.fail([...broken, ...soft].join("; "), evidence);
    if (soft.length) return ctx.partial(soft.join("; "), evidence);
    return ctx.pass(`every SDK sends an explicit null, leaves an omitted field out, and returns null and absent apart`, evidence);
  },
  redFixtures: [
    {
      id: "nulls-dropped",
      describe: "the TS SDK drops null fields when it serializes a body",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("dist/sdk/core/client.mjs", "JSON.stringify(payload)", "JSON.stringify(payload, (key, value) => (value === null ? undefined : value))", "drop nulls from request bodies"));
      },
    },
  ],
});

export const typeCriteria = [t2, t3, t4];
