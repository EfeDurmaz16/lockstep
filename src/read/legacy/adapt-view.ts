// The SdkModel as the SdkSurface `lockstep adapt` maps to spec operations (design 2.13): the client
// graph's public methods with their call paths and parameters, the routes each one reaches (the request
// facts the model kept, never a name-guessed one) bound to the method's own parameters, the unread sites
// that make a method a name-only candidate, and the entry the adapter constructs. SdkSurface and the
// registry rows keep their shapes, so map, plan, emit, audit and trust read it as before.
import { pathShape, routeShape } from "../../match/route.js";
import type { BodyField, BodySource, CtorArg, MethodParam, ParamRef as AdaptParamRef, RouteBinding, SdkEntry, SdkMethod, SdkRoute, SdkSurface, UnreadSite as AdaptUnreadSite } from "../../adapt/types.js";
import { hasNameGuess, judgedRequests, type BodyBinding, type BodyFieldBinding, type MethodNode, type MethodRoute, type ParamRef, type RequestFact, type SdkModel } from "../model.js";

export interface AdaptViewTarget {
  ecosystem: SdkSurface["ecosystem"];
  package: string;
  version?: string;
  root: string;
  importPath: string;
  pythonPath?: string;
  installDir?: string;
  /**
   * Addition to design 2.13: the call paths the package's type declarations name. When given and not empty,
   * a method outside them (a bundled helper such as resend's templates.performCreate) is left out, with a note.
   */
  declared?: readonly string[];
}

function adaptRef(ref: ParamRef): AdaptParamRef {
  return { param: ref.index, path: [...(ref.keyPath ?? [])] };
}

function adaptFields(fields: readonly BodyFieldBinding[]): BodyField[] {
  return fields.map((field) => ({
    wire: field.wire,
    from: field.from,
    ...(field.inner?.length ? { inner: adaptFields(field.inner) } : {}),
    ...(field.opaque ? { opaque: field.opaque } : {}),
  }));
}

function adaptBody(body: BodyBinding): BodySource {
  switch (body.kind) {
    case "param":
      return { kind: "param", ref: adaptRef(body.ref) };
    case "opaque":
      return { kind: "opaque", ref: adaptRef(body.ref) };
    case "params":
      return { kind: "params", fields: body.fields.map((field) => ({ wire: field.wire, param: field.param.index })) };
    case "fields":
      return { kind: "fields", ref: adaptRef(body.ref), fields: adaptFields(body.fields), rest: body.rest };
  }
}

function bindingOf(route: MethodRoute): RouteBinding {
  return {
    holes: route.holes.map((hole) => (hole ? adaptRef(hole) : undefined)),
    ...(route.body ? { body: adaptBody(route.body) } : {}),
    ...(route.query ? { query: adaptRef(route.query) } : {}),
  };
}

/** The language adapt writes the adapter in, as the registry and lockstep.yaml spell it. */
function adaptLanguageOf(model: SdkModel): SdkSurface["language"] {
  return model.languages.includes("python") && !model.languages.some((language) => language === "ts" || language === "js") ? "py" : "ts";
}

function entryOf(model: SdkModel, language: SdkSurface["language"]): SdkEntry {
  const entry = model.entry;
  if (entry?.kind === "class") {
    return {
      kind: "class",
      exportName: entry.exportName ?? "default",
      args: [...(entry.ctor ?? [])] as CtorArg[],
      // Keyword names are how a Python adapter passes the token and base URL; TypeScript passes arguments.
      ...(language === "py" && entry.keywords ? { keywords: { ...entry.keywords } } : {}),
    };
  }
  // A module of resource classes (resend.Emails.send) or of functions: the adapter calls the module's members.
  return { kind: "module", ...(entry?.keywords?.token ? { tokenAttr: entry.keywords.token } : {}), ...(entry?.keywords?.baseUrl ? { baseUrlAttr: entry.keywords.baseUrl } : {}) };
}

function paramsOf(method: MethodNode): MethodParam[] {
  return method.params.map((param) => ({ name: param.name, optional: param.optional, ...(param.variadic ? { rest: true } : {}) }));
}

/** The fact a method route names: by id, else the fact the model kept at the same site and shape. */
function factFinder(model: SdkModel): (route: MethodRoute) => RequestFact | undefined {
  const byId = new Map(model.requests.map((fact) => [fact.id, fact]));
  const bySite = new Map(model.requests.map((fact) => [`${fact.site.file}:${fact.site.line}|${fact.shape}`, fact]));
  return (route) => byId.get(route.request) ?? bySite.get(`${route.site.file}:${route.site.line}|${route.shape}`);
}

function routesOf(method: MethodNode, find: (route: MethodRoute) => RequestFact | undefined): SdkRoute[] {
  const out: SdkRoute[] = [];
  const seen = new Set<string>();
  for (const route of method.routes ?? []) {
    const fact = find(route);
    // A request with a guessed verb or path is never a route (D5): the method is unread for it instead.
    if (!fact || hasNameGuess(fact)) continue;
    // The send's own alternative when it has the kept fact's shape: its hole names go with its binding.
    const path = pathShape(route.path) === pathShape(fact.pathTemplate) ? route.path : fact.pathTemplate;
    const key = `${fact.verb} ${path} ${fact.site.file}:${fact.site.line}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      verb: fact.verb,
      path,
      shape: routeShape(fact.verb, path),
      file: fact.site.file,
      line: fact.site.line,
      binding: bindingOf(route),
      via: [...route.via],
    });
  }
  return out;
}

function unreadOf(method: MethodNode): AdaptUnreadSite[] {
  const out: AdaptUnreadSite[] = [];
  const seen = new Set<string>();
  for (const site of method.unreadSites ?? []) {
    const key = `${site.site.file}:${site.site.line}:${site.reason}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ file: site.site.file, line: site.site.line, reason: site.reason, snippet: site.snippet });
  }
  return out;
}

/**
 * The SdkSurface of a model. Methods are the client graph's public methods that send a request or have a
 * site the reader could not read. A route is a kept request fact with no name-guessed field.
 */
export function toSdkSurface(model: SdkModel, target: AdaptViewTarget): SdkSurface {
  const find = factFinder(model);
  const declared = target.declared?.length ? new Set(target.declared) : undefined;
  const notes: string[] = [];
  let undeclared = 0;
  const methods: SdkMethod[] = [];
  for (const node of model.methods) {
    const routes = routesOf(node, find);
    const unread = unreadOf(node);
    // A helper that sends nothing, a transport that forwards its caller's verb and URL (http.request), and a
    // helper whose verb is its caller's (call(verb, id)) have neither: the client graph lists them as methods.
    if (routes.length === 0 && unread.length === 0) continue;
    if (declared && !declared.has(node.callPath) && !(node.aliasOf && declared.has(node.aliasOf))) {
      undeclared += 1;
      continue;
    }
    methods.push({
      path: node.callPath,
      impl: node.impl,
      params: paramsOf(node),
      ...(node.isStatic ? { isStatic: true } : {}),
      ...(node.isAsync ? { isAsync: true } : {}),
      routes,
      unread,
      ...(node.aliasOf ? { aliasOf: node.aliasOf } : {}),
    });
  }
  if (undeclared) notes.push(`${undeclared} bundled method(s) are not in the package's type declarations and were left out.`);
  if (!model.entry) notes.push("The reader found no client entry; the adapter imports the module as it is.");
  const language = adaptLanguageOf(model);
  return {
    language,
    ecosystem: target.ecosystem,
    package: target.package,
    ...(target.version ? { version: target.version } : {}),
    root: target.root,
    importPath: target.importPath,
    ...(target.pythonPath ? { pythonPath: target.pythonPath } : {}),
    ...(target.installDir ? { installDir: target.installDir } : {}),
    entry: entryOf(model, language),
    methods,
    extraction: { callSites: judgedRequests(model).length, unparsed: model.unread.length, ratio: model.graphShare },
    notes,
  };
}
