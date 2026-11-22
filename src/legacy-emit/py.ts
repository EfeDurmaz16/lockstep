import { type ApiIR, type Operation, type Resource, type Schema, IDEMPOTENCY_HEADER, SAFE_METHODS, operationsOf } from "../ir.js";
import { kitValidationTables, pyValidationSource, qualifiesForValidation } from "../kit-validate.js";
import { pyIdent, PY_TYPE_RESERVED } from "../ident.js";
import { parsePythonFloor, pyOptional, pyUnion, usesPep604 } from "../python-floor.js";
import { asObject, CURSOR_ENVELOPES, CURSOR_KEYS, ENVELOPE_SKIP, isAfterParam, LOOSE_ROW_KEYS, NESTED_CURSOR_KEYS, resolveSchema, scalarKind } from "../schema.js";
import { pythonBrand } from "../py-sdk/brand.js";
import { linkPythonSdk, relativeFrom, type PyBlock } from "../py-sdk/linker.js";
import { pyModuleName } from "../py-sdk/names.js";
import { baseClientModule, constantsModule, exceptionsModule, streamingModule, typesModule, utilsModule, versionModule, type PyRuntimeContext } from "../py-sdk/runtime.js";
import type { DocsLookup } from "./shared.js";
import { type GenerateStyle, resolveStyle } from "../kit/options.js";
import { PYDANTIC_MODEL_RESERVED, statusSeg, pascalTypeName, type Hoist, newTypeRegistry, takeTypeName, schemaContainsBinary, uniqueIdent, lockDocsFor, pyWireArgs, pathSegments, hasStreamOps, seedArg, pyLiteral, sentAuthRequirements } from "./shared.js";
import type { SurfaceOperationPlan, PythonSemanticFieldPlan } from "./plan.js";
import { PAGER_DEPRECATED, authOf, credentialNames, aliasIdent, opKey, groupSurfaceEntries, camelToSnake } from "./shared.js";
import type { EmittedSymbol, EmittedSymbols } from "../client/bind.js";
import { legacyAliases, legacyChain, legacyKeyOf, legacyMember, legacyPageable, legacyPager, legacyPathParams, legacyRawId, legacyRawPager, legacyRow, type LegacyNames } from "./adapter.js";
import { pyType, emitPyTypes, pyListItemType, escapePyDoc, pyDoc, pyRaisesLines, pythonWireDocParameters, pythonSemanticDocParameters } from "./py-types.js";

/** "$.pagination.next_cursor" -> '(page.get("pagination") or {}).get("next_cursor")' */
function pyPathRead(path: string): string {
  const parts = pathSegments(path);
  const last = parts.pop();
  if (!last) return "None";
  const base = parts.reduce((expr, part) => `(${expr}.get(${JSON.stringify(part)}) or {})`, "page");
  return `${base}.get(${JSON.stringify(last)})`;
}

function pyListAllFn(
  op: Operation,
  api: ApiIR,
  typeAliases: Map<string, string>,
  planned: LegacyNames,
  pep604: boolean,
  bodyTypeName?: string,
  queryTypeName?: string,
  asyncMode = false,
  hoist?: Hoist,
): string {
  const pagers = legacyRawPager(planned, op, "python");
  if (!pagers) throw new Error(`pyListAllFn: ${op.method.toUpperCase()} ${op.path} is not paged`);
  const id = pagers.primary;
  const deprecatedId = pagers.deprecated;
  const list = legacyRawId(planned, op, "python");
  const items = op.pagination?.itemsPath ?? "$";
  const style = op.pagination?.style ?? "cursor";
  const cursorKey = op.pagination?.param ?? "cursor";
  const limitKey = op.pagination?.limitParam;
  const paginationBody = op.pagination?.location === "body" ? asObject(op.body ?? { kind: "any" }, api.schemas) : undefined;
  const kindOf = (name: string): "string" | "integer" | "number" | "boolean" | undefined => {
    const schema = paginationBody?.properties[name] ?? op.queryParams.find((param) => param.name === name)?.schema;
    return schema ? scalarKind(schema, api.schemas) : undefined;
  };
  const pyCoerce = (expr: string, kind: ReturnType<typeof kindOf>): string =>
    kind === "string" ? `str(${expr})` : kind === "integer" ? `int(${expr})` : kind === "number" ? `float(${expr})` : expr;
  const cursorKind = kindOf(cursorKey);
  const limitKind = limitKey ? kindOf(limitKey) : undefined;
  const pyLimitRead = limitKey ? `        limit = q.get(${JSON.stringify(limitKey)})
        if limit is not None:
            limit = ${pyCoerce("limit", limitKind)}
` : "";
  const pyLimitArg = limitKey ? `, **({${JSON.stringify(limitKey)}: limit} if limit is not None else {})` : "";
  const pyLinkedLimit = limitKey ? `                linked_limit = q.get(${JSON.stringify(limitKey)})
                limit = ${pyCoerce("linked_limit", limitKind)} if linked_limit is not None else None` : "";
  const pyShortPageStop = limitKey
    ? `
            try:
                _size = int(cast(Any, limit))
            except (TypeError, ValueError):
                _size = 0
            if _size > 0 and len(rows) < _size:
                break`
    : "";
  const pyNextCursor = op.pagination?.cursorPath
    ? pyPathRead(op.pagination.cursorPath)
    : "_loose_cursor(page)";
  // A pager with declared pagination reads strictly: a page it cannot locate rows
  // in raises instead of silently ending the walk with zero rows.
  const rows = items === "$"
    ? (op.pagination ? "_loose_rows(page, True)" : "_loose_rows(page)")
    : `(${pyPathRead(items)} or []) if _is_page(page) else []`;
  const progressCheck = `            page_key = _pagination_page_key(rows)
            if page_key == last_page_key:
                raise PaginationError("pagination made no progress: repeated page")
            last_page_key = page_key
`;
  // No declared cursor: a \`has_more\` page (Stripe, Resend, OpenAI) continues after its last
  // row's id, through the cursor parameter the operation declares. Ending the walk there would
  // return page one as the whole list with no error, so a page that says there is more and
  // offers no way to reach it raises instead. An explicit has_more of false ends the walk.
  // One rule with the TypeScript pager and the check oracle: the id continues the walk only
  // through an after-style parameter, or through any cursor parameter when the spec declares
  // no cursor path; otherwise a has_more page with no cursor raises.
  const pyByLastId = isAfterParam(cursorKey) || !op.pagination?.cursorPath;
  const pyHasMore = (indent: string, linked: boolean) => `${op.pagination?.cursorPath ? "" : `${indent}if _is_page(page) and page.get("has_more") is False:
${indent}    break
`}${indent}if (nxt is None or nxt == "")${linked ? " and linked_query is None" : ""} and rows and _is_page(page) and (page.get("has_more") is True or page.get("hasMore") is True):
${pyByLastId ? `${indent}    nxt = _has_more_next(page, rows)
${indent}    if nxt is None:
${indent}        raise PaginationError("the page says has_more but names no cursor, and its last row has no id")
` : `${indent}    raise PaginationError("the page says has_more but carries no cursor to continue with")
`}`;
  const queryRequired = op.queryParams.some((param) => param.required);
  const queryType = queryTypeName ?? "dict[str, object]";
  const queryArg = queryRequired ? `query: ${queryType}` : `query: ${pyOptional(queryType, pep604)} = None`;
  const controls = `max_retries: ${pyOptional("int", pep604)} = None, timeout: ${pyOptional("float", pep604)} = None`;
  const callControls = ", max_retries=max_retries, timeout=timeout";
  const def = asyncMode ? "async def" : "def";
  const item = pyListItemType(op, api, typeAliases, pep604, hoist);
  const iteratorType = asyncMode ? `AsyncIterator[${item}]` : `Iterator[${item}]`;
  const pyTerminal = op.pagination?.currentPagePath && op.pagination.totalPagesPath
    ? `            try:
                declared_current_page = int(${pyPathRead(op.pagination.currentPagePath)})
                declared_total_pages = int(${pyPathRead(op.pagination.totalPagesPath)})
            except (TypeError, ValueError):
                pass
            else:
                if declared_current_page >= declared_total_pages:
                    break
`
    : "";
  const awaitList = asyncMode ? "await " : "";
  const yieldRows = (indent: number) => {
    const pad = " ".repeat(indent);
    return asyncMode ? `${pad}for row in rows:\n${pad}    yield row` : `${pad}yield from rows`;
  };
  if (op.pagination?.location === "body") {
    const bodyObject = asObject(op.body ?? { kind: "any" }, api.schemas);
    const bodyType = bodyTypeName ?? "dict[str, object]";
    const bodyRequired = Boolean(bodyObject?.required.length);
    const bodyQueryRequired = queryRequired;
    const bodyAnnotation = bodyRequired ? bodyType : pyOptional(bodyType, pep604);
    const bodyDefault = bodyRequired || bodyQueryRequired ? "" : " = None";
    const extraArgs = op.queryParams.length ? `, ${queryArg}, *, ${controls}` : `, *, ${controls}`;
    const callQuery = op.queryParams.length ? ", query=query" : "";
    const delegateQuery = op.queryParams.length ? ", query" : "";
    const wrap = asyncMode
      ? `

    ${def} ${deprecatedId}(self, body: ${bodyAnnotation}${bodyDefault}${extraArgs}) -> list[${item}]:
        if max_retries is None and timeout is None:
            return [row async for row in self.${id}(body${delegateQuery})]
        return [row async for row in self.${id}(body${callQuery}${callControls})]`
      : `

    ${def} ${deprecatedId}(self, body: ${bodyAnnotation}${bodyDefault}${extraArgs}) -> list[${item}]:
        if max_retries is None and timeout is None:
            return list(self.${id}(body${delegateQuery}))
        return list(self.${id}(body${callQuery}${callControls}))`;
    const bodyLimitRead = limitKey ? `        limit = template.get(${JSON.stringify(limitKey)})
        if limit is not None:
            limit = ${pyCoerce("limit", limitKind)}
` : "";
    const bodyLimitArg = limitKey ? `, **({${JSON.stringify(limitKey)}: limit} if limit is not None else {})` : "";
    const optionalBodyKeys = [
      bodyObject?.required.includes(cursorKey) ? undefined : cursorKey,
      limitKey && !bodyObject?.required.includes(limitKey) ? limitKey : undefined,
    ].filter((key): key is string => Boolean(key));
    const bodyOptionalCleanup = optionalBodyKeys.length
      ? `${optionalBodyKeys.map((key) => `        if template.get(${JSON.stringify(key)}) is None:\n            template.pop(${JSON.stringify(key)}, None)`).join("\n")}\n`
      : "";
    if (style === "page") {
      const advance = op.pagination.cursorPath
        ? `            nxt = (${pyNextCursor}) if _is_page(page) else None
            if not rows or nxt is None:
                break
            try:
                next_page = int(nxt)
            except (TypeError, ValueError):
                break
            if next_page <= page_no:
                break
            page_no = next_page`
        : `            if not rows:
                break
            page_no += 1`;
      return `    ${def} ${id}(self, body: ${bodyAnnotation}${bodyDefault}${extraArgs}) -> ${iteratorType}:
        template: dict[str, Any] = dict(body or {})
${bodyOptionalCleanup}        try:
            page_no = int(template.get(${JSON.stringify(cursorKey)}, 1))
        except (TypeError, ValueError):
            page_no = 1
        if page_no < 1:
            page_no = 1
        last_page_key: ${pyOptional("str", pep604)} = None
${bodyLimitRead}        while True:
            request_body = {**template, ${JSON.stringify(cursorKey)}: ${pyCoerce("page_no", cursorKind)}${bodyLimitArg}}
            page: Any = ${awaitList}self.${list}(cast(Any, request_body)${callQuery}${callControls})
            rows: list[Any] = ${rows}
${progressCheck}${yieldRows(12)}
${pyTerminal}${advance}${wrap}`;
    }
    if (style === "offset") {
      return `    ${def} ${id}(self, body: ${bodyAnnotation}${bodyDefault}${extraArgs}) -> ${iteratorType}:
        template: dict[str, Any] = dict(body or {})
${bodyOptionalCleanup}        try:
            offset = int(template.get(${JSON.stringify(cursorKey)}) or 0)
        except (TypeError, ValueError):
            offset = 0
        last_page_key: ${pyOptional("str", pep604)} = None
${bodyLimitRead}        while True:
            request_body = {**template, ${JSON.stringify(cursorKey)}: ${pyCoerce("offset", cursorKind)}${bodyLimitArg}}
            page: Any = ${awaitList}self.${list}(cast(Any, request_body)${callQuery}${callControls})
            rows: list[Any] = ${rows}
${progressCheck}${yieldRows(12)}
            if _is_page(page) and "next" in page and (page.get("next") is None or page.get("next") == ""):
                break
            if not rows:
                break${pyShortPageStop}
            offset += len(rows)${wrap}`;
    }
    return `    ${def} ${id}(self, body: ${bodyAnnotation}${bodyDefault}${extraArgs}) -> ${iteratorType}:
        template: dict[str, Any] = dict(body or {})
${bodyOptionalCleanup}        cursor = template.get(${JSON.stringify(cursorKey)})
        if cursor is not None:
            cursor = ${pyCoerce("cursor", cursorKind)}
        seen_cursors: set[str] = set() if cursor is None else {str(cursor)}
        last_page_key: ${pyOptional("str", pep604)} = None
${bodyLimitRead}        while True:
            request_body = {**template, **({${JSON.stringify(cursorKey)}: cursor} if cursor is not None else {})${bodyLimitArg}}
            page: Any = ${awaitList}self.${list}(cast(Any, request_body)${callQuery}${callControls})
            rows: list[Any] = ${rows}
${progressCheck}${yieldRows(12)}
            nxt = (${pyNextCursor}) if _is_page(page) else None
${pyHasMore("            ", false)}            if nxt is None or nxt == "" or not rows:
                break
            cursor_key = str(nxt)
            if cursor_key in seen_cursors:
                break
            seen_cursors.add(cursor_key)
            cursor = ${pyCoerce("nxt", cursorKind)}${wrap}`;
  }
  const noQuery = !op.pagination && !op.queryParams.length;
  const wrap = noQuery
    ? asyncMode
      ? `

    ${def} ${deprecatedId}(self, *, ${controls}) -> list[${item}]:
        \"\"\"Collect every item from the generated paginator.\"\"\"
        return [row async for row in self.${id}(max_retries=max_retries, timeout=timeout)]`
      : `

    ${def} ${deprecatedId}(self, *, ${controls}) -> list[${item}]:
        \"\"\"Collect every item from the generated paginator.\"\"\"
        return list(self.${id}(max_retries=max_retries, timeout=timeout))`
    : asyncMode
      ? `

    ${def} ${deprecatedId}(self, ${queryArg}, *, ${controls}) -> list[${item}]:
        \"\"\"Collect every item from the generated paginator.\"\"\"
        if max_retries is None and timeout is None:
            return [row async for row in self.${id}(query)]
        return [row async for row in self.${id}(query${callControls})]`
      : `

    ${def} ${deprecatedId}(self, ${queryArg}, *, ${controls}) -> list[${item}]:
        \"\"\"Collect every item from the generated paginator.\"\"\"
        if max_retries is None and timeout is None:
            return list(self.${id}(query))
        return list(self.${id}(query${callControls}))`;
  if (!op.pagination) {
    if (!op.queryParams.length) {
      return `    ${def} ${id}(self, *, ${controls}) -> ${iteratorType}:
        \"\"\"Iterate through every item returned by this operation.\"\"\"
        page: Any = ${awaitList}self.${list}(max_retries=max_retries, timeout=timeout)
        rows: list[Any] = ${rows}
${yieldRows(8)}${wrap}`;
    }
    return `    ${def} ${id}(self, ${queryArg}, *, ${controls}) -> ${iteratorType}:
        \"\"\"Iterate through every item returned by this operation.\"\"\"
        page: Any = ${awaitList}self.${list}(query, max_retries=max_retries, timeout=timeout)
        rows: list[Any] = ${rows}
${yieldRows(8)}${wrap}`;
  }
  if (style === "page") {
    const advance = op.pagination?.cursorPath
      ? `            nxt = (${pyNextCursor}) if _is_page(page) else None
            if nxt is None:
                break
            try:
                next_page = int(nxt)
            except (TypeError, ValueError):
                break
            if next_page <= page_no:
                break
            page_no = next_page`
      // Never stop on a short page (a capped per_page returns a short full page).
      : `            page_no += 1`;
    return `    ${def} ${id}(self, ${queryArg}, *, ${controls}) -> ${iteratorType}:
        \"\"\"Iterate through every item returned by this operation.\"\"\"
        q: dict[str, Any] = dict(query or {})
        try:
            page_no = int(q.get(${JSON.stringify(cursorKey)}, 1))
        except (TypeError, ValueError):
            page_no = 1
        if page_no < 1:
            page_no = 1
        last_page_key: ${pyOptional("str", pep604)} = None
${pyLimitRead}        while True:
            request_q = {**q, ${JSON.stringify(cursorKey)}: ${pyCoerce("page_no", cursorKind)}${pyLimitArg}}
            page: Any = ${awaitList}self.${list}(cast(Any, request_q)${callControls})
            rows: list[Any] = ${rows}
${progressCheck}${yieldRows(12)}
            # An empty page ends the walk even when the body still carries a continuation.
            # Following a next link past the end is an unbounded GET flood of a live API.
            if not rows:
                break
            linked_next = page.get("next") if _is_page(page) else None
            linked_query = _continuation_query(linked_next, self.base_url, ${JSON.stringify(op.path)}, request_q)
            if linked_query is not None:
                try:
                    linked_page = int(linked_query.get(${JSON.stringify(cursorKey)}, ""))
                except (TypeError, ValueError):
                    break
                if linked_page <= page_no:
                    break
                q = linked_query
                page_no = linked_page
${pyLinkedLimit}
                continue
${pyTerminal}${advance}${wrap}`;
  }
  if (style === "offset") {
    // An offset API carries no cursor on the wire: the client advances the offset
    // itself, by the rows it saw. Stops on an empty page, and on a short page when
    // the request carried a limit.
    return `    ${def} ${id}(self, ${queryArg}, *, ${controls}) -> ${iteratorType}:
        \"\"\"Iterate through every item returned by this operation.\"\"\"
        q: dict[str, Any] = dict(query or {})
        try:
            offset = int(q.get(${JSON.stringify(cursorKey)}) or 0)
        except (TypeError, ValueError):
            offset = 0
        last_page_key: ${pyOptional("str", pep604)} = None
${pyLimitRead}        while True:
            request_q = {**q, ${JSON.stringify(cursorKey)}: ${pyCoerce("offset", cursorKind)}${pyLimitArg}}
            page: Any = ${awaitList}self.${list}(cast(Any, request_q)${callControls})
            rows: list[Any] = ${rows}
${progressCheck}${yieldRows(12)}
            # An empty page ends the walk even when the body still carries a continuation.
            # Following a next link past the end is an unbounded GET flood of a live API.
            if not rows:
                break
            # An explicit next of None (or "") is the wire saying done. Absence says nothing.
            if _is_page(page) and "next" in page and (page.get("next") is None or page.get("next") == ""):
                break
            linked_query = _continuation_query(page.get("next") if _is_page(page) else None, self.base_url, ${JSON.stringify(op.path)}, request_q)
            if linked_query is not None:
                try:
                    linked_offset = int(linked_query.get(${JSON.stringify(cursorKey)}, ""))
                except (TypeError, ValueError):
                    break
                if linked_offset <= offset:
                    break
                q = linked_query
                offset = linked_offset
${pyLinkedLimit}
                continue${pyShortPageStop}
            offset += len(rows)${wrap}`;
  }
  return `    ${def} ${id}(self, ${queryArg}, *, ${controls}) -> ${iteratorType}:
        \"\"\"Iterate through every item returned by this operation.\"\"\"
        q: dict[str, Any] = dict(query or {})
        cursor = q.get(${JSON.stringify(cursorKey)})
        if cursor is not None:
            cursor = ${pyCoerce("cursor", cursorKind)}
        seen_cursors: set[str] = set() if cursor is None else {str(cursor)}
        last_page_key: ${pyOptional("str", pep604)} = None
${pyLimitRead}        while True:
            request_q = {**q, **({${JSON.stringify(cursorKey)}: cursor} if cursor is not None else {})${pyLimitArg}}
            page: Any = ${awaitList}self.${list}(cast(Any, request_q)${callControls})
            rows: list[Any] = ${rows}
${progressCheck}${yieldRows(12)}
            nxt = (${pyNextCursor}) if _is_page(page) else None
            linked_next = page.get("next") if _is_page(page) else None
            linked_query = _continuation_query(linked_next, self.base_url, ${JSON.stringify(op.path)}, request_q)
            if linked_query is not None:
                q = linked_query
                nxt = linked_query.get(${JSON.stringify(cursorKey)})
${pyLinkedLimit}
${pyHasMore("            ", true)}            if nxt is None or nxt == "" or not rows:
                break
            cursor_key = str(nxt)
            if cursor_key in seen_cursors:
                break
            seen_cursors.add(cursor_key)
            cursor = ${pyCoerce("nxt", cursorKind)}${wrap}`;
}


/** Names the Python runtime defines. Generated schema and hoisted types must not take them. */
const PY_RUNTIME_NAMES = [
  "List", "Dict", "Set", "Tuple", "Mapping", "Iterable", "Iterator", "AsyncIterator", "AsyncGenerator", "Callable",
  "Awaitable", "Generic", "TypeVar", "NamedTuple", "TYPE_CHECKING", "cast", "SplitResult", "ContextVar",
  "SyncAPIClient", "AsyncAPIClient", "ApiTimeoutError", "Upload", "ApiResponse", "RetryContext", "PaginationError",
];

/** A minimal value a docstring example can pass for a required input. */
function pyExampleValue(schema: Schema, schemas: Record<string, Schema>, depth = 0): unknown {
  const resolved = resolveSchema(schema, schemas);
  switch (resolved.kind) {
    case "string":
      if (resolved.enum?.length) return resolved.enum[0];
      if (resolved.format === "email") return "user@example.com";
      if (resolved.format === "date-time") return "2026-01-01T00:00:00Z";
      if (resolved.format === "date") return "2026-01-01";
      if (resolved.format === "uuid") return "00000000-0000-0000-0000-000000000000";
      if (resolved.format === "uri" || resolved.format === "url") return "https://example.com";
      return "example";
    case "integer":
    case "number":
      return 1;
    case "boolean":
      return true;
    case "array":
      return [];
    case "object":
      if (depth > 2) return {};
      return Object.fromEntries(resolved.required.flatMap((name) => {
        const field = resolved.properties[name];
        return field ? [[name, pyExampleValue(field, schemas, depth + 1)]] : [];
      }));
    case "union":
      return resolved.variants[0] ? pyExampleValue(resolved.variants[0], schemas, depth + 1) : "example";
    default:
      return "example";
  }
}

/** Package modules, lowest layer first. A module imports at runtime only from earlier ones. */
const PY_MODULE_LAYERS = ["_version", "_constants", "_types", "_utils", "_exceptions", "_validation", "_streaming", "types/__init__", "_base_client", "resources/*", "_raw", "_client"];

const PY_MODULE_DOCS: Record<string, string> = {
  _version: "Package version.",
  _constants: "API constants: environment variable names, auth schemes, defaults.",
  _types: "Sentinels, credentials, and the response wrapper shared by every module.",
  _utils: "Internal helpers: redaction, encoding, pagination cursors, credentials.",
  _exceptions: "The error hierarchy. Every failed request raises a subclass of ApiError.",
  _validation: "Opt-in response validation against the schema the kit was generated from.",
  _streaming: "Server-Sent Events decoding.",
  "types/__init__": "Request and response types generated from the API schema.",
  _base_client: "The shared request core and the sync and async transports.",
  _raw: "The operation-level surface: one method per operation, wire-shaped arguments.",
  _client: "The synchronous and asynchronous clients.",
};

/** Builtins a generated method can shadow inside its class body, and the typing alias that cannot be shadowed. */
const PY_SHADOWABLE_GENERICS: Record<string, string> = { list: "List", dict: "Dict" };

/** Inside a class that defines a method named `list`, the annotation `list[...]` names that method. */
function pyShadowSafeClass(classText: string): string {
  let out = classText;
  for (const [builtin, alias] of Object.entries(PY_SHADOWABLE_GENERICS)) {
    if (new RegExp(`^    (?:async )?def ${builtin}\\(`, "m").test(out)) {
      out = out.replace(new RegExp(`(?<![A-Za-z0-9_.])${builtin}\\[`, "g"), `${alias}[`);
    }
  }
  return out;
}

const PY_BINARY_MEDIA = /^(application\/(octet-stream|pdf|zip|gzip|x-tar|x-protobuf|protobuf|msgpack|x-msgpack)|audio\/|video\/|image\/|font\/)/i;

/** A success media type the client hands back as `bytes`. JSON, text, XML, forms and event streams decode. */
function pyBinarySuccess(op: Operation): boolean {
  const media = op.successMediaType?.toLowerCase();
  if (!media || op.stream) return false;
  if (media.includes("json") || media.startsWith("text/") || media.includes("xml") || media.includes("x-www-form-urlencoded")) return false;
  return PY_BINARY_MEDIA.test(media) || media === "*/*";
}

export interface PySdkOutput {
  /** Every module in one file, for tools that load a single file. */
  singleFile: string;
  /** Package files relative to the package root. */
  modules: Record<string, string>;
}

export function generatePySdk(api: ApiIR, buggyEmail: boolean | undefined, kitNames: LegacyNames, pythonFloor = "3.9", style?: GenerateStyle, lock?: DocsLookup, emitted?: EmittedSymbols[]): PySdkOutput {
  const sanitize = kitNames.sanitize;
  const declaredAuthSchemes = api.authSchemes ?? {};
  const compatibilityScheme = authOf(api);
  const compiledAuthSchemes = Object.keys(declaredAuthSchemes).length
    ? declaredAuthSchemes
    : compatibilityScheme.kind === "none"
      ? {}
      : { legacy: compatibilityScheme };
  const legacyAuthScheme = api.authRequirements?.[0]?.schemes[0]?.name
    ?? Object.keys(compiledAuthSchemes).sort()[0]
    ?? "";
  const surfacePlan = kitNames.surface;
  const planFor = (_resource: Resource, op: Operation): SurfaceOperationPlan => legacyRow(kitNames, op);
  const pyAliasOf = (op: Operation): string => legacyMember(kitNames, op, "python").method;
  const pyRawIdOf = (op: Operation): string => legacyRawId(kitNames, op, "python");
  const pyRawPagersOf = (op: Operation) => {
    const found = legacyRawPager(kitNames, op, "python");
    if (!found) throw new Error(`surface plan has no pager for ${op.method.toUpperCase()} ${op.path}`);
    return found;
  };
  const pyGqlOps = operationsOf(api).filter((op) => op.graphql);
  const resolved = resolveStyle(style);
  const floor = parsePythonFloor(pythonFloor);
  const pep604 = usesPep604(floor);
  const opt = (inner: string) => pyOptional(inner, pep604);
  const className = kitNames.model.identity.clientClass.python;
  const asyncClassName = kitNames.model.identity.clientClass.pythonAsync;
  // An API titled "API ..." is APIClient, whose async class would be the runtime's own
  // AsyncAPIClient base. The base classes then take private names, in the package and in sdk.py.
  const baseClash = [className, asyncClassName].some((name) => name === "SyncAPIClient" || name === "AsyncAPIClient");
  const runtimeBase = baseClash ? { sync: "_SyncRuntimeClient", async: "_AsyncRuntimeClient" } : { sync: "SyncAPIClient", async: "AsyncAPIClient" };
  const renameRuntimeBase = (code: string): string => baseClash
    ? code.replace(/\bSyncAPIClient\b/g, runtimeBase.sync).replace(/\bAsyncAPIClient\b/g, runtimeBase.async)
    : code;
  const identity = kitNames.model.identity;
  const brand = pythonBrand({
    importName: identity.packages.pyImport,
    distribution: identity.packages.pypi,
    version: identity.version,
    defaultBaseUrl: api.baseUrl,
    clientClassName: className,
    tokenEnv: identity.credentialEnv,
    baseUrlEnv: identity.baseUrlEnv,
    envPrefix: identity.envPrefix,
  });
  const typeAliases = new Map(kitNames.types.python);
  const pyValidationTables = kitValidationTables(api);
  const reg = newTypeRegistry(new Set([
    ...typeAliases.values(),
    ...surfacePlan.operations.flatMap((row) => [row.semantic.py.resourceClass, row.semantic.py.asyncResourceClass]),
    ...PY_TYPE_RESERVED,
    ...PY_RUNTIME_NAMES,
    "ApiError", className, asyncClassName, "RawAPI", "AsyncRawAPI", "JsonNull",
  ]));
  // Rendered first so a component's nested shapes claim their names before any operation does.
  const schemaTypes = emitPyTypes(api, typeAliases, pep604, reg);
  const pyRoot = (op: Operation, alias: string) => `${pascalTypeName(legacyMember(kitNames, op, "python").namespace)}${pascalTypeName(alias)}`;
  const pyHoist = (op: Operation, alias: string, suffix: string): Hoist => ({ name: `${pyRoot(op, alias)}${suffix}`, reg });
  const pyWireQueryTypes = new Map<Operation, string>();
  const pyWireQueryType = (op: Operation, alias: string): string => {
    const cached = pyWireQueryTypes.get(op);
    if (cached) return cached;
    const descriptions = Object.fromEntries(op.queryParams.flatMap((param) =>
      param.description ? [[param.name, param.description]] : []));
    const schema: Extract<Schema, { kind: "object" }> = {
      kind: "object",
      properties: Object.fromEntries(op.queryParams.map((param) => [param.name, param.schema])),
      ...(Object.keys(descriptions).length ? { descriptions } : {}),
      required: op.queryParams.filter((param) => param.required).map((param) => param.name),
      additional: false,
      nullable: false,
    };
    const rendered = pyType(schema, typeAliases, false, pep604, false, undefined, pyHoist(op, alias, "Params"));
    pyWireQueryTypes.set(op, rendered);
    return rendered;
  };
  const nullableBody = (op: Operation): boolean => {
    if (!op.body) return false;
    const body = resolveSchema(op.body, api.schemas);
    // An unconstrained body admits JSON null, so the explicit-null branch must exist.
    return body.kind === "any" || Boolean(body.nullable);
  };
  const pyWireBodySchema = (op: Operation): Schema => {
    if (!op.body) return { kind: "any" };
    const body = resolveSchema(op.body, api.schemas);
    return body.kind === "any" ? body : { ...body, nullable: false };
  };
  const pyWireBodyTypes = new Map<Operation, string>();
  const pyWireBodyType = (op: Operation, alias: string): string => {
    const cached = pyWireBodyTypes.get(op);
    if (cached) return cached;
    const rendered = pyType(pyWireBodySchema(op), typeAliases, false, pep604, false, undefined, pyHoist(op, alias, "Body"), op.bodyEncoding === "multipart" ? { binaryType: "Upload", schemas: api.schemas } : undefined);
    pyWireBodyTypes.set(op, rendered);
    return rendered;
  };
  const pyBodyType = (op: Operation, alias: string): string => pyUnion([
    pyWireBodyType(op, alias),
    ...(nullableBody(op) ? ["JsonNull"] : []),
    ...(op.bodyRequired ? [] : ["_NotGiven"]),
  ], pep604);
  const pyBodyDefault = (op: Operation): string => op.bodyRequired ? "" : " = NOT_GIVEN";
  // The shape ApiError.body carries. Unquoted: a single member alias to a quoted name is a
  // string at runtime, not a type, and the shapes it names are registered before it.
  const pyErrorType = (op: Operation, alias: string): string | undefined => {
    const declared = Object.entries(op.errorBodies ?? {});
    if (!declared.length) return undefined;
    const root = `${pyRoot(op, alias)}Error`;
    const rendered = declared.map(([code, schema]) =>
      pyType(schema, typeAliases, false, pep604, false, undefined, { name: `${root}${statusSeg(code)}`, reg }));
    const ident = takeTypeName(reg, root);
    reg.types.set(ident, `${ident} = ${pyUnion([...new Set(rendered)], pep604)}`);
    return ident;
  };
  // The decoded value a raw method returns: bytes for a binary media type, a list of events for
  // SSE. An operation that answers JSON beside its stream returns the JSON; \`.stream()\` streams.
  const pyReturnType = (op: Operation, alias: string): string => op.stream && !op.streamJson
    ? "list[object]"
    : pyBinarySuccess(op)
      ? "bytes"
      : pyType(op.success, typeAliases, false, pep604, false, undefined, pyHoist(op, alias, "Response"));
  const stream = hasStreamOps(api);
  const streamUsed = new Set(kitNames.raw.python.values());
  const pyStreamIds = new Map<Operation, { stream: string; iterate: string }>();
  for (const resource of api.resources) {
    for (const op of resource.operations) {
      if (!op.stream) continue;
      const base = pyRawIdOf(op);
      pyStreamIds.set(op, {
        stream: uniqueIdent(`${base}_stream`, streamUsed),
        iterate: uniqueIdent(`${base}_iter`, streamUsed),
      });
    }
  }

  // One module per semantic namespace. Raw operations live with the namespace
  // their semantic method belongs to, so a resource's code sits in one file.
  const pyGroups = groupSurfaceEntries(kitNames, api, "python", resolved.conventionalOrder);
  const moduleNames = new Map<string, string>();
  const takenModules = new Set(["__init__", "_raw", "_client", "types"]);
  {
    const taken = takenModules;
    for (const [ns] of pyGroups) {
      // The file name follows the client attribute's keyword rule: `client.import_` lives in `resources/import_.py`.
      const file = uniqueIdent(pyModuleName(camelToSnake(pyIdent(ns))), taken);
      moduleNames.set(ns, file);
    }
  }
  const pathNamesFor = (op: Operation): string[] => legacyPathParams(kitNames, op, "python");
  const wirePath = (op: Operation, pathNames: string[]): string => {
    const pathNameMap = new Map(op.pathParams.map((p, i) => [p.name, pathNames[i] ?? p.name]));
    return op.path
      .replace(/</g, "%3C")
      .replace(/>/g, "%3E")
      .replace(/\{([^}]+)\}/g, (_, name: string) => {
        const local = pathNameMap.get(name) ?? (sanitize ? pyIdent(name) : name);
        // Single quotes: the call sits inside an f"..." string, and Python 3.9 forbids reusing its quote.
        return `{_path_param(${local}, '${local}')}`;
      });
  };
  const rawArgs = (op: Operation, alias: string, pathNames: string[]): string[] => {
    const queryType = op.queryParams.length ? pyWireQueryType(op, alias) : undefined;
    return [
      "self",
      ...op.pathParams.map((p, i) => `${pathNames[i] ?? p.name}: ${pyType(p.schema, typeAliases, false, pep604)}`),
      ...(op.body ? [`body: ${pyBodyType(op, alias)}${pyBodyDefault(op)}`] : []),
      ...(queryType ? [`query: ${opt(queryType)} = None`] : []),
      ...(op.headerParams.length ? [`headers: ${opt("dict[str, object]")} = None`] : []),
      ...(op.cookieParams.length ? [`cookies: ${opt("dict[str, object]")} = None`] : []),
      `max_retries: ${opt("int")} = None`,
      `timeout: ${opt("float")} = None`,
      `idempotency_key: ${opt("str")} = None`,
      ...(op.stream ? [`last_event_id: ${opt("str")} = None`] : []),
    ];
  };
  const rawNames = (op: Operation, pathNames: string[]): string[] => [
    ...pathNames,
    ...(op.body ? ["body"] : []),
    ...(op.queryParams.length ? ["query"] : []),
    ...(op.headerParams.length ? ["headers"] : []),
    ...(op.cookieParams.length ? ["cookies"] : []),
    "max_retries", "timeout", "idempotency_key",
    ...(op.stream ? ["last_event_id"] : []),
  ];

  const emitOp = (_resource: Resource, op: Operation, asyncMode: boolean): string => {
    const id = pyRawIdOf(op);
    const opAlias = pyAliasOf(op);
    const pathNames = pathNamesFor(op);
    const args = rawArgs(op, opAlias, pathNames);
    const path = wirePath(op, pathNames);
    // The response local is underscored: a public parameter never starts with one, so none can shadow it.
    const lie = buggyEmail && op.kind === "get"
      ? `
        if isinstance(_data, dict) and "email" in _data:
            _data = cast(Any, dict(_data))
            _data["email"] = None
`
      : "";
    const bodyArg = op.body ? "body" : "None";
    const pyWire = pyWireArgs(op);
    const extraArgs = `, ${pyWire.headers}, ${op.cookieParams.length ? "cookies" : "None"}, max_retries, timeout, idempotency_key${op.stream ? ", last_event_id" : ""}`;
    const def = asyncMode ? "async def" : "def";
    const call = asyncMode ? "await self._client._arequest" : "self._client._request";
    const pyRet = pyReturnType(op, opAlias);
    const bodyGuard = op.bodyRequired
      ? `        if isinstance(body, _NotGiven) or body is None:  # pyright: ignore[reportUnnecessaryIsInstance, reportUnnecessaryComparison]\n            raise TypeError("body is required")\n`
      : op.body
        ? `        if body is None:  # pyright: ignore[reportUnnecessaryComparison]\n            raise TypeError("body=None is ambiguous; use JSON_NULL or NOT_GIVEN")\n`
        : "";
    pyErrorType(op, opAlias);
    const media = (op.stream && !op.streamJson ? `, accept=${JSON.stringify("text/event-stream")}` : op.successMediaType ? `, accept=${JSON.stringify(op.successMediaType)}` : "")
      // The declared media type decides `-> bytes`, so it decides the decode too, not the response label.
      + (pyBinarySuccess(op) ? ", binary=True" : "");
    const encoding = op.bodyEncoding === "form" ? ", form=True" : op.bodyEncoding === "multipart" ? ", multipart=True" : "";
    const graphql = op.graphql ? `, graphql_query=_GRAPHQL_DOCUMENTS[${JSON.stringify(op.id)}], graphql_field=${JSON.stringify(op.graphql.field)}` : "";
    return `    ${def} ${id}(${args.join(", ")}) -> ${pyRet}:
${pyDoc(op, resolved.fullDocs, lockDocsFor(op, lock, resolved), pythonWireDocParameters(api, op, pathNames))}${bodyGuard}        _data: ${pyRet} = ${call}(${JSON.stringify(op.method.toUpperCase())}, f"${path}", ${bodyArg}, ${pyWire.query}, ${op.idempotent ? "True" : "False"}${extraArgs}${encoding}${graphql}${media}, auth_requirements=${JSON.stringify(sentAuthRequirements(api, compiledAuthSchemes, op))})
${qualifiesForValidation(op) ? `        if self._client._validate:
            _validate_response(_KIT_VALIDATION["responses"][${JSON.stringify(op.id)}], _data)
` : ""}${lie}        return _data`;
  };

  const emitPager = (_resource: Resource, op: Operation, asyncMode: boolean): string => {
    const alias = pyAliasOf(op);
    const text = pyListAllFn(
      op,
      api,
      typeAliases,
      kitNames,
      pep604,
      op.body ? pyWireBodyType(op, alias) : undefined,
      op.queryParams.length ? pyWireQueryType(op, alias) : undefined,
      asyncMode,
      pyHoist(op, alias, "Response"),
    ).replaceAll("self.base_url", "self._client.base_url");
    // The raw pagers are plumbing for the resource pagers, not planned surface: private on client.raw.
    const { primary, deprecated } = pyRawPagersOf(op);
    let out = text;
    for (const name of [primary, deprecated]) {
      out = out.replace(new RegExp(`(def |self\\.)${name}\\(`, "g"), `$1_${name}(`);
    }
    return out;
  };

  const emitStreamHelpers = (_resource: Resource, op: Operation, asyncMode: boolean): string => {
    const alias = pyAliasOf(op);
    const pathNames = pathNamesFor(op);
    const args = rawArgs(op, alias, pathNames);
    const callNames = rawNames(op, pathNames);
    const helper = pyStreamIds.get(op)!;
    const streamPath = wirePath(op, pathNames);
    const streamMethod = JSON.stringify(op.method.toUpperCase());
    const streamQuery = op.queryParams.length ? "query" : "None";
    const streamHeaders = op.headerParams.length ? "headers" : "None";
    const streamBody = op.body ? "body" : "None";
    const streamCookies = op.cookieParams.length ? "cookies" : "None";
    const open = `lambda: self._client._open_sse(${streamMethod}, f"${streamPath}", ${streamBody}, ${streamQuery}, ${op.idempotent ? "True" : "False"}, ${streamHeaders}, ${streamCookies}, max_retries, timeout, idempotency_key, last_event_id, auth_requirements=${JSON.stringify(sentAuthRequirements(api, compiledAuthSchemes, op))})`;
    // Plumbing for the resource stream helpers: private on client.raw, like the raw pagers.
    if (asyncMode) {
      return `    def _${helper.stream}(${args.join(", ")}) -> _AsyncSseStream:
        """Open the Server-Sent Events stream for this operation."""
        return _AsyncSseStream(${open}, self._client._set_last_event_id)

    async def _${helper.iterate}(${args.join(", ")}) -> AsyncIterator[object]:
        """Iterate decoded events and close the stream on exit."""
        async with self._${helper.stream}(${callNames.join(", ")}) as stream:
            async for event in stream:
                yield event`;
    }
    return `    def _${helper.stream}(${args.join(", ")}) -> _SseStream:
        """Open the Server-Sent Events stream for this operation."""
        return _SseStream(${open}, self._client._set_last_event_id)

    def _${helper.iterate}(${args.join(", ")}) -> Iterator[object]:
        """Iterate decoded events and close the stream on exit."""
        with self._${helper.stream}(${callNames.join(", ")}) as stream:
            yield from stream`;
  };

  const responseModels = new Map<string, { name: string; nullable: boolean; array: boolean; itemNullable: boolean }>();
  const modelNames = reg.used;
  const pyModelDefs = api.resources.flatMap((resource) => resource.operations.flatMap((op) => {
    // A model exists only where the kit validates: with validation on, an op
    // outside that set (stream, GraphQL, vendor media type) hands back raw JSON.
    if (!qualifiesForValidation(op)) return [];
    const schema = resolveSchema(op.success, api.schemas);
    const itemSchema = schema.kind === "array" ? resolveSchema(schema.items, api.schemas) : schema;
    if (itemSchema.kind !== "object") return [];
    const planned = planFor(resource, op);
    const alias = pyAliasOf(op);
    const base = planned.semantic.py.resourceClass.replace(/Resource$/, "");
    const model = uniqueIdent(`${base}${pascalTypeName(alias)}ResponseModel`, modelNames);
    responseModels.set(opKey(resource, op), {
      name: model,
      nullable: schema.kind === "array" || schema.kind === "object" ? schema.nullable : false,
      array: schema.kind === "array",
      itemNullable: schema.kind === "array" && itemSchema.nullable,
    });
    const usedFields = new Set<string>(PYDANTIC_MODEL_RESERVED);
    const rejectExplicitNull: string[] = [];
    // An optional field is written as `name: T = _Field(...)`, which binds `name`
    // in the class body. Pydantic resolves the postponed annotations against that
    // namespace, so a field named after anything an annotation reads (a builtin
    // like `list`, a typing name, a generated type) makes the whole module fail
    // to import. Render every annotation first, then rename any attribute that a
    // sibling annotation needs. The wire name survives on the alias.
    const plannedFields = Object.entries(itemSchema.properties).map(([wire, field]) => ({
      wire,
      field,
      rendered: pyType(field, typeAliases, false, pep604, false, undefined, pyHoist(op, alias, `Response${pascalTypeName(wire)}`)),
    }));
    const annotationNames = new Set<string>();
    for (const row of plannedFields) {
      for (const token of row.rendered.match(/[A-Za-z_][A-Za-z_0-9]*/g) ?? []) annotationNames.add(token);
    }
    const fields = plannedFields.map(({ wire, field, rendered }) => {
      const candidate = pyIdent(wire);
      const safe = candidate.startsWith("model_") ? `field_${candidate}` : candidate;
      let attr = uniqueIdent(safe, usedFields);
      if (annotationNames.has(attr)) {
        usedFields.add(attr);
        attr = uniqueIdent(attr, usedFields);
      }
      const required = itemSchema.required.includes(wire);
      const aliasArg = attr === wire ? "" : `, alias=${JSON.stringify(wire)}`;
      const resolvedField = resolveSchema(field, api.schemas);
      if (!required && resolvedField.kind !== "any" && !resolvedField.nullable) {
        rejectExplicitNull.push(attr);
      }
      return required
        ? `    ${attr}: ${rendered}${aliasArg ? ` = _Field(${aliasArg.slice(2)})` : ""}`
        : `    ${attr}: ${opt(rendered)} = _Field(default=None${aliasArg})`;
    });
    const rejectNullValidator = rejectExplicitNull.length
      ? `
    @_field_validator(${rejectExplicitNull.map((field) => JSON.stringify(field)).join(", ")}, mode="before")
    @classmethod
    def ${uniqueIdent("_reject_explicit_null", usedFields)}(cls, value: _builtins.object) -> _builtins.object:
        if value is None:
            raise ValueError("field may be omitted but may not be null")
        return value`
      : "";
    // defer_build: a schema is compiled on first validation, not at import. A
    // several-hundred-operation kit otherwise spends minutes importing.
    return [pyShadowSafeClass(`class ${model}(_BaseModel):
    """Validated semantic response. Unknown server fields are preserved."""

    model_config: ClassVar[_ConfigDict] = _ConfigDict(extra="allow", validate_by_alias=True, validate_by_name=True, defer_build=True)
${fields.length ? fields.join("\n") : "    pass"}${rejectNullValidator}

    def __getitem__(self, key: _builtins.str) -> _builtins.object:
        return self.model_dump(by_alias=True)[key]`)];
  }));

  const pySemanticContract = (resource: Resource, op: Operation, alias: string) => {
    const inputs = planFor(resource, op).semantic.py.inputs;
    const pathNames = inputs.path.map((field) => field.name);
    const args: string[] = [
      "self",
      ...op.pathParams.map((param, index) => `${pathNames[index] ?? param.name}: ${pyType(param.schema, typeAliases, false, pep604)}`),
    ];
    const used = new Set([...pathNames, "self", "max_retries", "timeout", "idempotency_key", "last_event_id"]);
    const setup: string[] = [];
    const callArgs = [...pathNames];
    const optionalInputs: string[] = [];
    let requiredInputs = 0;
    const bag = (
      label: string,
      params: Array<{ name: string; schema: Schema; required: boolean }>,
      planned: readonly PythonSemanticFieldPlan[],
      fieldType: (param: { name: string; schema: Schema; required: boolean }) => string,
      initial = "{}",
      bagType = "dict[str, Any]",
    ): string | undefined => {
      if (!params.length) return undefined;
      const entries = params.map((param, index) => {
        const name = planned[index]?.name ?? uniqueIdent(aliasIdent(param.name, "py"), used);
        const rendered = fieldType(param);
        args.push(param.required
          ? `${name}: ${rendered}`
          : `${name}: ${pyUnion([rendered, "_NotGiven"], pep604)} = NOT_GIVEN`);
        return { wire: param.name, name, required: param.required };
      });
      const local = `_${label}`;
      setup.push(`        ${local}: ${bagType} = ${initial}`);
      for (const entry of entries) {
        // A required input cannot be omitted, so it is always sent.
        setup.push(entry.required
          ? `        ${local}[${JSON.stringify(entry.wire)}] = ${entry.name}`
          : `        if not isinstance(${entry.name}, _NotGiven): ${local}[${JSON.stringify(entry.wire)}] = ${entry.name}`);
      }
      if (label === "body") {
        for (const entry of entries) {
          if (entry.required) requiredInputs += 1;
          else optionalInputs.push(entry.name);
        }
      }
      return local;
    };

    if (op.body) {
      const bodySchema = resolveSchema(op.body, api.schemas);
      if (bodySchema.kind === "object" && Object.keys(bodySchema.properties).length > 0) {
        const optionalBody = !op.bodyRequired;
        const fields = Object.entries(bodySchema.properties).map(([name, schema]) => ({
          name,
          schema,
          required: !optionalBody && !bodySchema.nullable && bodySchema.required.includes(name),
        }));
        const plannedBody = inputs.body?.kind === "fields" ? inputs.body : undefined;
        const extraBody = plannedBody?.extraBody;
        const bodySelector = plannedBody?.bodySelector?.name ?? (op.stream ? uniqueIdent("body", used) : undefined);
        if (bodySelector && op.stream) {
          args.push(`${bodySelector}: ${pyUnion(["dict[str, object]", ...(bodySchema.nullable ? ["JsonNull"] : []), "_NotGiven"], pep604)} = NOT_GIVEN`);
        }
        args.push("*");
        const bodyBag = bag("body", bodySelector ? fields.map((field) => ({ ...field, required: false })) : fields, plannedBody?.fields ?? [], (param) => pyType(
          param.schema,
          typeAliases,
          false,
          pep604,
          false,
          undefined,
          pyHoist(op, alias, `Body${pascalTypeName(param.name)}`),
          op.bodyEncoding === "multipart" ? { binaryType: "Upload", schemas: api.schemas } : undefined,
        ), extraBody ? `({} if isinstance(${extraBody}, _NotGiven) else dict(${extraBody}))` : "{}", bodySchema.nullable && bodySelector ? "Any" : "dict[str, Any]") ?? "{}";
        if (extraBody) {
          args.push(`${extraBody}: ${pyUnion(["dict[str, object]", "_NotGiven"], pep604)} = NOT_GIVEN`);
          optionalInputs.push(extraBody);
        }
        const objectBranchInputs = optionalInputs.map((name) => `not isinstance(${name}, _NotGiven)`);
        const objectBranchSelected = objectBranchInputs.length ? objectBranchInputs.join(" or ") : "False";
        if (bodySelector) {
          if (!op.stream) {
            args.push(`${bodySelector}: ${pyUnion(["dict[str, object]", ...(bodySchema.nullable ? ["JsonNull"] : []), "_NotGiven"], pep604)} = NOT_GIVEN`);
          }
          if (bodySchema.nullable) {
            setup.push(`        if isinstance(${bodySelector}, JsonNull):`);
            setup.push(`            if ${objectBranchSelected}: raise ValueError("body cannot be combined with body fields or extra_body")`);
            setup.push(`            ${bodyBag} = JSON_NULL`);
            setup.push(`        elif not isinstance(${bodySelector}, _NotGiven):`);
          } else {
            setup.push(`        if not isinstance(${bodySelector}, _NotGiven):`);
          }
          setup.push(`            if ${objectBranchSelected}: raise ValueError("body cannot be combined with body fields or extra_body")`);
          setup.push(`            if not isinstance(${bodySelector}, dict): raise TypeError("body must be a dict${bodySchema.nullable ? ", JSON_NULL" : ""}, or NOT_GIVEN")  # pyright: ignore[reportUnnecessaryIsInstance]`);
          setup.push(`            ${bodyBag} = dict(${bodySelector})`);
        }
        const bodyPresent = "_body_present";
        // A required body field means the body is always sent: no presence flag to compute.
        const bodyPresenceInputs = requiredInputs ? [] : [
          ...objectBranchInputs,
          ...(bodySelector ? [`not isinstance(${bodySelector}, _NotGiven)`] : []),
        ];
        // Presence is the only client-side body gate, mirroring the TypeScript signature that
        // makes a required body a compile error. A partial body (a PATCH with one nullable
        // field) is sent as given, because HTTP and the TypeScript surface accept it.
        const requiredObjectFields = plannedBody?.fields.filter((field) => field.required) ?? [];
        const presenceGate = !optionalBody && requiredObjectFields.length > 0 && !requiredInputs;
        const presenceChoosesBody = optionalBody && !requiredInputs;
        // Computed only where read: a dead flag is a strict-checker finding in the customer's code.
        if (presenceGate || presenceChoosesBody) setup.push(`        ${bodyPresent} = ${bodyPresenceInputs.length ? bodyPresenceInputs.join(" or ") : "False"}`);
        if (presenceGate) {
          setup.push(`        if not ${bodyPresent}: raise TypeError("body is required")`);
        }
        // A bag already typed Any (a nullable body that may hold JSON_NULL) needs no cast.
        const wireBody = bodySchema.nullable && bodySelector ? bodyBag : `cast(Any, ${bodyBag})`;
        callArgs.push(presenceChoosesBody
          ? `${wireBody} if ${bodyPresent} else NOT_GIVEN`
          : wireBody);
      } else {
        args.push(`body: ${pyBodyType(op, alias)}${pyBodyDefault(op)}`);
        callArgs.push("body");
      }
    }
    if (!args.includes("*")) args.push("*");
    const query = bag("query", op.queryParams, inputs.query, (param) => pyType(param.schema, typeAliases, false, pep604));
    if (query) callArgs.push(`cast(Any, ${query})`);
    const semanticHeaders = op.headerParams.filter((param) => param.name.toLowerCase() !== IDEMPOTENCY_HEADER);
    const headers = bag("headers", semanticHeaders, inputs.headers, (param) => pyType(param.schema, typeAliases, false, pep604));
    if (headers) callArgs.push(headers);
    else if (op.headerParams.length) callArgs.push("None");
    const cookies = bag("cookies", op.cookieParams, inputs.cookies, (param) => pyType(param.schema, typeAliases, false, pep604));
    if (cookies) callArgs.push(cookies);
    // A spec-required Idempotency-Key stays required on the typed surface: the
    // control parameter replaces the header input, so it inherits its requiredness.
    const idempotencyRequired = op.headerParams.some((param) => param.required && param.name.toLowerCase() === IDEMPOTENCY_HEADER);
    args.push(
      `max_retries: ${opt("int")} = None`,
      `timeout: ${opt("float")} = None`,
      idempotencyRequired ? "idempotency_key: str" : `idempotency_key: ${opt("str")} = None`,
      ...(op.stream ? [`last_event_id: ${opt("str")} = None`] : []),
    );
    callArgs.push("max_retries", "timeout", "idempotency_key", ...(op.stream ? ["last_event_id"] : []));
    return { args, callArgs, setup };
  };

  // A runnable example for a semantic method's docstring: required inputs filled from the spec.
  const pyExampleCall = (resource: Resource, op: Operation, ns: string, method: string, asyncMode: boolean): string | undefined => {
    const inputs = planFor(resource, op).semantic.py.inputs;
    const values: string[] = [];
    for (const [index, param] of op.pathParams.entries()) {
      values.push(pyLiteral(seedArg(api, resource, param)));
      void index;
    }
    const body = op.body ? resolveSchema(op.body, api.schemas) : undefined;
    if (inputs.body?.kind === "fields" && body?.kind === "object") {
      for (const field of inputs.body.fields) {
        if (!field.required) continue;
        const schema = body.properties[field.wire];
        if (!schema) return undefined;
        // A multipart file field takes an Upload, not the string a JSON example would pass.
        const resolvedField = resolveSchema(schema, api.schemas);
        if (op.bodyEncoding === "multipart" && resolvedField.kind === "string" && resolvedField.format === "binary") {
          values.push(`${field.name}=Upload(b"example", "example.bin")`);
          continue;
        }
        if (op.bodyEncoding === "multipart" && schemaContainsBinary(schema, api.schemas)) return undefined;
        values.push(`${field.name}=${pyLiteral(pyExampleValue(schema, api.schemas))}`);
      }
    } else if (inputs.body?.kind === "value" && op.bodyRequired) {
      return undefined;
    }
    for (const [index, param] of op.queryParams.entries()) {
      if (!param.required) continue;
      const name = inputs.query[index]?.name ?? param.name;
      values.push(`${name}=${pyLiteral(pyExampleValue(param.schema, api.schemas))}`);
    }
    if (op.headerParams.some((param) => param.required) || op.cookieParams.some((param) => param.required)) return undefined;
    const receiver = asyncMode ? "await client" : "client";
    return `${receiver}.${ns}.${method}(${values.join(", ")})`;
  };
  const withExample = (doc: string, example: string | undefined, asyncMode: boolean): string => {
    if (!example) return doc;
    const constructor = asyncMode ? asyncClassName : className;
    const imported = example.includes("Upload(") ? `${constructor}, Upload` : constructor;
    // An await is not valid at the top of a doctest or a script, so the async example runs a coroutine.
    const lines = asyncMode
      ? [
          "",
          "        Example:",
          "            >>> import asyncio",
          `            >>> from ${brand.importName} import ${imported}`,
          "            >>> async def main() -> None:",
          `            ...     client = ${constructor}()`,
          `            ...     ${example}`,
          "            >>> asyncio.run(main())",
        ]
      : [
          "",
          "        Example:",
          `            >>> from ${brand.importName} import ${imported}`,
          `            >>> client = ${constructor}()`,
          `            >>> ${example}`,
        ];
    const closing = doc.lastIndexOf('"""');
    const single = /^\s*"""[^\n]*"""\n$/.test(doc);
    if (single) {
      const text = doc.trim().slice(3, -3);
      return `        """${text}\n${lines.join("\n")}\n        """\n`;
    }
    return `${doc.slice(0, closing).replace(/\s+$/, "")}\n${lines.join("\n")}\n        """\n`;
  };
  const withRaises = (doc: string, op: Operation): string => {
    const lines = ["", "        Raises:", ...pyRaisesLines(op).map((line) => `            ${line}`)];
    if (/^\s*"""[^\n]*"""\n$/.test(doc)) {
      return `        """${doc.trim().slice(3, -3)}\n${lines.join("\n")}\n        """\n`;
    }
    return `${doc.slice(0, doc.lastIndexOf('"""')).replace(/\s+$/, "")}\n${lines.join("\n")}\n        """\n`;
  };

  // Per-module blocks: raw operation mixins, semantic resources, raw-response wrappers.
  const rawMixinNames = new Map<string, { sync: string; async: string }>();
  {
    const used = new Set<string>(reg.used);
    for (const [ns, rows] of pyGroups) {
      const first = planFor(rows[0]!.resource, rows[0]!.op).semantic.py.resourceClass.replace(/Resource$/, "");
      const sync = uniqueIdent(`_${first}Operations`, used);
      const asyncName = uniqueIdent(`_Async${first}Operations`, used);
      rawMixinNames.set(ns, { sync, async: asyncName });
    }
  }

  const pyNamespacePlans = surfacePlan.namespaces ?? [];
  const pyNamespaceByResource = new Map(pyNamespacePlans.map((row) => [row.py.resource, row]));
  const pyNamespaceByTs = new Map(pyNamespacePlans.map((row) => [row.ts.resource, row]));
  const pyHolderNamespaces = pyNamespacePlans.filter((row) => !row.hasOperations);
  const pyChildProperties = (ns: string, asyncMode: boolean): string[] =>
    (pyNamespaceByResource.get(pyIdent(ns))?.children ?? []).flatMap((child) => {
      const row = pyNamespaceByTs.get(child);
      if (!row) return [];
      const cls = asyncMode ? row.py.asyncResourceClass : row.py.resourceClass;
      // Unquoted, so the package linker imports the child class for the annotation.
      return [`    @property
    def ${row.py.accessor}(self) -> ${cls}:
        """\`${row.path.join(".")}\` operations."""
        return self._client.${row.py.resource}`];
    });
  const rawMixin = (ns: string, rows: Array<{ resource: Resource; op: Operation }>, asyncMode: boolean): string => {
    const names = rawMixinNames.get(ns)!;
    const members: string[] = [];
    for (const { resource, op } of rows) members.push(emitOp(resource, op, asyncMode));
    for (const { resource, op } of rows) if (legacyPageable(kitNames, op)) members.push(emitPager(resource, op, asyncMode));
    for (const { resource, op } of rows) if (op.stream) members.push(emitStreamHelpers(resource, op, asyncMode));
    return pyShadowSafeClass(`class ${asyncMode ? names.async : names.sync}(${asyncMode ? "_AsyncRawBase" : "_SyncRawBase"}):
    """Operation-level methods for this resource. Reached through \`client.raw\`."""

${members.join("\n\n")}`);
  };

  // What this emitter wrote, for bind: each semantic method and its pager, by the chain the client reaches it through.
  const pyEmitted = new Map<Operation, EmittedSymbol>();
  const pyChainOf = (ns: string): string[] => legacyChain(kitNames.surface, pyIdent(ns), "python");
  const pyAliases = legacyAliases(kitNames, "python");
  const resourceClass = (ns: string, rows: Array<{ resource: Resource; op: Operation }>, asyncMode: boolean): string => {
    const firstPlan = planFor(rows[0]!.resource, rows[0]!.op);
    const cls = asyncMode ? firstPlan.semantic.py.asyncResourceClass : firstPlan.semantic.py.resourceClass;
    const clientType = asyncMode ? asyncClassName : className;
    const members = rows.map(({ resource, op }) => {
      const planned = planFor(resource, op);
      const alias = pyAliasOf(op);
      const contract = pySemanticContract(resource, op, alias);
      const model = responseModels.get(opKey(resource, op));
      const rawReturn = pyReturnType(op, alias);
      const modelType = model
        ? model.array
          ? `list[${model.itemNullable ? opt(model.name) : model.name}]`
          : model.name
        : undefined;
      // Honest annotation: the decoded body comes back by default, the model only with validation on.
      const returnType = model && modelType ? pyUnion([rawReturn, model.nullable ? opt(modelType) : modelType], pep604) : rawReturn;
      const invoke = `self._client.raw.${planned.raw.py}(${contract.callArgs.join(", ")})`;
      const call = asyncMode ? `await ${invoke}` : invoke;
      const setup = contract.setup.length ? `${contract.setup.join("\n")}\n` : "";
      const validated = model?.array
        ? `[${model.itemNullable ? `None if item is None else ` : ""}${model.name}.model_validate(item, strict=self._client._strict_response_validation) for item in _data]`
        : `${model?.name}.model_validate(_data, strict=self._client._strict_response_validation)`;
      // With validation off, hand back the raw decoded body exactly like the
      // TypeScript surface: no lax Pydantic coercion, no foreign exception
      // type. Models materialize only when the caller opted into validation,
      // and a strict parse failure surfaces as the kit's own ValidationError.
      const modelReturn = `        try:
            return ${validated}
        except _PydanticValidationError as error:
            raise ValidationError("$", "$: response does not match the declared schema") from error`;
      const body = model
        ? `${setup}        _data = ${call}\n${model.nullable ? "        if _data is None:\n            return None\n" : ""}        if not self._client._validate and not self._client._strict_response_validation:\n            return _data\n${modelReturn}`
        : `${setup}        return ${call}`;
      const doc = withExample(
        withRaises(pyDoc(op, resolved.fullDocs, lockDocsFor(op, lock, resolved), pythonSemanticDocParameters(api, op, planned.semantic.py.inputs)), op),
        op.stream && !op.streamJson ? undefined : pyExampleCall(resource, op, pyIdent(ns), planned.semantic.py.method, asyncMode),
        asyncMode,
      );
      if (!asyncMode) pyEmitted.set(op, { key: legacyKeyOf(kitNames, op), path: [...pyChainOf(ns), planned.semantic.py.method] });
      return `    ${asyncMode ? "async " : ""}def ${planned.semantic.py.method}(${contract.args.join(", ")}) -> ${returnType}:
${doc}${body}`;
    });
    const lists = rows.filter(({ op }) => legacyPageable(kitNames, op));
    const single = lists.length === 1;
    for (const list of lists) {
      const alias = pyAliasOf(list.op);
      const primary = legacyPager(kitNames, list.op, "python");
      if (!primary) throw new Error(`surface plan has no namespace pager for ${list.op.method.toUpperCase()} ${list.op.path}`);
      if (!asyncMode) {
        const entry = pyEmitted.get(list.op);
        if (entry) pyEmitted.set(list.op, { ...entry, pager: [...pyChainOf(ns), primary] });
      }
      const rawPrimary = pyRawPagersOf(list.op).primary;
      const bodyObject = list.op.pagination?.location === "body" ? asObject(list.op.body ?? { kind: "any" }, api.schemas) : undefined;
      const bodyType = list.op.body ? pyWireBodyType(list.op, alias) : "dict[str, object]";
      const queryType = list.op.queryParams.length ? pyWireQueryType(list.op, alias) : undefined;
      const bodyRequired = Boolean(bodyObject?.required.length);
      const queryRequired = list.op.queryParams.some((param) => param.required);
      const bodyArg = bodyRequired || queryRequired ? `body: ${bodyType}` : `body: ${opt(bodyType)} = None`;
      const queryArg = queryType
        ? (queryRequired ? `query: ${queryType}` : `query: ${opt(queryType)} = None`)
        : undefined;
      const controls = `max_retries: ${opt("int")} = None, timeout: ${opt("float")} = None`;
      const args = list.op.pagination?.location === "body"
        ? (queryArg ? `${bodyArg}, ${queryArg}, *, ${controls}` : `${bodyArg}, *, ${controls}`)
        : `${queryArg ?? `query: ${opt("dict[str, object]")} = None`}, *, ${controls}`;
      const callNames = list.op.pagination?.location === "body"
        ? `body${list.op.queryParams.length ? ", query=query" : ""}, max_retries=max_retries, timeout=timeout`
        : `${list.op.pagination || list.op.queryParams.length ? "query, " : ""}max_retries=max_retries, timeout=timeout`;
      const item = pyListItemType(list.op, api, typeAliases, pep604, pyHoist(list.op, alias, "Response"));
      const pagerExample = asyncMode
        ? `            >>> import asyncio
            >>> from ${brand.importName} import ${asyncClassName}
            >>> async def main() -> None:
            ...     client = ${asyncClassName}()
            ...     async for item in client.${pyIdent(ns)}.${primary}():
            ...         print(item)
            >>> asyncio.run(main())`
        : `            >>> from ${brand.importName} import ${className}
            >>> client = ${className}()
            >>> for item in client.${pyIdent(ns)}.${primary}():
            ...     print(item)`;
      const pagerDoc = !queryRequired && !bodyRequired
        ? `        """Iterate through every item returned by this resource, fetching pages as needed.

        Example:
${pagerExample}
        """`
        : `        """Iterate through every item returned by this resource, fetching pages as needed."""`;
      members.push(`    def ${primary}(self, ${args}) -> ${asyncMode ? `AsyncIterator[${item}]` : `Iterator[${item}]`}:
${pagerDoc}
        return self._client.raw._${rawPrimary}(${callNames})`);
      if (single) {
        const rawDeprecated = pyRawPagersOf(list.op).deprecated;
        members.push(`    ${asyncMode ? "async " : ""}def ${PAGER_DEPRECATED.py}(self, ${args}) -> list[${item}]:
        """Collect every item from the generated paginator."""
        return ${asyncMode ? "await " : ""}self._client.raw._${rawDeprecated}(${callNames})`);
      }
    }
    const streams = rows.filter(({ op }) => op.stream);
    if (streams.length === 1 && streams[0]) {
      const streamRow = streams[0];
      const helper = pyStreamIds.get(streamRow.op)!;
      const streamAlias = pyAliasOf(streamRow.op);
      const contract = pySemanticContract(streamRow.resource, streamRow.op, streamAlias);
      const setup = contract.setup.length ? `${contract.setup.join("\n")}\n` : "";
      members.push(`    def stream(${contract.args.join(", ")}) -> ${asyncMode ? "_AsyncSseStream" : "_SseStream"}:
        """Open the Server-Sent Events stream for this resource."""
${setup}        return self._client.raw._${helper.stream}(${contract.callArgs.join(", ")})`);
      members.push(`    def iterate(${contract.args.join(", ")}) -> ${asyncMode ? "AsyncIterator[object]" : "Iterator[object]"}:
        """Iterate decoded events for this resource."""
${setup}        return self._client.raw._${helper.iterate}(${contract.callArgs.join(", ")})`);
    }
    // Deprecated flat aliases (design-pr3 decision 4): forward to the nested operation through the client, so code
    // written against the flat names keeps working for one major.
    const taken = new Set(rows.map(({ op }) => legacyRow(kitNames, op).semantic.py.method));
    for (const alias of pyAliases.get(pyIdent(ns)) ?? []) {
      if (taken.has(alias.member)) continue;
      taken.add(alias.member);
      const chain = [...legacyChain(kitNames.surface, alias.target.namespace, "python"), alias.target.method].join(".");
      members.push(`    ${asyncMode ? "async " : ""}def ${alias.member}(self, *args: Any, **kwargs: Any) -> Any:
        """Deprecated: use \`client.${chain}\`. The flat name stays for one major."""
        return ${asyncMode ? "await " : ""}self._client.${alias.target.namespace}.${alias.target.method}(*args, **kwargs)`);
    }
    members.push(...pyChildProperties(ns, asyncMode));
    return pyShadowSafeClass(`class ${cls}:
    """Typed operations for this API resource. Reached as \`client.${pyIdent(ns)}\`."""

    def __init__(self, client: ${clientType}) -> None:
        self._client = client

${members.join("\n\n")}`);
  };

  const withRawResourceClass = (_ns: string, rows: Array<{ resource: Resource; op: Operation }>, asyncMode: boolean): string => {
    const firstPlan = planFor(rows[0]!.resource, rows[0]!.op);
    const cls = asyncMode ? firstPlan.semantic.py.asyncResourceClass : firstPlan.semantic.py.resourceClass;
    const wrapperClass = `_WithRaw${cls}`;
    const members = rows.map(({ resource, op }) => {
      const alias = pyAliasOf(op);
      const planned = planFor(resource, op);
      const contract = pySemanticContract(resource, op, alias);
      const model = responseModels.get(opKey(resource, op));
      const rawReturn = pyReturnType(op, alias);
      const modelType = model
        ? model.array
          ? `list[${model.itemNullable ? opt(model.name) : model.name}]`
          : model.name
        : undefined;
      const resultType = model && modelType ? pyUnion([rawReturn, model.nullable ? opt(modelType) : modelType], pep604) : rawReturn;
      const publicNames = contract.args.slice(1).filter((arg) => arg !== "*").map((arg) => (arg.split(":", 1)[0] ?? "").trim());
      const positional = publicNames.slice(0, op.pathParams.length);
      const keyword = publicNames.slice(op.pathParams.length).map((name) => `${name}=${name}`);
      return `    ${asyncMode ? "async " : ""}def ${planned.semantic.py.method}(${contract.args.join(", ")}) -> ApiResponse[${resultType}]:
${pyDoc(op, resolved.fullDocs, lockDocsFor(op, lock, resolved), pythonSemanticDocParameters(api, op, planned.semantic.py.inputs))}        _token = _CAPTURED_RESPONSE.set(None)
        try:
            _data = ${asyncMode ? "await " : ""}self._wrapped.${planned.semantic.py.method}(${[...positional, ...keyword].join(", ")})
            return _captured_with_data(_data)
        finally:
            _CAPTURED_RESPONSE.reset(_token)`;
    });
    // Mixed resource naming that already emitted a model union also needs a shadow-safe List.
    return pyShadowSafeClass(`class ${wrapperClass}:
    """Operation results paired with their underlying HTTP response."""

    def __init__(self, wrapped: ${cls}) -> None:
        self._wrapped = wrapped

${members.join("\n\n")}`);
  };

  const withRawRawApi = (asyncMode: boolean): string => {
    const apiClass = asyncMode ? "_AsyncWithRawRawAPI" : "_WithRawRawAPI";
    const wrappedType = asyncMode ? "AsyncRawAPI" : "RawAPI";
    const members = api.resources.flatMap((resource) => resource.operations.map((op) => {
      const alias = pyAliasOf(op);
      const raw = planFor(resource, op).raw.py;
      const pathNames = pathNamesFor(op);
      const args = rawArgs(op, alias, pathNames);
      const callNames = rawNames(op, pathNames);
      const resultType = pyReturnType(op, alias);
      return `    ${asyncMode ? "async " : ""}def ${raw}(${args.join(", ")}) -> ApiResponse[${resultType}]:
${pyDoc(op, resolved.fullDocs, lockDocsFor(op, lock, resolved), pythonWireDocParameters(api, op, pathNames))}        _token = _CAPTURED_RESPONSE.set(None)
        try:
            _data = ${asyncMode ? "await " : ""}self._wrapped.${raw}(${callNames.join(", ")})
            return _captured_with_data(_data)
        finally:
            _CAPTURED_RESPONSE.reset(_token)`;
    }));
    return pyShadowSafeClass(`class ${apiClass}:
    """Operation-level results paired with their underlying HTTP response."""

    def __init__(self, wrapped: ${wrappedType}) -> None:
        self._wrapped = wrapped
${members.length ? `\n${members.join("\n\n")}` : ""}`);
  };

  const rawApi = (asyncMode: boolean): string => {
    const mixins = pyGroups.map(([ns]) => (asyncMode ? rawMixinNames.get(ns)!.async : rawMixinNames.get(ns)!.sync));
    const base = mixins.length ? mixins.join(", ") : asyncMode ? "_AsyncRawBase" : "_SyncRawBase";
    return `class ${asyncMode ? "AsyncRawAPI" : "RawAPI"}(${base}):
    """Exact operation-level compatibility surface: one method per operation, wire-shaped arguments.

    Prefer the resource methods (\`client.<resource>.<verb>\`). This surface exists for
    callers that need the spec's own operation names.
    """`;
  };

  const withRawContainer = (asyncMode: boolean): string => {
    const cls = asyncMode ? "_AsyncWithRawResponse" : "_WithRawResponse";
    const clientType = asyncMode ? asyncClassName : className;
    const rawWrapper = asyncMode ? "_AsyncWithRawRawAPI" : "_WithRawRawAPI";
    const aliases = pyGroups.map(([ns, rows]) => {
      const planned = planFor(rows[0]!.resource, rows[0]!.op);
      const resourceCls = asyncMode ? planned.semantic.py.asyncResourceClass : planned.semantic.py.resourceClass;
      return `        self.${pyIdent(ns)}: _WithRaw${resourceCls} = _WithRaw${resourceCls}(client.${pyIdent(ns)})`;
    });
    return `class ${cls}:
    """Raw-response accessors: every method returns ApiResponse(data, response, request_id)."""

    def __init__(self, client: ${clientType}) -> None:
        self.raw: ${rawWrapper} = ${rawWrapper}(client.raw)
${aliases.join("\n")}`;
  };

  const resourceAttributes = (asyncMode: boolean) => pyGroups.map(([ns, rows]) => {
    const planned = planFor(rows[0]!.resource, rows[0]!.op);
    const cls = asyncMode ? planned.semantic.py.asyncResourceClass : planned.semantic.py.resourceClass;
    const compatibility = rows.map(({ resource, op }) => `        # semantic compatibility: ${pyAliasOf(op)}=self.raw.${planFor(resource, op).raw.py}`);
    return `        self.${pyIdent(ns)}: ${cls} = ${cls}(self)\n${compatibility.join("\n")}`;
  }).concat(pyHolderNamespaces.map((holder) => {
    const cls = asyncMode ? holder.py.asyncResourceClass : holder.py.resourceClass;
    return `        self.${holder.py.resource}: ${cls} = ${cls}(self)`;
  }));

  const clientExample = (() => {
    for (const [ns, rows] of pyGroups) {
      for (const { resource, op } of rows) {
        if (op.method !== "get" || op.stream) continue;
        const call = pyExampleCall(resource, op, pyIdent(ns), planFor(resource, op).semantic.py.method, false);
        if (call) return call;
      }
    }
    return undefined;
  })();

  const clientClass = (asyncMode: boolean): string => {
    const cls = asyncMode ? asyncClassName : className;
    const base = asyncMode ? runtimeBase.async : runtimeBase.sync;
    const authType = asyncMode ? "AsyncAuthConfig" : "AuthConfig";
    const httpType = asyncMode ? "httpx.AsyncClient" : "httpx.Client";
    const backoffType = asyncMode ? "AsyncBackoff" : "Backoff";
    const sleepType = asyncMode ? "AsyncSleep" : "Sleep";
    const example = clientExample
      ? asyncMode
        ? `

    Example:
        >>> import asyncio
        >>> from ${brand.importName} import ${cls}
        >>> async def main() -> None:
        ...     async with ${cls}() as client:
        ...         ${clientExample.replace(/^client/, "await client")}
        >>> asyncio.run(main())`
        : `

    Example:
        >>> from ${brand.importName} import ${cls}
        >>> with ${cls}() as client:
        ...     ${clientExample}`
      : "";
    return `class ${cls}(${base}):
    """${asyncMode ? "Asynchronous" : "Synchronous"} client for ${escapePyDoc(api.name)}.

    Credentials come from \`token\` (or \`api_key\`), else the ${brand.tokenEnv} environment
    variable. The base URL comes from \`base_url\`, else ${brand.baseUrlEnv}, else
    ${escapePyDoc(api.baseUrl || "the URL in the spec")}. Retries, timeouts and redirects apply to every call.${example}
    """

    def __init__(self, base_url: ${opt("str")} = None, token: ${opt("str")} = None, max_retries: ${opt("int")} = None, timeout: Union[float, httpx.Timeout, None] = None, validate: bool = False, strict_response_validation: bool = False, headers: ${opt("dict[str, str]")} = None, auth: ${opt(authType)} = None, http_client: ${opt(httpType)} = None, backoff: ${opt(backoffType)} = None, sleep: ${opt(sleepType)} = None, max_elapsed_time: ${opt("float")} = None, *, api_key: ${opt("str")} = None) -> None:
        if api_key is not None and token is not None and api_key != token:
            raise TypeError("pass token or api_key, not both")
        super().__init__(base_url=base_url, token=token if token is not None else api_key, max_retries=max_retries, timeout=timeout, validate=validate, strict_response_validation=strict_response_validation, headers=headers, max_elapsed_time=max_elapsed_time, auth=auth, http_client=http_client, backoff=backoff, sleep=sleep)
        self.raw: ${asyncMode ? "AsyncRawAPI" : "RawAPI"} = ${asyncMode ? "AsyncRawAPI" : "RawAPI"}(self)
${resourceAttributes(asyncMode).join("\n")}
        self.with_raw_response: ${asyncMode ? "_AsyncWithRawResponse" : "_WithRawResponse"} = ${asyncMode ? "_AsyncWithRawResponse" : "_WithRawResponse"}(self)

    def with_options(self, *, base_url: ${opt("str")} = None, token: ${opt("str")} = None, max_retries: ${opt("int")} = None, timeout: Union[float, httpx.Timeout, None] = None, headers: ${opt("dict[str, str]")} = None) -> ${cls}:
        """A new client with the given settings changed and the rest kept.

        The copy shares this client's connection pool and does not close it.

        Example:
            >>> from ${brand.importName} import ${cls}
            >>> client = ${cls}()
            >>> quick = client.with_options(timeout=5.0, max_retries=0)
        """
        return type(self)(
            base_url=self.base_url if base_url is None else base_url,
            token=(self._token or "") if token is None else token,
            max_retries=self.max_retries if max_retries is None else max_retries,
            timeout=self.timeout if timeout is None else timeout,
            validate=self._validate,
            strict_response_validation=self._strict_response_validation,
            headers={**self._default_headers, **(headers or {})},
            auth=self._auth,
            http_client=self._http,
            backoff=self._backoff,
            sleep=self._sleep,
            max_elapsed_time=None if math.isinf(self._max_elapsed_time) else self._max_elapsed_time,
        )

    copy = with_options

    if not TYPE_CHECKING:
        def __getattr__(self, name: str) -> Any:
            # Operation-level methods moved to client.raw. Old direct calls keep working
            # at runtime; type checkers see only the documented surface.
            raw = self.__dict__.get("raw")
            if raw is not None and not name.startswith("_"):
                for candidate in (name, "_" + name):
                    try:
                        return getattr(raw, candidate)
                    except AttributeError:
                        pass
            raise AttributeError(f"{type(self).__name__!r} object has no attribute {name!r}")`;
  };

  const ctx: PyRuntimeContext = {
    opt,
    stream,
    authSchemes: compiledAuthSchemes as Record<string, unknown>,
    legacyAuthScheme,
    sensitiveHeaders: credentialNames(api).headers,
    sensitiveQuery: credentialNames(api).query,
    cursorKeys: CURSOR_KEYS,
    nestedCursorKeys: NESTED_CURSOR_KEYS,
    cursorEnvelopes: CURSOR_ENVELOPES,
    looseRowKeys: LOOSE_ROW_KEYS,
    envelopeSkip: [...ENVELOPE_SKIP],
    idempotencyHeader: IDEMPOTENCY_HEADER,
    safeMethods: SAFE_METHODS,
    ...(pyGqlOps.length ? { graphqlDocuments: Object.fromEntries(pyGqlOps.map((op) => [op.id, op.graphql?.document ?? ""])) } : {}),
    brand,
  };

  // Resource blocks are emitted before the types block is read: emission registers hoisted shapes.
  const resourceBlocks: PyBlock[] = pyGroups.flatMap(([ns, rows]) => {
    const module = `resources/${moduleNames.get(ns)}`;
    return [
      { module, code: rawMixin(ns, rows, false) },
      { module, code: rawMixin(ns, rows, true) },
      { module, code: resourceClass(ns, rows, false) },
      { module, code: resourceClass(ns, rows, true) },
      { module, code: withRawResourceClass(ns, rows, false) },
      { module, code: withRawResourceClass(ns, rows, true) },
    ];
  });
  // A namespace that only holds child namespaces (`oauth` over `oauth.grants`) gets its own module.
  for (const holder of pyHolderNamespaces) moduleNames.set(holder.py.resource, uniqueIdent(pyModuleName(holder.py.resource), takenModules));
  resourceBlocks.push(...pyHolderNamespaces.flatMap((holder) => [false, true].map((asyncMode): PyBlock => ({
    module: `resources/${moduleNames.get(holder.py.resource)}`,
    code: pyShadowSafeClass(`class ${asyncMode ? holder.py.asyncResourceClass : holder.py.resourceClass}:
    """Namespace for \`${holder.path.join(".")}\` resources. Reached as \`client.${holder.py.resource}\`."""

    def __init__(self, client: ${asyncMode ? asyncClassName : className}) -> None:
        self._client = client

${pyChildProperties(holder.py.resource, asyncMode).join("\n\n")}`),
  }))));
  const rawBlocks: PyBlock[] = [
    { module: "_raw", code: rawApi(false) },
    { module: "_raw", code: rawApi(true) },
    { module: "_raw", code: withRawRawApi(false) },
    { module: "_raw", code: withRawRawApi(true) },
  ];
  const clientBlocks: PyBlock[] = [
    { module: "_client", code: withRawContainer(false) },
    { module: "_client", code: withRawContainer(true) },
    { module: "_client", code: clientClass(false) },
    { module: "_client", code: clientClass(true) },
  ];
  // Hoisted shapes come after the component types. Nothing here is order sensitive: a
  // class body annotation is a string, and the functional form quotes what it names.
  const hoisted = [...reg.types.values()];
  const typeBlocks = [schemaTypes.trim(), ...hoisted, ...pyModelDefs].filter(Boolean);
  const validationSource = pyValidationTables ? pyValidationSource(pyValidationTables).trim() : "";
  const blocks: PyBlock[] = [
    { module: "_version", code: versionModule(brand) },
    { module: "_constants", code: constantsModule(ctx) },
    { module: "_types", code: typesModule(ctx) },
    { module: "_utils", code: utilsModule(ctx) },
    { module: "_exceptions", code: exceptionsModule(ctx) },
    ...(validationSource ? [{ module: "_validation", code: validationSource }] : []),
    { module: "_streaming", code: streamingModule(ctx) },
    ...typeBlocks.map((code) => ({ module: "types/__init__", code })),
    { module: "_base_client", code: renameRuntimeBase(baseClientModule(ctx)) },
    ...resourceBlocks,
    ...rawBlocks,
    ...clientBlocks,
  ];

  const resourceTypes = pyGroups.flatMap(([_ns, rows]) => {
    const planned = planFor(rows[0]!.resource, rows[0]!.op);
    return [planned.semantic.py.resourceClass, planned.semantic.py.asyncResourceClass];
  }).concat(pyHolderNamespaces.flatMap((holder) => [holder.py.resourceClass, holder.py.asyncResourceClass]));
  const publicNames = [...new Set([
    "NOT_GIVEN", "JsonNull", "JSON_NULL", "BearerAuth", "ApiKeyAuth", "BasicAuth", "ApiResponse",
    "AuthCredential", "AuthProvider", "AsyncAuthProvider", "AuthConfig", "AsyncAuthConfig", "RetryContext",
    "Backoff", "AsyncBackoff", "Sleep", "AsyncSleep", "Upload",
    ...typeAliases.values(), ...reg.types.keys(), ...[...responseModels.values()].map((model) => model.name),
    ...(pyValidationTables ? ["ValidationError"] : []),
    "ApiError", "AuthenticationError", "ForbiddenError", "RateLimitError", "BadRequestError",
    "UnprocessableEntityError", "ApiTimeoutError", "RequestAbortedError", "ApiConnectionError", "AuthProviderError",
    "ResponseDecodeError", "InternalServerError", "NotFoundError", "ConflictError", "GraphqlError", "PaginationError",
    "RawAPI", "AsyncRawAPI", className, asyncClassName, ...resourceTypes,
  ])].sort();
  const resourceExports = pyGroups.map(([ns, rows]) => {
    const planned = planFor(rows[0]!.resource, rows[0]!.op);
    return { file: moduleNames.get(ns)!, names: [planned.semantic.py.asyncResourceClass, planned.semantic.py.resourceClass].sort() };
  }).concat(pyHolderNamespaces.map((holder) => ({ file: moduleNames.get(holder.py.resource)!, names: [holder.py.asyncResourceClass, holder.py.resourceClass].sort() })));

  const probe = linkPythonSdk(blocks, { layers: PY_MODULE_LAYERS, docs: PY_MODULE_DOCS });
  const byModule = new Map<string, string[]>();
  for (const name of [...publicNames, "TimeoutError", "__title__", "__version__"]) {
    const home = probe.definedIn.get(name);
    if (!home) continue;
    const list = byModule.get(home) ?? [];
    list.push(name);
    byModule.set(home, list);
  }
  const order = (module: string) => PY_MODULE_LAYERS.findIndex((layer) => layer === module || (layer.endsWith("/*") && module.startsWith(layer.slice(0, -1))));
  const initImports = [...byModule.entries()]
    .sort(([a], [b]) => order(a) - order(b) || a.localeCompare(b))
    .map(([module, list]) => {
      const sorted = [...list].sort();
      const target = relativeFrom("__init__", module);
      const rendered = sorted.map((name) => `${name} as ${name}`);
      return rendered.join(", ").length > 70
        ? `from ${target} import (\n${rendered.map((name) => `    ${name},`).join("\n")}\n)`
        : `from ${target} import ${rendered.join(", ")}`;
    });
  const quickstart = clientExample
    ? `

Example:
    >>> from ${brand.importName} import ${className}
    >>> client = ${className}()  # reads ${brand.tokenEnv}
    >>> ${clientExample}`
    : "";
  const initDoc = `"""Python SDK for ${escapePyDoc(api.name)}.

${className} is the synchronous client and ${asyncClassName} the asynchronous one. Both
share these types and errors. Credentials come from the ${brand.tokenEnv} environment
variable unless the constructor is given \`token\` or \`api_key\`.${quickstart}
"""`;
  const initModule = `${initDoc}

from __future__ import annotations

${initImports.join("\n")}

__all__ = ${JSON.stringify([...publicNames, "__version__"].sort(), null, 4).replace(/\n]$/, ",\n]")}
`;
  const resourcesInit = `"""Resource classes, one module per API resource."""

from __future__ import annotations

${resourceExports.map(({ file, names }) => `from .${file} import ${names.map((name) => `${name} as ${name}`).join(", ")}`).join("\n")}

__all__ = ${JSON.stringify(resourceExports.flatMap(({ names }) => names).sort(), null, 4).replace(/\n]$/, ",\n]")}
`;
  const linked = linkPythonSdk(blocks, {
    layers: PY_MODULE_LAYERS,
    docs: PY_MODULE_DOCS,
    singleFileDoc: `Single-file build of the ${brand.importName} package for tools that load one module. The package under src/ is what ships.`,
    verbatim: { __init__: initModule, ...(resourceExports.length ? { "resources/__init__": resourcesInit } : {}) },
  });
  const allLine = `__all__ = ${JSON.stringify(publicNames, null, 4)}`;
  const singleDoc = `__doc__ = "Generated HTTP client for ${escapePyDoc(api.name).replace(/"/g, '\\"')}. Sync is the default import. ${asyncClassName} is the async client. Both share these types."`;
  const single = linked.singleFile.replace("\n\n\n", `\n\n${singleDoc}\n${allLine}\n\n\n`);
  emitted?.push({ target: "python", operations: [...pyEmitted.values()] });
  return { singleFile: single, modules: linked.modules };
}
