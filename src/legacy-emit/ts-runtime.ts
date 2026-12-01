import { type ApiIR, type Operation, type Resource, operationsOf } from "../ir.js";
import { kitValidationTables, qualifiesForValidation, tsValidationSource } from "../kit-validate.js";
import { FORM_MARSHAL_TS } from "../formbody.js";
import { jsIdent } from "../ident.js";
import { asObject, CURSOR_ENVELOPES, CURSOR_KEYS, ENVELOPE_SKIP, LOOSE_ROW_KEYS, NESTED_CURSOR_KEYS } from "../schema.js";
import type { ExampleHints } from "../example-synth.js";
import type { DocsLookup } from "./shared.js";
import { type GenerateStyle, resolveStyle } from "../kit/options.js";
import { TS_UNSAFE_EXPR, IDEMPOTENCY_HEADER_JSON, logicalErrorDiscriminator, statusSeg, pascalTypeName, type Hoist, newTypeRegistry, takeTypeName, uniqueIdent, lockDocsFor, tsWireArgs, hasStreamOps, sentAuthRequirements } from "./shared.js";
import type { SurfaceNamespacePlan } from "./plan.js";
import { PAGER_DEPRECATED, authOf, credentialNames, groupSurfaceEntries } from "./shared.js";
import type { EmittedSymbol, EmittedSymbols } from "../client/bind.js";
import { legacyAliases, legacyChain, legacyKeyOf, legacyMember, legacyPageable, legacyPager, legacyRawId, legacyRawPager, legacyRow, type LegacyNames } from "./adapter.js";
import { tsType, emitTsTypes, tsListItemType, tsProp, tsOpContract, tsContractReturn, tsPagesWalker, type TsExampleContext, tsSurfaceDoc, hasPaginatedOps, tsListAll, tsQueryType, emitParamTypes, TS_MODULE_MARK, type TsSdkBrand, tsResponseKind, tsSseItemType } from "./ts.js";

export function generateTsSdkMarked(api: ApiIR, planned: LegacyNames, style: GenerateStyle | undefined, lock: DocsLookup | undefined, brand: TsSdkBrand, hints?: ExampleHints, emitted?: EmittedSymbols[]): string {
  const resolved = resolveStyle(style);
  const sanitize = planned.sanitize;
  const surfacePlan = planned.surface;
  const className = planned.model.identity.clientClass.ts;
  const typeAliases = new Map(planned.types.ts);
  const aliasOf = (op: Operation): string => legacyMember(planned, op, "ts").method;
  const methodOf = (op: Operation): string => legacyRawId(planned, op, "ts");
  const rawPagerOf = (op: Operation) => {
    const found = legacyRawPager(planned, op, "ts");
    if (!found) throw new Error(`surface plan has no pager for ${op.method.toUpperCase()} ${op.path}`);
    return found;
  };
  const pagerOf = (op: Operation): string => {
    const found = legacyPager(planned, op, "ts");
    if (!found) throw new Error(`surface plan has no namespace pager for ${op.method.toUpperCase()} ${op.path}`);
    return found;
  };
  const stream = hasStreamOps(api);
  const declaredAuthSchemes = api.authSchemes ?? {};
  const fallbackAuthName = "$default";
  const compiledAuthSchemes = Object.keys(declaredAuthSchemes).length
    ? declaredAuthSchemes
    : authOf(api).kind === "none"
      ? {}
      : { [fallbackAuthName]: authOf(api) };
  const streamUsed = new Set(planned.raw.ts.values());
  const streamIds = new Map<Operation, string>();
  const streamManagerIds = new Map<Operation, string>();
  for (const resource of api.resources) {
    for (const op of resource.operations) {
      if (!op.stream) continue;
      const base = methodOf(op);
      streamManagerIds.set(op, uniqueIdent(`${base}Stream`, streamUsed));
      streamIds.set(op, uniqueIdent(`${base}Iterator`, streamUsed));
    }
  }
  const paramUsed = new Set<string>([
    ...typeAliases.values(),
    ...surfacePlan.operations.map((row) => row.semantic.ts.resourceClass),
    "RequestOptions", "ApiError", className, "T",
  ]);
  const reg = newTypeRegistry(paramUsed);
  // Rendered first so a component's nested shapes claim their names before any operation does.
  const schemaTypes = emitTsTypes(api, typeAliases, reg);
  const paramTypes = reg.types;
  const queryByOp = new Map<string, string>();
  const bodyByOp = new Map<string, string>();
  const opCacheKey = (resource: Resource, op: Operation) => `${resource.name}\0${op.method}\0${op.path}\0${op.id}`;
  const rememberType = (name: string, inline: string): string => {
    const ident = takeTypeName(reg, name);
    paramTypes.set(ident, inline);
    return ident;
  };
  // The surface namespace plus the method alias, because that pair is unique by construction
  // while the resource name is not. A stranger reading `client.transfers.create` reads the
  // same words back off `TransfersCreateBody`.
  const opRoot = (op: Operation, alias: string) => `${pascalTypeName(legacyMember(planned, op, "ts").namespace)}${pascalTypeName(alias)}`;
  const hoistFor = (op: Operation, alias: string, suffix: string): Hoist => ({ name: `${opRoot(op, alias)}${suffix}`, reg });
  const namedQuery = (resource: Resource, op: Operation, alias: string): string | undefined => {
    if (!op.queryParams.length) return undefined;
    const key = opCacheKey(resource, op);
    const hit = queryByOp.get(key);
    if (hit) return hit;
    const ident = rememberType(
      `${opRoot(op, alias)}Params`,
      tsQueryType(op.queryParams, sanitize, typeAliases, { name: opRoot(op, alias), reg }),
    );
    queryByOp.set(key, ident);
    return ident;
  };
  const namedBody = (resource: Resource, op: Operation, alias: string): string | undefined => {
    if (!op.body) return undefined;
    const input = op.bodyEncoding === "multipart"
      ? { binaryType: "UploadValue", schemas: api.schemas }
      : undefined;
    const rendered = tsType(op.body, typeAliases, false, hoistFor(op, alias, "Body"), input);
    if (!rendered.trim().startsWith("{")) return rendered;
    const key = opCacheKey(resource, op);
    const hit = bodyByOp.get(key);
    if (hit) return hit;
    const ident = rememberType(`${opRoot(op, alias)}Body`, rendered);
    bodyByOp.set(key, ident);
    return ident;
  };
  const namedResponse = (op: Operation, alias: string): string | undefined =>
    op.stream ? undefined : tsType(op.success, typeAliases, false, hoistFor(op, alias, "Response"));
  // ApiError.body is unknown because one class serves every operation. This is the name a
  // caller casts it to, and it is where the spec's error schemas finally land.
  const namedError = (op: Operation, alias: string): string | undefined => {
    const declared = Object.entries(op.errorBodies ?? {});
    if (!declared.length) return undefined;
    const root = `${opRoot(op, alias)}Error`;
    const rendered = declared.map(([code, schema]) => tsType(schema, typeAliases, false, { name: `${root}${statusSeg(code)}`, reg }));
    return rememberType(root, [...new Set(rendered)].join(" | "));
  };
  const namedFor = (resource: Resource, op: Operation, alias: string) => ({
    query: namedQuery(resource, op, alias),
    body: namedBody(resource, op, alias),
    response: namedResponse(op, alias),
    hoist: hoistFor(op, alias, ""),
  });
  const errorNames = new Map<string, string | undefined>();
  const errorTypeFor = (resource: Resource, op: Operation, alias: string): string | undefined => {
    const key = opCacheKey(resource, op);
    if (!errorNames.has(key)) errorNames.set(key, namedError(op, alias));
    return errorNames.get(key);
  };
  const coreName = takeTypeName(reg, `${className.replace(/Client$/, "") || className}Core`);
  const operationsName = takeTypeName(reg, `${className}Operations`);
  const helpersName = takeTypeName(reg, `${className}Helpers`);
  const memberAccess = (name: string): string => /^[A-Za-z_$][\w$]*$/.test(name) ? `.${name}` : `[${JSON.stringify(name)}]`;
  const escapeRe = (raw: string): string => raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const defaultAuthJson = JSON.stringify(sentAuthRequirements(api, compiledAuthSchemes));
  const requestCall = (op: Operation, contract: ReturnType<typeof tsOpContract>, generic: string, owned: boolean): string => {
    // Each value fills one segment: the tag encodes it, so "x/../other" cannot leave the segment.
    const pathExpr = op.path.replace(/\{([^}]+)\}/g, (_, name: string) => `\${${contract.pathNameMap.get(name) ?? (sanitize ? jsIdent(name) : name)}}`);
    const wire = tsWireArgs(op);
    const auth = JSON.stringify(sentAuthRequirements(api, compiledAuthSchemes, op));
    const disc = op.graphql ? undefined : logicalErrorDiscriminator(op.success, api.schemas);
    const accept = op.stream ? (owned ? op.successMediaType ?? "text/event-stream" : "text/event-stream") : op.successMediaType;
    // Only what differs from the default is written, so a resource file reads as the request it sends.
    const fields = [
      `method: ${JSON.stringify(op.method.toUpperCase())}`,
      contract.pathNames.length ? `path: urlPath\`${pathExpr}\`` : `path: ${JSON.stringify(op.path)}`,
      ...(op.body ? ["body"] : []),
      ...(wire.query === "undefined" ? [] : [wire.query === "query" ? "query" : `query: ${wire.query}`]),
      ...(wire.headers === "undefined" ? [] : [wire.headers === "headers" ? "headers" : `headers: ${wire.headers}`]),
      ...(op.cookieParams.length ? ["cookies"] : []),
      ...(op.idempotent ? ["idempotent: true"] : []),
      ...(op.bodyEncoding === "form" || op.bodyEncoding === "multipart" ? [`bodyEncoding: ${JSON.stringify(op.bodyEncoding)}`] : []),
      ...(accept ? [`accept: ${JSON.stringify(accept)}`] : []),
      ...(disc && !owned ? [`logicalError: ${JSON.stringify(disc)}`] : []),
      ...(op.graphql ? [`graphql: { query: GRAPHQL_DOCUMENTS[${JSON.stringify(op.id)}], field: ${JSON.stringify(op.graphql.field)} }`] : []),
      // Written only when the operation departs from the API's default requirement.
      ...(auth === defaultAuthJson ? [] : [`auth: ${auth}`]),
      ...(owned ? ["raw: true"] : []),
      ...(!owned && tsResponseKind(op) === "json" && qualifiesForValidation(op) ? [`check: ${JSON.stringify(op.id)}`] : []),
      "opts",
    ];
    return `this._client.execute<${generic}>({ ${fields.join(", ")} })`;
  };
  /** The flat operation-id names the client keeps for the CLI, the MCP module and older callers. */
  const compat: Array<{ name: string; type: string; bind: string }> = [];
  /** Pagers and stream helpers under their flat names. On the client only, never under raw. */
  const helpers: Array<{ name: string; type: string; bind: string }> = [];
  const surfaceGroups = groupSurfaceEntries(planned, api, "ts", resolved.conventionalOrder);
  // The pager members each namespace exposes, named exactly as the resource modules
  // below name them, so a pager's TSDoc example calls a member that exists (#95).
  const pagerMembers = new Map<Operation, { primary: string; deprecated: string }>();
  for (const [ns, rows] of surfaceGroups) {
    const lists = rows.filter(({ op }) => legacyPageable(planned, op));
    const single = lists.length === 1;
    for (const list of lists) {
      const primary = pagerOf(list.op);
      pagerMembers.set(list.op, {
        primary: `${jsIdent(ns)}.${primary}`,
        // Only a namespace with one list keeps the buffered form; otherwise it is the client method.
        deprecated: single ? `${jsIdent(ns)}.${PAGER_DEPRECATED.js}` : rawPagerOf(list.op).deprecated,
      });
    }
  }
  const exampleContext: Omit<TsExampleContext, "resource"> = {
    api,
    ...(hints ? { hints } : {}),
    // The primary chain, so a nested operation's example is the call its owner reads first (orders.items.list).
    names: (_resource, op) => ({ ...legacyRow(planned, op).semantic.ts, chain: legacyMember(planned, op, "ts").path }),
    pager: (op) => pagerMembers.get(op),
  };
  const docsFor = (resource: Resource): TsExampleContext => ({ ...exampleContext, resource });
  const namespacePlans = surfacePlan.namespaces ?? [];
  const namespaceByResource = new Map(namespacePlans.map((row) => [row.ts.resource, row]));
  const childNamespaces = (ns: string): SurfaceNamespacePlan[] =>
    (namespaceByResource.get(jsIdent(ns))?.children ?? []).flatMap((child) => namespaceByResource.get(child) ?? []);
  // Namespaces that hold children and no operation of their own.
  const holderNamespaces = namespacePlans.filter((row) => !row.hasOperations);
  // A child namespace is its own resource module. The parent holds an instance over the
  // same core, set in the constructor: a prototype getter would run under bindMethods, and
  // a resource module that imported the client class would pull every resource into a bundle.
  const tsChildFields = (ns: string): string[] =>
    childNamespaces(ns).map((child) => `  /** \`${child.path.join(".")}\` operations. */\n  readonly ${tsProp(child.ts.accessor)}: ${child.ts.resourceClass};`);
  const tsChildInits = (ns: string): string =>
    childNamespaces(ns).map((child) => `this${memberAccess(child.ts.accessor)} = new ${child.ts.resourceClass}(client); `).join("");
  const resourceFiles = new Set<string>();
  const moduleFile = (nsId: string): string => {
    let file = nsId.replace(/([a-z0-9])([A-Z])/g, "$1-$2").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase() || "resource";
    for (let n = 2; resourceFiles.has(file); n += 1) file = `${file.replace(/-\d+$/, "")}-${n}`;
    resourceFiles.add(file);
    return file;
  };
  // What this emitter wrote, for bind: each resource method and its pager, by the chain the client reaches it through.
  const tsEmitted = new Map<Operation, EmittedSymbol>();
  const tsAliases = legacyAliases(planned, "ts");
  const resourceModules: Array<{ ns: string; classId: string; file: string; source: string }> = surfaceGroups.map(([ns, rows]) => {
    const classId = legacyRow(planned, rows[0]!.op).semantic.ts.resourceClass;
    const nsId = jsIdent(ns);
    const chain = legacyChain(surfacePlan, nsId, "ts");
    const handle = `this.${nsId}`;
    const lists = rows.filter(({ op }) => legacyPageable(planned, op));
    const single = lists.length === 1;
    const usedPagerNames = new Set<string>();
    const pagers = new Map<Operation, { primary: string; all: string; pages: string; args: string; names: string; item: string }>();
    // The page walker is a new member, so it may not take a name an operation already has.
    const memberNames = new Set(rows.map((row) => aliasOf(row.op)));
    for (const list of lists) {
      const alias = aliasOf(list.op);
      const queryType = namedQuery(list.resource, list.op, alias);
      const bodyType = namedBody(list.resource, list.op, alias);
      const inBody = list.op.pagination?.location === "body";
      const bodyObject = inBody ? asObject(list.op.body ?? { kind: "any" }, api.schemas) : undefined;
      const queryRequired = list.op.queryParams.some((param) => param.required);
      const optional = inBody ? (bodyObject?.required.length || queryRequired ? "" : "?") : (queryRequired ? "" : "?");
      const primary = pagerOf(list.op);
      usedPagerNames.add(primary);
      const all = single ? PAGER_DEPRECATED.js : uniqueIdent(`${primary}All`, usedPagerNames);
      let pagesName = single ? "pages" : `${primary}Pages`;
      while (memberNames.has(pagesName) || usedPagerNames.has(pagesName)) pagesName = `${pagesName}_`;
      usedPagerNames.add(pagesName);
      pagers.set(list.op, {
        primary,
        all,
        pages: pagesName,
        args: inBody
          ? `body${optional}: ${bodyType ?? "Record<string, unknown>"}${queryType ? `, query${queryRequired ? "" : "?"}: ${queryType}` : ""}, opts?: RequestOptions`
          : queryType ? `query${optional}: ${queryType}, opts?: RequestOptions` : "opts?: RequestOptions",
        names: inBody ? `body${queryType ? ", query" : ""}, opts` : queryType ? "query, opts" : "opts",
        item: tsListItemType(list.op, api, typeAliases, hoistFor(list.op, alias, "Response")),
      });
    }
    const streams = rows.filter(({ op }) => op.stream);
    const members: string[] = [];
    for (const { resource, op } of rows) {
      const id = methodOf(op);
      const alias = aliasOf(op);
      const contract = tsOpContract(op, planned, typeAliases, namedFor(resource, op, alias));
      const kind = tsResponseKind(op);
      const pager = pagers.get(op);
      // A list call that takes headers or cookies cannot be replayed by the pager, which
      // carries query and body only, so it stays a plain promise.
      const iterable = pager !== undefined && contract.names.join(", ") === pager.names;
      const ret = iterable ? `PagePromise<${contract.ret}, ${pager.item}>` : `APIPromise<${contract.ret}>`;
      const call = requestCall(op, contract, kind === "sse" || kind === "binary" ? "Response" : contract.ret, kind === "binary");
      const expr = kind === "sse"
        ? `${call}.map(async (response) => {
      const events: ${contract.ret} = [];
      for await (const event of readSseStream(response, (id) => { this._client.lastEventId = id; })) events.push(event as ${tsSseItemType(op, typeAliases)});
      return events;
    })`
        : call;
      const body = iterable
        ? `    return pagedPromise(
      () => ${expr},
      () => this${memberAccess(pager.primary)}(${pager.names.replace(/\b(body|query)\b/g, "$1!")}),
      () => this${memberAccess(pager.pages)}(${pager.names.replace(/\b(body|query)\b/g, "$1!")}),
    );`
        : `    return ${expr};`;
      members.push(`${tsSurfaceDoc(resource, alias, op, "  ", resolved, lockDocsFor(op, lock, resolved), errorTypeFor(resource, op, alias), api.schemas, docsFor(resource))}  ${tsProp(alias)}(${contract.params}): ${ret} {
${body}
  }`);
      compat.push({ name: id, type: `${classId}[${JSON.stringify(alias)}]`, bind: `${handle}${memberAccess(alias)}.bind(${handle})` });
      tsEmitted.set(op, { key: legacyKeyOf(planned, op), path: [...chain, alias] });
    }
    for (const list of lists) {
      const pager = pagers.get(list.op)!;
      const alias = aliasOf(list.op);
      const rawPrimary = rawPagerOf(list.op).primary;
      const rawAll = rawPagerOf(list.op).deprecated;
      const listId = methodOf(list.op);
      let text = tsListAll(list.op, api, planned, typeAliases, list.resource.name, namedQuery(list.resource, list.op, alias), namedBody(list.resource, list.op, alias), resolved, lock, hoistFor(list.op, alias, "Response"), exampleContext)
        .replace(new RegExp(`\\b${escapeRe(rawAll)}\\(`, "g"), `${pager.all}(`)
        .replace(new RegExp(`\\b${escapeRe(rawPrimary)}\\(`, "g"), `${pager.primary}(`)
        .replace(new RegExp(`this\\.${escapeRe(listId)}\\(`, "g"), `this${memberAccess(alias)}(`)
        .replaceAll("this.options.", "this._client.options.")
        // The examples must name the namespace and the helper this class really carries.
        .replace(/client\.[A-Za-z_$][\w$]*\.paginate\(/g, `client.${nsId}${memberAccess(pager.primary)}(`)
        .replace(/client\.[A-Za-z_$][\w$]*\.listAll\(/g, `client.${nsId}${memberAccess(pager.all)}(`);
      // The collect-all helper is emitted last. A namespace with several lists exposes
      // only the iterators, as before, so the collector is cut rather than renamed.
      const collector = single ? -1 : text.lastIndexOf("  /**", text.indexOf(`  async ${pager.all}(`));
      if (collector >= 0) text = text.slice(0, collector);
      members.push(tsPagesWalker(text, pager.primary, pager.pages, tsContractReturn(list.op, typeAliases, namedResponse(list.op, alias)), pager.item).replace(/\s+$/, ""));
      helpers.push({ name: rawPrimary, type: `${classId}[${JSON.stringify(pager.primary)}]`, bind: `${handle}${memberAccess(pager.primary)}.bind(${handle})` });
      const entry = tsEmitted.get(list.op);
      if (entry) tsEmitted.set(list.op, { ...entry, pager: [...chain, pager.primary] });
      if (single) helpers.push({ name: rawAll, type: `${classId}[${JSON.stringify(pager.all)}]`, bind: `${handle}${memberAccess(pager.all)}.bind(${handle})` });
    }
    for (const streamRow of streams) {
      const op = streamRow.op;
      const alias = aliasOf(op);
      const contract = tsOpContract(op, planned, typeAliases, namedFor(streamRow.resource, op, alias));
      const streamName = streams.length === 1 ? "stream" : `${alias}Stream`;
      const iterateName = streams.length === 1 ? "iterate" : `${alias}Iterate`;
      const item = tsSseItemType(op, typeAliases);
      members.push(`  /** Open the event stream. The caller owns it: iterate it, then close() or break. */
  async ${tsProp(streamName)}(${contract.params}): Promise<SSEStream<${item}>> {
    const response = await ${requestCall(op, contract, "Response", true)};
    const contentType = response.headers.get("content-type") ?? "";
    if (!contentType.toLowerCase().includes("text/event-stream")) {
      void response.body?.cancel().catch(() => {});
      throw new ResponseDecodeError(response.status, { error: "expected text/event-stream" }, Object.fromEntries(response.headers.entries()), requestIdFrom(response.headers));
    }
    return new SSEStream<${item}>(response, (id) => { this._client.lastEventId = id; }, opts?.signal, opts?.timeout ?? this._client.options.timeout ?? 80_000);
  }

  /** Iterate the events of one call. The stream closes when the loop ends or breaks. */
  async *${tsProp(iterateName)}(${contract.params}): AsyncIterable<${item}> {
    const stream = await this${memberAccess(streamName)}(${contract.names.join(", ")});
    try { yield* stream; } finally { await stream.close(); }
  }`);
      helpers.push({ name: streamManagerIds.get(op)!, type: `${classId}[${JSON.stringify(streamName)}]`, bind: `${handle}${memberAccess(streamName)}.bind(${handle})` });
      helpers.push({ name: streamIds.get(op)!, type: `${classId}[${JSON.stringify(iterateName)}]`, bind: `${handle}${memberAccess(iterateName)}.bind(${handle})` });
    }
    // Deprecated flat aliases (design-pr3 decision 4): a member on this namespace that forwards to a nested
    // operation below it, so code written against the flat names keeps working for one major.
    const taken = new Set([...rows.map((row) => aliasOf(row.op)), ...usedPagerNames, "client", "_client"]);
    for (const alias of tsAliases.get(nsId) ?? []) {
      const below = legacyChain(surfacePlan, alias.target.namespace, "ts");
      if (below.length <= chain.length || below.slice(0, chain.length).join("\0") !== chain.join("\0") || taken.has(alias.member)) continue;
      taken.add(alias.member);
      const targetClass = legacyRow(planned, alias.op).semantic.ts.resourceClass;
      const method = JSON.stringify(alias.target.method);
      members.push(`  /** @deprecated Use \`client.${[...below, alias.target.method].join(".")}\`. The flat name stays for one major. */
  ${tsProp(alias.member)}(...args: Parameters<${targetClass}[${method}]>): ReturnType<${targetClass}[${method}]> {
    return this${below.slice(chain.length).map(memberAccess).join("")}${memberAccess(alias.target.method)}(...args);
  }`);
    }
    const childFields = tsChildFields(ns);
    return {
      ns: nsId,
      classId,
      file: moduleFile(nsId),
      source: `/** \`client.${nsId}\`: ${rows.length} operation${rows.length === 1 ? "" : "s"}. */
export class ${classId} {
  private readonly _client: ${coreName};
${childFields.length ? `${childFields.join("\n")}\n` : ""}  constructor(client: ${coreName}) { this._client = client; ${tsChildInits(ns)}bindMethods(this); }

${members.join("\n\n")}
}

`,
    };
  }).concat(holderNamespaces.map((holder) => ({
    ns: holder.ts.resource,
    classId: holder.ts.resourceClass,
    file: moduleFile(holder.ts.resource),
    // Holds child namespaces and no operation of its own, so it keeps no core either.
    source: `/** \`client.${holder.ts.resource}\`: groups ${childNamespaces(holder.ts.resource).map((child) => child.path.join(".")).join(", ")}. */
export class ${holder.ts.resourceClass} {
${tsChildFields(holder.ts.resource).join("\n")}
  constructor(client: ${coreName}) { ${tsChildInits(holder.ts.resource)}}
}

`,
  })));
  const resourceClassDefs = resourceModules.map((row) => `${TS_MODULE_MARK}resources/${row.file}.ts\n${row.source}`).join("");
  const validationTables = kitValidationTables(api);
  const validationHelper = validationTables ? tsValidationSource(validationTables) : "";
  const clientClassDef = `/** Every operation under its operation id. \`client.raw\` and the client itself both carry these. */
export interface ${operationsName} {
${compat.map((row) => `  ${tsProp(row.name)}: ${row.type};`).join("\n")}
}

${helpers.length ? `/** Pagers and stream helpers under their operation-id names. */
export interface ${helpersName} {
${helpers.map((row) => `  ${tsProp(row.name)}: ${row.type};`).join("\n")}
}

` : ""}export interface ${className} extends ${operationsName}${helpers.length ? `, ${helpersName}` : ""} {}

/** The ${api.name} client: one field per resource, over ${coreName}. */
export class ${className} extends ${coreName} {
${resourceModules.map((row) => `  readonly ${row.ns}: ${row.classId};`).join("\n")}
  /** Operations by their exact operation id, for wire-level integrations. */
  readonly raw: ${operationsName};
  constructor(options: ClientOptions = {}) {
    super(options);
${validationHelper ? "    this.responseValidator = validateOperationResponse;\n" : ""}${resourceModules.map((row) => `    this.${row.ns} = new ${row.classId}(this);`).join("\n")}
    this.raw = {
${compat.map((row) => `      ${tsProp(row.name)}: ${row.bind},`).join("\n")}
    };
    Object.assign(this, this.raw${helpers.length ? `, {
${helpers.map((row) => `      ${tsProp(row.name)}: ${row.bind},`).join("\n")}
    }` : ""});
  }
}
`;

  const sseHelper = stream
    ? `async function* readSseStream(response: Response, onId: (id: string) => void, onReader?: (reader: ReadableStreamDefaultReader<Uint8Array>) => void): AsyncGenerator<unknown> {
  const body = response.body;
  if (!body) return;
  const reader = body.getReader();
  onReader?.(reader);
  const decoder = new TextDecoder();
  let pending = "";
  let data: string[] = [];
  let eventId: string | undefined;
  const parse = (raw: string): unknown => {
    try { return JSON.parse(raw); } catch { return raw; }
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (value) pending += decoder.decode(value, { stream: true });
      if (done) pending += decoder.decode();
      let cut = pending.indexOf("\\n");
      while (cut >= 0) {
        const line = pending.slice(0, cut).replace(/\\r$/, "");
        pending = pending.slice(cut + 1);
        if (line === "") {
          const raw = data.join("\\n");
          data = [];
          if (raw && raw !== "[DONE]") {
            // Committed at dispatch, as EventSource does, so a resume asks for what comes after.
            if (eventId !== undefined) onId(eventId);
            yield parse(raw);
          }
          eventId = undefined;
        } else if (line.startsWith("data:")) {
          data.push(line.slice(5).replace(/^ /, ""));
        } else if (line.startsWith("id:")) {
          eventId = line.slice(3).trim();
        }
        cut = pending.indexOf("\\n");
      }
      if (done) break;
    }
    const tail = data.join("\\n");
    if (tail && tail !== "[DONE]") {
      if (eventId !== undefined) onId(eventId);
      yield parse(tail);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export interface SSEStream<T = unknown> extends AsyncIterable<T> {}

/** A live SSE response owned by one call. Breaks and aborts close the body. */
export class SSEStream<T = unknown> {
  readonly response: Response;
  lastEventId?: string;
  private reader?: ReadableStreamDefaultReader<Uint8Array>;
  private readonly iterator: AsyncGenerator<unknown>;
  private readonly signal?: AbortSignal;
  private readonly timeout: number;
  private readonly onAbort: () => void;
  private closed = false;
  constructor(response: Response, onId: (id: string) => void, signal?: AbortSignal, timeout = 80_000) {
    this.response = response;
    this.signal = signal;
    this.timeout = timeout;
    this.iterator = readSseStream(response, (id) => { this.lastEventId = id; onId(id); }, (reader) => { this.reader = reader; });
    this.onAbort = () => {
      const cancelled = this.reader ? this.reader.cancel() : this.response.body?.cancel();
      if (cancelled) void cancelled.catch(() => {});
    };
    if (signal?.aborted) this.onAbort();
    else signal?.addEventListener("abort", this.onAbort, { once: true });
    // Defined here, and typed by the interface above, so the emitted declaration names the iterator once.
    Object.defineProperty(this, Symbol.asyncIterator, { value: () => this });
  }
  async next(): Promise<IteratorResult<T>> {
    if (this.signal?.aborted) throw new RequestAbortedError(this.signal.reason);
    if (this.closed) return { done: true, value: undefined as T };
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onReadAbort: (() => void) | undefined;
    try {
      const timed = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => { reject(new TimeoutError(new Error("stream read timed out"))); }, this.timeout);
      });
      const aborted = new Promise<never>((_resolve, reject) => {
        onReadAbort = () => reject(new RequestAbortedError(this.signal?.reason));
        this.signal?.addEventListener("abort", onReadAbort, { once: true });
      });
      const result = await Promise.race([this.iterator.next(), timed, aborted]) as IteratorResult<T>;
      if (this.signal?.aborted) throw new RequestAbortedError(this.signal.reason);
      return result;
    } catch (cause) {
      await this.close();
      if (cause instanceof ApiError) throw cause;
      if (this.signal?.aborted) throw new RequestAbortedError(this.signal.reason ?? cause);
      if (cause instanceof SyntaxError) {
        throw new ResponseDecodeError(this.response.status, { error: "invalid SSE event data" }, Object.fromEntries(this.response.headers.entries()), requestIdFrom(this.response.headers), cause);
      }
      throw new ApiConnectionError(cause);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      if (onReadAbort) this.signal?.removeEventListener("abort", onReadAbort);
    }
  }
  async return(): Promise<IteratorResult<T>> {
    await this.close();
    return { done: true, value: undefined as T };
  }
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.signal?.removeEventListener("abort", this.onAbort);
    if (this.reader) await this.reader.cancel().catch(() => {});
    else await this.response.body?.cancel().catch(() => {});
    await this.iterator.return(undefined).catch(() => {});
  }
}

`
    : "";
  // Only parse JSON when the response says it is JSON. A text/plain or octet-stream 2xx
  // (GitHub /zen, /octocat, raw file bodies) must come back as text, not throw a SyntaxError.
  // A 200 whose declared envelope reports failure (Slack: { ok: false }) is thrown, not returned.
  // The body is read as text first. An empty 2xx body is no body: it resolves to
  // undefined, never to a decode error raised after the server has done the work.
  const logicalReturn = `        const okText = await response.text();
        if (!graphql && okText.trim() === "") return finish(undefined as T);
        const okData = JSON.parse(okText) as unknown;
        if (graphql) {
          const envelope = okData && typeof okData === "object" && !Array.isArray(okData)
            ? okData as { data?: Record<string, unknown> | null; errors?: unknown[] }
            : undefined;
          const errors = envelope?.errors;
          const data = envelope?.data;
          const value = data && typeof data === "object" && !Array.isArray(data)
            ? data[graphql.field]
            : undefined;
          if (Array.isArray(errors) && errors.length) {
            responseMetadata.graphqlErrors = redactBody(errors) as unknown[];
            throw new GraphqlError(response.status, errors, data, Object.fromEntries(response.headers.entries()), requestId);
          }
          if (value === undefined) {
            throw new GraphqlError(
              response.status,
              [{ message: \`GraphQL response carried neither data for "\${graphql.field}" nor an error\` }],
              data,
              Object.fromEntries(response.headers.entries()),
              requestId,
            );
          }
          return finish(value as T);
        }
        if (logicalError && okData !== null && typeof okData === "object" && (okData as Record<string, unknown>)[logicalError] === false) {
          throw new LogicalError(response.status, okData, Object.fromEntries(response.headers.entries()), requestId);
        }
        return finish(okData as T);`;
  const okBody = stream || operationsOf(api).some((op) => tsResponseKind(op) === "binary")
    ? `        const ctype = response.headers.get("content-type") ?? "";
        if (ownedStream) return finish(response as T);
        if ((response.status === 204 || response.status === 205) && graphql) {
          throw new GraphqlError(response.status, [{ message: "GraphQL response was empty" }], undefined, Object.fromEntries(response.headers.entries()), requestId);
        }
        if (response.status === 204 || response.status === 205) return finish(undefined as T);
        if (ctype.includes("text/event-stream")) return finish(response as T);
        if (!graphql && ctype && !/\\bjson\\b/i.test(ctype)) return finish(await response.text() as T);
${logicalReturn}`
    : `        if ((response.status === 204 || response.status === 205) && graphql) {
          throw new GraphqlError(response.status, [{ message: "GraphQL response was empty" }], undefined, Object.fromEntries(response.headers.entries()), requestId);
        }
        if (response.status === 204 || response.status === 205) return finish(undefined as T);
        const ctype = response.headers.get("content-type") ?? "";
        if (!graphql && ctype && !/\\bjson\\b/i.test(ctype)) return finish(await response.text() as T);
${logicalReturn}`;

  const cursorHelper = hasPaginatedOps(api, planned)
    ? `function looseNext(page: unknown): string | number | undefined {
  if (!page || typeof page !== "object") return undefined;
  const rec = page as Record<string, unknown>;
  const obj = (value: unknown): Record<string, unknown> =>
    value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const read = (from: Record<string, unknown>, keys: readonly string[]): string | number | undefined => {
    for (const key of keys) {
      const value = from[key];
      if (typeof value === "string" && value) return value;
      if (typeof value === "number" && Number.isFinite(value)) return value;
    }
    return undefined;
  };
  const top = read(rec, ${JSON.stringify(CURSOR_KEYS)});
  if (top !== undefined) return top;
  // A nested next is a cursor. A top-level next is usually a link.
  for (const envelope of ${JSON.stringify(CURSOR_ENVELOPES)}) {
    const nested = read(obj(obj(envelope ? rec[envelope] : rec).pagination), ${JSON.stringify(NESTED_CURSOR_KEYS)});
    if (nested !== undefined) return nested;
  }
  return undefined;
}

function continuationQuery(
  next: unknown,
  baseUrl: string,
  path: string,
  currentQuery: Record<string, unknown>,
): Record<string, string | string[]> | undefined {
  if (typeof next !== "string" || !next) return undefined;
  const lower = next.toLowerCase();
  const isReference = lower.startsWith("http://") || lower.startsWith("https://") ||
    next.startsWith("/") || next.startsWith("?") || next.startsWith("./") || next.startsWith("../") ||
    next.includes("?") || next.includes("/");
  if (!isReference) return undefined;
  const root = baseUrl.endsWith("/") ? baseUrl.slice(0, -1) : baseUrl;
  const expected = new URL(root + (path.startsWith("/") ? path : "/" + path));
  for (const [key, value] of Object.entries(currentQuery)) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) for (const item of value) expected.searchParams.append(key, String(item));
    else expected.searchParams.set(key, String(value));
  }
  const linked = new URL(next, expected);
  if (linked.origin !== expected.origin || linked.pathname !== expected.pathname) return undefined;
  const out: Record<string, string | string[]> = {};
  for (const [key, value] of linked.searchParams) {
    const prior = out[key];
    out[key] = prior === undefined ? value : Array.isArray(prior) ? [...prior, value] : [prior, value];
  }
  return out;
}

function paginationPageKey(value: unknown): string {
  if (value === undefined) return "undefined";
  if (Array.isArray(value)) return "[" + value.map(paginationPageKey).join(",") + "]";
  if (value && typeof value === "object") {
    return "{" + Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([key, item]) => JSON.stringify(key) + ":" + paginationPageKey(item))
      .join(",") + "}";
  }
  return JSON.stringify(value) ?? "undefined";
}

/**
 * The continuation of a page that says \`has_more: true\` and carries no cursor field
 * (Resend, Stripe, OpenAI lists): the last row's id, or a \`last_id\` beside the rows.
 * Only an after-style parameter takes an id, which the generator decides. Ending the
 * walk here would drop every remaining row without a word, so this throws instead.
 */
function hasMoreNext(page: unknown, rows: readonly unknown[], byLastId: boolean): string | number | undefined {
  if (!page || typeof page !== "object" || Array.isArray(page)) return undefined;
  const rec = page as Record<string, unknown>;
  if (rec.has_more !== true && rec.hasMore !== true) return undefined;
  if (byLastId) {
    const last = rows[rows.length - 1];
    const id = last && typeof last === "object" && !Array.isArray(last) ? (last as Record<string, unknown>).id : undefined;
    if ((typeof id === "string" && id) || (typeof id === "number" && Number.isFinite(id))) return id;
    for (const key of ["last_id", "lastId"]) {
      const value = rec[key];
      if (typeof value === "string" && value) return value;
    }
  }
  throw new Error(byLastId
    ? "pagination: the page says has_more but carries no cursor and its last row has no id to continue after"
    : "pagination: the page says has_more but carries no cursor to continue with");
}

`
    : "";

  // The pager's rows read for an undeclared itemsPath. The keys are the harness
  // itemsFromPage fallback (LOOSE_ROW_KEYS), so both readers count one page the
  // same way. Emitted only when a pager actually reads "$".
  const rowsHelper = api.resources.some((resource) =>
    resource.operations.some((op) => legacyPageable(planned, op) && (op.pagination?.itemsPath ?? "$") === "$"))
    ? `function looseRows(page: unknown, strict = false): unknown[] {
  if (Array.isArray(page)) return page;
  if (!page || typeof page !== "object") return [];
  const rec = page as Record<string, unknown>;
  for (const key of ${JSON.stringify(LOOSE_ROW_KEYS)}) {
    const rows = rec[key];
    if (Array.isArray(rows)) return rows;
  }
  // One array-valued field outside the error/meta envelope keys is unambiguously the rows.
  const skip = ${JSON.stringify([...ENVELOPE_SKIP])};
  const arrays = Object.entries(rec).filter(([key, value]) => !skip.includes(key) && Array.isArray(value));
  const only = arrays.length === 1 ? arrays[0] : undefined;
  if (only) return only[1] as unknown[];
  // A paginated page whose rows cannot be located must not read as an empty API. A page with no field at all
  // (an answer with no body, as a spec with no response schema gives) holds no rows.
  if (strict && Object.keys(rec).length > 0) throw new Error("cannot locate rows in page; keys were [" + Object.keys(rec).join(", ") + "]");
  return [];
}

`
    : "";

  // The request method always references formBodyPairs (the body-encoding switch),
  // so the helper is emitted unconditionally, not gated on a form op existing.
  const formHelper = `${FORM_MARSHAL_TS}\n\n`;

  const gqlOps = operationsOf(api).filter((op) => op.graphql);
  const gqlDocs = gqlOps.length
    ? `const GRAPHQL_DOCUMENTS: Record<string, string> = ${JSON.stringify(Object.fromEntries(gqlOps.map((op) => [op.id, op.graphql?.document ?? ""])), null, 2)};\n\n`
    : "";

  const mark = (module: string, source: string): string => source ? `${TS_MODULE_MARK}${module}\n${source}` : "";
  emitted?.push({ target: "ts", operations: [...tsEmitted.values()] });
  return `${mark("types.ts", `${schemaTypes}${emitParamTypes(paramTypes)}`)}${mark("core/sse.ts", sseHelper)}${mark("core/form.ts", formHelper)}${mark("core/graphql.ts", gqlDocs)}${mark("core/pagination.ts", `${cursorHelper}${rowsHelper}`)}${mark("core/validation.ts", validationHelper ? `${validationHelper}/** Check one operation's decoded response against its schema. The full client installs this. */
function validateOperationResponse(operationId: string, value: unknown): void {
  validateResponse(RESPONSE_SCHEMAS[operationId] ?? { kind: "any" }, value);
}

` : "")}${TS_MODULE_MARK}core/options.ts
export type Fetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export interface TransportContext {
  /** Zero-based attempt number. A transport may use this for tracing, never for replay policy. */
  attempt: number;
}

export interface Transport {
  send(request: Request, context: TransportContext): Promise<Response>;
}

export type BearerAuth = { kind: "bearer"; token: string };
export type ApiKeyAuth = { kind: "apiKey"; value: string };
export type BasicAuth = { kind: "basic"; username: string; password?: string };
export type AuthCredential = BearerAuth | ApiKeyAuth | BasicAuth;
export interface AuthContext { readonly attempt: number; readonly signal: AbortSignal }
export type AuthProvider = AuthCredential | ((context: AuthContext) => AuthCredential | Promise<AuthCredential>);
export type AuthSchemeSpec = { kind: "none" | "bearer" | "basic" | "apiKey"; in?: "header" | "query" | "cookie"; name?: string; scheme?: string };
export type AuthRequirementSpec = { schemes: Array<{ name: string; scopes: string[] }> };

const AUTH_SCHEMES: Record<string, AuthSchemeSpec> = ${JSON.stringify(compiledAuthSchemes)};
const LEGACY_AUTH_SCHEME = ${JSON.stringify(api.authRequirements?.[0]?.schemes[0]?.name ?? Object.keys(compiledAuthSchemes).sort()[0] ?? "")};
const AUTH_QUERY_NAMES: Set<string> = new Set<string>(${JSON.stringify(Object.values(compiledAuthSchemes)
    .filter((scheme) => scheme.kind === "apiKey" && scheme.in === "query" && scheme.name)
    .map((scheme) => scheme.name as string))});
const DEFAULT_BASE_URL = ${JSON.stringify(api.baseUrl)};
const DEFAULT_AUTH_REQUIREMENTS: AuthRequirementSpec[] = ${JSON.stringify(api.authRequirements ?? (Object.keys(compiledAuthSchemes).length ? [{ schemes: [{ name: Object.keys(compiledAuthSchemes).sort()[0]!, scopes: [] }] }] : []))};

/** The version of this package. */
export const VERSION = ${JSON.stringify(brand.version)};
const USER_AGENT = ${JSON.stringify(`${brand.packageName}/${brand.version}`)};
const API_KEY_ENV = ${JSON.stringify(brand.tokenEnv)};
const BASE_URL_ENV = ${JSON.stringify(brand.baseUrlEnv)};

function envValue(name: string): string | undefined {
  const runtime = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
  return runtime?.env?.[name] || undefined;
}

function defaultBaseUrl(): string {
  return envValue(BASE_URL_ENV) ?? DEFAULT_BASE_URL;
}

export interface RetryContext {
  attempt: number;
  response?: Response;
  error?: unknown;
  retryAfter?: number;
}

export interface RetryPolicy {
  /** Delay before the next attempt. Return a non-negative number of milliseconds. */
  backoff?(context: RetryContext): number;
  /** Injectable clock boundary for deterministic tests. */
  sleep?(milliseconds: number, signal?: AbortSignal): Promise<void>;
  /** Optional wall-clock retry budget, including Retry-After sleeps. */
  maxElapsedTime?: number;
}

export interface ClientOptions {
  /** Explicit override. Defaults to ${brand.baseUrlEnv}, then the first server URL the API declares. */
  baseUrl?: string;
  /** The API credential. Defaults to ${brand.tokenEnv}. Sent the way the API's default auth scheme asks. */
  apiKey?: string;
  /** Same credential as apiKey, kept for callers that already pass token. */
  token?: string;
  /** One provider for a single-scheme API, or providers keyed by OpenAPI security scheme name. */
  auth?: AuthProvider | Record<string, AuthProvider>;
  maxRetries?: number;
  timeout?: number;
  validate?: boolean;
  /** Headers sent on every request. A per-request header of the same name wins. */
  headers?: Record<string, string>;
  /** Query parameters sent on every request. A per-request value of the same name wins. */
  defaultQuery?: Record<string, string | number | boolean | undefined>;
  fetch?: Fetch;
  transport?: Transport;
  retryPolicy?: RetryPolicy;
}

${TS_MODULE_MARK}core/api-promise.ts
export interface APIResponse<T> {
  readonly data: T;
  /** Untouched clone of the final response. */
  readonly response: Response;
  readonly requestId?: string;
}

interface APIResponseHandle<T> {
  readonly response: Response;
  readonly requestId?: string;
  readonly ownedStream: boolean;
  readonly prepareRaw: () => Promise<void>;
  readonly data: () => Promise<T>;
}

export class APIPromise<T> extends Promise<T> {
  private readonly handlePromise: Promise<APIResponseHandle<T>>;
  private readonly resultPromise: Promise<APIResponse<T>>;
  private readonly startResult: () => void;
  constructor(handlePromise: Promise<APIResponseHandle<T>>) {
    let startResult = () => {};
    const gate = new Promise<void>((resolve) => { startResult = resolve; });
    const resultPromise = gate.then(() => handlePromise.then(async (handle) => Object.freeze({
      data: await handle.data(),
      response: handle.ownedStream ? handle.response : handle.response.clone(),
      requestId: handle.requestId,
    })));
    super((resolve, reject) => { void resultPromise.then((result) => resolve(result.data), reject); });
    this.handlePromise = handlePromise;
    this.resultPromise = resultPromise;
    this.startResult = startResult;
  }
  private result(): Promise<APIResponse<T>> {
    this.startResult();
    return this.resultPromise;
  }
  then<TResult1 = T, TResult2 = never>(
    onfulfilled?: ((value: T) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): Promise<TResult1 | TResult2> {
    this.startResult();
    return super.then(onfulfilled, onrejected);
  }
  catch<TResult = never>(onrejected?: ((reason: unknown) => TResult | PromiseLike<TResult>) | null): Promise<T | TResult> {
    return this.then(undefined, onrejected);
  }
  finally(onfinally?: (() => void) | null): Promise<T> {
    return this.then((value) => value).finally(onfinally ?? undefined);
  }
  /** The pending transport result. Used by list calls to defer the first request. */
  _handle(): Promise<APIResponseHandle<T>> {
    return this.handlePromise;
  }
  withResponse(): Promise<APIResponse<T>> {
    const result = this.result().then((value) => Object.freeze({ ...value, response: value.response.clone() }));
    // withResponse() is the observed branch. Mark the Promise subclass branch as
    // handled too so one shared rejection does not surface as an unhandled twin.
    void this.catch(() => undefined);
    return result;
  }
  asResponse(): Promise<Response> {
    return this.handlePromise.then(async (handle) => {
      // REST raw access transfers body ownership at headers and deliberately skips
      // parsing. GraphQL must parse first because a non-empty errors array fails on
      // every surface, including asResponse(). Neither path issues another request.
      await handle.prepareRaw();
      return handle.ownedStream ? handle.response : handle.response.clone();
    });
  }
  map<U>(transform: (value: T) => U | Promise<U>): APIPromise<U> {
    return new APIPromise(this.handlePromise.then((handle) => Object.freeze({
      ...handle,
      data: async () => transform(await handle.data()),
    })));
  }
}

Object.defineProperty(APIPromise, Symbol.species, { configurable: true, value: Promise });

/** One page of a list call: the response body as the API sent it, and the rows read from it. */
export interface ListPage<T, Item> {
  /** The whole response body, so a cursor or a total the API sends is still in reach. */
  readonly data: T;
  /** The rows of this page. */
  readonly items: Item[];
}

/**
 * A list call. Await it for the first page, iterate it with for await for every row
 * across pages, or walk it one page at a time with pages(). Nothing is sent until one of
 * those happens, and iterating never fetches a page twice.
 */
export class PagePromise<T, Item> extends APIPromise<T> {
  private readonly iteratePages: () => AsyncIterable<ListPage<T, Item>>;
  constructor(handlePromise: Promise<APIResponseHandle<T>>, iterate: () => AsyncIterable<Item>, pages: () => AsyncIterable<ListPage<T, Item>>) {
    super(handlePromise);
    this.iteratePages = pages;
    // Defined here, and typed by the interface below, so the emitted declaration names the iterator once.
    Object.defineProperty(this, Symbol.asyncIterator, { value: () => iterate()[Symbol.asyncIterator]() });
  }

  /** Every page, one request each, fetched as the loop asks for it. Break to stop paying for pages. */
  pages(): AsyncIterable<ListPage<T, Item>> {
    return this.iteratePages();
  }
}

export interface PagePromise<T, Item> extends AsyncIterable<Item> {}

function pagedPromise<T, Item>(start: () => APIPromise<T>, iterate: () => AsyncIterable<Item>, pages: () => AsyncIterable<ListPage<T, Item>>): PagePromise<T, Item> {
  let started: Promise<APIResponseHandle<T>> | undefined;
  const run = (): Promise<APIResponseHandle<T>> => (started ??= start()._handle());
  const lazy = {
    then: (ok?: ((value: APIResponseHandle<T>) => unknown) | null, fail?: ((reason: unknown) => unknown) | null) => run().then(ok, fail),
    catch: (fail?: ((reason: unknown) => unknown) | null) => run().catch(fail),
    finally: (done?: (() => void) | null) => run().finally(done),
    [Symbol.toStringTag]: "Promise",
  };
  return new PagePromise<T, Item>(lazy as unknown as Promise<APIResponseHandle<T>>, iterate, pages);
}

${TS_MODULE_MARK}core/options.ts
export interface RequestOptions {
  maxRetries?: number;
  /** Milliseconds for one attempt, body read included. */
  timeout?: number;
  signal?: AbortSignal;
  /** Sent as the idempotency key on an unsafe call, and reused on every retry of it. */
  idempotencyKey?: string;
  lastEventId?: string;
  maxElapsedTime?: number;
  /** Extra headers for this request. undefined removes a default header. */
  headers?: Record<string, string | undefined>;
  /** Extra query parameters for this request. */
  query?: Record<string, string | number | boolean | undefined>;
}

/** One request, as a generated resource method describes it. */
export interface RequestSpec {
  method: string;
  path: string;
  body?: unknown;
  query?: object;
  headers?: Record<string, string | number | boolean | undefined>;
  cookies?: Record<string, string | number | boolean | undefined>;
  /** The API says a repeat is safe, so a failure may be retried without an idempotency key. */
  idempotent?: boolean;
  bodyEncoding?: "form" | "multipart";
  accept?: string;
  /** Field of a 200 envelope that reports failure when false. */
  logicalError?: string;
  graphql?: { query: string; field: string };
  /** Security alternatives the operation accepts. Absent means the API's default; empty means no credential is needed. */
  auth?: AuthRequirementSpec[];
  /** Operation id whose response schema the decoded value is checked against when validate is on. */
  check?: string;
  /** Hand the Response to the caller untouched: binary bodies and event streams. */
  raw?: boolean;
  opts?: RequestOptions;
}

/** Build a request path. Each value fills exactly one segment: its slashes are encoded, so it cannot address another endpoint. */
function urlPath(parts: TemplateStringsArray, ...values: Array<string | number | boolean>): string {
  // An empty segment changes the route: get("") would read the collection, delete_("")
  // would delete it. Refused before anything is sent, like a dot segment.
  for (const value of values as unknown[]) {
    if (value === undefined || value === null || value === "") throw new TypeError("path parameter cannot be empty, null or undefined");
  }
  return parts.reduce((out, part, index) => out + part + (index < values.length ? encodeURIComponent(String(values[index])) : ""), "");
}

/** Methods keep working when pulled off the resource, as in const { list } = client.items. */
function bindMethods(target: object): void {
  const proto = Object.getPrototypeOf(target) as Record<string, unknown>;
  for (const name of Object.getOwnPropertyNames(proto)) {
    const member = proto[name];
    if (name !== "constructor" && typeof member === "function") {
      Object.defineProperty(target, name, { value: (member as (...args: unknown[]) => unknown).bind(target), writable: true, configurable: true });
    }
  }
}

${TS_MODULE_MARK}core/errors.ts
/** Response headers that carry a request id, in the order they are tried. */
const REQUEST_ID_HEADERS = ["x-request-id", "request-id", "x-amzn-requestid", "x-amz-request-id", "x-correlation-id", "cf-ray"];

function requestIdFrom(headers: Headers): string | undefined {
  for (const name of REQUEST_ID_HEADERS) {
    const value = headers.get(name);
    if (value) return value;
  }
  return undefined;
}

/** Shared by every copy of this package, so an error from the CJS build is still recognised by the ESM one. */
const ERROR_BRAND = Symbol.for(${JSON.stringify(`${brand.packageName}.error`)});

function errorCode(body: unknown): string | undefined {
  if (!body || typeof body !== "object") return undefined;
  const rec = body as Record<string, unknown>;
  const nested = rec.error && typeof rec.error === "object" ? rec.error as Record<string, unknown> : rec;
  const value = nested.code ?? rec.code;
  return typeof value === "string" ? value : undefined;
}

function errorParam(body: unknown): string | undefined {
  if (!body || typeof body !== "object") return undefined;
  const rec = body as Record<string, unknown>;
  const nested = rec.error && typeof rec.error === "object" ? rec.error as Record<string, unknown> : rec;
  const value = nested.param ?? rec.param;
  return typeof value === "string" ? value : undefined;
}

const SENSITIVE_HEADER_NAMES: Set<string> = new Set<string>(${JSON.stringify(credentialNames(api).headers)});
const SENSITIVE_QUERY_NAMES: Set<string> = new Set<string>(${JSON.stringify(credentialNames(api).query)});
const ALWAYS_SENSITIVE_HEADER_NAMES: Set<string> = new Set(["authorization", "proxy-authorization", "cookie", "set-cookie"]);

function credentialLike(name: string): boolean {
  const compact = name.toLowerCase().replace(/[-_]/g, "");
  return compact === "password" || compact === "privatekey" || compact.endsWith("secret") || compact.endsWith("key") || compact.includes("token") || compact.includes("credential") || compact.endsWith("signature");
}

function bodyCredentialLike(name: string): boolean {
  const compact = name.toLowerCase().replace(/[-_]/g, "");
  return credentialLike(name) || compact === "password" || compact.endsWith("secret") || compact === "privatekey";
}

function redactHeaders(headers: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(headers).map(([key, value]) => [
    key,
    ALWAYS_SENSITIVE_HEADER_NAMES.has(key.toLowerCase()) || SENSITIVE_HEADER_NAMES.has(key.toLowerCase()) || credentialLike(key) ? "[REDACTED]" : value,
  ]));
}

function redactUrl(url: URL, pathTemplate?: string): string {
  const copy = new URL(url.toString());
  if (pathTemplate) {
    const actual = copy.pathname.split("/");
    const template = pathTemplate.split("/");
    const start = actual.length - template.length;
    for (let index = 0; index < template.length; index += 1) {
      const match = /^\\{([^}]+)\\}$/.exec(template[index] ?? "");
      const actualIndex = start + index;
      if (!match || actualIndex < 0 || !credentialLike(match[1]!)) continue;
      actual[actualIndex] = "[REDACTED]";
    }
    copy.pathname = actual.join("/");
  }
  for (const key of [...copy.searchParams.keys()]) {
    if (SENSITIVE_QUERY_NAMES.has(key.toLowerCase()) || credentialLike(key)) copy.searchParams.set(key, "[REDACTED]");
  }
  return copy.toString();
}

function redactBody(value: unknown, seen: WeakSet<object> = new WeakSet<object>()): unknown {
  if (value === null || typeof value !== "object") return value;
  if (value instanceof Blob || value instanceof ArrayBuffer || ArrayBuffer.isView(value)) return "[BINARY]";
  if (seen.has(value)) return "[CIRCULAR]";
  seen.add(value);
  if (Array.isArray(value)) return value.map((item) => redactBody(item, seen));
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, item]) => [
    key,
    bodyCredentialLike(key) ? "[REDACTED]" : key === "data" && isUploadValue(value) ? "[BINARY]" : redactBody(item, seen),
  ]));
}

function parseRetryAfter(headers: Record<string, string>): number | undefined {
  const rawMs = headers["retry-after-ms"] ?? headers["Retry-After-Ms"];
  if (rawMs !== undefined && rawMs.trim() !== "") {
    const ms = Number(rawMs);
    if (Number.isFinite(ms) && ms >= 0) return ms;
  }
  const raw = headers["retry-after"] ?? headers["Retry-After"];
  if (!raw) return undefined;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  if (/^[+-]?(?:\\d+\\.?\\d*|\\.\\d+)$/.test(raw.trim())) return undefined;
  const when = Date.parse(raw);
  return Number.isFinite(when) ? Math.max(0, when - Date.now()) : undefined;
}

function apiErrorMessage(status: number, body: unknown, requestId?: string): string {
  const record = body && typeof body === "object" ? body as Record<string, unknown> : undefined;
  const nested = record?.error && typeof record.error === "object" ? record.error as Record<string, unknown> : undefined;
  const candidate = nested?.message ?? record?.message ?? (typeof record?.error === "string" ? record.error : undefined);
  const detail = typeof candidate === "string" ? candidate.replace(/\\s+/g, " ").trim().slice(0, 512) : undefined;
  return [String(status), requestId, detail].filter(Boolean).join(" ");
}

export class ApiError extends Error {
  readonly status!: number;
  readonly body: unknown;
  readonly headers!: Record<string, string>;
  readonly code?: string;
  readonly type?: string;
  readonly requestId?: string;
  constructor(status: number, body: unknown, headers: Record<string, string> = {}, requestId?: string, code?: string, type?: string, cause?: unknown) {
    super(apiErrorMessage(status, redactBody(body), requestId));
    Object.assign(this, { name: "ApiError", status, body: redactBody(body), headers: redactHeaders(headers), requestId, code: code ?? errorCode(body), type });
    if (cause !== undefined) (this as Error & { cause?: unknown }).cause = cause;
    const lineage: string[] = [];
    for (let proto = Object.getPrototypeOf(this) as { constructor: { name: string } } | null; proto && proto !== Error.prototype; proto = Object.getPrototypeOf(proto) as typeof proto) lineage.push(proto.constructor.name);
    Object.defineProperty(this, ERROR_BRAND, { value: lineage });
  }
  /**
   * True when sending the same call again could succeed: connection failure, timeout, 408,
   * 409, 429 or 5xx. A server that answered \`x-should-retry\` decides, as it did for the retry.
   */
  get retryable(): boolean {
    const advice = this.headers?.["x-should-retry"];
    if (advice === "true") return true;
    if (advice === "false") return false;
    if (this.status === 0) return this.type === "timeout" || this.type === "connection_error";
    return this.status === 408 || this.status === 409 || this.status === 429 || this.status >= 500;
  }
  /**
   * Like instanceof, but also true for an error thrown by another copy of this package
   * (the CJS build next to the ESM one, or two installed versions).
   */
  static isInstance<T>(this: { readonly prototype: T; readonly name: string }, value: unknown): value is T {
    if (value instanceof (this as unknown as abstract new () => object)) return true;
    const lineage = value && typeof value === "object" ? (value as Record<symbol, unknown>)[ERROR_BRAND] : undefined;
    return Array.isArray(lineage) && lineage.includes(this.name);
  }
  toJSON(): { name: string; message: string; status: number; code?: string; type?: string; requestId?: string; retryable: boolean; body: unknown } {
    return { name: this.name, message: this.message, status: this.status, code: this.code, type: this.type, requestId: this.requestId, retryable: this.retryable, body: this.body };
  }
}

export class AuthenticationError extends ApiError {
  readonly type = "authentication_error";
}

export class AuthProviderError extends ApiError {
  readonly type = "auth_provider_error";
  constructor(message: string, cause?: unknown) {
    super(0, { error: message }, {}, undefined, undefined, "auth_provider_error", cause);
    this.name = "AuthProviderError";
    this.message = message;
  }
}

export class ForbiddenError extends ApiError {
  readonly type = "permission_error";
}

export class RateLimitError extends ApiError {
  readonly type = "rate_limit_error";
  retryAfter?: number;
}

export class BadRequestError extends ApiError {
  readonly type: string = "invalid_request";
  param?: string;
}

export class UnprocessableEntityError extends BadRequestError {
  readonly type = "unprocessable_entity";
}

export class TimeoutError extends ApiError {
  readonly type = "timeout";
  readonly aborted = false;
  constructor(cause?: unknown) {
    super(0, { error: "timeout" }, {}, undefined, undefined, "timeout", cause);
    this.name = "TimeoutError";
  }
}

export class RequestAbortedError extends ApiError {
  readonly type = "request_aborted";
  readonly aborted = true;
  constructor(cause?: unknown) {
    super(0, { error: "request aborted" }, {}, undefined, undefined, "request_aborted", cause);
    this.name = "RequestAbortedError";
  }
}

export class ApiConnectionError extends ApiError {
  readonly type = "connection_error";
  constructor(cause?: unknown) {
    super(0, { error: "connection failed" }, {}, undefined, undefined, "connection_error", cause);
    this.name = "ApiConnectionError";
  }
}

export class InternalServerError extends ApiError {
  readonly type = "server_error";
}

export class ResponseDecodeError extends ApiError {
  readonly type = "response_decode_error";
  constructor(status: number, body: unknown, headers: Record<string, string>, requestId?: string, cause?: unknown) {
    super(status, body, headers, requestId, undefined, "response_decode_error", cause);
    this.name = "ResponseDecodeError";
  }
}

export class NotFoundError extends ApiError {
  readonly type = "not_found";
}

export class ConflictError extends ApiError {
  readonly type = "conflict";
}

/** HTTP was 200 but the declared response envelope reported failure (e.g. { ok: false }). */
export class LogicalError extends ApiError {
  readonly type = "logical_error";
  constructor(status: number, body: unknown, headers: Record<string, string> = {}, requestId?: string) {
    super(status, body, headers, requestId, errorCode(body), "logical_error");
    this.name = "LogicalError";
  }
}

export class GraphqlError extends ApiError {
  readonly type = "graphql_error";
  readonly errors: unknown[];
  readonly partialData: unknown;
  constructor(status: number, errors: unknown[], partialData: unknown, headers: Record<string, string> = {}, requestId?: string) {
    super(status, { errors }, headers, requestId, undefined, "graphql_error");
    this.name = "GraphqlError";
    this.errors = redactBody(errors) as unknown[];
    this.partialData = redactBody(partialData);
  }
}

function errorFromStatus(status: number, body: unknown, requestId?: string, headers: Record<string, string> = {}): ApiError {
  if (status === 401) {
    const err = new AuthenticationError(status, body, headers, requestId, errorCode(body), "authentication_error");
    err.name = "AuthenticationError";
    return err;
  }
  // 403 is authenticated-but-forbidden. Kept distinct so a retry policy that refreshes the
  // token on 401 does not loop forever on a permission error re-auth cannot fix.
  if (status === 403) {
    const err = new ForbiddenError(status, body, headers, requestId, errorCode(body), "permission_error");
    err.name = "ForbiddenError";
    return err;
  }
  if (status === 429) {
    const err = new RateLimitError(status, body, headers, requestId, errorCode(body), "rate_limit_error");
    err.name = "RateLimitError";
    err.retryAfter = parseRetryAfter(headers);
    return err;
  }
  if (status === 400) {
    const err = new BadRequestError(status, body, headers, requestId, errorCode(body), "invalid_request");
    err.name = "BadRequestError";
    err.param = errorParam(body);
    return err;
  }
  if (status === 422) {
    const err = new UnprocessableEntityError(status, body, headers, requestId, errorCode(body), "unprocessable_entity");
    err.name = "UnprocessableEntityError";
    err.param = errorParam(body);
    return err;
  }
  if (status === 404) {
    const err = new NotFoundError(status, body, headers, requestId, errorCode(body), "not_found");
    err.name = "NotFoundError";
    return err;
  }
  if (status === 409) {
    const err = new ConflictError(status, body, headers, requestId, errorCode(body), "conflict");
    err.name = "ConflictError";
    return err;
  }
  if (status >= 500) {
    const err = new InternalServerError(status, body, headers, requestId, errorCode(body), "server_error");
    err.name = "InternalServerError";
    return err;
  }
  return new ApiError(status, body, headers, requestId);
}

${TS_MODULE_MARK}core/client.ts
/**
 * The transport every resource sends through: auth, retries, timeouts and errors.
 * It knows no operation, so a bundle that imports one resource carries only this and that resource.
 */
export class ${coreName} {
  lastRequest?: { method: string; url: string; headers: Record<string, string>; body?: unknown };
  lastResponse?: { status: number; headers: Record<string, string>; requestId?: string; graphqlErrors?: unknown[] };
  /** Id of the last SSE event yielded. Pass it back as Last-Event-ID to resume. */
  lastEventId?: string;
  readonly options: ClientOptions & { baseUrl: string };
  /**
   * Checks a decoded response against the API's schemas. The full client sets it. A core
   * used on its own leaves it unset, so a bundle of one resource does not carry every schema.
   */
  responseValidator?: (operationId: string, value: unknown) => void;
  constructor(options: ClientOptions = {}) {
    if (options.maxRetries !== undefined && (!Number.isInteger(options.maxRetries) || options.maxRetries < 0)) throw new TypeError("maxRetries must be a non-negative integer");
    if (options.timeout !== undefined && (!Number.isFinite(options.timeout) || options.timeout <= 0)) throw new TypeError("timeout must be a positive number");
    if (options.fetch && options.transport) throw new TypeError("provide fetch or transport, not both");
    // An explicit credential always wins. The environment is read only when the caller passed none.
    const token = options.token ?? options.apiKey ?? (options.auth === undefined ? envValue(API_KEY_ENV) : undefined);
    this.options = { ...options, ...(token === undefined ? {} : { token }), baseUrl: options.baseUrl ?? defaultBaseUrl() };
  }

  /** Release client-owned resources. The fetch transport owns no persistent handle. */
  close(): void {}

  /** Run response validation for one operation when the validate option is on. */
  checkResponse(operationId: string, value: unknown): void {
    if (!this.options.validate) return;
    if (!this.responseValidator) throw new TypeError("validate is on but no response schemas are loaded: use the full client, or set responseValidator");
    this.responseValidator(operationId, value);
  }

  /**
   * A copy of this client with some options replaced. The original is not changed.
   *
   * @example
   * const result = await client.withOptions({ timeout: 10_000 }).call("GET", "/");
   */
  withOptions(options: ClientOptions): this {
    const Self = this.constructor as new (options: ClientOptions) => this;
    const merged: ClientOptions = { ...this.options, ...options };
    // The stored token is the resolved credential, so a new apiKey must replace it.
    if (options.apiKey !== undefined && options.token === undefined) merged.token = options.apiKey;
    // Headers add to the client's own; a header set to undefined is dropped.
    if (options.headers) merged.headers = { ...this.options.headers, ...options.headers };
    // fetch and transport are one choice: setting one replaces the other.
    if (options.transport) delete merged.fetch;
    if (options.fetch) delete merged.transport;
    const next = new Self(merged);
    next.responseValidator ??= this.responseValidator;
    return next;
  }

  /**
   * Call a path the SDK has no method for yet. Auth, retries, timeouts and typed errors all apply.
   *
   * @example
   * const result = await client.call<{ id: string }>("POST", "/v1/new-thing", { body: { name: "a" } });
   */
  call<T = unknown>(method: string, path: string, params: RequestOptions & { body?: unknown } = {}): APIPromise<T> {
    const { body, ...opts } = params;
    const verb = method.toUpperCase();
    return this.request<T>(verb, path, body, undefined, verb === "GET" || verb === "HEAD", undefined, undefined, opts, "", undefined, undefined, undefined, DEFAULT_AUTH_REQUIREMENTS);
  }

  /** Send one request described by name. The generated resources call this. */
  execute<T>(spec: RequestSpec): APIPromise<T> {
    const sent = this.request<T>(spec.method, spec.path, spec.body, spec.query, spec.idempotent ?? false, spec.headers, spec.cookies, spec.opts, spec.bodyEncoding ?? "", spec.accept, spec.logicalError, spec.graphql, spec.auth ?? DEFAULT_AUTH_REQUIREMENTS, spec.raw ?? false);
    const operationId = spec.check;
    if (operationId === undefined) return sent;
    return sent.map((value) => {
      this.checkResponse(operationId, value);
      return value;
    });
  }

  /** The positional request primitive under execute(). Prefer a resource method, or call() for an undeclared path. */
  request<T>(method: string, path: string, body?: unknown, query?: object, retry = false, extraHeaders?: Record<string, string | number | boolean | undefined>, extraCookies?: Record<string, string | number | boolean | undefined>, opts?: RequestOptions, bodyEncoding: "" | "form" | "multipart" = "", accept?: string, logicalError?: string, graphql?: { query: string; field: string }, authRequirements: AuthRequirementSpec[] = [], ownedStream = false): APIPromise<T> {
    return new APIPromise(this.requestResult<T>(method, path, body, query, retry, extraHeaders, extraCookies, opts, bodyEncoding, accept, logicalError, graphql, authRequirements, ownedStream));
  }

  private async resolveCredential(provider: AuthProvider, context: AuthContext, timedOut: () => boolean): Promise<AuthCredential> {
    try {
      if (typeof provider !== "function") return provider;
      const pending = Promise.resolve(provider(context));
      return await new Promise<AuthCredential>((resolve, reject) => {
        const abort = () => reject(timedOut() ? new TimeoutError(context.signal.reason) : new RequestAbortedError(context.signal.reason));
        if (context.signal.aborted) return abort();
        context.signal.addEventListener("abort", abort, { once: true });
        pending.then(
          (credential) => { context.signal.removeEventListener("abort", abort); resolve(credential); },
          (cause) => { context.signal.removeEventListener("abort", abort); reject(cause); },
        );
      });
    } catch (cause) {
      if (cause instanceof TimeoutError || cause instanceof RequestAbortedError) throw cause;
      throw new AuthProviderError("authentication provider failed", cause);
    }
  }

  private legacyCredential(scheme: AuthSchemeSpec): AuthCredential | undefined {
    const token = this.options.token;
    if (!token) return undefined;
    if (scheme.kind === "basic") {
      const cut = token.indexOf(":");
      return cut < 0
        ? { kind: "basic", username: token, password: "" }
        : { kind: "basic", username: token.slice(0, cut), password: token.slice(cut + 1) };
    }
    if (scheme.kind === "apiKey") return { kind: "apiKey", value: token };
    return { kind: "bearer", token };
  }

  private async applyAuth(url: URL, headers: Record<string, string>, requirements: AuthRequirementSpec[], context: AuthContext, timedOut: () => boolean): Promise<void> {
    if (!requirements.length) return;
    const configured = this.options.auth;
    const isCredential = (value: unknown): value is AuthCredential =>
      Boolean(value && typeof value === "object" && ["bearer", "basic", "apiKey"].includes((value as { kind?: unknown }).kind as string));
    const providerMap = configured && typeof configured === "object" && !isCredential(configured)
      ? configured as Record<string, AuthProvider>
      : undefined;
    // An anonymous alternative permits the call without credentials, but must not
    // discard auth the caller explicitly configured: authenticated alternatives run first.
    let anonymousAllowed = false;
    for (const alternative of requirements) {
      if (!alternative.schemes.length) { anonymousAllowed = true; continue; }
      const resolved: Array<{ scheme: AuthSchemeSpec; credential: AuthCredential }> = [];
      let complete = true;
      for (const required of alternative.schemes) {
        const scheme = AUTH_SCHEMES[required.name];
        if (!scheme || scheme.kind === "none") { complete = false; break; }
        const explicit = (scheme.kind === "bearer" || scheme.kind === "basic")
          ? headers.authorization !== undefined
          : scheme.in === "query" && scheme.name
            ? url.searchParams.has(scheme.name)
            : scheme.in === "cookie" && scheme.name
              ? (headers.cookie ?? "").split(";").some((part) => part.trim().startsWith(\`\${scheme.name}=\`))
              : scheme.name
                ? headers[scheme.name.toLowerCase()] !== undefined
                : false;
        if (explicit) continue;
        const provider = providerMap?.[required.name] ?? (
          alternative.schemes.length === 1 && configured && (typeof configured === "function" || isCredential(configured))
            ? configured as AuthProvider
            : undefined
        );
        const credential = provider
          ? await this.resolveCredential(provider, context, timedOut)
          : required.name === LEGACY_AUTH_SCHEME || alternative.schemes.length === 1
            ? this.legacyCredential(scheme)
            : undefined;
        if (!credential || credential.kind !== scheme.kind) { complete = false; break; }
        resolved.push({ scheme, credential });
      }
      if (!complete) continue;
      for (const { scheme, credential } of resolved) {
        if (credential.kind === "bearer" && headers.authorization === undefined) headers.authorization = credential.token.includes(" ") ? credential.token : \`Bearer \${credential.token}\`;
        else if (credential.kind === "basic" && headers.authorization === undefined) headers.authorization = \`Basic \${btoa(\`\${credential.username}:\${credential.password ?? ""}\`)}\`;
        else if (credential.kind === "apiKey" && scheme.in === "query" && scheme.name && !url.searchParams.has(scheme.name)) url.searchParams.set(scheme.name, credential.value);
        else if (credential.kind === "apiKey" && scheme.in === "cookie" && scheme.name) {
          const present = (headers.cookie ?? "").split(";").some((part) => part.trim().startsWith(\`\${scheme.name}=\`));
          if (!present) headers.cookie = [headers.cookie, \`\${scheme.name}=\${credential.value}\`].filter(Boolean).join("; ");
        } else if (credential.kind === "apiKey" && scheme.name && headers[scheme.name.toLowerCase()] === undefined) headers[scheme.name.toLowerCase()] = credential.value;
      }
      return;
    }
    if (anonymousAllowed) return;
    throw new AuthProviderError(\`authentication required; provide auth for one declared security alternative. Pass apiKey to the client or set \${API_KEY_ENV}.\`);
  }

  private async send(url: URL, init: RequestInit, attempt: number): Promise<Response> {
    let current = new URL(url);
    let currentInit = init;
    for (let redirects = 0; redirects <= 5; redirects += 1) {
      const request = new Request(current, { ...currentInit, redirect: "manual" });
      const response = await this.settleOnAbort(this.options.transport
        ? this.options.transport.send(request, { attempt })
        : (this.options.fetch ?? globalThis.fetch)(request), currentInit.signal);
      if (![301, 302, 303, 307, 308].includes(response.status)) return response;
      const location = response.headers.get("location");
      if (!location) return response;
      if (redirects === 5) throw new ApiConnectionError(new Error("too many redirects"));
      const next = new URL(location, current);
      if (next.origin !== current.origin) {
        await response.body?.cancel().catch(() => {});
        throw new ApiConnectionError(new Error("refused cross-origin redirect from authenticated SDK request"));
      }
      for (const name of AUTH_QUERY_NAMES) {
        if (next.searchParams.has(name)) continue;
        for (const value of current.searchParams.getAll(name)) next.searchParams.append(name, value);
      }
      await response.body?.cancel().catch(() => {});
      if (response.status === 303 || ((response.status === 301 || response.status === 302) && currentInit.method === "POST")) {
        currentInit = { ...currentInit, method: "GET", body: undefined };
      }
      current = next;
    }
    throw new ApiConnectionError(new Error("too many redirects"));
  }

  /**
   * Settles when the signal aborts, whatever the fetch or transport does. A Request follows
   * the SDK's signal only through a weak reference, so after a garbage collection a custom
   * fetch that waits on request.signal never hears the timeout, and a transport may ignore
   * the signal outright. A response that arrives after the abort has its body cancelled.
   */
  private settleOnAbort(pending: Promise<Response>, signal: AbortSignal | null | undefined): Promise<Response> {
    if (!signal) return pending;
    return new Promise<Response>((resolve, reject) => {
      const abort = () => {
        reject(signal.reason ?? new Error("request aborted"));
        void pending.then((late) => late.body?.cancel().catch(() => {}), () => {});
      };
      if (signal.aborted) {
        abort();
        return;
      }
      signal.addEventListener("abort", abort, { once: true });
      pending.then(
        (response) => { signal.removeEventListener("abort", abort); resolve(response); },
        (error: unknown) => { signal.removeEventListener("abort", abort); reject(error); },
      );
    });
  }

  private async sleep(milliseconds: number, signal?: AbortSignal): Promise<void> {
    if (!Number.isFinite(milliseconds) || milliseconds < 0) throw new TypeError("retry delay must be a non-negative number");
    if (this.options.retryPolicy?.sleep) return this.options.retryPolicy.sleep(milliseconds, signal);
    if (signal?.aborted) throw new RequestAbortedError(signal.reason);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, milliseconds);
      const abort = () => { clearTimeout(timer); reject(new RequestAbortedError(signal?.reason)); };
      signal?.addEventListener("abort", abort, { once: true });
      if (signal) setTimeout(() => signal.removeEventListener("abort", abort), milliseconds);
    });
  }

  private async requestResult<T>(method: string, path: string, body?: unknown, query?: object, retry = false, extraHeaders?: Record<string, string | number | boolean | undefined>, extraCookies?: Record<string, string | number | boolean | undefined>, opts?: RequestOptions, bodyEncoding: "" | "form" | "multipart" = "", accept?: string, logicalError?: string, graphql?: { query: string; field: string }, authRequirements: AuthRequirementSpec[] = [], ownedStream = false): Promise<APIResponseHandle<T>> {
    // A path parameter must never change the route: "." and ".." segments are refused before anything is sent.
    for (const segment of path.split("?")[0]!.split("/")) {
      const plain = segment.replace(/%2e/gi, ".");
      if (plain === "." || plain === "..") throw new TypeError("path parameter cannot be a dot segment");
    }
    const root = this.options.baseUrl.endsWith("/") ? this.options.baseUrl.slice(0, -1) : this.options.baseUrl;
    const baseUrl = new URL(root + (path.startsWith("/") ? path : \`/\${path}\`));
    const mergedQuery = this.options.defaultQuery || opts?.query ? { ...this.options.defaultQuery, ...query, ...opts?.query } : query;
    if (mergedQuery) {
      for (const [key, value] of Object.entries(mergedQuery)) {
        // Omit undefined and null (never serialize the literal "null").
        if (value === undefined || value === null) continue;
        if (Array.isArray(value)) {
          // OpenAPI form/explode default: one key per item, not a comma-joined value.
          for (const item of value) {
            if (item !== undefined && item !== null) baseUrl.searchParams.append(key, String(item));
          }
        } else {
          baseUrl.searchParams.set(key, String(value));
        }
      }
    }
    const baseHeaders: Record<string, string> = { accept: accept ?? "application/json", "user-agent": USER_AGENT };
    const bodyValue = method === "GET" || method === "HEAD" ? undefined : body;
    // A GraphQL request is a document; the caller's body is the variables.
    const payload = graphql ? { query: graphql.query, variables: bodyValue ?? {} } : bodyValue;
    // multipart lets fetch set its own Content-Type (with the boundary); we set the others.
    const formBody = payload === undefined ? undefined : bodyEncoding === "form" ? new URLSearchParams(formBodyPairs(payload)).toString() : bodyEncoding === "multipart" ? (() => { const fd = new FormData(); appendMultipartBody(fd, payload); return fd; })() : undefined;
    for (const [key, value] of Object.entries(this.options.headers ?? {})) baseHeaders[key.toLowerCase()] = value;
    if (payload !== undefined && bodyEncoding !== "multipart") baseHeaders["content-type"] = bodyEncoding === "form" ? "application/x-www-form-urlencoded" : "application/json";
    if (extraHeaders) {
      for (const [key, value] of Object.entries(extraHeaders)) {
        // Header names are case-insensitive on the wire; a spec-declared
        // Content-Type must overwrite the transport default, not join it.
        if (value !== undefined) baseHeaders[key.toLowerCase()] = String(value);
      }
    }
    if (bodyEncoding === "multipart") {
      for (const key of Object.keys(baseHeaders)) {
        if (key.toLowerCase() === "content-type") delete baseHeaders[key];
      }
    }
    if (opts?.lastEventId !== undefined && !Object.keys(baseHeaders).some((key) => key.toLowerCase() === "last-event-id")) {
      baseHeaders["Last-Event-ID"] = opts.lastEventId;
    }
    // A header the caller set to undefined is removed, including one auth would add.
    const droppedHeaders = new Set<string>();
    if (opts?.headers) {
      for (const [key, value] of Object.entries(opts.headers)) {
        if (value === undefined) {
          delete baseHeaders[key.toLowerCase()];
          droppedHeaders.add(key.toLowerCase());
        } else baseHeaders[key.toLowerCase()] = value;
      }
    }
    if (extraCookies) {
      const parts = Object.entries(extraCookies).filter(([, value]) => value !== undefined).map(([key, value]) => \`\${encodeURIComponent(key)}=\${encodeURIComponent(String(value))}\`);
      // Append: cookie-borne auth may already occupy the header.
      if (parts.length) baseHeaders.cookie = [baseHeaders.cookie, ...parts].filter(Boolean).join("; ");
    }
    const unsafe = ${TS_UNSAFE_EXPR};
    if (unsafe) {
      const existing = Object.keys(baseHeaders).find((key) => key.toLowerCase() === ${IDEMPOTENCY_HEADER_JSON});
      const supplied = opts?.idempotencyKey ?? (existing === undefined ? undefined : baseHeaders[existing]);
      if (existing !== undefined) delete baseHeaders[existing];
      if (supplied !== undefined) baseHeaders[${IDEMPOTENCY_HEADER_JSON}] = String(supplied);
    }
    const requested = opts?.maxRetries ?? this.options.maxRetries ?? (retry || (unsafe && baseHeaders[${IDEMPOTENCY_HEADER_JSON}] !== undefined) ? 2 : 0);
    if (!Number.isInteger(requested) || requested < 0) throw new TypeError("maxRetries must be a non-negative integer");
    // The key is a ceiling on the budget, not a default the caller can raise past. An unsafe
    // write the spec does not call idempotent, sent without a key, has nothing to dedupe on,
    // so an ambiguous 429 or 5xx is handed back rather than replayed.
    const maxRetries = unsafe && !retry && baseHeaders[${IDEMPOTENCY_HEADER_JSON}] === undefined ? 0 : requested;
    const timeoutMs = opts?.timeout ?? this.options.timeout ?? 80_000;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new TypeError("timeout must be a positive number");
    const maxElapsedTime = opts?.maxElapsedTime ?? this.options.retryPolicy?.maxElapsedTime ?? Number.POSITIVE_INFINITY;
    if (Number.isNaN(maxElapsedTime) || maxElapsedTime <= 0) throw new TypeError("maxElapsedTime must be a positive number");
    const started = Date.now();
    let last: ApiError | undefined;
    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      const url = new URL(baseUrl);
      const headers = { ...baseHeaders };
      // Lets the API owner tell a retry from new traffic.
      if (attempt > 0) headers["x-retry-count"] = String(attempt);
      const controller = new AbortController();
      let timedOut = false;
      const attemptDeadline = Date.now() + timeoutMs;
      const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
      const onAbort = () => controller.abort();
      if (opts?.signal) {
        if (opts.signal.aborted) {
          clearTimeout(timer);
          throw new RequestAbortedError(opts.signal.reason);
        }
        opts.signal.addEventListener("abort", onAbort, { once: true });
      }
      try {
        await this.applyAuth(url, headers, authRequirements, { attempt, signal: controller.signal }, () => timedOut);
        for (const key of Object.keys(headers)) if (droppedHeaders.has(key.toLowerCase())) delete headers[key];
      } catch (cause) {
        clearTimeout(timer);
        opts?.signal?.removeEventListener("abort", onAbort);
        throw cause;
      }
      this.lastRequest = { method, url: redactUrl(url, path), headers: redactHeaders(headers), body: redactBody(payload) };
      let response: Response;
      try {
        response = await this.send(url, {
          method,
          headers,
          body: payload === undefined ? undefined : bodyEncoding !== "" ? formBody : JSON.stringify(payload),
          signal: controller.signal,
        }, attempt);
      } catch (err) {
        clearTimeout(timer);
        opts?.signal?.removeEventListener("abort", onAbort);
        if (opts?.signal?.aborted) throw new RequestAbortedError(opts.signal.reason ?? err);
        const failure = timedOut ? new TimeoutError(err) : err instanceof ApiError ? err : new ApiConnectionError(err);
        last = failure;
        const replayable = retry || !unsafe || baseHeaders[${IDEMPOTENCY_HEADER_JSON}] !== undefined;
        if (!replayable || attempt >= maxRetries) throw failure;
        const baseDelay = Math.min(1000 * 2 ** attempt, 8000);
        const delay = this.options.retryPolicy?.backoff?.({ attempt, error: failure }) ?? Math.max(0, baseDelay - Math.random() * 0.2 * baseDelay);
        if (Date.now() - started + delay > maxElapsedTime) throw failure;
        await this.sleep(delay, opts?.signal);
        continue;
      }
      const responseHeaders = Object.fromEntries(response.headers.entries());
      const requestId = requestIdFrom(response.headers);
      if (response.ok && accept === "text/event-stream" && !(response.headers.get("content-type") ?? "").toLowerCase().includes("text/event-stream")) {
        this.lastResponse = { status: response.status, headers: redactHeaders(responseHeaders), requestId };
        const bodyStream = response.body;
        // Not awaited: a cloned body never settles its cancel, and the call must still fail.
        if (bodyStream) void bodyStream.cancel().catch(() => {});
        clearTimeout(timer);
        opts?.signal?.removeEventListener("abort", onAbort);
        throw new ResponseDecodeError(response.status, { error: "expected text/event-stream" }, responseHeaders, requestId);
      }
      if (response.ok) {
        const responseMetadata = { status: response.status, headers: redactHeaders(responseHeaders), requestId, graphqlErrors: undefined as unknown[] | undefined };
        this.lastResponse = responseMetadata;
        clearTimeout(timer);
        opts?.signal?.removeEventListener("abort", onAbort);
        const rawResponse = response;
        let dataPromise: Promise<T> | undefined;
        const data = (): Promise<T> => {
          dataPromise ??= (async () => {
            // Parsing owns a clone for ordinary calls. Raw REST access instead transfers
            // body ownership at headers. Re-arm only the remaining attempt budget so a
            // lazy body read cannot double the configured timeout.
            const response = ownedStream ? rawResponse : rawResponse.clone();
            const finish = (value: T): T => value;
            const remaining = attemptDeadline - Date.now();
            if (opts?.signal?.aborted) {
              controller.abort();
              throw new RequestAbortedError(opts.signal.reason);
            }
            if (remaining <= 0) {
              timedOut = true;
              controller.abort();
              throw new TimeoutError(new Error("response body read timed out"));
            }
            let bodyAbort: "caller" | "timeout" | undefined;
            const bodyTimer = setTimeout(() => {
              if (bodyAbort === undefined) bodyAbort = "timeout";
              timedOut = true;
              controller.abort();
            }, remaining);
            const onBodyAbort = () => {
              if (bodyAbort === undefined) bodyAbort = "caller";
              controller.abort();
            };
            opts?.signal?.addEventListener("abort", onBodyAbort, { once: true });
            try {
${okBody}
            } catch (cause) {
              if (cause instanceof ApiError) throw cause;
              if (bodyAbort === "caller" || (bodyAbort === undefined && opts?.signal?.aborted)) throw new RequestAbortedError(opts?.signal?.reason ?? cause);
              if (bodyAbort === "timeout" || timedOut) throw new TimeoutError(cause);
              throw new ResponseDecodeError(response.status, { error: "invalid response body" }, responseHeaders, requestId, cause);
            } finally {
              clearTimeout(bodyTimer);
              opts?.signal?.removeEventListener("abort", onBodyAbort);
            }
          })();
          return dataPromise;
        };
        const prepareRaw = graphql
          ? async (): Promise<void> => { await data(); }
          : async (): Promise<void> => {};
        return Object.freeze({ response: rawResponse, requestId, ownedStream, prepareRaw, data });
      }
      const responseClone = response.clone();
      const responseMetadata = { status: response.status, headers: redactHeaders(responseHeaders), requestId, graphqlErrors: undefined as unknown[] | undefined };
      this.lastResponse = responseMetadata;
      let parsed: unknown = undefined;
      let rawError: string;
      try {
        rawError = await response.text();
      } catch (cause) {
        clearTimeout(timer);
        opts?.signal?.removeEventListener("abort", onAbort);
        if (opts?.signal?.aborted) throw new RequestAbortedError(opts.signal.reason ?? cause);
        if (timedOut) throw new TimeoutError(cause);
        throw new ApiConnectionError(cause);
      }
      if (rawError) {
        try { parsed = JSON.parse(rawError); } catch { parsed = rawError; }
      }
      clearTimeout(timer);
      opts?.signal?.removeEventListener("abort", onAbort);
      if (graphql && parsed && typeof parsed === "object") {
        const envelope = parsed as { data?: unknown; errors?: unknown[] };
        if (envelope.errors && envelope.errors.length) {
          // The errors belong to THIS response: responseMetadata is the lastResponse
          // record created for this attempt, never a stale one from a previous call.
          responseMetadata.graphqlErrors = redactBody(envelope.errors) as unknown[];
          throw new GraphqlError(response.status, envelope.errors, envelope.data, responseHeaders, requestId);
        }
      }
      last = errorFromStatus(response.status, parsed, requestId, responseHeaders);
      const replayable = retry || !unsafe || baseHeaders[${IDEMPOTENCY_HEADER_JSON}] !== undefined;
      // The server's own verdict wins over the status table.
      const verdict = (responseHeaders["x-should-retry"] ?? "").toLowerCase();
      const retryableStatus = verdict === "true" ? true : verdict === "false" ? false : response.status === 408 || response.status === 409 || response.status === 429 || response.status >= 500;
      if (!replayable || !retryableStatus || attempt >= maxRetries) break;
      const retryAfter = parseRetryAfter(responseHeaders);
      const baseDelay = Math.min(1000 * 2 ** attempt, 8000);
      const delay = this.options.retryPolicy?.backoff?.({ attempt, response: responseClone, retryAfter })
        ?? (retryAfter !== undefined ? Math.min(60_000, retryAfter) : Math.max(0, baseDelay - Math.random() * 0.2 * baseDelay));
      if (Date.now() - started + delay > maxElapsedTime) break;
      await this.sleep(delay, opts?.signal);
    }
    throw last ?? new ApiError(0, undefined);
  }

}

${resourceClassDefs}${TS_MODULE_MARK}client.ts
${clientClassDef}`;
}
