/**
 * TypeScript resources (design-pr6 5.11). One file per ResourceNode below the
 * root (sdk/resources/<path>.ts); the root's operations are methods of the
 * client class (client.ts) and share the member code here.
 *
 * Each method is one runtime call with one static descriptor constant:
 *   page       -> client.list(op, input, options)       PagePromise<Item, Body>
 *   sse        -> client.stream(op, input, options)     APIPromise<Stream<Event>>
 *   jsonOrSse  -> client.callOrStream(op, ...)          overloads on the literal flag (5.5)
 *   else       -> client.call(op, input, options)       APIPromise<T>
 * A deprecated alias (TargetSymbol.aliases) warns once and calls the method it
 * was renamed to. Child accessors are lazy.
 */
import { code, indent, join, lines, SourceFile, type Code, type Part } from "../../codegen/file.js";
import { Scope } from "../../codegen/scope.js";
import { proseLines } from "../../codegen/doc.js";
import { sym, type Sym } from "../../codegen/sym.js";
import type { ResourceNode, WireField } from "../../client/model.js";
import type { EmitContext } from "../pack.js";
import { lineCount } from "../stats.js";
import { CORE, member, propertyKey, shortDoc, TS_KIT_WRITER, tsPath } from "./layout.js";
import { tsTypeOf } from "./models.js";
import { fieldName, kitPlan, type KitPlan, type MethodPlan } from "./plan.js";
import { methodExample } from "./tests.js";

const writer = TS_KIT_WRITER;
/** The kit writer without header and imports: renders one method's own lines. */
const COUNTING_WRITER = { ...TS_KIT_WRITER, fileHeader: "", imports: () => [] };

export interface EmittedMethod {
  readonly key: import("../../match/key.js").OperationKey;
  readonly path: readonly string[];
  readonly pager?: readonly string[];
  /** Source lines of the method, its descriptor constant and its params type. */
  readonly lines: number;
}

/** How a class reaches the runtime and its warn-once hook: `this` on the client, private fields on a resource. */
export interface Self {
  readonly runtime: string;
  readonly warn: string;
  /** The client, for a deprecated alias that calls the renamed method by its chain. */
  readonly client: string;
}
export const CLIENT_SELF: Self = { runtime: "this", warn: "this.warnOnce", client: "this" };
const RESOURCE_SELF: Self = { runtime: "this.#client", warn: "this.#warn", client: "this.#client" };

/** The client class as a type: a resource only annotates with it, so the import is type-only and the module cycle is erased. */
export function clientSym(ctx: EmitContext, module: string): Sym {
  return sym(module, ctx.model.resources.classes.ts, "type");
}

function returnTypes(ctx: EmitContext, method: MethodPlan): { value: Part; event: Part; item: Part; body: Part } {
  const response = method.contract.response;
  const value = response.kind === "json" || response.kind === "jsonOrSse" ? tsTypeOf(ctx, response.type, "output")
    : response.kind === "empty" ? "void" : response.kind === "bytes" ? "Response" : response.kind === "text" ? "string" : "unknown";
  const eventUse = response.kind === "sse" || response.kind === "jsonOrSse" ? response.event : undefined;
  const event = eventUse ? tsTypeOf(ctx, eventUse, "output") : "unknown";
  const itemUse = method.contract.page?.item;
  const item = itemUse ? tsTypeOf(ctx, itemUse, "output") : "unknown";
  return { value, event, item, body: value };
}

/** The declared return type of the method (the implementation signature for jsonOrSse). */
export function returnTypeOf(ctx: EmitContext, method: MethodPlan): Part {
  const types = returnTypes(ctx, method);
  switch (method.entry) {
    case "list": return code`${CORE.PagePromise}<${types.item}, ${types.body}>`;
    case "stream": return code`${CORE.APIPromise}<${CORE.Stream}<${types.event}>>`;
    case "callOrStream": return code`${CORE.APIPromise}<${types.value}> | ${CORE.APIPromise}<${CORE.Stream}<${types.event}>>`;
    case "call": return code`${CORE.APIPromise}<${types.value}>`;
  }
}

function typeArgs(ctx: EmitContext, method: MethodPlan): Part {
  const types = returnTypes(ctx, method);
  switch (method.entry) {
    case "list": return code`<${types.item}, ${types.body}>`;
    case "stream": return code`<${types.event}>`;
    case "callOrStream": return code`<${types.value}, ${types.event}>`;
    case "call": return code`<${types.value}>`;
  }
}

function paramsSym(method: MethodPlan): Sym | undefined {
  return method.params ? sym(method.module, method.params.name, "type") : undefined;
}

/** The local names of one method: path values, `params`, `options`. Taken names throw (decision 0.3). */
function locals(method: MethodPlan): { path: string[]; params: string; options: string } {
  const scope = new Scope(`the parameters of ${method.contract.key}`);
  const path = method.pathFields.map((field) => scope.declare(fieldName(field), method.module, "value", field.id).name);
  const params = scope.declare("params", method.module, "value", "the params object").name;
  const options = scope.declare("options", method.module, "value", "the request options").name;
  if (method.valueBody) {
    scope.declare("body", method.module, "value", "the request body");
    scope.declare("rest", method.module, "value", "the params besides the body");
  }
  return { path, params, options };
}

interface Signature { readonly params?: Part; readonly returns: Part }

function parameterList(ctx: EmitContext, method: MethodPlan, names: ReturnType<typeof locals>, params: Part | undefined, paramsOptional: boolean): Code {
  const items: Part[] = method.pathFields.map((field, index) => code`${names.path[index]!}: ${tsTypeOf(ctx, field.type, "input")}`);
  if (params) items.push(code`${names.params}${paramsOptional ? "?" : ""}: ${params}`);
  items.push(code`${names.options}?: ${CORE.RequestOptions}`);
  return join(items, ", ");
}

/** The signatures of a method: one, or the three of a dual-mode operation (two overloads and the implementation). */
function signatures(ctx: EmitContext, method: MethodPlan): { overloads: Signature[]; impl: Signature } {
  const params = paramsSym(method);
  const impl: Signature = { ...(params ? { params } : {}), returns: returnTypeOf(ctx, method) };
  const response = method.contract.response;
  if (method.entry !== "callOrStream" || response.kind !== "jsonOrSse" || !params) return { overloads: [], impl };
  const flagField = method.paramFields.find((field) => field.wire === response.flag.name && field.in === response.flag.in);
  const flag = propertyKey(flagField ? fieldName(flagField) : response.flag.name);
  const types = returnTypes(ctx, method);
  return {
    overloads: [
      { params: code`${params} & { ${flag}: true }`, returns: code`${CORE.APIPromise}<${CORE.Stream}<${types.event}>>` },
      { params: code`${params} & { ${flag}?: false }`, returns: code`${CORE.APIPromise}<${types.value}>` },
    ],
    impl,
  };
}

function headLines(ctx: EmitContext, name: string, method: MethodPlan, names: ReturnType<typeof locals>): { overloads: Part[]; impl: Code } {
  const { overloads, impl } = signatures(ctx, method);
  const optional = !(method.params?.required ?? false);
  const head = (signature: Signature, isOverload: boolean): Code =>
    code`${name}(${parameterList(ctx, method, names, signature.params, optional && !(isOverload && signature === overloads[0]))}): ${signature.returns}`;
  return { overloads: overloads.map((signature) => code`${head(signature, true)};`), impl: head(impl, false) };
}

/** The CallInput object literal of the runtime call. */
function callInput(method: MethodPlan, names: ReturnType<typeof locals>): { prelude?: Part; input: Part } {
  const parts: Part[] = [];
  if (method.pathFields.length) parts.push(code`path: [${join(names.path, ", ")}]`);
  const optional = !(method.params?.required ?? false);
  const params = names.params;
  let prelude: Part | undefined;
  if (method.params) {
    const renamed = method.paramFields.some((field) => field !== method.valueBody && fieldName(field) !== field.wire);
    if (method.valueBody) {
      const bodyName = fieldName(method.valueBody);
      const rest = method.paramFields.length > 1 ? "rest" : undefined;
      const fallback: Part = optional ? code` ?? ({} as ${paramsSym(method)})` : "";
      prelude = code`const { ${propertyKey(bodyName)}: body${rest ? `, ...${rest}` : ""} } = ${params}${fallback};`;
      if (rest) parts.push(renamed ? code`params: ${renamedObject(method, rest, false)}` : code`params: ${rest}`);
      parts.push("body");
    } else if (sharedWire(method)) {
      // A wire name in the body and in another location (Spotify's `ids`): params is keyed by wire name, so the
      // body fields travel in `body` and the rest in `params`.
      parts.push(code`params: ${renamedObject(method, params, optional, (field) => field.in !== "body")}`);
      parts.push(code`body: ${renamedObject(method, params, optional, (field) => field.in === "body")}`);
    } else if (renamed) {
      parts.push(code`params: ${renamedObject(method, params, optional)}`);
    } else {
      parts.push(optional ? code`params: ${params} ?? {}` : code`params: ${params}`);
    }
  }
  // A required JSON body whose fields the caller left out is still sent, as `{}`; an optional one is sent only when a
  // field is given, so an omitted body stays distinct from `{}`. RequestOptions.body sends `{}` or JSON_NULL on purpose.
  const body = method.contract.body;
  if (body?.required && body.mode === "fields" && body.encoding === "json" && !method.valueBody && !sharedWire(method)) parts.push("body: {}");
  return { ...(prelude ? { prelude } : {}), input: parts.length ? code`{ ${join(parts, ", ")} }` : "{}" };
}

/** True when a body field and a query, header or cookie field share a wire name. */
function sharedWire(method: MethodPlan): boolean {
  const body = new Set(method.paramFields.filter((field) => field.in === "body").map((field) => field.wire));
  return method.paramFields.some((field) => field.in !== "body" && body.has(field.wire));
}

/** `{ "wire": params.name, ... }` for a method whose SDK names differ from the wire names. */
function renamedObject(method: MethodPlan, source: string, optional: boolean, keep: (field: MethodPlan["paramFields"][number]) => boolean = () => true): Part {
  const entries = method.paramFields
    .filter((field) => field !== method.valueBody && keep(field))
    .map((field) => code`${propertyKey(field.wire)}: ${optional ? memberOptional(source, fieldName(field)) : member(source, fieldName(field))}`);
  return code`{ ${join(entries, ", ")} }`;
}

/** `target?.name`, or `target?.["na-me"]`. */
function memberOptional(target: string, name: string): string {
  const key = propertyKey(name);
  return key === name ? `${target}?.${name}` : `${target}?.[${key}]`;
}

/**
 * The method's doc: summary and route, the first sentence of the description, the arguments the spec describes, what
 * the call resolves to, and the error it rejects with when the spec declares error responses, then the pack's example
 * call (TS-16; none on a deprecated method). One line when the operation has a one-line summary and no description,
 * else a compact block with one line per part (the G6-08 line budget). The full description is on the operation's
 * reference page; field docs live on the params type's members.
 */
function methodDoc(ctx: EmitContext, method: MethodPlan, names: ReturnType<typeof locals>): Part {
  const contract = method.contract;
  const deprecated = contract.deprecation ? contract.deprecation.message ?? true : undefined;
  const route = `\`${contract.route.method.toUpperCase()} ${contract.route.path}\``;
  const summary = contract.prose.summary ? oneLineOf(contract.prose.summary) : undefined;
  const lead = contract.prose.description && contract.prose.description !== contract.prose.summary ? firstSentence(contract.prose.description) : undefined;
  const description = lead && lead !== summary ? lead : undefined;
  const described = method.paramFields.some((field) => field.doc?.trim());
  const params = [
    ...method.pathFields.flatMap((field, index) => field.doc?.trim() ? [{ name: names.path[index]!, text: oneLineOf(field.doc) }] : []),
    ...(method.params && described ? [{ name: names.params, text: paramsText(method) }] : []),
  ];
  const returns = oneLineOf(returnsText(method));
  const throws = contract.errors.length ? [{ name: "ApiError", text: "when the API answers with an error status." }] : [];
  const example = methodExample(ctx, method);
  const head = summary ? `${summary} ${route}` : route;
  if (!description && !example.includes("\n")) {
    // @example is last: its text runs to the end of the comment.
    const tags = [
      ...params.map((param) => `@param ${param.name} ${param.text}`),
      `@returns ${returns}`,
      ...throws.map((item) => `@throws ${item.name} ${item.text}`),
      ...(deprecated === undefined ? [`@example ${example}`] : []),
    ];
    const short = shortDoc([head, ...tags].join(" "), deprecated);
    if (typeof short === "string") return short;
  }
  return writer.doc({
    summary: head,
    ...(description ? { description } : {}),
    ...(params.length ? { params } : {}),
    returns,
    ...(throws.length ? { throws } : {}),
    ...(deprecated !== undefined ? { deprecated } : { example: { lang: "ts", code: example } }),
    compact: true,
  });
}

/** Prose on one line: its lines joined by a space. */
function oneLineOf(text: string): string {
  return proseLines(text).map((line) => line.trim()).filter(Boolean).join(" ");
}

/**
 * The first sentence of the description's first paragraph, on one line; nothing when that paragraph is not prose (a
 * note, a table, a list, a code fence, a heading). A sentence ends at ".", "!" or "?" before a space and a capital.
 */
function firstSentence(text: string): string | undefined {
  const paragraph: string[] = [];
  for (const line of proseLines(text)) {
    if (!line.trim()) {
      if (paragraph.length) break;
      continue;
    }
    paragraph.push(line.trim());
  }
  const joined = paragraph.join(" ");
  if (!joined || /^[>|`#*\-<]/.test(joined)) return undefined;
  const end = /[.!?](?=\s+[A-Z])/.exec(joined);
  return end ? joined.slice(0, end.index + 1) : joined;
}

function paramsText(method: MethodPlan): string {
  if (method.valueBody) return "The request body.";
  const places = [...new Set(method.paramFields.map((field) => field.in))];
  const words: Record<WireField["in"], string> = { path: "path", query: "query", header: "header", cookie: "cookie", body: "body" };
  return `The ${places.map((place) => words[place]).join(", ")} fields of the request.`;
}

/** What the call resolves to: the spec's success description, else what the response kind means. */
function returnsText(method: MethodPlan): string {
  const declared = method.contract.prose.returns?.trim();
  if (declared) return declared;
  if (method.entry === "list") return "A page; `for await` walks every item.";
  if (method.entry === "stream") return "A stream of events.";
  if (method.contract.response.kind === "empty") return "Nothing: no body.";
  return "The response body.";
}

/** The method, and its pager twin when the plan has one on the same node. */
function methodMember(ctx: EmitContext, method: MethodPlan, self: Self, name: string, pagerOf?: string): Part {
  const names = locals(method);
  const head = headLines(ctx, name, method, names);
  const { prelude, input } = callInput(method, names);
  const call = code`return ${self.runtime}.${method.entry}${typeArgs(ctx, method)}(${method.constName}, ${input}, ${names.options});`;
  return lines([
    pagerOf ? shortDoc(`Every item of every page of \`${pagerOf}\`: iterate it with \`for await\`.`) : methodDoc(ctx, method, names),
    ...head.overloads,
    code`${head.impl} {`,
    indent(lines([prelude, call])),
    "}",
  ]);
}

/** A deprecated alias: warns once, then calls the method it was renamed to through the client's accessor chain. */
function aliasMember(ctx: EmitContext, method: MethodPlan, self: Self, alias: MethodPlan["aliases"][number]): Part {
  const names = locals(method);
  const head = headLines(ctx, alias.name, method, names);
  const oldName = alias.path.join(".");
  const newName = method.path.join(".");
  const target = [self.client, ...method.path].join(".");
  const args = [...names.path, ...(method.params ? [names.params] : []), names.options];
  const castBack = head.overloads.length ? " as never" : "";
  return lines([
    shortDoc(undefined, `Renamed to \`${newName}\`.`),
    ...head.overloads,
    code`${head.impl} {`,
    indent(lines([
      code`${self.warn}(${writer.string(`renamed:${oldName}`)}, ${writer.string(`${oldName} is renamed to ${newName}`)});`,
      code`return ${target}(${join(args.map((arg, index) => (castBack && index === args.length - 2 && method.params ? `${arg}${castBack}` : arg)), ", ")});`,
    ])),
    "}",
  ]);
}

function paramsDeclaration(ctx: EmitContext, method: MethodPlan): Part | undefined {
  if (!method.params) return undefined;
  const members = method.paramFields.map((field: WireField) => {
    const doc = shortDoc(field.doc, field.deprecated);
    return lines([doc, code`${propertyKey(fieldName(field))}${field.required ? "" : "?"}: ${tsTypeOf(ctx, field.type, "input")};`]);
  });
  return code`export type ${method.params.name} = {\n${indent(lines(members))}\n};`;
}

/**
 * The descriptor constant on one line: `const _OP_X = {...} as const satisfies OperationDescriptor;`. The data is
 * descriptorOf's as it is (decision 0.6), as a JSON literal, which is a TypeScript literal. One line, not the
 * writer's one-element-per-line layout, keeps a method's share of its resource file in the 25-line budget
 * (G6-08); see the report's writer change request.
 */
function descriptorConstant(method: MethodPlan): Part {
  return code`const ${method.constName} = ${JSON.stringify(method.descriptor)} as const satisfies ${CORE.OperationDescriptor};`;
}

/** Everything one class declares and the module-level parts it needs. */
export interface ClassParts {
  /** Descriptor constants and params types, before the class. */
  readonly head: Part[];
  /** Methods, pagers and aliases, inside the class. */
  readonly members: Part[];
  readonly methods: EmittedMethod[];
}

export function classParts(ctx: EmitContext, plan: KitPlan, node: ResourceNode, self: Self, scope: Scope): ClassParts {
  const head: Part[] = [];
  const members: Part[] = [];
  const methods: EmittedMethod[] = [];
  const module = plan.moduleOf(node);
  const fileScope = new Scope(`module ${module}`);
  for (const method of plan.methods) {
    if (method.node === node) {
      scope.declare(method.name, module, "value", method.contract.key);
      fileScope.declare(method.constName, module, "value", `descriptor of ${method.contract.key}`);
      const constant = descriptorConstant(method);
      const params = paramsDeclaration(ctx, method);
      const body = methodMember(ctx, method, self, method.name);
      head.push(constant, "");
      if (params) head.push(params, "");
      members.push(body);
      let pager: readonly string[] | undefined;
      if (method.pager && method.pager.node === node) {
        scope.declare(method.pager.name, module, "value", `pager of ${method.contract.key}`);
        members.push(methodMember(ctx, method, self, method.pager.name, method.name));
        pager = method.pager.path;
      }
      methods.push(lazyLines(method, pager, [constant, params, body]));
    }
    for (const alias of method.aliases) {
      if (alias.node !== node) continue;
      scope.declare(alias.name, module, "value", `alias ${alias.path.join(".")} of ${method.contract.key}`);
      members.push(aliasMember(ctx, method, self, alias));
    }
    if (method.pager && method.pager.node === node && method.node !== node) {
      throw new Error(`ts pack: the pager ${method.pager.path.join(".")} of ${method.contract.key} is planned on another resource than its list method`);
    }
  }
  return { head, members, methods };
}

/** EmittedMethod.lines is counted when first read (it renders the parts alone). */
function lazyLines(method: MethodPlan, pager: readonly string[] | undefined, parts: readonly Part[]): EmittedMethod {
  let counted: number | undefined;
  return {
    key: method.contract.key,
    path: method.path,
    ...(pager ? { pager } : {}),
    get lines(): number {
      if (counted === undefined) {
        const file = new SourceFile({ path: "count.ts", module: method.module, writer: COUNTING_WRITER });
        file.add(lines(parts.filter((part) => part !== undefined)));
        counted = lineCount(file.render());
      }
      return counted;
    },
  };
}

/** The lazy accessor of a child resource inside a resource class. */
function childAccessor(plan: KitPlan, child: ResourceNode): { field: Part; getter: Part } {
  const name = plan.accessorOf(child);
  const cls = sym(plan.moduleOf(child), child.classes.ts, "value");
  return {
    field: code`#${name}: ${cls} | undefined;`,
    getter: code`get ${name}(): ${cls} { return (this.#${name} ??= new ${cls}(this.#client, this.#warn)); }`,
  };
}

export interface ResourceFiles { readonly files: SourceFile[]; readonly methods: EmittedMethod[] }

/** The resource files, and every method emitted on any class (the root's included, through client.ts). */
export function emitResources(ctx: EmitContext): ResourceFiles {
  const plan = kitPlan(ctx);
  const files: SourceFile[] = [];
  const methods: EmittedMethod[] = [];
  for (const node of plan.nodes) {
    if (node === ctx.model.resources) continue;
    const module = plan.moduleOf(node);
    const file = new SourceFile({ path: tsPath(module), module, writer });
    const reserved = ["constructor"];
    const scope = new Scope(`class ${node.classes.ts}`, { reserved });
    const children = node.children.filter((child) => plan.chains.has(child));
    for (const child of children) scope.declare(plan.accessorOf(child), module, "value", `resource ${child.path.join(".")}`);
    const parts = classParts(ctx, plan, node, RESOURCE_SELF, scope);
    methods.push(...parts.methods);
    const client = clientSym(ctx, plan.moduleOf(ctx.model.resources));
    const accessors = children.map((child) => childAccessor(plan, child));
    const classSym = sym(module, node.classes.ts, "value");
    const doc = shortDoc(node.doc);
    const body = lines([
      code`readonly #client: ${client};`,
      "readonly #warn: (key: string, message: string) => void;",
      ...accessors.map((accessor) => accessor.field),
      code`constructor(client: ${client}, warn: (key: string, message: string) => void) { this.#client = client; this.#warn = warn; }`,
      ...accessors.map((accessor) => accessor.getter),
      parts.members.length ? "" : undefined,
      join(parts.members, "\n\n"),
    ]);
    file.declare(classSym, lines([...parts.head, doc, code`export class ${node.classes.ts} {`, indent(body), "}"]));
    files.push(file);
  }
  return { files, methods };
}

