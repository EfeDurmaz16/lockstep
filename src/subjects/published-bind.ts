/**
 * The binding rule of a published SDK (design-pr5 4.12, DECISIONS.md 2026-12-01): which method of
 * the package answers for each spec operation, and how the operation's inputs become that method's
 * arguments. Read from the SDK's model (src/read), never guessed from a name.
 *
 *  1. Operation to request: the reader's claims against the spec. A request fact the claims match to
 *     an operation (exact template, or a hole where the spec has a literal) sends that operation. A
 *     fact with a name-guessed field is never matched.
 *  2. Request to method: the public methods whose routes list the fact. A raw-response twin
 *     (`with_raw_response.x`, `withRawResponse`) and an alias are skipped; the shortest call path wins,
 *     then the first by name. Two operations that end on one method are both bound to it.
 *  3. Arguments: a path hole goes to the parameter the reader bound it to; a body to the parameter, or
 *     the keywords, the reader bound it to. What the reader left unbound follows the package's
 *     language: Python takes keywords named as the wire name (or its snake_case), TypeScript takes
 *     one request object keyed by wire name when the method's first parameter is that object. A
 *     name no parameter takes is not dropped in silence: the adapter refuses the call and the judge
 *     names the input the subject has no keyword for (LS-KIT-CONSTRUCT-DROPPED, advisory).
 *
 * An operation no fact sends, or whose fact no public method reaches, is unbound with the reason.
 */
import type { ClaimSet } from "../read/claims/claim.js";
import type { BodyBinding, MethodNode, MethodRoute, ParamRef, RequestFact, SdkModel } from "../read/model.js";
import type { Contract, ContractOperation } from "../contract/types.js";

/** How one operation is called on a published package. JSON: the adapter module reads it as data. */
export interface PublishedCall {
  /** Call path from the client ("payments", "retrieve"). */
  path: string[];
  /**
   * kwargs: Python keywords. object: one request object (TypeScript), keyed by wire name unless a
   * name is listed. positional: arguments by index (TypeScript).
   */
  style: "kwargs" | "object" | "positional";
  /** Wire name to the keyword or object key, per location, where the reader bound one. */
  names: { path: Record<string, string>; query: Record<string, string>; header: Record<string, string>; body: Record<string, string> };
  /** The whole body is one argument: its keyword (kwargs) or its index (positional). */
  bodyParam?: string | number;
  /** positional: path holes by wire name to an argument index, and the index the query object goes to. */
  positions?: { path: Record<string, number>; query?: number };
  /** positional: the index of the request options parameter, when the method names one. */
  optionsIndex?: number;
  /** object style: a body that is not one object of fields (a union, a list, a scalar) goes whole under this key. */
  bodyKey?: string;
  /** Query parameters the spec declares with `content: application/json`: the method takes their JSON text. */
  jsonQuery?: string[];
  /** object style: the declared type of the request object, as the reader read the parameter ("Whop.CreateOverridesRequest"). */
  requestType?: string;
}

export interface PublishedBindings {
  calls: Record<string, PublishedCall>;
  /** Operation key to why the package cannot be asked for it. */
  unbound: Map<string, string>;
  /** Operation key to the call path that answers it, for the report. */
  methods: Record<string, string>;
}

/** Call paths a user does not type for the plain call: the raw-response twins Fern and Stainless add. */
const RAW_TWIN = /(^|\.)(with_raw_response|withRawResponse|with_streaming_response|withStreamingResponse|raw)(\.|$)/;

/** The parameter names of request objects and options the TypeScript reader sees: the first is the request, an options bag is never it. */
const OPTIONS_PARAM = /^(requestOptions|options|opts|init|config|params?Options)$/;

function holesOf(template: string): string[] {
  return [...template.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]!);
}

/** Wire name to keyword for the fields of a body the reader bound key by key. */
function bodyNames(body: BodyBinding | undefined): { names: Record<string, string>; param?: ParamRef } {
  if (!body) return { names: {} };
  if (body.kind === "params") return { names: Object.fromEntries(body.fields.map((field) => [field.wire, field.param.name])) };
  if (body.kind === "fields") return { names: Object.fromEntries(body.fields.filter((field) => field.opaque === undefined).map((field) => [field.wire, field.from])), param: body.ref };
  if (body.kind === "param") return { names: {}, param: body.ref };
  return { names: {} };
}

/** The method that answers for one request fact, by rule 2. */
function methodFor(fact: RequestFact, byFact: ReadonlyMap<string, MethodNode[]>): MethodNode | undefined {
  const candidates = (byFact.get(fact.id) ?? []).filter((method) => !RAW_TWIN.test(method.callPath) && method.aliasOf === undefined);
  candidates.sort((a, b) => a.callPath.split(".").length - b.callPath.split(".").length || a.callPath.localeCompare(b.callPath));
  return candidates[0];
}

/** Where the method takes its request options: the first parameter named like an options bag after the first. */
function optionsAt(method: MethodNode): Pick<PublishedCall, "optionsIndex"> {
  const index = method.params.findIndex((param, at) => at > 0 && OPTIONS_PARAM.test(param.name));
  return index > 0 ? { optionsIndex: index } : {};
}

function callFor(method: MethodNode, route: MethodRoute | undefined, specPath: string, python: boolean): PublishedCall {
  const wireHoles = holesOf(specPath);
  const holes = route?.holes ?? [];
  const names: PublishedCall["names"] = { path: {}, query: {}, header: {}, body: {} };
  const body = bodyNames(route?.body);
  Object.assign(names.body, body.names);
  const path = method.callPath.split(".");
  if (python) {
    wireHoles.forEach((wire, index) => {
      const ref = holes[index];
      if (ref && !ref.keyPath?.length) names.path[wire] = ref.name;
    });
    const call: PublishedCall = { path, style: "kwargs", names };
    if (body.param && !body.param.keyPath?.length && route?.body?.kind === "param") call.bodyParam = body.param.name;
    return call;
  }
  // TypeScript. Positional when the reader bound a hole to a whole parameter; else one request object.
  const positional = holes.some((ref) => ref !== undefined && !ref.keyPath?.length);
  if (positional) {
    const positions: NonNullable<PublishedCall["positions"]> = { path: {} };
    wireHoles.forEach((wire, index) => {
      const ref = holes[index];
      if (ref && !ref.keyPath?.length) positions.path[wire] = ref.index;
    });
    if (route?.query && !route.query.keyPath?.length) positions.query = route.query.index;
    const call: PublishedCall = { path, style: "positional", names, positions, ...optionsAt(method) };
    if (body.param && !body.param.keyPath?.length) call.bodyParam = body.param.index;
    return call;
  }
  wireHoles.forEach((wire, index) => {
    const ref = holes[index];
    if (ref?.keyPath?.length === 1) names.path[wire] = ref.keyPath[0]!;
  });
  const first = method.params[0];
  if (first && OPTIONS_PARAM.test(first.name) && wireHoles.length === 0 && !route?.body) return { path, style: "positional", names, positions: { path: {} }, optionsIndex: 0 };
  return { path, style: "object", names, ...(first?.type ? { requestType: first.type } : {}) };
}

/**
 * What the spec says about the shape of an operation's inputs that the call needs: a JSON-encoded query
 * parameter is handed over as its text (the wire value a typed method takes), and in a request object a
 * body that is not an object of fields stays whole under `body` (an inlined request has no field for a
 * union's members).
 */
function inputShapes(operation: ContractOperation, style: PublishedCall["style"]): Pick<PublishedCall, "bodyKey" | "jsonQuery"> {
  const out: Pick<PublishedCall, "bodyKey" | "jsonQuery"> = {};
  const json = operation.params.filter((param) => param.decl.in === "query" && param.contentMediaType !== undefined && /json/i.test(param.contentMediaType)).map((param) => param.decl.wire);
  if (json.length > 0) out.jsonQuery = json;
  const schema = operation.body?.media.find((media) => /json/i.test(media.mediaType))?.schema;
  if (style === "object" && schema) {
    const node = schema.node();
    const fields = (node.type === "object" || node.type === undefined) && node.properties !== undefined && node.oneOf === undefined && node.anyOf === undefined;
    if (!fields && !Array.isArray(node.allOf)) out.bodyKey = "body";
  }
  return out;
}

/**
 * Bindings of every contract operation to the package's methods. `claims` is the reader's claim set
 * of the model against the same spec.
 */
export function bindPublished(model: SdkModel, claims: ClaimSet, contract: Contract): PublishedBindings {
  const python = model.languages.includes("python") && !model.languages.some((language) => language === "ts" || language === "js");
  const facts = new Map(model.requests.map((fact) => [fact.id, fact]));
  // A method's route names the fact its own producer emitted; when a stronger producer's fact replaced it in the
  // merge (the old Python extractor read the same request), the route finds the kept one by shape and function.
  const byShape = new Map<string, RequestFact[]>();
  for (const fact of model.requests) byShape.set(fact.shape, [...(byShape.get(fact.shape) ?? []), fact]);
  const keptOf = (method: MethodNode, route: MethodRoute): RequestFact | undefined => {
    const own = facts.get(route.request);
    if (own) return own;
    const emitter = route.via.at(-1) ?? method.impl.split(".").pop() ?? method.impl;
    const owner = method.impl.includes(".") ? method.impl.slice(0, method.impl.lastIndexOf(".")) : "";
    const same = (byShape.get(route.shape) ?? []).filter((fact) => fact.impl === `${owner}.${emitter}` || fact.impl === emitter || fact.impl.endsWith(`.${emitter}`));
    return same.find((fact) => fact.site.file === route.site.file) ?? same[0];
  };
  const byFact = new Map<string, MethodNode[]>();
  const routeOf = new Map<string, MethodRoute>();
  for (const method of model.methods) {
    for (const route of method.routes ?? []) {
      const kept = keptOf(method, route);
      if (!kept) continue;
      byFact.set(kept.id, [...(byFact.get(kept.id) ?? []), method]);
      routeOf.set(`${method.callPath}|${kept.id}`, route);
    }
    for (const id of method.requests) if (!(method.routes ?? []).length) byFact.set(id, [...(byFact.get(id) ?? []), method]);
  }
  const sent = new Map<string, RequestFact[]>();
  for (const claim of claims.claims) if (claim.kind === "sends") sent.set(claim.operationKey, claim.facts.map((fact) => facts.get(fact.id) ?? fact));
  const calls: Record<string, PublishedCall> = {};
  const methods: Record<string, string> = {};
  const unbound = new Map<string, string>();
  for (const key of contract.keys()) {
    const operation = contract.operation(key);
    const own = sent.get(key) ?? [];
    if (own.length === 0) {
      const differs = claims.claims.find((claim) => claim.kind !== "sends" && claim.kind !== "undocumented" && claim.operationKey === key);
      unbound.set(key, differs ? `the reader matched no request of the package to ${key} (${differs.kind})` : `the reader found no request of the package that sends ${key}`);
      continue;
    }
    let bound = false;
    for (const fact of own) {
      const method = methodFor(fact, byFact);
      if (!method) continue;
      const route = routeOf.get(`${method.callPath}|${fact.id}`);
      calls[key] = callFor(method, route, operation?.node.route.path ?? key.slice(key.indexOf(" ") + 1), python);
      methods[key] = method.callPath;
      bound = true;
      break;
    }
    if (!bound) unbound.set(key, `the package sends ${key} (${own[0]!.site.file}:${own[0]!.site.line}) from no public method the reader walked to`);
    else if (operation) Object.assign(calls[key]!, inputShapes(operation, calls[key]!.style));
  }
  return { calls, unbound, methods };
}
