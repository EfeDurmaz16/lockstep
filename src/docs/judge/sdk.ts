// The SDK judge (design PR 9 section 4.5, stage E1): each SdkCall against the method graph PR 4 read for its
// package (SdkModel.methods). An empty graph is no-method-graph, never a finding (X6: Java, PHP, Ruby and C# until
// PR 4 landing B). The rules:
//   - no method at the call path: unknown-sdk-method, with the nearest name;
//   - a named argument that is not a parameter (keyword style) or not a key the method sends (object style):
//     unknown-sdk-argument;
//   - a parameter that is not optional and is not passed: missing-sdk-argument;
//   - a literal outside a Literal[...] or string-literal union type the reader kept: invalid-sdk-value.
// Evidence class static-resolved. When the method reaches a request, the named arguments are lifted to wire
// claims (query-param, body-field) through the method's route binding, so a docs argument the SDK lacks and the
// spec has becomes one disagreement with three voices in triangulation.
import type { Evidence } from "../../findings/types.js";
import type { LanguageId } from "../../lang.js";
import { operationKey, parseOperationKey, type OperationKey } from "../../match/key.js";
import type { MethodNode, SdkModel } from "../../read/model.js";
import type { SpecView } from "../../read/spec-view.js";
import type { ArtifactClaim } from "../../triangulate/claims.js";
import type { DocBlock, DocValue, SdkCall } from "../types.js";
import { isValuePlaceholder, nearestName } from "../names.js";
import { blockEvidence, docsClaim, outsideReason } from "./common.js";
import { foldKey } from "./tabs.js";
import type { DocsIssue, Judge, JudgeInput, NotJudgedReason, Observation } from "./types.js";

type SdkEntry = JudgeInput["sdks"][number];

/** Languages whose calls name arguments by keyword (Python), as opposed to the keys of one object argument. */
const KEYWORD_LANGUAGES = new Set<LanguageId>(["python", "ruby"]);

function sameFamily(a: LanguageId, b: LanguageId): boolean {
  const family = (language: LanguageId) => (language === "js" ? "ts" : language);
  return family(a) === family(b);
}

/** The SDK a call's package names: by package name, label or artifact id, in the call's language family. */
export function sdkFor(sdks: JudgeInput["sdks"], call: Pick<SdkCall, "package" | "language">): SdkEntry | undefined {
  const name = call.package.toLowerCase();
  const matches = (sdk: SdkEntry) => {
    const model = sdk.read?.model;
    const names = [sdk.artifact.slice(4), model?.package?.name, model?.label].filter((item): item is string => Boolean(item)).map((item) => item.toLowerCase());
    return names.some((item) => item === name || name.startsWith(`${item}/`) || name.startsWith(`${item}.`));
  };
  return sdks.find((sdk) => matches(sdk) && sameFamily(sdk.language, call.language)) ?? sdks.find(matches);
}

/** The method a call path names: exact, then case and separator blind (emails.send, Emails.send, emails.Send). */
export function resolveMethod(model: SdkModel, chain: readonly string[]): MethodNode | undefined {
  const path = chain.join(".");
  const exact = model.methods.find((method) => method.callPath === path);
  if (exact) return exact.aliasOf ? (model.methods.find((method) => method.callPath === exact.aliasOf) ?? exact) : exact;
  const folded = chain.map(foldKey).join(".");
  return model.methods.find((method) => method.callPath.split(".").map(foldKey).join(".") === folded);
}

const SELF = new Set(["self", "cls"]);

function parametersOf(method: MethodNode): MethodNode["params"] {
  return method.params.filter((param) => !SELF.has(param.name) && !param.name.startsWith("*"));
}

/** String values a parameter type allows when the reader kept a Literal[...] or a union of string literals; else undefined. */
export function literalValues(type: string | undefined): string[] | undefined {
  if (!type) return undefined;
  const python = /Literal\[([^\]]*)\]/.exec(type);
  const body = python ? python[1]! : /^\s*(?:["'][^"']*["']\s*\|\s*)+["'][^"']*["']\s*(?:\|\s*(?:undefined|null)\s*)?$/.test(type) ? type : undefined;
  if (body === undefined) return undefined;
  const values = [...body.matchAll(/["']([^"']*)["']/g)].map((match) => match[1]!);
  return values.length ? values : undefined;
}

function literalString(value: DocValue | undefined): string | undefined {
  return value?.t === "lit" && typeof value.v === "string" && !isValuePlaceholder(value.v) ? value.v : undefined;
}

/** The object-argument keys a method sends, when its routes say them all; undefined when a binding leaves them open. */
function knownKeys(method: MethodNode): Set<string> | undefined {
  const routes = method.routes ?? [];
  if (!routes.length) return undefined;
  const out = new Set<string>();
  for (const route of routes) {
    if (route.query) return undefined;
    const body = route.body;
    if (!body) continue;
    if (body.kind === "fields") {
      if (body.rest) return undefined;
      for (const field of body.fields) out.add(field.from);
    } else if (body.kind === "params") for (const field of body.fields) out.add(field.param.name);
    else return undefined;
    for (const hole of route.holes) if (hole?.keyPath?.length) out.add(hole.keyPath.at(-1)!);
  }
  return out.size ? out : undefined;
}

/** The wire name and aspect a named argument goes to, through the first route that binds it. */
function wireOf(method: MethodNode, name: string): { aspect: "query-param" | "body-field"; wire: string } | undefined {
  for (const route of method.routes ?? []) {
    const body = route.body;
    if (body?.kind === "fields") {
      const field = body.fields.find((item) => item.from === name);
      if (field) return { aspect: "body-field", wire: field.wire };
    }
    if (body?.kind === "params") {
      const field = body.fields.find((item) => item.param.name === name);
      if (field) return { aspect: "body-field", wire: field.wire };
    }
    if (body?.kind === "param") return { aspect: "body-field", wire: name };
    if (route.query) return { aspect: "query-param", wire: name };
  }
  return undefined;
}

/** The operation a method reaches: the call's own resolution, else its first route's request matched on the spec. */
function operationOf(model: SdkModel, method: MethodNode, call: SdkCall, view: SpecView | undefined): OperationKey | undefined {
  if (call.resolved?.operation) return call.resolved.operation;
  const requestId = method.routes?.[0]?.request ?? method.requests[0];
  const fact = requestId ? model.requests.find((request) => request.id === requestId) : undefined;
  if (!fact) return undefined;
  if (view) {
    const hit = view.match(fact.verb, fact.pathTemplate);
    if (hit.kind === "match") return hit.value.key;
  }
  try {
    return operationKey(fact.verb, fact.pathTemplate);
  } catch {
    return undefined;
  }
}

function objectStyle(call: SdkCall): boolean {
  if (!KEYWORD_LANGUAGES.has(call.language)) return true;
  const only = call.args.length === 1 ? call.args[0] : undefined;
  if (only?.t !== "obj") return false;
  const keys = new Set(only.fields.map(([key]) => key));
  const named = Object.keys(call.named);
  return named.length > 0 && named.every((key) => keys.has(key));
}

export const sdkJudge: Judge = {
  id: "sdk",
  async run(input: JudgeInput): Promise<Observation> {
    const observation: Observation = { judge: "sdk", judged: [], notJudged: [], issues: [], claims: [] };
    for (const block of input.model.blocks) {
      const calls = block.lowered.filter((item): item is SdkCall => item.kind === "sdk");
      if (!calls.length) continue;
      const outside = outsideReason(block);
      if (outside) {
        observation.notJudged.push({ block: block.id, reason: outside });
        continue;
      }
      let reason: { reason: NotJudgedReason; detail?: string } | undefined;
      for (const call of calls) {
        const why = judgeCall(input, block, call, observation.issues, observation.claims);
        reason ??= why;
      }
      if (reason) observation.notJudged.push({ block: block.id, ...reason });
      else observation.judged.push(block.id);
    }
    return observation;
  },
};

function judgeCall(input: JudgeInput, block: DocBlock, call: SdkCall, issues: DocsIssue[], claims: ArtifactClaim[]): { reason: NotJudgedReason; detail?: string } | undefined {
  const sdk = sdkFor(input.sdks, call);
  const model = sdk?.read?.model;
  if (!sdk || !model) return { reason: "no-reference", detail: `no SDK source given for ${call.package}` };
  if (!model.methods.length) return { reason: "no-method-graph", detail: `${model.label}: no method graph for ${call.language}` };
  const evidence = blockEvidence(block, "static-resolved", call.span);
  const push = (issue: Omit<DocsIssue, "blocks" | "evidence" | "severity">) => issues.push({ ...issue, blocks: [block.id], evidence: [evidence, sdkEvidence(sdk, model)], severity: "high" });

  const method = resolveMethod(model, call.chain);
  if (!method) {
    const prefix = call.chain.slice(0, -1).join(".");
    const last = call.chain.at(-1) ?? "";
    if (call.chain.length === 1 && model.entry?.exportName && foldKey(model.entry.exportName) === foldKey(last)) return undefined;
    const siblings = call.chain.length === 1
      ? [...(model.entry?.exportName ? [model.entry.exportName] : []), ...model.methods.filter((item) => !item.callPath.includes(".")).map((item) => item.callPath)]
      : model.methods.filter((item) => item.callPath.slice(0, item.callPath.lastIndexOf(".")).toLowerCase() === prefix.toLowerCase()).map((item) => item.callPath.slice(item.callPath.lastIndexOf(".") + 1));
    // PR 4's method graph can be partial (a nested class or a class alias it does not model: resend-python's
    // Automations.Runs, Contacts.Segments = ContactSegments). A call whose parent namespace holds no method in the
    // graph says nothing about the SDK, so it is not judged. Only a missing leaf under a known namespace is a finding.
    // A one-word Go call on the package (stripe.String, customer.New in a sub-package) is a package function, and
    // PR 4's Go method graph holds the methods of the client type only: such a name missing from it says nothing.
    if (call.chain.length === 1 && call.language === "go") {
      return { reason: "no-method-graph", detail: `${model.label}: the Go method graph models no package function such as ${last}` };
    }
    if (call.chain.length > 1 && !siblings.length) {
      return { reason: "no-method-graph", detail: `${model.label}: no method under ${prefix} in the method graph (the graph may not model this namespace)` };
    }
    const suggestion = nearestName(last, siblings);
    push({ kind: "unknown-sdk-method", found: call.chain.join("."), ...(suggestion ? { expected: suggestion } : {}) });
    return undefined;
  }
  const operation = operationOf(model, method, call, input.spec?.view);
  const params = parametersOf(method);
  const named = Object.entries(call.named);
  if (objectStyle(call)) {
    const keys = knownKeys(method);
    if (keys) {
      for (const [name] of named) {
        if (keys.has(name)) continue;
        const suggestion = nearestName(name, [...keys].filter((key) => !(key in call.named)));
        push({ kind: "unknown-sdk-argument", found: name, ...(suggestion ? { expected: suggestion } : {}), ...(operation ? { operation } : {}) });
      }
    }
    const passed = call.args.length + (named.length && !call.args.length ? 1 : 0);
    const required = params.filter((param) => !param.optional && !param.variadic);
    if (!call.spread) for (const param of required.slice(passed)) push({ kind: "missing-sdk-argument", expected: param.name, ...(operation ? { operation } : {}) });
  } else {
    const byName = new Map(params.map((param) => [param.name, param]));
    for (const [name, value] of named) {
      const param = byName.get(name);
      if (!param) {
        const suggestion = nearestName(name, params.map((item) => item.name).filter((item) => !(item in call.named)));
        push({ kind: "unknown-sdk-argument", found: name, ...(suggestion ? { expected: suggestion } : {}), ...(operation ? { operation } : {}) });
        continue;
      }
      const allowed = literalValues(param.type);
      const literal = literalString(value);
      if (allowed && literal !== undefined && !allowed.includes(literal)) push({ kind: "invalid-sdk-value", found: `${name}=${literal}`, expected: allowed.join(", "), ...(operation ? { operation } : {}) });
    }
    params.forEach((param, index) => {
      if (call.spread || param.optional || param.variadic || index < call.args.length || param.name in call.named) return;
      const renamed = named.some(([name]) => !byName.has(name) && nearestName(name, [param.name]) === param.name);
      if (!renamed) push({ kind: "missing-sdk-argument", expected: param.name, ...(operation ? { operation } : {}) });
    });
  }

  if (operation) for (const claim of argumentClaims(operation, method, wireNames(method, call), input.spec?.view, { keysAsGiven: KEYWORD_LANGUAGES.has(call.language) })) claims.push(docsClaim(operation, claim.aspect, claim.wire, true, evidence));
  // A spread argument hides keys: what was read is judged above, but the call is not passed as clean.
  if (call.spread) return { reason: "not-lowered", detail: `${call.chain.join(".")} passes a spread argument whose keys were not read` };
  return undefined;
}

/** A parameter type that is a dict of request fields (resend-python's CreateParams, Optional[ShareParams]), not one value. */
const DICT_TYPE = /(Params|Options|Dict|Mapping|TypedDict)\b|\bdict\b/;

/**
 * The names a call's named arguments put on the wire, before argumentClaims places them. A keyword argument that
 * fills a dict parameter the route binding does not name (resend-python's Webhooks.create(params=params)) is a
 * container, not a field: its keys are the names when the docs write the dict, and nothing is claimed otherwise.
 */
export function wireNames(method: MethodNode, call: Pick<SdkCall, "language" | "named">): string[] {
  const out: string[] = [];
  for (const [name, value] of Object.entries(call.named)) {
    const param = KEYWORD_LANGUAGES.has(call.language) ? parametersOf(method).find((item) => item.name === name) : undefined;
    if (param && !wireOf(method, name) && DICT_TYPE.test(param.type ?? "")) {
      if (value.t === "obj") out.push(...value.fields.map(([key]) => key));
      continue;
    }
    out.push(name);
  }
  return out;
}

/**
 * The wire claims the named arguments of one call make. An argument that fills a path template ("api_key_id" for
 * DELETE /api-keys/{api_key_id}, "automationId" for {automation_id}) makes none: it is not a field. A GET, HEAD or
 * DELETE request has no body, so an argument there is a query parameter or nothing.
 *
 * A body the reader could not follow (an opaque binding) says nothing about wire names in an object-style SDK:
 * resend-node's contacts.imports.create builds a FormData that sends columnMap as column_map. Only an SDK whose
 * dict argument is the body as written (options.keysAsGiven: Python, Ruby) still claims the key under it.
 */
export function argumentClaims(operation: OperationKey, method: MethodNode, names: readonly string[], view: SpecView | undefined, options: { keysAsGiven?: boolean } = {}): Array<{ aspect: "query-param" | "body-field"; wire: string }> {
  const parsed = parseOperationKey(operation);
  const verb = parsed?.method.toUpperCase() ?? "";
  const spec = view?.operations.find((item) => item.key === operation);
  // The SDK's own route binding says which argument fills a path hole, whatever the spec calls the hole:
  // resend-python's Automations.update(params) reads params["automation_id"] into PATCH /automations/{id}.
  const holeNames = (method.routes ?? []).flatMap((route) => route.holes.flatMap((hole) => (hole ? [hole.keyPath?.at(-1) ?? hole.name] : [])));
  const pathNames = new Set([...(parsed ? [...parsed.path.matchAll(/\{([^}]+)\}/g)].map((match) => foldKey(match[1]!)) : []), ...(spec?.pathParams ?? []).map(foldKey), ...holeNames.map(foldKey)]);
  const bodiless = verb === "GET" || verb === "HEAD" || verb === "DELETE";
  const bodies = (method.routes ?? []).flatMap((route) => (route.body ? [route.body] : []));
  const unfollowed = !options.keysAsGiven && bodies.length > 0 && bodies.every((body) => body.kind === "opaque");
  const out: Array<{ aspect: "query-param" | "body-field"; wire: string }> = [];
  for (const name of names) {
    if (pathNames.has(foldKey(name))) continue;
    const wire = wireOf(method, name);
    if (wire && !(bodiless && wire.aspect === "body-field")) {
      out.push(wire);
      continue;
    }
    if (spec?.queryParams.includes(name)) out.push({ aspect: "query-param", wire: name });
    else if (bodiless) {
      if (method.routes?.some((route) => route.query)) out.push({ aspect: "query-param", wire: name });
    } else if (!unfollowed) out.push({ aspect: spec?.bodyFields.includes(name) || !method.routes?.some((route) => route.query) ? "body-field" : "query-param", wire: name });
  }
  return out;
}

function sdkEvidence(sdk: SdkEntry, model: SdkModel): Evidence {
  return { class: "static-resolved", source: sdk.artifact, ...(sdk.root ? { file: sdk.root } : {}), excerpt: `${model.label}: ${model.methods.length} methods read` };
}
