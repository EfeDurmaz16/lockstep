import { HTTP_METHODS } from "../../ir.js";
import type { NodeCursor } from "../../source/cursor.js";
import type { SourceDocument } from "../../source/document.js";
import { asString, isRecord, type JsonObject } from "../../source/json.js";
import { pointerChild, pointerOf, pointerParts, type JsonPointer } from "../../source/pointers.js";
import type { OperationKey } from "../../match/key.js";
import type { Diagnostic } from "../diagnostics.js";
import { followLocalRef } from "./refs.js";
import type { AuthModel, AuthRequirementUse, AuthSchemeDecl, OperationAuth, SchemeId } from "../types.js";

/**
 * Auth as graph semantics: the declared schemes, the API default and each
 * operation's requirements, with the v1 rules of `src/parse.ts`
 * (authSchemeFromDeclaration, authSchemesFromDoc, readAuthRequirements,
 * inferHeaderKeyAuth and the fallback in parseOpenApi) carried over on the
 * graph types. `parse.ts` keeps its copy until it is deleted; the legacy
 * projection back to `ApiIR.authScheme` lives with the legacy view.
 *
 * OpenAPI security is OR across the array and AND across the keys of one
 * entry. `undefined` means a level declared nothing; `[]` is an explicit
 * no-auth override; `{}` inside the array is the anonymous alternative.
 */

/** The scheme id of the inferred header key (v1 named it `__lockstep_inferred_header`). */
export const INFERRED_HEADER_SCHEME: SchemeId = "inferred:header";

type DeclaredScheme = AuthSchemeDecl & { pointer: JsonPointer };

/**
 * One declaration read the way v1 read it. `http bearer`, `oauth2` and
 * `openIdConnect` all send `Authorization: Bearer`; the graph keeps them apart
 * so a later stage can tell an OAuth flow from a static token. An `apiKey`
 * with no name gets the name v1 always sent. Anything else is `unsupported`,
 * with the lower-cased scheme or type v1 printed in its message.
 */
function schemeOf(raw: unknown): AuthSchemeDecl {
  const scheme = isRecord(raw) ? raw : {};
  const type = asString(scheme.type).toLowerCase();
  const httpScheme = asString(scheme.scheme).toLowerCase();
  if (type === "http" && httpScheme === "bearer") {
    const format = asString(scheme.bearerFormat);
    return format ? { kind: "bearer", format } : { kind: "bearer" };
  }
  if (type === "oauth2") return { kind: "oauth2", flows: oauthFlows(scheme) };
  if (type === "openidconnect") return { kind: "openIdConnect", url: asString(scheme.openIdConnectUrl) };
  if ((type === "http" && httpScheme === "basic") || type === "basic") return { kind: "basic" };
  if (type === "apikey") {
    const loc = scheme.in === "query" || scheme.in === "cookie" ? scheme.in : "header";
    return { kind: "apiKey", in: loc, name: asString(scheme.name) || (loc === "header" ? "X-API-Key" : "api_key") };
  }
  return { kind: "unsupported", raw: httpScheme || type };
}

type OAuthFlow = { tokenUrl?: string; authorizationUrl?: string; scopes: Readonly<Record<string, string>> };

/** OpenAPI 3 `flows`, or the Swagger 2 single `flow` with its URLs and scopes beside it. */
function oauthFlows(scheme: JsonObject): Readonly<Record<string, OAuthFlow>> {
  const flowOf = (raw: JsonObject): OAuthFlow => {
    const scopes: Record<string, string> = {};
    if (isRecord(raw.scopes)) for (const [name, text] of Object.entries(raw.scopes)) scopes[name] = asString(text);
    const tokenUrl = asString(raw.tokenUrl);
    const authorizationUrl = asString(raw.authorizationUrl);
    return { ...(tokenUrl ? { tokenUrl } : {}), ...(authorizationUrl ? { authorizationUrl } : {}), scopes };
  };
  if (isRecord(scheme.flows)) {
    const out: Record<string, OAuthFlow> = {};
    for (const [name, raw] of Object.entries(scheme.flows)) if (isRecord(raw)) out[name] = flowOf(raw);
    return out;
  }
  const flow = asString(scheme.flow);
  return flow ? { [flow]: flowOf(scheme) } : {};
}

/** The declared registry, Swagger 2 `securityDefinitions` and OpenAPI 3 `components.securitySchemes`, sorted by id. */
function declaredSchemes(doc: SourceDocument): Map<SchemeId, DeclaredScheme> {
  const root = doc.root;
  const fromComponents = isRecord(root.components) && isRecord(root.components.securitySchemes) ? root.components.securitySchemes : {};
  const fromSwagger = isRecord(root.securityDefinitions) ? root.securityDefinitions : {};
  const out = new Map<SchemeId, DeclaredScheme>();
  for (const name of Object.keys({ ...fromSwagger, ...fromComponents }).sort()) {
    const inComponents = Object.hasOwn(fromComponents, name);
    const at = inComponents ? pointerOf("components", "securitySchemes", name) : pointerOf("securityDefinitions", name);
    const { value, pointer } = followLocalRef(doc, inComponents ? fromComponents[name] : fromSwagger[name], at);
    out.set(name, { ...schemeOf(value), pointer });
  }
  return out;
}

const isSendable = (scheme: AuthSchemeDecl | undefined): boolean => scheme !== undefined && scheme.kind !== "unsupported";

/** What one `security` block came to once every alternative the kit cannot send is set aside. */
interface SecurityRead {
  /** Usable alternatives. `undefined` when the level declared nothing the kit can use. */
  requirements: AuthRequirementUse[] | undefined;
  /** One sentence per alternative that was set aside. */
  unusable: string[];
  /** Scope lists that were not arrays of strings and were repaired. */
  repaired: string[];
}

/**
 * Nothing here throws. A requirement that names an undeclared scheme, a scheme
 * the kit cannot send, or scopes that are not an array is a fact about one
 * operation, not a reason to refuse the others: the alternative is set aside
 * and the caller picks the fallback. Scope and key order are normalized
 * because they are sets in the OpenAPI model; alternatives sort the way v1
 * sorted them (by their JSON text in v1's spelling).
 */
function readSecurity(raw: unknown, schemes: ReadonlyMap<SchemeId, AuthSchemeDecl>): SecurityRead {
  if (raw === undefined) return { requirements: undefined, unusable: [], repaired: [] };
  if (!Array.isArray(raw)) return { requirements: undefined, unusable: ["security is not an array"], repaired: [] };
  const unusable: string[] = [];
  const repaired: string[] = [];
  const requirements: AuthRequirementUse[] = [];
  raw.forEach((alternative, index) => {
    if (!isRecord(alternative)) {
      unusable.push(`security alternative ${index + 1} is not an object`);
      return;
    }
    const problems: string[] = [];
    const all = Object.keys(alternative).sort().map((name) => {
      const scheme = schemes.get(name);
      if (!scheme) problems.push(`scheme ${name} is not declared`);
      else if (scheme.kind === "unsupported") problems.push(`scheme ${name} is not supported (${scheme.raw || "unknown type"})`);
      const rawScopes = alternative[name];
      const list = Array.isArray(rawScopes) ? rawScopes : typeof rawScopes === "string" ? [rawScopes] : [];
      const scopes = list.filter((scope): scope is string => typeof scope === "string");
      if (!Array.isArray(rawScopes) || scopes.length !== rawScopes.length) {
        repaired.push(`${name} scopes are not an array of strings; read as [${scopes.join(", ")}]`);
      }
      return { scheme: name, scopes: [...new Set(scopes)].sort() };
    });
    if (problems.length) unusable.push(problems.join(" and "));
    else requirements.push({ schemes: all });
  });
  const requirementOrder = (requirement: AuthRequirementUse): string =>
    JSON.stringify({ schemes: requirement.schemes.map((entry) => ({ name: entry.scheme, scopes: entry.scopes })) });
  requirements.sort((left, right) => requirementOrder(left).localeCompare(requirementOrder(right)));
  // Alternatives were declared and none can be sent: the level says "auth is
  // required" without saying anything the kit can do, so it reads as undeclared.
  if (!requirements.length && unusable.length) return { requirements: undefined, unusable, repaired };
  return { requirements, unusable, repaired };
}

/** `api_token`, `api_email + api_key`, or `no credentials`: what a fallback sentence calls a requirement list. */
function describeRequirements(requirements: readonly AuthRequirementUse[]): string {
  const sendable = requirements.filter((alternative) => alternative.schemes.length > 0);
  if (!sendable.length) return "no credentials";
  return sendable.map((alternative) => alternative.schemes.map((entry) => entry.scheme).join(" + ")).join(" or ");
}

const KEY_HEADER = /^(x[-_]|xi[-_])?[a-z0-9_-]*(api[-_]?key|apikey|access[-_]?token|auth[-_]?token)$/i;
/** The methods v1 counted when it looked for a key header (it counted head and options, not trace). */
const KEY_HEADER_METHODS = ["get", "post", "put", "patch", "delete", "head", "options", "query"];

/**
 * Some specs (ElevenLabs) declare no security scheme at all and carry the key
 * as a plain header parameter on every operation. When a key-shaped header
 * parameter covers at least half of the operations, it is the auth. The
 * pointer is the first parameter that declared it. v1 resolved a parameter
 * `$ref` by its last segment in `components.parameters` only; so does this.
 */
function inferHeaderKey(doc: SourceDocument): DeclaredScheme | undefined {
  const root = doc.root;
  if (!isRecord(root.paths)) return undefined;
  const componentParams = isRecord(root.components) && isRecord(root.components.parameters) ? root.components.parameters : {};
  const counts = new Map<string, { count: number; pointer: JsonPointer }>();
  let operations = 0;
  for (const [path, item] of Object.entries(root.paths)) {
    if (!isRecord(item)) continue;
    const shared = Array.isArray(item.parameters) ? item.parameters.map((param, index) => ({ param, at: pointerOf("paths", path, "parameters", index) })) : [];
    for (const [method, op] of Object.entries(item)) {
      if (!KEY_HEADER_METHODS.includes(method) || !isRecord(op)) continue;
      operations += 1;
      const own = Array.isArray(op.parameters) ? op.parameters.map((param, index) => ({ param, at: pointerOf("paths", path, method, "parameters", index) })) : [];
      for (let { param, at } of [...shared, ...own]) {
        if (isRecord(param) && typeof param.$ref === "string") {
          const name = param.$ref.split("/").at(-1) ?? "";
          const target = componentParams[name];
          if (isRecord(target)) {
            param = target;
            at = pointerOf("components", "parameters", name);
          }
        }
        if (!isRecord(param) || param.in !== "header") continue;
        const name = asString(param.name);
        if (!name || !KEY_HEADER.test(name)) continue;
        const seen = counts.get(name);
        if (seen) seen.count += 1;
        else counts.set(name, { count: 1, pointer: at });
      }
    }
  }
  if (!operations) return undefined;
  const best = [...counts.entries()].sort((a, b) => b[1].count - a[1].count)[0];
  if (!best || best[1].count < operations * 0.5) return undefined;
  return { kind: "inferredHeaderKey", name: best[0], pointer: best[1].pointer };
}

/** Whether any path item operation writes its own `security` array: the spec authors auth per operation. */
export function operationsDeclareSecurity(doc: SourceDocument): boolean {
  const paths = doc.root.paths;
  if (!isRecord(paths)) return false;
  return Object.values(paths).some((item) =>
    isRecord(item) && HTTP_METHODS.some((method) => isRecord(item[method]) && Array.isArray((item[method] as JsonObject).security)));
}

function degradedRow(code: string, message: string, pointer: JsonPointer, at: { path: string; method?: string; operation?: OperationKey }): Diagnostic {
  return {
    code,
    severity: "degraded",
    message,
    pointer,
    ...(at.operation ? { operation: at.operation } : {}),
    path: at.path,
    ...(at.method ? { method: at.method } : {}),
  };
}

/**
 * The API's schemes and default requirement. `defaultSource` is `declared`
 * exactly when the root `security` block was read and left something the kit
 * can send (an explicit `[]` included). Otherwise the default is inferred: the
 * first usable declared scheme (declared schemes with no security block still
 * mean the API authenticates), the inferred header key when nothing is
 * declared at all, or `[]` when neither exists.
 */
export function lowerAuth(doc: SourceDocument, diagnostics: Diagnostic[]): AuthModel {
  const schemes = declaredSchemes(doc);
  const root = readSecurity(doc.root.security, schemes);
  const rootAt = { path: "#/security" };
  for (const problem of root.unusable) {
    diagnostics.push(degradedRow(
      "auth.unusable",
      `root security: ${problem}; ${root.requirements ? "the other alternatives are kept" : "read as not declared"}`,
      "#/security",
      rootAt,
    ));
  }
  for (const problem of root.repaired) diagnostics.push(degradedRow("auth.scopes", `root security: ${problem}`, "#/security", rootAt));
  if (root.requirements) return { schemes, default: root.requirements, defaultSource: "declared" };

  let fallback: AuthRequirementUse[] = [];
  if (!schemes.size) {
    const inferred = inferHeaderKey(doc);
    if (inferred) {
      schemes.set(INFERRED_HEADER_SCHEME, inferred);
      fallback = [{ schemes: [{ scheme: INFERRED_HEADER_SCHEME, scopes: [] }] }];
    }
  } else {
    const first = [...schemes.keys()].find((id) => isSendable(schemes.get(id)));
    if (first !== undefined) fallback = [{ schemes: [{ scheme: first, scopes: [] }] }];
  }
  return { schemes, default: fallback, defaultSource: "inferred" };
}

/** `#/paths/~1v1~1orders/get` read back as the path and method a legacy row printed. */
function rowAt(pointer: JsonPointer): { path: string; method?: string } {
  const parts = pointerParts(pointer);
  if (parts[0] === "paths" && parts.length >= 3) return { path: parts[1]!, method: parts[2]! };
  return { path: pointer };
}

/**
 * One operation's requirements. An operation that writes its own usable
 * `security` gets exactly that. One that writes nothing inherits the API
 * default, except that when the root declares nothing and a sibling writes its
 * own security, it is public under OpenAPI semantics (an explicit `[]`, not
 * inherited). One whose own alternatives can none be sent keeps the default
 * (the spec said it authenticates, and the default is the closest credential
 * the client holds) and says so in `degraded`.
 *
 * `at` names the operation on the diagnostic rows (the lowerer passes the
 * path and method before keys are final, and sets the key later); without it
 * the path and method are read back from the cursor's pointer.
 */
export function operationAuth(
  model: AuthModel,
  cursor: NodeCursor,
  anyOperationDeclaresSecurity: boolean,
  diagnostics: Diagnostic[],
  at?: { key?: OperationKey; path: string; method: string },
): OperationAuth {
  const own = readSecurity(cursor.take("security"), model.schemes);
  const rootDeclared = model.defaultSource === "declared";
  const publicByOmission = !rootDeclared && anyOperationDeclaresSecurity && !own.unusable.length;
  const requirements = own.requirements ?? (publicByOmission ? [] : model.default);
  const inherited = own.requirements === undefined && !publicByOmission;
  const pointer = pointerChild(cursor.pointer, "security");
  const where = at ? { path: at.path, method: at.method, ...(at.key ? { operation: at.key } : {}) } : rowAt(cursor.pointer);
  const fallbackSource = rootDeclared ? "the API default" : "the first declared scheme";
  for (const problem of own.unusable) {
    diagnostics.push(degradedRow(
      "auth.unusable",
      own.requirements
        ? `${problem}; that alternative is not offered, the operation authenticates with ${describeRequirements(own.requirements)}`
        : `${problem}; the operation falls back to ${fallbackSource} (${describeRequirements(requirements)}) and may be refused by the server`,
      pointer,
      where,
    ));
  }
  for (const problem of own.repaired) diagnostics.push(degradedRow("auth.scopes", problem, pointer, where));
  const degraded = !own.requirements && own.unusable.length ? own.unusable.join("; ") : undefined;
  return { requirements, inherited, ...(degraded ? { degraded } : {}) };
}
