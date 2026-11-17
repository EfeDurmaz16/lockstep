/**
 * The Go module emitter. `generateGoKit` returns every file under `go/` plus
 * the plan the check harness uses to call the same methods a customer calls.
 *
 * Shape (go-github and stripe-go style):
 *
 *	client := harbor.NewClient(harbor.WithAPIKey(key))
 *	order, err := client.Orders.Get(ctx, "ord_1")
 *	for order, err := range client.Orders.ListAutoPaging(ctx, &harbor.ListOrdersParams{Limit: harbor.Ptr(int64(50))}) {}
 *
 * context.Context first, required path parameters positional, the request body
 * next, then one params struct for query, header and cookie parameters, then
 * per-call options.
 */

import type { ApiIR, Operation, Param, Schema } from "../ir.js";
import { operationsOf, operationRouteRef } from "../ir.js";
import { dispatchParams } from "../schema.js";
import { GoModels, type GoScalar, type GoType } from "./model.js";
import { GoNames, goDoc, goEnvPrefix, goExported, goLocal, goPackageName, goString, goTag, goTagName, sanitizeDoc } from "./names.js";
import {
  GO_HEADER,
  GO_RUNTIME_NAMES,
  goClientFile,
  goErrorsFile,
  goFormFile,
  goPaginationFile,
  goStreamFile,
  goTypesFile,
  goParamsFile,
  type GoAuthSchemeSpec,
  type GoRuntimeContext,
} from "./runtime.js";
import { goDocsFiles } from "./docs.js";
import { goFormat } from "./format.js";

/** The oldest Go the module supports: range-over-func iterators (1.23) and the omitzero tag (1.24). */
export const GO_FLOOR = "1.24";

export interface GoSurfaceRow {
  readonly operationId: string;
  readonly method: string;
  readonly path: string;
  readonly semantic: { readonly ts: { readonly resource: string; readonly method: string } };
}

export interface GoKitOptions {
  /** The rows of the kit's surface plan, so Go names follow TypeScript and Python. */
  surface: readonly GoSurfaceRow[];
  /** SDK version, from the kit. */
  version: string;
  /** Display name, e.g. `Harbor`. */
  product: string;
  /** Repository URL from `publish.repository`, used for the module path. */
  repository?: string;
  /** The generator's own answer to "does this operation get a pager". */
  isPageable: (op: Operation) => boolean;
}

export type GoResultKind = "pointer" | "value" | "none" | "stream" | "download";

export interface GoParamField {
  location: "query" | "header" | "cookie";
  wire: string;
  field: string;
  /** JSON tag the harness keys a scenario value by. */
  tag: string;
  scalar?: GoScalar;
  required: boolean;
  schema: Schema;
}

export interface GoOperationPlan {
  /** Index in operationsOf(api). */
  index: number;
  route: string;
  service: string;
  serviceType: string;
  method: string;
  pager?: string;
  pagerItem?: string;
  pathArgs: { wire: string; local: string; scalar: GoScalar; type: string }[];
  body?: { type: string; optional: boolean; encoding: "json" | "form" | "multipart" };
  params?: { type: string; byValue: boolean; fields: GoParamField[] };
  result: { kind: GoResultKind; type: string };
  example?: { print: string; output: string };
}

export interface GoKitPlan {
  module: string;
  pkg: string;
  envPrefix: string;
  floor: string;
  operations: GoOperationPlan[];
  /** Go struct name to the JSON members its schema declares. The check harness
   *  flags any of them that a decoded value keeps in ExtraFields. */
  declared: Record<string, string[]>;
  /** Set when the module cannot express part of the API; the check harness reports it. */
  unsupported?: string;
}

export interface GoKit {
  files: Record<string, string>;
  plan: GoKitPlan;
}

/** `https://github.com/acme/harbor-sdk.git` -> `github.com/acme/harbor-sdk/go`; else a placeholder the README tells the owner to change. */
export function goModulePath(pkg: string, repository?: string, version = "0.1.0"): string {
  // Go modules carry their major version in the path from v2 on: a v2.0.0 tag
  // on a path without /v2 cannot be fetched with go get.
  const major = Number(/^v?(\d+)\./.exec(version.trim())?.[1] ?? "0");
  const suffix = major >= 2 ? `/v${major}` : "";
  if (repository) {
    const cleaned = repository.trim().replace(/^git\+/, "").replace(/^[a-z]+:\/\//i, "").replace(/^git@([^:]+):/, "$1/").replace(/\.git$/, "").replace(/\/+$/, "");
    if (/^[a-z0-9.-]+\.[a-z]{2,}\/[A-Za-z0-9._~-]+\/[A-Za-z0-9._~-]+$/.test(cleaned)) return `${cleaned.toLowerCase()}/go${suffix}`;
  }
  return `example.com/${pkg}${suffix}`;
}

interface Built {
  plan: GoOperationPlan;
  code: string;
  paramsDecl?: string;
}

export function generateGoKit(api: ApiIR, options: GoKitOptions): GoKit {
  const pkg = goPackageName(options.product || api.name);
  const envPrefix = goEnvPrefix(pkg);
  const module = goModulePath(pkg, options.repository, options.version);
  const names = new GoNames([...GO_RUNTIME_NAMES, "Client"]);
  const ops = operationsOf(api);
  const graphql = ops.some((op) => op.graphql);
  const services = new Map<string, { field: string; type: string; methods: Set<string>; built: Built[] }>();
  const serviceFieldNames = new Set(["Do"]);
  for (const row of options.surface) {
    const resource = row.semantic.ts.resource;
    if (services.has(resource)) continue;
    let field = goExported(resource, "API");
    while (serviceFieldNames.has(field)) field = `${field}API`;
    serviceFieldNames.add(field);
    services.set(resource, { field, type: names.take(`${field}Service`), methods: new Set(), built: [] });
  }
  const models = new GoModels(api, names);
  const authSchemes = compiledAuthSchemes(api);
  const legacyScheme = api.authRequirements?.[0]?.schemes[0]?.name ?? Object.keys(authSchemes).sort()[0] ?? "";
  const requirementsFor = (op: Operation): string[][] => {
    const requirements = op.authRequirements ?? api.authRequirements
      ?? (Object.keys(authSchemes).length ? [{ schemes: [{ name: Object.keys(authSchemes).sort()[0]!, scopes: [] }] }] : []);
    return requirements.map((alternative) => alternative.schemes.map((scheme) => scheme.name));
  };

  let pagination = false;
  let stream = false;
  let form = false;
  let multipart = false;
  for (const row of options.surface) {
    const index = ops.findIndex((op) => op.id === row.operationId && op.method.toUpperCase() === row.method && op.path === row.path);
    const op = ops[index];
    if (!op || op.graphql) continue;
    const service = services.get(row.semantic.ts.resource)!;
    const candidates = goMethodNames(row.semantic.ts.method, op, service.field, returnsRows(op, models, options.isPageable(op)));
    let method = candidates.find((name) => !service.methods.has(name)) ?? candidates[candidates.length - 1]!;
    while (service.methods.has(method)) method = `${method}Op`;
    service.methods.add(method);
    const built = buildOperation(op, index, service, method, models, names, requirementsFor(op), options.isPageable(op));
    if (built.plan.pager) {
      pagination = true;
      service.methods.add(built.plan.pager);
    }
    if (built.plan.result.kind === "stream") stream = true;
    if (built.plan.body?.encoding === "form") form = true;
    if (built.plan.body?.encoding === "multipart") {
      form = true;
      multipart = true;
    }
    service.built.push(built);
  }

  const ctx: GoRuntimeContext = {
    pkg,
    product: options.product || pkg,
    envPrefix,
    baseUrl: api.baseUrl,
    version: options.version,
    apiVersion: api.version,
    authSchemes,
    legacyScheme,
    services: [...services.values()].filter((service) => service.built.length).map((service) => ({
      field: service.field,
      type: service.type,
      doc: `groups the ${service.field} operations.`,
    })),
  };
  const files: Record<string, string> = {
    "go/go.mod": `module ${module}\n\ngo ${GO_FLOOR}\n`,
    "go/client.go": goClientFile(ctx),
    "go/errors.go": goErrorsFile(ctx),
    "go/types.go": goTypesFile(ctx),
    "go/version.go": `${GO_HEADER}\n\npackage ${pkg}\n\n// Version is the version of this SDK. It is sent in the User-Agent header.\nconst Version = ${goString(options.version)}\n\n// APIVersion is the version of the API description this SDK was generated from.\nconst APIVersion = ${goString(api.version)}\n`,
    "go/models.go": models.render(pkg, GO_HEADER),
  };
  if (pagination) files["go/pagination.go"] = goPaginationFile(ctx);
  if (stream) files["go/stream.go"] = goStreamFile(ctx);
  if (form) files["go/form.go"] = goFormFile(ctx, multipart);
  const fileNames = new Set(Object.keys(files));
  for (const [resource, service] of services) {
    if (!service.built.length) continue;
    let file = `go/${goLocal(resource).replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`).replace(/^_/, "").replace(/_value$/, "")}.go`;
    if (fileNames.has(file) || /_test\.go$/.test(file) || /_(windows|linux|darwin|js|wasm|amd64|arm64|386|arm)\.go$/.test(file)) file = file.replace(/\.go$/, "_service.go");
    fileNames.add(file);
    files[file] = renderService(pkg, service);
  }
  // One package-level helper for structured parameters, emitted once and only
  // when a service spells one: two service files used to declare it twice.
  if (Object.values(files).some((text) => text.includes("paramValues("))) files["go/params.go"] = goParamsFile(ctx);
  const plan: GoKitPlan = {
    module,
    pkg,
    envPrefix,
    floor: GO_FLOOR,
    operations: [...services.values()].flatMap((service) => service.built.map((built) => built.plan)),
    declared: models.declaredMembers(),
    ...(graphql ? { unsupported: "GraphQL operations are not generated for Go yet" } : {}),
  };
  Object.assign(files, goDocsFiles(api, plan, models, ctx));
  for (const name of Object.keys(files)) {
    if (name.endsWith(".go")) files[name] = goFormat(files[name]!);
  }
  return { files, plan };
}

/**
 * Go method names for a surface row, best first; the last is the name
 * TypeScript uses, the fallback when a shorter one is taken.
 *
 * - TypeScript falls back to the namespaced operationId when it cannot name an
 *   operation (GitHub's actions/list-x becomes actions_listX). The service
 *   already groups the call, so Go drops the namespace and a prefix that
 *   repeats the service: Orgs.ListX, not Orgs.ActionsListX or Orgs.OrgsListX.
 * - List promises rows. A read that answers one object, raw JSON or a file is
 *   a Get, and a server-sent event stream is a Stream.
 */
export function goMethodNames(tsMethod: string, op: Pick<Operation, "id" | "stream">, serviceField: string, rows: boolean): string[] {
  const full = goExported(tsMethod, "Call");
  const namespaced = /^[A-Za-z][A-Za-z0-9]*_([a-z][A-Za-z0-9_]*)$/.exec(tsMethod);
  let method = namespaced && op.id.includes("/") ? goExported(namespaced[1]!, "Call") : full;
  if (method.length > serviceField.length && method.startsWith(serviceField) && /[A-Z]/.test(method.charAt(serviceField.length))) {
    method = method.slice(serviceField.length);
  }
  if (!rows && /^List(?=[A-Z0-9]|$)/.test(method)) method = `${op.stream ? "Stream" : "Get"}${method.slice(4)}`;
  return method === full ? [full] : [method, full];
}

/** True when the operation answers rows: a JSON list, or a page the pager walks. */
function returnsRows(op: Operation, models: GoModels, pageable: boolean): boolean {
  if (op.stream || (op.successMediaType && !/json/i.test(op.successMediaType))) return false;
  return pageable || models.resolve(op.success).kind === "array";
}

function compiledAuthSchemes(api: ApiIR): Record<string, GoAuthSchemeSpec> {
  const declared = api.authSchemes ?? {};
  if (Object.keys(declared).length) {
    return Object.fromEntries(Object.entries(declared).map(([name, scheme]) => [name, { kind: scheme.kind, in: scheme.in, name: scheme.name }]));
  }
  const legacy = api.authScheme ?? { kind: api.auth };
  if (legacy.kind === "none") return {};
  return { $default: { kind: legacy.kind, in: legacy.in, name: legacy.name } };
}

function zeroValue(kind: GoResultKind, type: GoType | undefined): string {
  if (kind === "pointer" || kind === "stream" || kind === "download") return "nil";
  if (!type) return "nil";
  if (type.kind === "slice" || type.kind === "map" || type.kind === "raw") return "nil";
  if (type.kind === "union") return `${type.expr}{}`;
  if (type.kind === "enum" || type.scalar === "string") return '""';
  if (type.scalar === "bool") return "false";
  return "0";
}

function scalarText(scalar: GoScalar | undefined, kind: string, expr: string): string {
  if (kind === "enum") return `string(${expr})`;
  if (scalar === "int64") return `strconv.FormatInt(${expr}, 10)`;
  if (scalar === "float64") return `formatFloat(${expr})`;
  if (scalar === "bool") return `strconv.FormatBool(${expr})`;
  return expr;
}

function paramGoType(models: GoModels, param: Param, context: string): GoType {
  return models.typeOf(param.schema, context);
}

function buildOperation(
  op: Operation,
  index: number,
  service: { field: string; type: string },
  method: string,
  models: GoModels,
  names: GoNames,
  auth: string[][],
  pageable: boolean,
): Built {
  const opName = goExported(op.id, "Operation");
  const route = operationRouteRef(op);
  // Path arguments, positional after ctx.
  const usedLocals = new Set<string>();
  const pathArgs = op.pathParams.map((param) => {
    let local = goLocal(param.name);
    while (usedLocals.has(local)) local = `${local}2`;
    usedLocals.add(local);
    const declared = paramGoType(models, param, `${opName}${goExported(param.name)}`);
    // A path segment is text. A union (GitHub's workflow_id is an integer or a
    // file name), an object or a list there takes the segment as a string.
    const type: GoType = declared.kind === "scalar" || declared.kind === "enum" ? declared : { expr: "string", kind: "scalar", scalar: "string" };
    const scalar: GoScalar = type.scalar ?? "string";
    return { wire: param.name, local, scalar, type };
  });

  // Request body.
  const bodyEncoding = op.bodyEncoding ?? "json";
  let bodyPlan: GoOperationPlan["body"];
  let bodyType: GoType | undefined;
  if (op.body) {
    bodyType = models.typeOf(op.body, `${opName}Body`);
    const optional = !op.bodyRequired;
    const valueKinds = bodyType.kind === "slice" || bodyType.kind === "map" || bodyType.kind === "raw" || bodyType.kind === "union";
    const expr = optional && !valueKinds ? `*${bodyType.expr}` : bodyType.expr;
    bodyPlan = { type: expr, optional, encoding: bodyEncoding };
  }

  // Params struct: query, header and cookie parameters.
  const paramRows: { param: Param; location: GoParamField["location"] }[] = [
    ...op.queryParams.map((param) => ({ param, location: "query" as const })),
    ...op.headerParams.map((param) => ({ param, location: "header" as const })),
    ...op.cookieParams.map((param) => ({ param, location: "cookie" as const })),
  ];
  let paramsDecl: string | undefined;
  let paramsPlan: GoOperationPlan["params"];
  if (paramRows.length) {
    const typeName = names.take(`${opName}Params`);
    const fieldNames = new Set<string>();
    const tags = new Set<string>();
    const fields: (GoParamField & { goType: GoType; doc: string[] })[] = [];
    for (const { param, location } of paramRows) {
      let field = goExported(param.name, "Param");
      if (fieldNames.has(field)) field = `${field}${goExported(location)}`;
      while (fieldNames.has(field)) field = `${field}2`;
      fieldNames.add(field);
      // The params tag only keys check's scenario values; a name a tag cannot
      // carry is keyed by the Go field name instead.
      let tag = goTagName(param.name) ? param.name : field;
      if (tags.has(tag)) tag = `${location}.${tag}`;
      tags.add(tag);
      const goType = paramGoType(models, param, `${typeName}${field}`);
      fields.push({
        location,
        wire: param.name,
        field,
        tag,
        scalar: goType.scalar,
        required: param.required,
        schema: param.schema,
        goType,
        doc: goDoc(field, param.description, `is the ${goString(param.name)} ${location} parameter.`, "\t"),
      });
    }
    const byValue = fields.some((field) => field.required);
    paramsPlan = { type: typeName, byValue, fields: fields.map(({ goType: _goType, doc: _doc, ...rest }) => rest) };
    paramsDecl = renderParams(typeName, opName, route, fields, byValue, models);
  }

  // Result.
  let resultKind: GoResultKind;
  let resultType: GoType | undefined;
  const nonJsonMedia = op.successMediaType && !/json/i.test(op.successMediaType);
  if (op.stream) {
    resultKind = "stream";
    resultType = models.typeOf(op.success, `${opName}Event`);
  } else if (nonJsonMedia) {
    resultKind = "download";
  } else if (op.successStatus === 204 || op.successStatus === 205) {
    resultKind = "none";
  } else {
    resultType = models.typeOf(op.success, `${opName}Response`);
    resultKind = resultType.kind === "struct" ? "pointer" : "value";
  }
  const resultExpr = resultKind === "stream"
    ? `*Stream[${resultType!.expr}]`
    : resultKind === "download"
      ? "io.ReadCloser"
      : resultKind === "pointer"
        ? `*${resultType!.expr}`
        : resultType?.expr ?? "";
  const zero = zeroValue(resultKind, resultType);

  // Signature.
  const args = ["ctx context.Context", ...pathArgs.map((arg) => `${arg.local} ${arg.type.expr}`)];
  if (bodyPlan) args.push(`body ${bodyPlan.type}`);
  if (paramsPlan) args.push(`params ${paramsPlan.byValue ? "" : "*"}${paramsPlan.type}`);
  args.push("opts ...Option");
  const returns = resultKind === "none" ? "error" : `(${resultExpr}, error)`;

  // Request construction, shared by the method and the pager.
  const build = (fail: (err: string) => string): string[] => {
    const lines: string[] = [];
    for (const arg of pathArgs) {
      if (arg.scalar === "string") {
        lines.push(`\tif ${arg.local} == "" {`, `\t\t${fail(`fmt.Errorf("%w: ${arg.wire}", ErrMissingPathParam)`)}`, "\t}");
      }
    }
    const segments = op.path.split(/(\{[^}]+\})/).filter(Boolean).map((segment) => {
      const match = /^\{([^}]+)\}$/.exec(segment);
      if (!match) return goString(segment);
      const arg = pathArgs.find((item) => item.wire === match[1]);
      if (!arg) return goString(segment);
      return `escapePathParam(${scalarText(arg.scalar, arg.type.kind, arg.local)})`;
    });
    const dispatch = dispatchParams(op);
    const fieldsLit: string[] = [
      `method: ${goString(op.method.toUpperCase())}`,
      `route: ${goString(op.path)}`,
      `path: ${segments.join(" + ") || '""'}`,
    ];
    if (op.idempotent) fieldsLit.push("idempotent: true");
    // A stream or a download is read after the call returns: the per-attempt
    // timeout must not cut its body.
    if (op.stream || nonJsonMedia) fieldsLit.push("streaming: true");
    if (op.headerParams.some((param) => param.name.toLowerCase() === "idempotency-key")) fieldsLit.push("mintKey: true");
    const accept = op.stream ? (op.successMediaType ?? "text/event-stream") : op.successMediaType;
    if (accept) fieldsLit.push(`accept: ${goString(accept)}`);
    if (auth.length) fieldsLit.push(`auth: [][]string{${auth.map((alternative) => `{${alternative.map(goString).join(", ")}}`).join(", ")}}`);
    if (Object.keys(dispatch.query).length) {
      fieldsLit.push(`query: url.Values{${Object.entries(dispatch.query).map(([key, value]) => `${goString(key)}: {${goString(value)}}`).join(", ")}}`);
    }
    if (Object.keys(dispatch.headers).length) {
      fieldsLit.push(`header: http.Header{${Object.entries(dispatch.headers).map(([key, value]) => `${goString(canonicalHeader(key))}: {${goString(value)}}`).join(", ")}}`);
    }
    lines.push("\tr := &request{", ...fieldsLit.map((field) => `\t\t${field},`), "\t}");
    if (bodyPlan) {
      // An optional body is a pointer, a slice, a map or raw JSON (nil when
      // absent) or a union, a struct value whose IsZero is its presence test.
      if (bodyPlan.optional && bodyType?.kind === "union") lines.push("\tif !body.IsZero() {", "\t\tr.body, r.hasBody = body, true", "\t}");
      else if (bodyPlan.optional) lines.push("\tif body != nil {", "\t\tr.body, r.hasBody = body, true", "\t}");
      else lines.push("\tr.body, r.hasBody = body, true");
      if (bodyEncoding === "form") lines.push("\tr.encode = func() ([]byte, string, error) { return encodeForm(r.body) }");
      if (bodyEncoding === "multipart") lines.push("\tr.encode = func() ([]byte, string, error) { return encodeMultipart(r.body) }");
    }
    if (paramsPlan) lines.push("\tparams.apply(r)");
    return lines;
  };

  const doc = [
    ...goDoc(method, op.summary, `calls ${route}.`),
    ...(op.description && op.description.trim() !== (op.summary ?? "").trim()
      ? ["//", ...sanitizeDoc(op.description).split("\n").map((line) => (line ? `// ${line}` : "//"))]
      : []),
    "//",
    `// API route: ${route}`,
    ...(op.errorStatuses.length ? [`// Documented error statuses: ${[...new Set(op.errorStatuses)].sort((a, b) => a - b).join(", ")}. They arrive as [*APIError].`] : []),
    ...(op.deprecated ? ["//", "// Deprecated: the API description marks this operation deprecated."] : []),
  ].map((line) => line.replace(/^\/\/ $/, "//"));
  const body: string[] = [];
  body.push(...build((err) => resultKind === "none" ? `return ${err}` : `return ${zero}, ${err}`));
  if (resultKind === "none") {
    body.push("\treturn s.client.call(ctx, r, nil, opts)");
  } else if (resultKind === "stream") {
    body.push(
      "\tres, err := s.client.send(ctx, r, opts)",
      "\tif err != nil {",
      "\t\treturn nil, err",
      "\t}",
      `\treturn newStream[${resultType!.expr}](r, res), nil`,
    );
  } else if (resultKind === "download") {
    body.push(
      "\tres, err := s.client.send(ctx, r, opts)",
      "\tif err != nil {",
      "\t\treturn nil, err",
      "\t}",
      "\treturn res.Body, nil",
    );
  } else {
    body.push(
      `\tvar out ${resultType!.expr}`,
      "\tif err := s.client.call(ctx, r, &out, opts); err != nil {",
      `\t\treturn ${zero}, err`,
      "\t}",
      `\treturn ${resultKind === "pointer" ? "&out" : "out"}, nil`,
    );
  }
  const code: string[] = [
    ...doc,
    `func (s *${service.type}) ${method}(${args.join(", ")}) ${returns} {`,
    ...body,
    "}",
  ];

  let pager: string | undefined;
  let pagerItem: string | undefined;
  if (pageable && op.pagination && resultType && !op.stream && resultKind !== "download" && resultKind !== "none") {
    const item = pageItemType(models, op, resultType);
    pager = `${method}AutoPaging`;
    pagerItem = item.expr;
    const p = op.pagination;
    const spec = [
      `style: ${goString(p.style)}`,
      `param: ${goString(p.param)}`,
      ...(p.limitParam ? [`limitParam: ${goString(p.limitParam)}`] : []),
      ...(p.itemsPath ? [`itemsPath: ${goString(p.itemsPath)}`] : []),
      ...(p.cursorPath ? [`cursorPath: ${goString(p.cursorPath)}`] : []),
    ];
    code.push(
      "",
      `// ${pager} iterates over every ${item.expr} that ${method} pages through,`,
      "// fetching the next page only when the loop reaches it. Break out of the",
      "// loop to stop; an error ends the iteration.",
      "//",
      `//\tfor item, err := range client.${service.field}.${pager}(ctx, ${paramsPlan ? (paramsPlan.byValue ? `${paramsPlan.type}{}` : "nil") : ""}) {`,
      "//\t\tif err != nil {",
      "//\t\t\treturn err",
      "//\t\t}",
      "//\t\t_ = item",
      "//\t}",
      `func (s *${service.type}) ${pager}(${args.join(", ")}) iter.Seq2[${item.expr}, error] {`,
      ...build((err) => `return failedSeq[${item.expr}](${err})`),
      `\treturn paginate[${item.expr}](ctx, s.client, r, pageSpec{${spec.join(", ")}}, opts)`,
      "}",
    );
  }

  return {
    plan: {
      index,
      route,
      service: service.field,
      serviceType: service.type,
      method,
      ...(pager ? { pager, pagerItem } : {}),
      pathArgs: pathArgs.map(({ wire, local, scalar, type }) => ({ wire, local, scalar, type: type.expr })),
      ...(bodyPlan ? { body: bodyPlan } : {}),
      ...(paramsPlan ? { params: paramsPlan } : {}),
      result: { kind: resultKind, type: resultType?.expr ?? "" },
    },
    code: code.join("\n"),
    paramsDecl,
  };
}

function canonicalHeader(name: string): string {
  return name.split("-").map((part) => part ? part[0]!.toUpperCase() + part.slice(1).toLowerCase() : part).join("-");
}

function pageItemType(models: GoModels, op: Operation, result: GoType): GoType {
  const path = op.pagination?.itemsPath;
  if (!path || path === "$") return result.kind === "slice" && result.elem ? result.elem : { expr: "json.RawMessage", kind: "raw" };
  let schema: Schema = op.success;
  for (const part of path.replace(/^\$\.?/, "").split(".").filter(Boolean)) {
    const resolved = models.resolve(schema);
    if (resolved.kind !== "object" || !resolved.properties[part]) return { expr: "json.RawMessage", kind: "raw" };
    schema = resolved.properties[part]!;
  }
  const resolved = models.resolve(schema);
  if (resolved.kind !== "array") return { expr: "json.RawMessage", kind: "raw" };
  // The struct field type was already built when the response type was; asking
  // again with the same schema object returns the same Go type.
  const arrayType = models.typeOf(schema, `${goExported(op.id)}Item`);
  return arrayType.elem ?? { expr: "json.RawMessage", kind: "raw" };
}

function renderParams(
  typeName: string,
  opName: string,
  route: string,
  fields: (GoParamField & { goType: GoType; doc: string[] })[],
  byValue: boolean,
  models: GoModels,
): string {
  const lines = [
    `// ${typeName} holds the query, header and cookie parameters of ${opName}`,
    `// (${route}). ${byValue ? "Required fields are values; optional fields are pointers or slices left nil to omit them." : "Every field is optional: leave it nil to omit it, or pass a nil *" + typeName + "."}`,
    `type ${typeName} struct {`,
  ];
  for (const field of fields) {
    const { expr } = field.required ? { expr: field.goType.expr } : models.fieldType(field.goType, false, false);
    const tagged = expr.startsWith("Nullable[") ? `*${field.goType.expr}` : expr;
    lines.push(...field.doc, `\t${field.field} ${tagged} ${goTag(`json:${goString(`${field.tag},omitempty`)}`)}`);
  }
  lines.push("}", "");
  const receiver = byValue ? `(p ${typeName})` : `(p *${typeName})`;
  lines.push(`func ${receiver} apply(r *request) {`);
  if (!byValue) lines.push("\tif p == nil {", "\t\treturn", "\t}");
  const hasQuery = fields.some((field) => field.location === "query");
  const hasHeader = fields.some((field) => field.location === "header");
  if (hasQuery) lines.push("\tif r.query == nil {", "\t\tr.query = url.Values{}", "\t}");
  if (hasHeader) lines.push("\tif r.header == nil {", "\t\tr.header = http.Header{}", "\t}");
  for (const field of fields) {
    const name = `p.${field.field}`;
    const type = field.goType;
    const emit = (valueExpr: string): string => {
      if (field.location === "query") return `r.query.Add(${goString(field.wire)}, ${valueExpr})`;
      if (field.location === "header") return `r.header.Add(${goString(field.wire)}, ${valueExpr})`;
      return `r.cookies = append(r.cookies, escapeComponent(${goString(field.wire)})+"="+escapeComponent(${valueExpr}))`;
    };
    const scalar = (item: GoType): boolean => item.kind === "scalar" || item.kind === "enum";
    const text = (expr: string, item: GoType): string => scalarText(item.scalar, item.kind as "scalar" | "enum", expr);
    // A structured value (a union, a map, raw JSON, a list of objects) is
    // spelled the way the TypeScript client spells it: one value per list
    // item, a string bare, anything else as compact JSON. See paramValues.
    const structured = (expr: string, indent: string): string[] => [
      `${indent}for _, value := range paramValues(${expr}) {`,
      `${indent}\t${emit("value")}`,
      `${indent}}`,
    ];
    if (type.kind === "slice") {
      const item = type.elem ?? { expr: "string", kind: "scalar", scalar: "string" as const };
      if (scalar(item)) lines.push(`\tfor _, item := range ${name} {`, `\t\t${emit(text("item", item))}`, "\t}");
      else lines.push(`\tfor _, item := range ${name} {`, ...structured("item", "\t\t"), "\t}");
    } else if (type.kind === "union") {
      // A union is a struct value; IsZero is its presence test.
      lines.push(`\tif !${name}.IsZero() {`, ...structured(name, "\t\t"), "\t}");
    } else if (type.kind === "map" || type.kind === "raw") {
      lines.push(`\tif ${name} != nil {`, ...structured(name, "\t\t"), "\t}");
    } else if (!scalar(type)) {
      lines.push(...structured(name, "\t"));
    } else if (field.required) {
      lines.push(`\t${emit(text(name, type))}`);
    } else {
      lines.push(`\tif ${name} != nil {`, `\t\t${emit(text(`*${name}`, type))}`, "\t}");
    }
  }
  lines.push("}");
  return lines.join("\n");
}

function renderService(pkg: string, service: { field: string; type: string; built: Built[] }): string {
  const parts = [
    `// ${service.type} groups the ${service.field} operations. Reach it as Client.${service.field}.`,
    `type ${service.type} struct {`,
    "\tclient *Client",
    "}",
  ];
  for (const built of service.built) {
    if (built.paramsDecl) parts.push("", built.paramsDecl);
    parts.push("", built.code);
  }
  const source = parts.join("\n");
  const imports = ["context"];
  if (/\bfmt\./.test(source)) imports.push("fmt");
  if (/\bio\./.test(source)) imports.push("io");
  if (/\biter\./.test(source)) imports.push("iter");
  if (/\bjson\./.test(source)) imports.push("encoding/json");
  if (/\bhttp\./.test(source)) imports.push("net/http");
  if (/\burl\./.test(source)) imports.push("net/url");
  if (/\bstrconv\./.test(source)) imports.push("strconv");
  imports.sort();
  return `${GO_HEADER}\n\npackage ${pkg}\n\nimport (\n${imports.map((name) => `\t${goString(name)}`).join("\n")}\n)\n\n${source}\n`;
}
