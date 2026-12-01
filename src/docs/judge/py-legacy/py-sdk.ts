import type { CallIssue, TextEdit } from "../sdk-ts.js";
import { dictSpans, PY_UNKNOWN, readPythonScript, type PyArg, type PyCall, type PyScript } from "./py-parse.js";
import { isValuePlaceholder, nearestName } from "../../names.js";

/**
 * A static index of a Python SDK's source: modules, classes (with nested
 * classes, TypedDict fields, instance attributes and properties), and method
 * signatures. Enough to follow `client.emails.send(...)` or
 * `resend.Emails.send(params)` to a `def` and check the arguments. It is built
 * from the Python frontend's facts by pySdkIndexOf (src/read/legacy/py-index.ts):
 * one Python reader, no line parser of its own.
 */

export interface PyParam {
  name: string;
  kind: "positional" | "keyword" | "varargs" | "kwargs";
  hasDefault: boolean;
  annotation?: string;
}

export interface PyFunction {
  name: string;
  params: PyParam[];
  decorators: string[];
  returns?: string;
  file: string;
  line: number;
}

export interface PyClass {
  name: string;
  module: string;
  bases: string[];
  fields: Map<string, { annotation: string; required: boolean }>;
  methods: Map<string, PyFunction>;
  /** Instance attributes from `self.x = Cls(...)` or `self.x: Cls`. Value is a type expression. */
  attrs: Map<string, string>;
  classes: Map<string, PyClass>;
  /** Class-level `Name = Other` aliases. */
  aliases: Map<string, string>;
  total: boolean;
  dynamic: boolean;
  parent?: PyClass;
  file: string;
  line: number;
}

export interface PyModule {
  name: string;
  file: string;
  classes: Map<string, PyClass>;
  functions: Map<string, PyFunction>;
  imports: Map<string, { module: string; name?: string }>;
  aliases: Map<string, string>;
}

export interface PySdkIndex {
  packageName: string;
  root: string;
  modules: Map<string, PyModule>;
}

function splitTopLevel(text: string, separator = ","): string[] {
  const out: string[] = [];
  let depth = 0;
  let current = "";
  let quote: string | undefined;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (quote) {
      current += ch;
      if (ch === quote && text[i - 1] !== "\\") quote = undefined;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if ("([{".includes(ch)) depth += 1;
    if (")]}".includes(ch)) depth -= 1;
    if (ch === separator && depth === 0) {
      out.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  if (current.trim()) out.push(current.trim());
  return out;
}

/** What a dotted expression points at while we walk it. */
type Target =
  | { kind: "module"; module: PyModule }
  | { kind: "class"; cls: PyClass }
  | { kind: "instance"; cls: PyClass }
  | { kind: "function"; fn: PyFunction; owner?: PyClass; bound: boolean }
  | { kind: "unknown"; why: string };

function lookupName(index: PySdkIndex, module: PyModule, name: string, depth = 0): Target {
  if (depth > 12) return { kind: "unknown", why: `${name} resolves in a loop` };
  const cls = module.classes.get(name);
  if (cls) return { kind: "class", cls };
  const fn = module.functions.get(name);
  if (fn) return { kind: "function", fn, bound: false };
  const imported = module.imports.get(name);
  if (imported) {
    if (imported.name) {
      const sub = index.modules.get(`${imported.module}.${imported.name}`);
      const target = index.modules.get(imported.module);
      if (target) {
        const found = lookupName(index, target, imported.name, depth + 1);
        if (found.kind !== "unknown") return found;
      }
      if (sub) return { kind: "module", module: sub };
      return { kind: "unknown", why: `${name} comes from ${imported.module}, outside the SDK source` };
    }
    const mod = index.modules.get(imported.module);
    if (mod) return { kind: "module", module: mod };
    return { kind: "unknown", why: `${imported.module} is outside the SDK source` };
  }
  const alias = module.aliases.get(name);
  if (alias) return resolveDotted(index, module, alias, undefined, depth + 1);
  const sub = index.modules.get(`${module.name}.${name}`);
  if (sub) return { kind: "module", module: sub };
  return { kind: "unknown", why: `${name} not found` };
}

function resolveDotted(index: PySdkIndex, module: PyModule, dotted: string, scope: PyClass | undefined, depth = 0): Target {
  const parts = dotted.split(".");
  let target: Target | undefined;
  for (let s = scope; s && !target; s = s.parent) {
    const nested = s.classes.get(parts[0]!);
    if (nested) target = { kind: "class", cls: nested };
  }
  target ??= lookupName(index, module, parts[0]!, depth);
  for (const part of parts.slice(1)) {
    if (target.kind === "unknown") return target;
    target = member(index, target, part, true).target;
  }
  return target;
}

function moduleOf(index: PySdkIndex, cls: PyClass): PyModule {
  return index.modules.get(cls.module)!;
}

/** The class a type annotation names, peeling Optional, Union with sentinels, quotes, Unpack and NotRequired. */
function annotationClass(index: PySdkIndex, cls: PyClass | undefined, module: PyModule, annotation: string | undefined): PyClass | undefined {
  if (!annotation) return undefined;
  let text = annotation.trim().replace(/^["']|["']$/g, "");
  for (;;) {
    const wrapped = /^(?:typing\.|typing_extensions\.|t\.)?(Optional|NotRequired|Required|Unpack|Annotated)\[(.*)\]$/.exec(text);
    if (wrapped) {
      text = splitTopLevel(wrapped[2]!)[0]!.replace(/^["']|["']$/g, "");
      continue;
    }
    const union = /^(?:typing\.)?Union\[(.*)\]$/.exec(text);
    const parts = union ? splitTopLevel(union[1]!) : splitTopLevel(text, "|");
    if (parts.length > 1) {
      const real = parts.map((part) => part.trim().replace(/^["']|["']$/g, "")).filter((part) => !/^(None|_NotGiven|NotGiven|Omit|_Omit)$/.test(part));
      if (real.length !== 1) return undefined;
      text = real[0]!;
      continue;
    }
    break;
  }
  if (!/^[A-Za-z_][\w.]*$/.test(text)) return undefined;
  const target = resolveDotted(index, module, text, cls);
  return target.kind === "class" || target.kind === "instance" ? target.cls : undefined;
}

function literalValues(annotation: string | undefined): string[] | undefined {
  if (!annotation) return undefined;
  const all: string[] = [];
  let found = false;
  for (const match of annotation.matchAll(/Literal\[([^\]]*)\]/g)) {
    found = true;
    for (const part of splitTopLevel(match[1]!)) {
      const value = /^["'](.*)["']$/.exec(part.trim())?.[1];
      if (value === undefined) return undefined;
      all.push(value);
    }
  }
  if (!found) return undefined;
  // `Union[Literal[...], str]` is open: any string goes.
  const rest = annotation.replace(/Literal\[[^\]]*\]/g, "").replace(/\b(Union|Optional|NotRequired|Required|_NotGiven|NotGiven|None|typing|typing_extensions)\b/g, "");
  if (/\b(str|Any|object)\b/.test(rest)) return undefined;
  return all;
}

function basesOf(index: PySdkIndex, cls: PyClass, seen = new Set<PyClass>()): PyClass[] {
  if (seen.has(cls)) return [];
  seen.add(cls);
  const out: PyClass[] = [cls];
  for (const base of cls.bases) {
    const resolved = annotationClass(index, cls.parent, moduleOf(index, cls), base);
    if (resolved) out.push(...basesOf(index, resolved, seen));
  }
  return out;
}

function unresolvedBase(index: PySdkIndex, cls: PyClass): boolean {
  return cls.bases.some((base) => {
    const plain = base.replace(/\[.*$/, "");
    if (/^(object|TypedDict|Generic|Protocol|BaseModel|BaseResponse|Enum|str|int|dict|NamedTuple|typing\.\w+|typing_extensions\.\w+|ABC|abc\.ABC)$/.test(plain)) return false;
    return !annotationClass(index, cls.parent, moduleOf(index, cls), plain);
  });
}

function memberNames(index: PySdkIndex, target: Target): string[] {
  if (target.kind === "module") return [...target.module.classes.keys(), ...target.module.functions.keys(), ...target.module.imports.keys(), ...target.module.aliases.keys()];
  if (target.kind === "class" || target.kind === "instance") {
    const out = new Set<string>();
    for (const cls of basesOf(index, target.cls)) {
      for (const name of [...cls.methods.keys(), ...cls.attrs.keys(), ...cls.classes.keys(), ...cls.aliases.keys(), ...cls.fields.keys()]) if (!name.startsWith("_")) out.add(name);
    }
    return [...out];
  }
  return [];
}

function member(index: PySdkIndex, target: Target, name: string, typeContext = false): { target: Target; found: boolean } {
  if (target.kind === "module") {
    const found = lookupName(index, target.module, name);
    return { target: found, found: found.kind !== "unknown" || !/not found$/.test(found.why) };
  }
  if (target.kind === "class" || target.kind === "instance") {
    const chain = basesOf(index, target.cls);
    for (const cls of chain) {
      const module = moduleOf(index, cls);
      const nested = cls.classes.get(name);
      if (nested) return { target: { kind: "class", cls: nested }, found: true };
      const alias = cls.aliases.get(name);
      if (alias) return { target: resolveDotted(index, module, alias, cls), found: true };
      const method = cls.methods.get(name);
      if (method) {
        if (method.decorators.some((d) => /^(property|cached_property|functools\.cached_property)$/.test(d))) {
          const returned = annotationClass(index, cls, module, method.returns);
          return { target: returned ? { kind: "instance", cls: returned } : { kind: "unknown", why: `${name} returns ${method.returns ?? "an unannotated value"}` }, found: true };
        }
        const bound = target.kind === "instance" || method.decorators.some((d) => d === "classmethod" || d === "staticmethod");
        return { target: { kind: "function", fn: method, owner: cls, bound }, found: true };
      }
      const attr = cls.attrs.get(name);
      if (attr !== undefined) {
        const resolved = annotationClass(index, cls, module, attr);
        return { target: resolved ? { kind: "instance", cls: resolved } : { kind: "unknown", why: `${name} has type ${attr || "unknown"}` }, found: true };
      }
      const field = cls.fields.get(name);
      if (field) {
        const resolved = annotationClass(index, cls, module, field.annotation);
        const kind = typeContext ? "class" : "instance";
        return { target: resolved ? { kind, cls: resolved } : { kind: "unknown", why: `${name} has type ${field.annotation}` }, found: true };
      }
    }
    if (chain.some((cls) => cls.dynamic) || chain.some((cls) => unresolvedBase(index, cls))) return { target: { kind: "unknown", why: `${target.cls.name} has members defined outside the SDK source` }, found: true };
    return { target: { kind: "unknown", why: `${name} not found` }, found: false };
  }
  return { target: { kind: "unknown", why: "not followed" }, found: true };
}

function typedDictFields(index: PySdkIndex, cls: PyClass): Map<string, { annotation: string; required: boolean; owner: PyClass }> | undefined {
  const chain = basesOf(index, cls);
  if (!chain.some((c) => c.bases.some((base) => /TypedDict/.test(base)))) return undefined;
  // A base we could not read may declare more keys; say nothing rather than guess.
  if (chain.some((c) => unresolvedBase(index, c))) return undefined;
  const out = new Map<string, { annotation: string; required: boolean; owner: PyClass }>();
  for (const c of [...chain].reverse()) for (const [name, field] of c.fields) out.set(name, { ...field, owner: c });
  return out;
}

function checkDict(
  index: PySdkIndex,
  value: unknown,
  cls: PyClass,
  label: string,
  issues: CallIssue[],
  fallbackOffset: number,
): void {
  const fields = typedDictFields(index, cls);
  if (!fields || !value || typeof value !== "object" || Array.isArray(value)) return;
  const record = value as Record<string, unknown>;
  const spans = dictSpans.get(record);
  for (const [key, item] of Object.entries(record)) {
    const field = fields.get(key);
    const span = spans?.keys.get(key);
    if (!field) {
      const suggestion = nearestName(key, [...fields.keys()].filter((name) => !(name in record)));
      const edits: TextEdit[] | undefined = span && suggestion ? [{ start: span.start + 1, end: span.end - 1, text: suggestion }] : undefined;
      issues.push({ kind: "unknown-sdk-argument", severity: "error", message: `${label}: key "${key}" is not a field of ${cls.name}${suggestion ? `; did you mean "${suggestion}"?` : ""}`, found: key, expected: suggestion, offset: span?.start ?? fallbackOffset, line: 0, edits });
      continue;
    }
    const allowed = literalValues(field.annotation);
    if (allowed && typeof item === "string" && !isValuePlaceholder(item) && !allowed.includes(item)) {
      issues.push({ kind: "invalid-sdk-value", severity: "error", message: `${label}: "${key}" is "${item}"; ${cls.name} allows ${allowed.join(", ")}`, found: item, expected: allowed.join(", "), offset: span?.start ?? fallbackOffset, line: 0 });
    }
    const nested = annotationClass(index, field.owner, moduleOf(index, field.owner), field.annotation);
    if (nested && item && typeof item === "object" && !Array.isArray(item)) checkDict(index, item, nested, label, issues, span?.start ?? fallbackOffset);
  }
  if (spans?.open) return;
  for (const [name, field] of fields) {
    if (!field.required || name in record) continue;
    if (Object.keys(record).some((key) => !fields.has(key) && nearestName(key, [name]) === name)) continue;
    const edits: TextEdit[] | undefined = spans ? [{ start: spans.start + 1, end: spans.start + 1, text: `"${name}": "<${name}>", ` }] : undefined;
    issues.push({ kind: "missing-sdk-argument", severity: "error", message: `${label}: required key "${name}" of ${cls.name} is missing`, expected: name, offset: spans?.start ?? fallbackOffset, line: 0, edits });
  }
}

/** Returns the spread argument (`*args`, `**params`) when one hides what is passed, so the caller can say the call was not fully checked. */
function checkArguments(index: PySdkIndex, call: PyCall, fn: PyFunction, owner: PyClass | undefined, bound: boolean, label: string, issues: CallIssue[]): PyArg | undefined {
  const params = fn.params.filter((param, i) => !(i === 0 && (bound || fn.name === "__init__") && (param.name === "self" || param.name === "cls")));
  const positional = params.filter((param) => param.kind === "positional");
  const keywordable = params.filter((param) => param.kind === "positional" || param.kind === "keyword");
  const varargs = params.some((param) => param.kind === "varargs");
  const kwargs = params.find((param) => param.kind === "kwargs");
  const module = owner ? moduleOf(index, owner) : undefined;
  const given = new Set<string>();
  let spread: PyArg | undefined;
  call.args.forEach((arg: PyArg, i) => {
    if (arg.star) {
      spread ??= arg;
      return;
    }
    if (!arg.name) {
      const param = positional[i];
      if (!param) {
        if (!varargs) issues.push({ kind: "unknown-sdk-argument", severity: "error", message: `${label} takes ${positional.length} positional argument${positional.length === 1 ? "" : "s"}; the example passes more`, offset: arg.start, line: 0 });
        return;
      }
      given.add(param.name);
      const cls = module ? annotationClass(index, owner, module, param.annotation) : undefined;
      if (cls && arg.value !== PY_UNKNOWN) checkDict(index, arg.value, cls, label, issues, arg.start);
      return;
    }
    const param = keywordable.find((candidate) => candidate.name === arg.name);
    if (!param) {
      const unpacked = kwargs?.annotation && /Unpack\[/.test(kwargs.annotation) && module ? annotationClass(index, owner, module, kwargs.annotation) : undefined;
      if (unpacked) {
        const fields = typedDictFields(index, unpacked);
        if (fields?.has(arg.name)) {
          given.add(arg.name);
          return;
        }
      } else if (kwargs) {
        given.add(arg.name);
        return;
      }
      const suggestion = nearestName(arg.name, keywordable.map((candidate) => candidate.name).filter((name) => !call.args.some((other) => other.name === name)));
      issues.push({
        kind: "unknown-sdk-argument",
        severity: "error",
        message: `${label} has no parameter ${arg.name}${suggestion ? `; did you mean ${suggestion}?` : ""}`,
        found: arg.name,
        expected: suggestion,
        offset: arg.nameStart ?? arg.start,
        line: 0,
        edits: suggestion && arg.nameStart !== undefined ? [{ start: arg.nameStart, end: arg.nameEnd!, text: suggestion }] : undefined,
      });
      return;
    }
    given.add(param.name);
    const allowed = literalValues(param.annotation);
    if (allowed && typeof arg.value === "string" && !isValuePlaceholder(arg.value) && !allowed.includes(arg.value)) {
      issues.push({ kind: "invalid-sdk-value", severity: "error", message: `${label}: ${arg.name}="${arg.value}"; allowed values are ${allowed.join(", ")}`, found: arg.value, expected: allowed.join(", "), offset: arg.start, line: 0 });
    }
    const cls = module ? annotationClass(index, owner, module, param.annotation) : undefined;
    if (cls && arg.value !== PY_UNKNOWN) checkDict(index, arg.value, cls, label, issues, arg.start);
  });
  if (spread) return spread;
  for (const param of params) {
    if (param.hasDefault || param.kind === "varargs" || param.kind === "kwargs" || given.has(param.name)) continue;
    if (call.args.some((arg) => arg.name && !keywordable.some((candidate) => candidate.name === arg.name) && nearestName(arg.name, [param.name]) === param.name)) continue;
    const insertAt = call.closeParen;
    const prefix = call.args.length ? ", " : "";
    issues.push({ kind: "missing-sdk-argument", severity: "error", message: `${label} requires ${param.name}`, expected: param.name, offset: call.start, line: 0, edits: [{ start: insertAt, end: insertAt, text: `${prefix}${param.name}="<${param.name}>"` }] });
  }
  return undefined;
}

export interface PyExampleOutcome {
  sdk?: string;
  sdkCalls: number;
  /** Method and function calls whose arguments were checked in full (constructors not counted). */
  followed: number;
  /** Calls on the SDK that were seen but not checked, each with the reason. */
  unfollowed: string[];
  issues: CallIssue[];
  skipped?: string;
  imported: string[];
}

/** Check one Python example's SDK calls against the indexed SDK packages. `code` is the example, to see calls chained on a constructor. */
export function checkPythonSdkCalls(script: PyScript, sdks: PySdkIndex[], code?: string): PyExampleOutcome {
  const imported = script.imports.map((item) => item.module);
  const outcome: PyExampleOutcome = { sdkCalls: 0, followed: 0, unfollowed: [], issues: [], imported };
  const roots = new Map<string, { index: PySdkIndex; target: Target }>();
  for (const item of script.imports) {
    const top = item.module.split(".")[0]!;
    const index = sdks.find((sdk) => sdk.packageName === top);
    if (!index) continue;
    outcome.sdk = index.packageName;
    const mod = index.modules.get(item.module) ?? index.modules.get(index.packageName);
    if (!mod) continue;
    if (item.name) {
      const target = lookupName(index, mod, item.name);
      if (target.kind === "unknown" && /not found$/.test(target.why)) {
        const suggestion = nearestName(item.name, memberNames(index, { kind: "module", module: mod }));
        outcome.issues.push({
          kind: "unknown-sdk-method",
          severity: "error",
          message: `${index.packageName}: ${item.module} has no export ${item.name}${suggestion ? `; did you mean ${suggestion}?` : ""}`,
          found: item.name,
          expected: suggestion,
          offset: item.start ?? 0,
          line: 0,
          edits: suggestion && item.start !== undefined ? [{ start: item.start, end: item.end!, text: suggestion }] : undefined,
        });
      }
      roots.set(item.local, { index, target });
    }
    else roots.set(item.local, { index, target: { kind: "module", module: item.local === top ? index.modules.get(index.packageName)! : mod } });
  }
  if (!roots.size) return outcome;
  const results = new Map<string, { index: PySdkIndex; cls: PyClass }>();
  const walk = (call: PyCall): { index: PySdkIndex; target: Target } | undefined => {
    const root = roots.get(call.chain[0]!);
    if (!root) return undefined;
    let target = root.target;
    const label = call.chain.join(".");
    for (let i = 1; i < call.chain.length; i += 1) {
      if (target.kind === "unknown" || target.kind === "function") return { index: root.index, target: { kind: "unknown", why: "not followed" } };
      const step = member(root.index, target, call.chain[i]!);
      if (!step.found) {
        const suggestion = nearestName(call.chain[i]!, memberNames(root.index, target));
        const span = call.chainSpans[i]!;
        outcome.issues.push({
          kind: "unknown-sdk-method",
          severity: "error",
          message: `${root.index.packageName}: ${call.chain.slice(0, i + 1).join(".")} does not exist${suggestion ? `; did you mean ${[...call.chain.slice(0, i), suggestion].join(".")}?` : ""}`,
          found: call.chain[i],
          expected: suggestion,
          offset: span.start,
          line: 0,
          edits: suggestion ? [{ start: span.start, end: span.end, text: suggestion }] : undefined,
        });
        return { index: root.index, target: { kind: "unknown", why: "unknown member" } };
      }
      target = step.target;
    }
    outcome.sdkCalls += 1;
    if (target.kind === "function") {
      const spread = checkArguments(root.index, call, target.fn, target.owner, target.bound, `${root.index.packageName}: ${label}`, outcome.issues);
      if (spread) outcome.unfollowed.push(`${label} takes ${spread.star}${code ? code.slice(spread.start, spread.end).replace(/^\*+/, "") : "..."}, whose keys were not checked`);
      else outcome.followed += 1;
    }
    if (target.kind === "class") {
      const init = basesOf(root.index, target.cls).map((cls) => cls.methods.get("__init__")).find(Boolean);
      if (init) checkArguments(root.index, call, init, target.cls, true, `${root.index.packageName}: ${label}`, outcome.issues);
      // `Parcel(api_key=...).messages.send(...)`: the call on the new instance is not in script.calls with a followable chain.
      const chained = code ? /^\s*((?:\.\s*[A-Za-z_]\w*)+)\s*\(/.exec(code.slice(call.closeParen + 1))?.[1] : undefined;
      if (chained) outcome.unfollowed.push(`${label}(...)${chained.replace(/\s+/g, "")} is chained on a constructor call and was not followed`);
      return { index: root.index, target: { kind: "instance", cls: target.cls } };
    }
    return { index: root.index, target };
  };
  for (const assignment of script.assignments) {
    if (!assignment.call) continue;
    const resolved = walk(assignment.call);
    if (!resolved) continue;
    const target = resolved.target;
    for (const name of assignment.targets) {
      if (target.kind === "instance") roots.set(name, { index: resolved.index, target });
      if (target.kind === "function" && target.fn.returns) {
        const module = target.owner ? moduleOf(resolved.index, target.owner) : undefined;
        const cls = module ? annotationClass(resolved.index, target.owner, module, target.fn.returns) : undefined;
        if (cls) results.set(name, { index: resolved.index, cls });
      }
    }
  }
  const assigned = new Set(script.assignments.map((assignment) => assignment.call).filter(Boolean));
  for (const call of script.calls) if (!assigned.has(call)) walk(call);
  for (const read of script.reads) {
    const result = results.get(read.base);
    if (!result) continue;
    const chain = basesOf(result.index, result.cls);
    if (chain.some((cls) => cls.dynamic) || !chain.some((cls) => cls.fields.size)) continue;
    const known = new Set(chain.flatMap((cls) => [...cls.fields.keys(), ...cls.methods.keys(), ...cls.attrs.keys()]));
    if (known.has(read.key) || ["get", "items", "keys", "values", "model_dump", "dict", "json", "to_dict"].includes(read.key)) continue;
    const suggestion = nearestName(read.key, [...known].filter((name) => !name.startsWith("_")));
    outcome.issues.push({ kind: "unknown-response-field", severity: "error", message: `${result.index.packageName}: ${read.base}["${read.key}"] is not a field of ${result.cls.name}${suggestion ? `; did you mean ${suggestion}?` : ""}`, found: read.key, expected: suggestion, offset: read.start, line: 0 });
  }
  return outcome;
}

export { readPythonScript };
