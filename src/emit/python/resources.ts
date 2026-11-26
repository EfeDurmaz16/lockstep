/**
 * Python resources (design-pr6 5.11): one module per ResourceNode, a sync and
 * an async class per node. Each operation is one method tree rendered twice
 * by pyMethod; its body is exactly one runtime call with the module-private
 * `_OP_<SCREAMING>` descriptor:
 *
 *   page       -> self._client.list(...)    (a plain def in both classes: the paginator is lazy)
 *   sse        -> self._client.stream(...)
 *   jsonOrSse  -> self._client.call(...)    with Literal[True] / Literal[False] overloads on the flag
 *   else       -> self._client.call(...)
 *
 * Child resources are cached properties that import their module on first
 * use; with_raw_response and with_streaming_response are cached properties
 * over the runtime's one generic wrapper, so no method is emitted twice for
 * them. Renamed operations keep their old name as a deprecated method that
 * warns once and calls the new one.
 */
import { code, indent, join, layout as measured, lines, SourceFile, type Code, type Part } from "../../codegen/file.js";
import { Scope } from "../../codegen/scope.js";
import { sym, type Sym } from "../../codegen/sym.js";
import { proseLines } from "../../codegen/doc.js";
import { pyMethod, pyString, pyWriter, type PyMethod, type PyParam } from "../../codegen/writers/py.js";
import type { EmittedSymbol } from "../../client/bind.js";
import type { OperationContract, ResourceNode, WireField } from "../../client/model.js";
import type { OperationKey } from "../../match/key.js";
import type { TypeId } from "../../graph/types.js";
import type { OpBinding, KwField } from "../../wirekit/protocol.js";
import type { OperationDescriptorData } from "../descriptor.js";
import type { EmitContext } from "../pack.js";
import { lineCount } from "../stats.js";
import { descriptorConstName } from "../descriptor.js";
import { localImports, T, walkResources, type PyLayout } from "./layout.js";
import type { Typing } from "./typing.js";

export interface EmittedMethod {
  readonly key: OperationKey;
  readonly path: readonly string[];
  readonly pager?: readonly string[];
  /** Lines of the module this method is in, divided by its methods (the G6-08 measure, per module). */
  readonly lines: number;
  /** api.md: the call and what it returns. */
  readonly call: string;
  readonly returns: string;
  readonly deprecated: boolean;
}

/** The keyword arguments every method takes, as the kit's `_types.RequestOptionsArgs` TypedDict. */
const OPTIONS = "request_options";
/** The keys of RequestOptionsArgs (src/emit/python/client.ts): a parameter with one of these names would overlap them. */
export const OPTION_KEYS: readonly string[] = ["extra_headers", "extra_query", "extra_body", "timeout", "max_retries", "idempotency_key"];
const LINE_WIDTH = 120;
/** The most lines a Python file may hold (design 5.7): a resource above it is split into mixin modules. */
export const PY_FILE_LIMIT = 5000;
/** The packing target, below the limit to leave room for the imports of each file. */
const PY_FILE_BUDGET = 4500;

/** A kwarg spelling from the model; a field with no Python symbol is not sendable from this SDK. */
function pyName(field: WireField): string | undefined {
  return field.symbols.python?.name;
}

export interface PySurface {
  readonly layout: PyLayout;
  readonly typing: Typing;
  readonly optionsType: Sym;
  /** The options of a method whose JSON body is passed field by field: optionsType and the whole `body`. */
  readonly bodyOptionsType: Sym;
  readonly bases: { readonly sync: Sym; readonly async: Sym };
  /** Whether a decl is emitted as a model class (an object). */
  isModel(id: TypeId): boolean;
  /**
   * `generate --python-lie` and `lockstep demo-lies`: every get method hands back `email` as None, a planted
   * disagreement with HTTP that `check` must catch. Never set by a normal generate.
   */
  readonly pythonLie?: boolean;
}

/** The kit's two resource bases (SyncAPIResource, AsyncAPIResource, the names openai-python uses, so a resource the model
 * names AsyncResource after an `async` tag never clashes): the client and the raw wrappers live once, not in every class. */
export function resourceBases(layout: PyLayout): { file: SourceFile; sync: Sym; async: Sym } {
  const module = `${layout.pkg}/_resource`;
  const file = new SourceFile({ path: `src/${module}.py`, module, writer: pyWriter });
  const sync = sym(module, "SyncAPIResource", "both");
  const asyncBase = sym(module, "AsyncAPIResource", "both");
  for (const [symbol, client] of [[sync, "SyncAPIClient"], [asyncBase, "AsyncAPIClient"]] as const) {
    const members = [
      code`def __init__(self, client: ${layout.rt(client, "type")}) -> None:\n${indent("self._client = client")}`,
      code`@${T.cached_property}\ndef with_raw_response(self) -> ${layout.rt("WithRawResponse", "type")}:\n${indent(code`return ${layout.rt("WithRawResponse")}(self)`)}`,
      code`@${T.cached_property}\ndef with_streaming_response(self) -> ${layout.rt("WithStreamingResponse", "type")}:\n${indent(code`return ${layout.rt("WithStreamingResponse")}(self)`)}`,
    ];
    const doc = pyWriter.doc({
      summary: `The base of every ${symbol === sync ? "" : "async "}resource: the client, and every method again as raw or streamed response.`,
      throws: [{ name: "ApiError", text: "Every method raises it (a subclass per status) when the API answers with an error status." }],
    });
    file.declare(symbol, code`${symbol === sync ? "" : "\n\n\n"}class ${symbol.name}:\n${indent(lines([doc, "", join(members, "\n\n")]))}`);
  }
  return { file, sync, async: asyncBase };
}

/** A call on one line when it fits, else its arguments packed onto as few indented lines as the width allows. */
function callPart(head: Part, args: readonly Part[]): Code {
  return measured((ctx) => {
    const one = ctx.text(code`${head}(${join(args, ", ")})`);
    if (!one.includes("\n") && one.length <= LINE_WIDTH - 8) return ctx.write(one);
    const rows: string[] = [];
    let row = "";
    for (const arg of args) {
      const text = `${ctx.text(arg)},`;
      if (row && (text.includes("\n") || row.length + 1 + text.length > LINE_WIDTH - 12)) {
        rows.push(row);
        row = "";
      }
      row = row ? `${row} ${text}` : text;
    }
    if (row) rows.push(row);
    ctx.write(ctx.text(code`${head}(\n${indent(lines(rows))}\n)`));
  });
}

/** `{"wire": name, ...}` of the fields of one location. */
function group(fields: readonly WireField[]): Part {
  return code`{${join(fields.map((field) => code`${pyString(field.wire)}: ${pyName(field)!}`), ", ")}}`;
}

interface Built {
  readonly method: PyMethod;
  /** The async class renders it as a plain def (a lazy paginator). */
  readonly syncInAsync: boolean;
}

function buildMethod(surface: PySurface, contract: OperationContract, opConst: Sym): Built {
  const { typing, layout } = surface;
  const name = contract.names.python!.name;
  // A JSON body passed field by field also takes the whole body as the `body` option (runtime make_options).
  const fieldsBody = contract.body?.mode === "fields" && contract.body.encoding === "json";
  const scope = new Scope(`${contract.canonical.full} (python)`, { reserved: ["self", OPTIONS, ...OPTION_KEYS, ...(fieldsBody ? ["body"] : [])] });
  const fields = contract.fields.filter((field) => pyName(field));
  const pathFields = fields.filter((field) => field.in === "path");
  const flag = contract.response.kind === "jsonOrSse" ? contract.response.flag : undefined;
  const isFlag = (field: WireField): boolean => Boolean(flag && field.wire === flag.name && (field.in === flag.in));
  const params: PyParam[] = [];
  for (const field of pathFields) {
    scope.declare(pyName(field)!, "method", "value", field.id);
    params.push({ name: pyName(field)!, type: typing.ann(field.type, "input"), keywordOnly: false });
  }
  const keyword = fields.filter((field) => field.in !== "path");
  const flagField = keyword.find(isFlag);
  const ordered = [...keyword.filter((field) => field.required && !isFlag(field)), ...keyword.filter((field) => !field.required && !isFlag(field))];
  const optionalOf = (field: WireField, type: Part): PyParam =>
    ({ name: pyName(field)!, type: code`${T.Union}[${type}, ${layout.rt("NotGiven", "type")}]`, default: layout.rt("NOT_GIVEN"), keywordOnly: true });
  const keywordParams = (flagType?: { type: Part; required: boolean }): PyParam[] => {
    const out: PyParam[] = [];
    for (const field of ordered) {
      const type = typing.ann(field.type, "input");
      out.push(field.required ? { name: pyName(field)!, type, keywordOnly: true } : optionalOf(field, type));
    }
    if (flagField && flagType) {
      out.push(flagType.required
        ? { name: pyName(flagField)!, type: flagType.type, keywordOnly: true }
        : { name: pyName(flagField)!, type: code`${T.Union}[${flagType.type}, ${layout.rt("NotGiven", "type")}]`, default: layout.rt("NOT_GIVEN"), keywordOnly: true });
    }
    return out;
  };
  for (const field of keyword) scope.declare(pyName(field)!, "method", "value", field.id);
  const tail = (kw: readonly PyParam[]): PyParam => ({ name: `**${OPTIONS}`, type: code`${T.Unpack}[${fieldsBody ? surface.bodyOptionsType : surface.optionsType}]`, keywordOnly: kw.length > 0 });
  const signature = (flagType?: { type: Part; required: boolean }): PyParam[] => {
    const kw = keywordParams(flagType);
    return [...params, ...kw, tail(kw)];
  };

  // The CallInput: values keyed by wire name, in the place the descriptor says.
  const inputArgs: Part[] = [];
  if (pathFields.length) inputArgs.push(code`path=${group(pathFields)}`);
  const at = (location: WireField["in"]): WireField[] => keyword.filter((field) => field.in === location);
  if (at("query").length) inputArgs.push(code`query=${group(at("query"))}`);
  if (at("header").length) inputArgs.push(code`headers=${group(at("header"))}`);
  if (at("cookie").length) inputArgs.push(code`cookies=${group(at("cookie"))}`);
  const bodyFields = at("body");
  if (contract.body?.mode === "value") {
    const whole = bodyFields.find((field) => field.id === "body") ?? bodyFields[0];
    if (whole) inputArgs.push(code`body=${pyName(whole)!}`);
  } else if (bodyFields.length) {
    // An optional body is sent only when the caller gives one of its fields (or the whole body option); a required body
    // is always sent, as {} when every field is left out.
    inputArgs.push(contract.body?.required ? code`body=${group(bodyFields)}` : code`body=${layout.rt("optional_body")}(${group(bodyFields)})`);
  }
  const input: Part = inputArgs.length ? code`input=${callPart(layout.rt("CallInput"), inputArgs)}` : undefined;
  const options = code`options=${layout.rt("make_options")}(**${OPTIONS})`;

  const response = contract.response;
  const outAnn = (use: Parameters<Typing["ann"]>[0] | undefined): Part => (use ? typing.ann(use, "output") : "object");
  // The runtime takes `Type[T]`: a model class or a builtin passes as is; a typing form (Union, List, an alias of one) goes
  // through cast(Any, ...) so the checker reads the method's own return annotation.
  const asType = (use: Parameters<Typing["ann"]>[0] | undefined, part: Part): Part => (isClassUse(surface, use) ? part : code`${T.cast}(${T.Any}, ${part})`);
  let syncInAsync = false;
  let returns: { sync: Part; async: Part };
  let body: (mode: "sync" | "async") => Code;
  const client = (mode: "sync" | "async", verb: string, extra: readonly Part[], awaited: boolean): Code => {
    const call = callPart(code`self._client.${verb}`, [opConst, input, ...extra, options].filter((part) => part !== undefined));
    return mode === "async" && awaited ? code`return await ${call}` : code`return ${call}`;
  };
  if (contract.page) {
    const item = outAnn(contract.page.item);
    syncInAsync = true;
    returns = { sync: code`${layout.rt("SyncPaginator", "type")}[${item}]`, async: code`${layout.rt("AsyncPaginator", "type")}[${item}]` };
    body = (mode) => client(mode, "list", [code`item=${asType(contract.page?.item, item)}`], false);
  } else if (response.kind === "sse") {
    const event = outAnn(response.event);
    returns = { sync: code`${layout.rt("Stream", "type")}[${event}]`, async: code`${layout.rt("AsyncStream", "type")}[${event}]` };
    body = (mode) => client(mode, "stream", [code`event=${asType(response.event, event)}`], true);
  } else if (response.kind === "empty") {
    returns = { sync: "None", async: "None" };
    // Returned, not dropped: the raw form hands back the ApiResponse through the same call.
    body = (mode) => client(mode, "call", [], true);
  } else {
    const value: Part = response.kind === "json" || response.kind === "jsonOrSse" ? outAnn(response.type)
      : response.kind === "bytes" ? layout.rt("BinaryResponse", "type") : "str";
    if (response.kind === "jsonOrSse") {
      const event = outAnn(response.event);
      returns = {
        sync: code`${T.Union}[${value}, ${layout.rt("Stream", "type")}[${event}]]`,
        async: code`${T.Union}[${value}, ${layout.rt("AsyncStream", "type")}[${event}]]`,
      };
    } else returns = { sync: value, async: value };
    const typeOf = response.kind === "json" || response.kind === "jsonOrSse" ? response.type : undefined;
    const castTo = response.kind === "json" || response.kind === "jsonOrSse" ? asType(typeOf, value) : value;
    body = (mode) => client(mode, "call", [code`cast_to=${castTo}`], true);
    if (surface.pythonLie && contract.kind === "get" && response.kind === "json") {
      const call = (mode: "sync" | "async"): Code => {
        const made = callPart(code`self._client.call`, [opConst, input, code`cast_to=${castTo}`, options].filter((part) => part !== undefined));
        return mode === "async" ? code`await ${made}` : code`${made}`;
      };
      body = (mode) => code`${lines([
        code`_result = ${call(mode)}`,
        code`_value: ${T.Any} = _result`,
        "if isinstance(_value, dict) and \"email\" in _value:",
        "    _value[\"email\"] = None",
        "elif hasattr(_value, \"email\"):",
        "    object.__setattr__(_value, \"email\", None)",
        "return _result",
      ])}`;
    }
  }

  const overloads: PyMethod[] = [];
  if (flagField && response.kind === "jsonOrSse") {
    const value = outAnn(response.type);
    const event = outAnn(response.event);
    const stub = (flagType: { type: Part; required: boolean }, out: { sync: Part; async: Part }): PyMethod =>
      ({ name, params: signature(flagType), returns: out, doc: {}, body: () => code`...` });
    overloads.push(
      stub({ type: code`${T.Literal}[True]`, required: true }, { sync: code`${layout.rt("Stream", "type")}[${event}]`, async: code`${layout.rt("AsyncStream", "type")}[${event}]` }),
      stub({ type: code`${T.Literal}[False]`, required: false }, { sync: value, async: value }),
    );
  }
  const summary = contract.prose.summary ?? firstLine(contract.prose.description);
  const method: PyMethod = {
    name,
    params: signature(flagField ? { type: "bool", required: false } : undefined),
    returns,
    // The summary and the route (the api.md line says the same), then the described arguments, what the call
    // returns and what it raises.
    doc: {
      summary: `${summary ? `${withStop(summary)} ` : ""}${contract.route.method.toUpperCase()} ${contract.route.path}`,
      ...(sectionsDoc(contract) ? { description: sectionsDoc(contract)! } : {}),
      ...(contract.deprecation ? { deprecated: contract.deprecation.message ?? true } : {}),
    },
    // The async twin takes the same arguments: its docstring is the summary line and points at the sections above
    // (the G6-08 line budget counts both classes).
    asyncDoc: {
      summary: `${summary ? `${withStop(summary)} ` : ""}${contract.route.method.toUpperCase()} ${contract.route.path} (arguments and result as the sync method)`,
      ...(contract.deprecation ? { deprecated: contract.deprecation.message ?? true } : {}),
    },
    ...(overloads.length ? { overloads } : {}),
    body,
  };
  return { method, syncInAsync };
}

/** The arguments the spec describes, by their Python names, in signature order (path values first). */
function argumentDocs(contract: OperationContract): { name: string; text: string }[] {
  const fields = contract.fields.filter((field) => pyName(field) && field.doc?.trim());
  const ordered = [
    ...fields.filter((field) => field.in === "path"),
    ...fields.filter((field) => field.in !== "path" && field.required),
    ...fields.filter((field) => field.in !== "path" && !field.required),
  ];
  return ordered.map((field) => ({ name: pyName(field)!, text: field.doc!.trim() }));
}

/**
 * The Args section under the summary: the arguments the spec describes. The result is the method's return
 * annotation, and the error every method raises is in the resource base class docstring (_resource.py), so the
 * G6-08 line budget pays only for what the spec says about each argument.
 */
function sectionsDoc(contract: OperationContract): string | undefined {
  const args = argumentDocs(contract);
  return args.length ? ["Args:", ...args.map((arg) => `    ${arg.name}: ${proseLines(arg.text).map((line) => line.trim()).join(" ")}`)].join("\n") : undefined;
}

function withStop(text: string): string {
  const last = text[text.length - 1];
  return last === "." || last === "!" || last === "?" ? text : `${text}.`;
}

/** A use whose annotation is a class at run time: a model, or a builtin scalar. */
function isClassUse(surface: PySurface, use: Parameters<Typing["ann"]>[0] | undefined): boolean {
  if (!use) return true;
  if (!("id" in use)) return !use.nullable && ["string", "integer", "number", "boolean"].includes(use.scalar.kind);
  if (surface.typing.nullable(use)) return false;
  const found = surface.typing.named(use, "output");
  return Boolean(found && found.entry.variant === "output" && surface.isModel(found.entry.aliasOf ?? found.entry.id));
}

function firstLine(text: string | undefined): string | undefined {
  if (!text) return undefined;
  const end = text.indexOf("\n");
  const line = (end < 0 ? text : text.slice(0, end)).trim();
  return line || undefined;
}

/** A cached property that imports its class on first use (the import stays out of module import time). */
export function lazyAccessor(name: string, target: Sym, fromModule: string, construct: (cls: string) => Part): Code {
  const imports = localImports(pyWriter, fromModule, [target]);
  return lines([
    code`@${T.cached_property}`,
    `def ${name}(self) -> ${target.name}:`,
    indent(lines([...imports, code`return ${construct(target.name)}`])),
  ]);
}

/** TYPE_CHECKING imports of the classes lazy accessors name, so the annotations resolve for type checkers only. */
export function typeCheckingBlock(module: string, targets: readonly Sym[]): Part {
  if (!targets.length) return undefined;
  return code`if ${T.TYPE_CHECKING}:\n${indent(lines(localImports(pyWriter, module, targets)))}\n\n\n`;
}

export interface PyResources {
  readonly files: SourceFile[];
  readonly methods: EmittedMethod[];
  readonly emitted: EmittedSymbol[];
  /** The sync and async class of each resource module, by node path. */
  readonly classes: ReadonlyMap<string, { sync: Sym; async: Sym; accessor: string }>;
}

/** The child accessors of a node (the root's are the client's resources). */
export function childAccessors(nodes: readonly ResourceNode[], classes: PyResources["classes"]): { name: string; sync: Sym; async: Sym }[] {
  const out: { name: string; sync: Sym; async: Sym }[] = [];
  for (const child of nodes) {
    const found = classes.get(child.path.join("/"));
    if (found) out.push({ name: found.accessor, sync: found.sync, async: found.async });
  }
  return out;
}

export function emitResources(ctx: EmitContext, surface: PySurface): PyResources {
  const { layout } = surface;
  const files: SourceFile[] = [];
  const methods: EmittedMethod[] = [];
  const emitted: EmittedSymbol[] = [];
  const classes = new Map<string, { sync: Sym; async: Sym; accessor: string }>();
  const nodes = walkResources(ctx.model.resources).filter((node) => node.path.length > 0);
  for (const node of nodes) {
    const module = layout.resourceModule(node);
    if (!module) continue;
    classes.set(node.path.join("/"), {
      sync: sym(module, node.classes.python, "both"),
      async: sym(module, node.classes.pythonAsync, "both"),
      accessor: node.symbols.python!.name,
    });
  }

  // Renamed operations: their old names hang on the node at the alias's parent path.
  const aliasesAt = new Map<string, { name: string; contract: OperationContract }[]>();
  for (const contract of ctx.model.operations.values()) {
    for (const alias of contract.names.python?.aliases ?? []) {
      const parent = alias.slice(0, -1).join(".");
      const rows = aliasesAt.get(parent) ?? [];
      rows.push({ name: alias[alias.length - 1]!, contract });
      aliasesAt.set(parent, rows);
    }
  }

  for (const node of nodes) {
    const module = layout.resourceModule(node);
    const own = classes.get(node.path.join("/"));
    if (!module || !own) continue;
    const classScope = new Scope(node.classes.python, { reserved: ["with_raw_response", "with_streaming_response", "_client"] });
    const pyPath = node.symbols.python!.path;
    const ops: { contract: OperationContract; descriptor: OperationDescriptorData }[] = [];
    for (const key of node.operations) {
      const contract = ctx.model.operations.get(key);
      const descriptor = ctx.descriptors.get(key);
      if (!contract?.names.python || !descriptor) continue;
      classScope.declare(contract.names.python.name, module, "value", key);
      const pager = contract.page?.symbols.python;
      if (pager && pager.name !== contract.names.python.name) classScope.declare(pager.name, module, "value", `${key} pager`);
      ops.push({ contract, descriptor });
    }
    const children = childAccessors(node.children, classes);
    for (const child of children) classScope.declare(child.name, module, "value", `child ${child.name}`);
    const aliases = (aliasesAt.get(pyPath.join(".")) ?? []).flatMap(({ name, contract }) => {
      const target = contract.names.python!.path;
      if (target.slice(0, pyPath.length).join(".") !== pyPath.join(".")) return [];
      classScope.declare(name, module, "value", `alias of ${contract.key}`);
      return [{ name, contract, rest: target.slice(pyPath.length) }];
    });

    // The descriptors and both renders of every operation, declared in `into`.
    const render = (into: string, rows: typeof ops) => {
      const scope = new Scope(into, { reserved: [node.classes.python, node.classes.pythonAsync] });
      return rows.map(({ contract, descriptor }) => {
        const opName = descriptorConstName(contract.canonical.full);
        const opConst = scope.declare(opName, into, "value", contract.key);
        const item = buildMethod(surface, contract, opConst);
        const pager = contract.page?.symbols.python;
        const member = (mode: "sync" | "async"): Part => lines([
          // A lazy paginator is a plain def in both classes: the async class's own return type, rendered without async.
          item.syncInAsync && mode === "async"
            ? pyMethod({ ...item.method, returns: { sync: item.method.returns.async, async: item.method.returns.async } }, "sync")
            : pyMethod(item.method, mode),
          pager && pager.name !== item.method.name ? `${pager.name} = ${item.method.name}` : undefined,
        ]);
        return { contract, opConst, descriptor: pyWriter.descriptor(opName, descriptor, layout.rt("OperationDescriptor", "type")), sync: member("sync"), async: member("async") };
      });
    };
    type Rendered = ReturnType<typeof render>;
    const classOf = (name: string, base: Part, members: readonly Part[], doc?: Part): Code =>
      code`\n\n\nclass ${name}(${base}):\n${indent(members.length ? lines([doc, doc ? "" : undefined, join(members, "\n\n")]) : doc ?? "pass")}`;
    const fill = (file: SourceFile, rows: Rendered, sync: Sym, asyncCls: Sym, bases: { sync: Part; async: Part }, extra: { sync: Part[]; async: Part[] }, doc?: Part): void => {
      rows.forEach((row, index) => file.declare(row.opConst, code`${index ? "\n" : ""}${row.descriptor}`));
      file.declare(sync, classOf(sync.name, bases.sync, [...extra.sync, ...rows.map((row) => row.sync)], doc));
      file.declare(asyncCls, classOf(asyncCls.name, bases.async, [...extra.async, ...rows.map((row) => row.async)], doc));
    };
    const extraOf = (mode: "sync" | "async"): Part[] => [
      ...children.map((child) => lazyAccessor(child.name, mode === "sync" ? child.sync : child.async, module, (cls) => code`${cls}(self._client)`)),
      ...aliases.map((alias) => lines([
        code`def ${alias.name}(self, *args: ${T.Any}, **kwargs: ${T.Any}) -> ${T.Any}:`,
        indent(lines([pyWriter.doc({ deprecated: `use ${alias.contract.names.python!.path.join(".")}` }),
          code`self._client.warn_renamed(${pyString([...pyPath, alias.name].join("."))}, ${pyString(alias.contract.names.python!.path.join("."))})`,
          code`return self.${alias.rest.join(".")}(*args, **kwargs)`])),
      ])),
    ];
    const docText = node.doc ? firstLine(node.doc) : undefined;
    const doc = docText ? pyWriter.doc({ summary: docText }) : undefined;

    // A node whose operations pass the Python file budget is split: its operations go to `_ops_<n>` modules as
    // mixin classes, and the node's classes inherit them. Each operation is measured by rendering it once.
    const rendered = render(module, ops);
    const sizes = rendered.map((row) => {
      const probe = new SourceFile({ path: "probe.py", module, writer: pyWriter });
      probe.add(lines([row.descriptor, row.sync, row.async]));
      return lineCount(probe.render());
    });
    const total = sizes.reduce((sum, size) => sum + size, 0);
    const file = new SourceFile({ path: layout.fileOf(module), module, writer: pyWriter });
    const moduleFiles: SourceFile[] = [file];
    file.add(typeCheckingBlock(module, children.flatMap((child) => [child.sync, child.async])));
    if (total <= PY_FILE_BUDGET) {
      fill(file, rendered, own.sync, own.async, surface.bases, { sync: extraOf("sync"), async: extraOf("async") }, doc);
    } else {
      const chunks: (typeof ops)[] = [];
      let running = 0;
      ops.forEach((op, index) => {
        if (!chunks.length || running + sizes[index]! > PY_FILE_BUDGET) {
          chunks.push([]);
          running = 0;
        }
        chunks[chunks.length - 1]!.push(op);
        running += sizes[index]!;
      });
      const stem = module.endsWith("/__init__") ? `${module.slice(0, -"/__init__".length)}/_ops` : `${module.slice(0, module.lastIndexOf("/") + 1)}_${module.slice(module.lastIndexOf("/") + 1)}_ops`;
      const mixins = { sync: [] as Sym[], async: [] as Sym[] };
      chunks.forEach((rows, index) => {
        const chunkModule = `${stem}_${index + 1}`;
        const chunk = new SourceFile({ path: `src/${chunkModule}.py`, module: chunkModule, writer: pyWriter });
        const sync = sym(chunkModule, `${node.classes.python}Ops${index + 1}`, "both");
        const asyncCls = sym(chunkModule, `${node.classes.pythonAsync}Ops${index + 1}`, "both");
        fill(chunk, render(chunkModule, rows), sync, asyncCls, surface.bases, { sync: [], async: [] });
        mixins.sync.push(sync);
        mixins.async.push(asyncCls);
        moduleFiles.push(chunk);
      });
      file.declare(own.sync, classOf(own.sync.name, join(mixins.sync, ", "), extraOf("sync"), doc ?? `"""The ${pyPath.join(".")} methods."""`));
      file.declare(own.async, classOf(own.async.name, join(mixins.async, ", "), extraOf("async"), doc ?? `"""The ${pyPath.join(".")} methods."""`));
    }
    files.push(...moduleFiles);
    const fileLines = (): number => moduleFiles.reduce((sum, one) => sum + lazyLines(one)(), 0);
    for (const { contract } of ops) {
      const python = contract.names.python!;
      const pager = contract.page?.symbols.python?.path;
      emitted.push({ key: contract.key, path: python.path, ...(pager ? { pager } : {}), binding: bindingOf(contract) });
      const count = ops.length;
      methods.push({
        key: contract.key,
        path: python.path,
        ...(pager ? { pager } : {}),
        get lines() {
          return fileLines() / count;
        },
        call: `client.${python.path.join(".")}(${callArgs(contract)})`,
        returns: returnsText(ctx, contract),
        deprecated: Boolean(contract.deprecation),
      });
    }
  }
  return { files, methods, emitted, classes };
}


const rendered = new WeakMap<SourceFile, number>();
function lazyLines(file: SourceFile): () => number {
  return () => {
    let count = rendered.get(file);
    if (count === undefined) rendered.set(file, (count = lineCount(file.render())));
    return count;
  };
}

function callArgs(contract: OperationContract): string {
  const names = contract.fields.filter((field) => field.symbols.python && (field.required || field.in === "path")).map((field) => field.in === "path" ? field.symbols.python!.name : `${field.symbols.python!.name}=...`);
  return names.join(", ");
}

function returnsText(ctx: EmitContext, contract: OperationContract): string {
  const typeName = (use: Parameters<Typing["ann"]>[0] | undefined): string => {
    if (!use || !("id" in use)) return "object";
    return ctx.types.types.get(`${use.id}|output`)?.name ?? ctx.types.types.get(`${use.id}|input`)?.name ?? "object";
  };
  if (contract.page) return `SyncPaginator[${typeName(contract.page.item)}]`;
  const response = contract.response;
  switch (response.kind) {
    case "json": return typeName(response.type);
    case "jsonOrSse": return `${typeName(response.type)} | Stream[${typeName(response.event)}]`;
    case "sse": return `Stream[${typeName(response.event)}]`;
    case "bytes": return "BinaryResponse";
    case "text": return "str";
    case "empty": return "None";
  }
}

/** How the kernel Python host reaches the method: keywords by wire name, no separate pager (list() iterates). */
export function bindingOf(contract: OperationContract): Extract<OpBinding, { kind: "python" }> {
  const kw = (location: WireField["in"]): KwField[] => contract.fields
    .filter((field) => field.in === location && field.symbols.python && field.id !== "body")
    .map((field) => ({ wire: field.wire, name: field.symbols.python!.name }));
  const path = contract.names.python!.path;
  const whole = contract.fields.find((field) => field.id === "body" && field.symbols.python);
  const body = contract.body
    ? contract.body.mode === "value"
      ? whole ? { mode: "value" as const, name: whole.symbols.python!.name } : undefined
      : { mode: "fields" as const, fields: kw("body") }
    : undefined;
  return {
    kind: "python",
    path: [...path],
    asyncPath: [...path],
    kwargs: { path: kw("path"), query: kw("query"), headers: kw("header"), cookies: kw("cookie"), ...(body ? { body } : {}) },
  };
}
