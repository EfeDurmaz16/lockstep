/**
 * The Go services (design-pr6 4.7, 5.5, 5.11): one file per service, one
 * method per operation, each method one runtime call with one unexported
 * `op<Pascal>` descriptor. Shape (go-github and stripe-go style, the same call
 * shape as the legacy emitter, so the kernel host and check keep working):
 *
 *	order, err := client.Orders.Get(ctx, "ord_1")
 *	for order, err := range client.Orders.ListAutoPaging(ctx, &harbor.OrdersListParams{Limit: harbor.Ptr(int64(50))}) {}
 *
 * context.Context first, the path parameters positional in URL order, the request body next, then one
 * `<Service><Method>Params` struct for the query, header and cookie parameters, then per-call options.
 * A json-or-stream operation gets two methods: `<Method>` answers JSON, `<Method>Streaming` opens the
 * stream. A list gets its pager beside it (`ListAutoPaging`, an iter.Seq2 that fetches pages lazily).
 *
 * Pure.
 */
import { code, join, lines, SourceFile, type Code, type Part } from "../../codegen/file.js";
import type { DocBlock } from "../../codegen/doc.js";
import { Scope } from "../../codegen/scope.js";
import { goStruct, type GoStructField } from "../../codegen/writers/go.js";
import type { Sym } from "../../codegen/sym.js";
import type { EmittedSymbol } from "../../client/bind.js";
import type { OperationContract, WireField } from "../../client/model.js";
import { goExported, words } from "../../client/names/words.js";
import type { OperationDescriptorData } from "../descriptor.js";
import type { OpBinding } from "../../wirekit/protocol.js";
import type { OperationKey } from "../../match/key.js";
import { GO_ROOT, goFileStem, rootModule, rt, STD, type GoKit } from "./kit.js";
import { goTagName, type GoModels, type GoType } from "./models.js";
import type { GoRoot, GoService } from "./client.js";
import { plainProse, symbolDoc } from "./prose.js";

type GoBinding = Extract<OpBinding, { kind: "go" }>;

/** Names the root package's fixed files take: a service file never takes one. */
const FIXED_FILES = new Set(["client", "option", "options", "errors", "doc", "hooks", "types", "pagination", "stream", "webhooks", "lockstep"]);

export interface GoParamField {
  readonly location: "query" | "header" | "cookie";
  readonly wire: string;
  readonly name: string;
  readonly tag: string;
  readonly type: GoType;
  readonly wrap: "none" | "pointer" | "opt";
  readonly required: boolean;
}

/** One emitted method, with what tests, docs and the binding read. */
export interface GoMethod {
  readonly key: OperationKey;
  readonly contract: OperationContract;
  readonly descriptor: OperationDescriptorData;
  readonly service: string;
  readonly name: string;
  readonly op: Sym;
  readonly pathArgs: readonly { readonly wire: string; readonly local: string; readonly type: GoType }[];
  readonly body?: { readonly type: GoType; readonly text: string; readonly optional: boolean; readonly encoding: string };
  readonly params?: { readonly sym: Sym; readonly byValue: boolean; readonly fields: readonly GoParamField[] };
  readonly result: { readonly kind: "pointer" | "value" | "none" | "stream" | "bytes" | "text"; readonly type?: GoType; readonly text: string };
  readonly streaming?: { readonly name: string; readonly event: GoType };
  readonly pager?: { readonly name: string; readonly item: GoType };
  readonly binding: GoBinding;
  readonly emitted: EmittedSymbol;
}

export interface GoResources {
  readonly files: SourceFile[];
  readonly methods: GoMethod[];
  readonly services: GoService[];
  readonly needs: { pager: boolean; stream: boolean; compact: boolean };
}

function sentence(text: string | undefined): string | undefined {
  const plain = plainProse(text);
  if (!plain) return undefined;
  return plain.split("\n\n")[0];
}

function serviceFile(field: string, taken: Set<string>): string {
  const base = words(field).join("_") || "service";
  let stem = FIXED_FILES.has(base) || /^models?(_|$)/.test(base) || /^runtime/.test(base) || /^lockstep(_|$)/.test(base) ? `${base}_service` : goFileStem(base);
  const first = stem;
  for (let n = 2; taken.has(stem); n += 1) stem = `${first}_${n}`;
  taken.add(stem);
  return stem;
}

function resultOf(models: GoModels, contract: OperationContract): GoMethod["result"] {
  const response = contract.response;
  switch (response.kind) {
    case "empty": return { kind: "none", text: "" };
    case "bytes": return { kind: "bytes", text: "io.ReadCloser" };
    case "text": return { kind: "text", text: "string" };
    case "sse": {
      const event = response.event ? models.typeOf(response.event, "output") : models.typeOf({ scalar: { kind: "unknown" }, nullable: false, origin: "" as never }, "output");
      return { kind: "stream", type: event, text: `*Stream[${event.text}]` };
    }
    case "json": case "jsonOrSse": {
      const type = models.typeOf(response.type, "output");
      return type.kind === "struct" ? { kind: "pointer", type, text: `*${type.text}` } : { kind: "value", type, text: type.text };
    }
  }
}

/** The services, their methods and the params structs. */
export function emitResources(kit: GoKit, models: GoModels, root: GoRoot): GoResources {
  const model = kit.ctx.model;
  const files: SourceFile[] = [];
  const methods: GoMethod[] = [];
  const services: GoService[] = [];
  const needs = { pager: false, stream: false, compact: false };
  const operation = rt("Operation", "type");
  const stream = root.name("Stream");
  const option = root.option;
  const taken = new Set<string>();

  // Services in model order: each resource node with a Go symbol, then any other service an operation names.
  const order: { field: string; type: string; doc?: string; keys: OperationKey[] }[] = [];
  const byField = new Map<string, (typeof order)[number]>();
  const visit = (node: typeof model.resources): void => {
    const go = node.symbols.go;
    if (go && !byField.has(go.name)) {
      const row = { field: go.name, type: node.classes.go, ...(node.doc ? { doc: node.doc } : {}), keys: [] as OperationKey[] };
      byField.set(go.name, row);
      order.push(row);
    }
    node.children.forEach(visit);
  };
  visit(model.resources);
  for (const contract of model.operations.values()) {
    const path = contract.names.go?.path;
    if (!path || !kit.ctx.descriptors.has(contract.key)) continue;
    const field = path.length > 1 ? path[0]! : "";
    let row = byField.get(field);
    if (!row) {
      row = { field: field || "Default", type: `${field || "Default"}Service`, keys: [] };
      byField.set(field, row);
      order.push(row);
    }
    row.keys.push(contract.key);
  }

  // Each service's methods first, then the deprecated aliases other services' operations left on it, so an
  // alias never takes the name of a method of its own service.
  const built: { row: (typeof order)[number]; file: SourceFile; module: string; members: Scope; parts: Part[] }[] = [];
  const pending: ForeignAlias[] = [];
  for (const row of order) {
    if (!row.keys.length) continue;
    const stem = serviceFile(row.field, taken);
    const module = rootModule(stem);
    const file = new SourceFile({ path: `${GO_ROOT}/${stem}.go`, module, writer: kit.writer, pkg: kit.pkg });
    const serviceSym = kit.scope.declare(row.type, module, "type", `service ${row.field}`);
    services.push({ field: row.field, type: serviceSym, ...(row.doc ? { doc: row.doc } : {}) });
    const members = new Scope(`${row.type} methods`);
    const parts: Part[] = [
      lines([
        `// ${row.type} groups the ${row.field} operations. Reach it as Client.${row.field}.`,
        ...(sentence(row.doc) ? ["//", ...sentence(row.doc)!.split("\n").map((line) => `// ${line}`)] : []),
        goStruct(row.type, [{ name: "client", type: code`*${root.client}` }]),
      ]),
    ];
    for (const key of row.keys) {
      const contract = model.operations.get(key)!;
      const descriptor = kit.ctx.descriptors.get(key)!;
      const method = buildMethod(kit, models, root, { contract, descriptor, service: row.field, serviceType: row.type, module, members, operation, stream, option, needs });
      methods.push(method.method);
      parts.push(...method.parts);
      pending.push(...method.aliases);
    }
    built.push({ row, file, module, members, parts });
  }
  for (const alias of pending) {
    const holder = built.find((entry) => entry.row.field === alias.service);
    if (!holder || holder.members.has(alias.name)) continue;
    holder.members.declare(alias.name, holder.module, "value", `${alias.key} alias`);
    holder.parts.push(alias.part(holder.row.type));
  }
  for (const { file, parts } of built) {
    file.add(join(parts, "\n\n"));
    files.push(file);
  }
  return { files, methods, services, needs };
}

/** A deprecated alias that sits on a service: its name, and its method for that service's receiver type. */
interface ForeignAlias {
  readonly key: OperationKey;
  readonly service: string;
  readonly name: string;
  readonly part: (serviceType: string) => Part;
}

interface BuildInput {
  readonly contract: OperationContract;
  readonly descriptor: OperationDescriptorData;
  readonly service: string;
  readonly serviceType: string;
  readonly module: string;
  readonly members: Scope;
  readonly operation: Sym;
  readonly stream: Sym;
  readonly option: Sym;
  readonly needs: { pager: boolean; stream: boolean; compact: boolean };
}

function buildMethod(kit: GoKit, models: GoModels, root: GoRoot, input: BuildInput): { method: GoMethod; parts: Part[]; aliases: ForeignAlias[] } {
  const { contract, descriptor, service, serviceType, module, members, operation, stream, option, needs } = input;
  const goPath = contract.names.go!.path;
  const name = goPath.at(-1)!;
  members.declare(name, module, "value", contract.key);
  const op = kit.scope.declare(`op${goExported(words(contract.canonical.full)) || "Operation"}`, module, "value", `descriptor of ${contract.key}`);

  const pathArgs = contract.fields.filter((field) => field.in === "path").map((field) => {
    const declared = models.typeOf(field.type, "input");
    const type: GoType = declared.kind === "scalar" || declared.kind === "enum" ? declared : { expr: "string", text: "string", kind: "scalar", scalar: "string" };
    return { wire: field.wire, local: field.symbols.go?.name ?? "value", type };
  });

  let body: GoMethod["body"];
  if (contract.body && descriptor.body) {
    const encoding = descriptor.body.encoding;
    const optional = !contract.body.required;
    let type = models.typeOf(contract.body.type, "input");
    if (encoding === "bytes") type = { expr: STD.reader, text: "io.Reader", kind: "any" };
    else if (encoding === "text") type = { expr: "string", text: "string", kind: "scalar", scalar: "string" };
    const byValue = type.kind === "slice" || type.kind === "map" || type.kind === "any" || type.kind === "union" || encoding === "text";
    const pointer = optional && !byValue;
    body = { type, text: pointer ? `*${type.text}` : type.text, optional, encoding };
  }

  const paramRows = contract.fields.filter((field): field is WireField & { in: "query" | "header" | "cookie" } => field.in === "query" || field.in === "header" || field.in === "cookie");
  let params: GoMethod["params"];
  const extra: Part[] = [];
  if (paramRows.length) {
    const sym = kit.scope.declare(`${service}${name}Params`, module, "type", `params of ${contract.key}`);
    const tags = new Set<string>();
    const fields: GoParamField[] = paramRows.map((field) => {
      const type = models.typeOf(field.type, "input");
      const spelled = models.fieldType(type, field.required, models.nullable(field.type));
      let tag = goTagName(field.wire) ? field.wire : field.symbols.go?.name ?? field.wire;
      if (tags.has(tag)) tag = `${field.in}.${tag}`;
      tags.add(tag);
      return { location: field.in, wire: field.wire, name: field.symbols.go?.name ?? "Value", tag, type, wrap: spelled.wrap, required: field.required };
    });
    const byValue = paramRows.some((field) => field.required);
    params = { sym, byValue, fields };
    const structFields: GoStructField[] = paramRows.map((field, position) => {
      const row = fields[position]!;
      const spelled = models.fieldType(row.type, field.required, models.nullable(field.type));
      const text = sentence(field.doc);
      const doc: DocBlock = {
        ...(text ? { summary: text } : {}),
        ...(field.deprecated ? { deprecated: plainProse(field.deprecated) || true } : {}),
      };
      return { name: row.name, type: spelled.expr, tag: `json:"${row.tag}${spelled.omit ? `,${spelled.omit}` : ""}"`, ...(text || field.deprecated ? { doc } : {}) };
    });
    const where = byValue ? "nil optional fields are left out" : "every field is optional";
    extra.push(lines([`// ${sym.name} holds the parameters of ${serviceType}.${name}; ${where}.`, goStruct(sym.name, structFields)]));
    if (splitParams(fields)) {
      needs.compact = true;
      const receiver = byValue ? `p ${sym.name}` : `p *${sym.name}`;
      const groups = (["query", "header", "cookie"] as const).flatMap((location) => {
        const rows = fields.filter((field) => field.location === location);
        if (!rows.length) return [];
        const key = location === "query" ? "Query" : location === "header" ? "Header" : "Cookie";
        return [code`${key}: ${root.compact}(map[string]any{${join(rows.map((row) => `${kit.writer.string(row.wire)}: p.${row.name}`), ", ")}})`];
      });
      const input = rt("Input", "type");
      extra.push(code`// input places each parameter in its location.\nfunc (${receiver}) input() ${input} {\n${byValue ? "" : code`\tif p == nil {\n\t\treturn ${input}{}\n\t}\n`}\treturn ${input}{${join(groups, ", ")}}\n}`);
    }
  }

  const result = resultOf(models, contract);
  const args: Part[] = [code`ctx ${STD.context}`, ...pathArgs.map((arg) => code`${arg.local} ${arg.type.expr}`)];
  if (body) args.push(code`body ${body.text.startsWith("*") ? "*" : ""}${body.type.expr}`);
  if (params) args.push(code`params ${params.byValue ? "" : "*"}${params.sym}`);
  args.push(code`opts ...${option}`);
  const signature = join(args, ", ");
  const callArgs = ["ctx", ...pathArgs.map((arg) => arg.local), ...(body ? ["body"] : []), ...(params ? ["params"] : []), "opts..."].join(", ");

  // The one runtime input of the call.
  const split = params ? splitParams(params.fields) : false;
  const literal: Part[] = [];
  if (pathArgs.length) literal.push(`Path: []any{${pathArgs.map((arg) => arg.local).join(", ")}}`);
  if (params && !split) {
    const locations = new Set(params.fields.map((field) => field.location));
    if (locations.has("query")) literal.push("Query: params");
  }
  if (body) literal.push("Body: body");
  const inputType = rt("Input", "type");
  const prelude: Part[] = [];
  let inputExpr: Part;
  if (split) {
    prelude.push("\tr := params.input()\n");
    const sets = [...(pathArgs.length ? [`r.Path = []any{${pathArgs.map((arg) => arg.local).join(", ")}}`] : []), ...(body ? ["r.Body = body"] : [])];
    for (const set of sets) prelude.push(`\t${set}\n`);
    inputExpr = "r";
  } else {
    inputExpr = code`${inputType}{${join(literal, ", ")}}`;
  }

  const route = { method: contract.route.method.toUpperCase(), path: contract.route.path };
  const summary = contract.prose.summary ?? contract.prose.description;
  const doc: DocBlock = {
    ...symbolDoc(name, summary, `calls ${route.method} ${route.path}.`, contract.prose.summary ? sentence(contract.prose.description) : undefined),
    ...(contract.deprecation ? { deprecated: plainProse(contract.deprecation.message) || true } : {}),
  };
  const receiver = `func (s *${serviceType})`;
  const call = (outExpr: string): Code => code`${root.call}(ctx, s.client, ${op}, ${inputExpr}, ${outExpr}, opts)`;
  let bodyLines: Part;
  let returns: Part;
  switch (result.kind) {
    case "none":
      returns = "error";
      bodyLines = code`${prelude}\treturn ${call("nil")}`;
      break;
    case "pointer":
      returns = code`(*${result.type!.expr}, error)`;
      bodyLines = code`${prelude}\treturn ${root.callPointer}[${result.type!.expr}](ctx, s.client, ${op}, ${inputExpr}, opts)`;
      break;
    case "value":
      returns = code`(${result.type!.expr}, error)`;
      bodyLines = code`${prelude}\treturn ${root.callValue}[${result.type!.expr}](ctx, s.client, ${op}, ${inputExpr}, opts)`;
      break;
    case "bytes":
      returns = code`(${STD.readCloser}, error)`;
      bodyLines = code`${prelude}\treturn ${root.callValue}[${STD.readCloser}](ctx, s.client, ${op}, ${inputExpr}, opts)`;
      break;
    case "text":
      returns = "(string, error)";
      bodyLines = code`${prelude}\treturn ${root.callValue}[string](ctx, s.client, ${op}, ${inputExpr}, opts)`;
      break;
    case "stream":
      needs.stream = true;
      returns = code`(*${stream}[${result.type!.expr}], error)`;
      bodyLines = code`${prelude}\treturn ${root.openStream}[${result.type!.expr}](ctx, s.client, ${op}, ${inputExpr}, opts)`;
      break;
  }
  const parts: Part[] = [...extra];
  parts.push(kit.writer.descriptor(op.name, descriptor, operation));
  parts.push(lines([kit.writer.doc(doc), code`${receiver} ${name}(${signature}) ${returns} {\n${bodyLines}\n}`]));

  let streaming: GoMethod["streaming"];
  if (contract.response.kind === "jsonOrSse") {
    const streamName = `${name}Streaming`;
    members.declare(streamName, module, "value", `${contract.key} stream`);
    const event = contract.response.event ? models.typeOf(contract.response.event, "output") : { expr: "any", text: "any", kind: "any" as const };
    needs.stream = true;
    streaming = { name: streamName, event };
    parts.push(code`// ${streamName} is ${name} with the answer streamed as events.\n${receiver} ${streamName}(${signature}) (*${stream}[${event.expr}], error) {\n${prelude}\treturn ${root.openStream}[${event.expr}](ctx, s.client, ${op}, ${inputExpr}, opts)\n}`);
  }

  let pager: GoMethod["pager"];
  const pagerPath = contract.page?.symbols.go?.path;
  // The pager decodes its own items from each page, so it does not need a typed result: a list whose answer the
  // spec leaves undeclared still gets the pager the model plans, with items of type any.
  if (contract.page && pagerPath && descriptor.page) {
    const pagerName = pagerPath.at(-1)!;
    members.declare(pagerName, module, "value", `${contract.key} pager`);
    const item = contract.page.item ? models.typeOf(contract.page.item, "output") : { expr: "any", text: "any", kind: "any" as const };
    needs.pager = true;
    pager = { name: pagerName, item };
    parts.push(code`// ${pagerName} walks every ${item.text} of ${name}, fetching pages as the loop needs them.\n${receiver} ${pagerName}(${signature}) ${STD.seq2}[${item.expr}, error] {\n${prelude}\treturn ${root.paginate}[${item.expr}](ctx, s.client, ${op}, ${inputExpr}, opts)\n}`);
  }

  // A deprecated alias (decision 4): the old name on the service that held it warns once per client, then calls
  // this method through the client's service field. emitResources places it after that service's own methods.
  const aliases: ForeignAlias[] = [];
  for (const alias of contract.names.go?.aliases ?? []) {
    if (alias.length !== 2) continue;
    const [aliasService, old] = alias as [string, string];
    const oldName = `${aliasService}.${old}`;
    const newName = `${service}.${name}`;
    aliases.push({
      key: contract.key,
      service: aliasService,
      name: old,
      part: (aliasType) => code`// ${old} is the old name of ${newName}.\n//\n// Deprecated: use ${newName}.\nfunc (s *${aliasType}) ${old}(${signature}) ${returns} {\n\ts.client.runtime.WarnRenamed(ctx, ${op}, ${kit.writer.string(oldName)}, ${kit.writer.string(newName)}, opts...)\n\treturn s.client.${service}.${name}(${callArgs})\n}`,
    });
  }

  const binding: GoBinding = {
    kind: "go",
    service,
    method: name,
    pathArgs: pathArgs.map((arg) => ({ wire: arg.wire, scalar: arg.type.scalar ?? "string" })),
    ...(body ? { body: { type: body.text, optional: body.optional, encoding: body.encoding === "form" || body.encoding === "multipart" ? body.encoding : "json" } } : {}),
    ...(params ? { params: { type: params.sym.name, byValue: params.byValue } } : {}),
    ...(pager ? { pager: pager.name } : {}),
  };
  const emitted: EmittedSymbol = { key: contract.key, path: [...goPath], ...(pager ? { pager: [...pagerPath!] } : {}), binding };
  const method: GoMethod = {
    key: contract.key, contract, descriptor, service, name, op, pathArgs,
    ...(body ? { body } : {}), ...(params ? { params } : {}), result,
    ...(streaming ? { streaming } : {}), ...(pager ? { pager } : {}), binding, emitted,
  };
  return { method, parts, aliases };
}

/** The query fields go through Input.Query as the struct itself; any header or cookie field, or a tag that is not the wire name, needs the split. */
function splitParams(fields: readonly GoParamField[]): boolean {
  return fields.some((field) => field.location !== "query" || field.tag !== field.wire);
}
