/**
 * The transport plan (design-pr6 4.2 and 5.12): the decisions that depend on
 * the API and that the three SDK runtimes (and later the CLI and the MCP
 * server) must share. Which header pins the API version, which response
 * headers carry the request id, which stream dialect applies, which webhook
 * scheme, which OAuth token URL, which error codes get a class of their own.
 *
 * Pure. Called once from planClient (A4). It reads the graph, the client
 * config's `sdk:` block and the identity's env prefix, and nothing else: the
 * runtime contract (runtime/contract.json) is not an input here, so its
 * defaults (the contract's request-id headers) are merged by kitConstants.
 */
import type { ApiGraph, ErrorTypeId, EventDelivery, FactSource, SchemeId, StatusKey, TypeDecl, Use, ValuePath } from "../graph/types.js";
import { resolveUse } from "../graph/resolve.js";
import type { StreamDialect } from "../emit/contract.js";
import type { KitIdentity, PartialSymbols, TargetSymbol } from "./model.js";
import type { ClientConfig } from "./plan.js";
import { words } from "./names/words.js";
import { GENERATED_ERROR_TYPES, GENERATED_PY_RUNTIME_TYPES, GENERATED_TS_RUNTIME_TYPES, GO_PACKAGE_OWN_NAMES, PROFILES, type TargetId } from "./targets/registry.js";

export interface WebhookPlan {
  readonly scheme: "standard-webhooks" | "hmac-sha256" | "hmac-sha512";
  /** The HMAC schemes only, as lockstep.yaml declares them (webhooks.signature). */
  readonly signatureHeader?: string; readonly timestampHeader?: string; readonly encoding?: "hex" | "base64";
  readonly prefix?: string; readonly toleranceS?: number;
  /** What is signed: "{id}.{timestamp}.{body}" for standard-webhooks. */
  readonly payload: string;
  /** "<PREFIX>_WEBHOOK_SECRET". */
  readonly secretEnv: string;
  readonly source: FactSource | "config";
}
export interface ErrorCodePlan {
  /** The wire value of the error code. */
  readonly code: string;
  readonly statuses: readonly StatusKey[];
  readonly errorType?: ErrorTypeId;
  /** The subclass (ts, python) or constant (go) name per target. */
  readonly names: PartialSymbols;
}
export interface TransportPlan {
  /** The base URL a client defaults to (graph.api.baseUrl). */
  readonly baseUrl: string;
  /** A header every operation sends with one constant value: lifted to a client option with that value as the default. */
  readonly apiVersion?: { readonly header: string; readonly value: string; readonly source: FactSource | "config" };
  /**
   * Response headers the graph declares whose name matches /request[-_]?id/i, then config. Lower case. The
   * contract's defaults come first in the kit; kitConstants prepends them (the contract is not a planner input).
   */
  readonly requestIdHeaders: readonly string[];
  readonly platformHeaders: boolean;
  readonly streamDialect: "default" | "openai" | "anthropic" | StreamDialect;
  /**
   * The top-level event field a stream dialect reads an in-data error from (`error` of error.type) that a declared
   * stream event also carries as an ordinary member. Such an event is data, so the kit's dialect reads no error
   * from it (OpenAI agent session events carry `error`). Absent when no event declares the field, or a dialect
   * is configured.
   */
  readonly eventFieldsShadowingErrors?: readonly string[];
  readonly webhooks?: WebhookPlan;
  readonly oauth?: { readonly scheme: SchemeId; readonly tokenUrl: string; readonly scopes: readonly string[];
    readonly clientIdEnv: string; readonly clientSecretEnv: string };
  readonly errorCodes: readonly ErrorCodePlan[];
  readonly errorDocUrl?: string;
  readonly logEnv: string;
  /**
   * The client's default credential alternatives (OR of AND) as scheme ids: graph.auth.default, which is the
   * root `security`, else the first usable declared scheme, else the inferred header. [] sends nothing. A
   * descriptor leaves `auth` out when its alternatives equal these, so the runtime falls back to them.
   */
  readonly defaultAuth: readonly (readonly SchemeId[])[];
}

/** The contract's env.logSuffix (test/contract.test.ts checks the two agree). */
export const LOG_ENV_SUFFIX = "_LOG";
/** Share of operations that must send a version header with one value before it is lifted to a client option. */
const VERSION_SHARE = 0.9;
const VERSION_HEADER = /version/i;
const REQUEST_ID_HEADER = /request[-_]?id/i;
/** Beyond this many codes a class per code stops helping. */
const MAX_ERROR_CODES = 64;
const STANDARD_WEBHOOK_HEADERS: readonly (readonly string[])[] = [
  ["webhook-id", "webhook-timestamp", "webhook-signature"],
  ["svix-id", "svix-timestamp", "svix-signature"],
];
const STANDARD_PAYLOAD = "{id}.{timestamp}.{body}";
const CODE_TARGETS = ["ts", "python", "go"] as const satisfies readonly TargetId[];

function apiVersionOf(graph: ApiGraph, config: ClientConfig): TransportPlan["apiVersion"] {
  const configured = config.sdk?.apiVersion;
  if (configured === false) return undefined;
  if (configured) return { header: configured.header, value: configured.value, source: "config" };
  const total = graph.operations.size;
  if (!total) return undefined;
  // Grouped by lower-case name; the spelling kept is the first one seen.
  const counts = new Map<string, { header: string; values: Map<string, number> }>();
  for (const node of graph.operations.values()) {
    for (const [header, value] of Object.entries(node.dispatch?.headers ?? {})) {
      if (!VERSION_HEADER.test(header)) continue;
      const row = counts.get(header.toLowerCase()) ?? { header, values: new Map<string, number>() };
      row.values.set(value, (row.values.get(value) ?? 0) + 1);
      counts.set(header.toLowerCase(), row);
    }
  }
  for (const row of counts.values()) {
    for (const [value, count] of row.values) {
      if (count / total >= VERSION_SHARE) return { header: row.header, value, source: "declared" };
    }
  }
  return undefined;
}

function requestIdHeadersOf(graph: ApiGraph, config: ClientConfig): string[] {
  const out: string[] = [];
  const add = (name: string): void => {
    const lower = name.toLowerCase();
    if (!out.includes(lower)) out.push(lower);
  };
  for (const response of graph.responses.byId.values()) {
    for (const header of response.headers) if (REQUEST_ID_HEADER.test(header.wire)) add(header.wire);
  }
  for (const name of config.sdk?.requestIdHeaders ?? []) add(name);
  return out;
}

/** The header names a delivery declares, when the graph carries them (EventDelivery has no such field yet). */
function deliveryHeaders(delivery: EventDelivery): readonly string[] {
  if (!("headers" in delivery)) return [];
  const headers: unknown = delivery.headers;
  return Array.isArray(headers) ? headers.filter((name): name is string => typeof name === "string").map((name) => name.toLowerCase()) : [];
}

function webhooksOf(graph: ApiGraph, identity: KitIdentity): WebhookPlan | undefined {
  const signature = graph.events.signature;
  if (signature) {
    const header = signature.header.toLowerCase();
    const standard = signature.signedPayload.includes("{id}") && STANDARD_WEBHOOK_HEADERS.some((set) => set[2] === header);
    if (standard) return { scheme: "standard-webhooks", payload: signature.signedPayload, secretEnv: signature.secretEnv, toleranceS: signature.toleranceSeconds, source: "config" };
    return {
      scheme: signature.algorithm,
      signatureHeader: signature.header,
      timestampHeader: signature.timestampHeader,
      encoding: "hex",
      ...(signature.prefix ? { prefix: signature.prefix } : {}),
      toleranceS: signature.toleranceSeconds,
      payload: signature.signedPayload,
      secretEnv: signature.secretEnv,
      source: "config",
    };
  }
  const declares = graph.events.deliveries.some((delivery) => {
    const headers = new Set(deliveryHeaders(delivery));
    return STANDARD_WEBHOOK_HEADERS.some((set) => set.every((name) => headers.has(name)));
  });
  if (!declares) return undefined;
  return { scheme: "standard-webhooks", payload: STANDARD_PAYLOAD, secretEnv: `${identity.envPrefix}_WEBHOOK_SECRET`, source: "declared" };
}

function oauthOf(graph: ApiGraph, identity: KitIdentity): TransportPlan["oauth"] {
  const used = new Set<SchemeId>();
  for (const requirement of graph.auth.default) for (const entry of requirement.schemes) used.add(entry.scheme);
  for (const node of graph.operations.values()) {
    for (const requirement of node.auth.requirements) for (const entry of requirement.schemes) used.add(entry.scheme);
  }
  for (const [id, scheme] of graph.auth.schemes) {
    if (scheme.kind !== "oauth2" || !used.has(id)) continue;
    const flow = scheme.flows.clientCredentials;
    if (!flow?.tokenUrl) continue;
    return {
      scheme: id,
      tokenUrl: flow.tokenUrl,
      scopes: Object.keys(flow.scopes),
      clientIdEnv: `${identity.envPrefix}_CLIENT_ID`,
      clientSecretEnv: `${identity.envPrefix}_CLIENT_SECRET`,
    };
  }
  return undefined;
}

/** The decl a use reaches, aliases followed (the graph's one alias walk). */
function declOf(graph: ApiGraph, use: Use): TypeDecl | undefined {
  return resolveUse((id) => graph.types.get(id), use).decl;
}

/** The string enum values at `path` under `body`, when the path ends on an enum. */
function enumAt(graph: ApiGraph, body: Use, path: ValuePath): readonly string[] | undefined {
  let use: Use | undefined = body;
  for (const step of path) {
    const decl: TypeDecl | undefined = use ? declOf(graph, use) : undefined;
    if (!decl) return undefined;
    if (typeof step === "number") {
      use = decl.shape.kind === "array" ? decl.shape.items : undefined;
      continue;
    }
    use = decl.shape.kind === "object" ? decl.shape.fields.find((field) => field.wire === step)?.type : undefined;
  }
  const decl = use ? declOf(graph, use) : undefined;
  if (decl?.shape.kind !== "enum" || decl.shape.base !== "string") return undefined;
  return decl.shape.values.filter((value): value is string => typeof value === "string");
}

type CodeTarget = (typeof CODE_TARGETS)[number];

/**
 * Names an error code class may not take beside the kit's own types: the runtimes' error classes (the base an
 * errors.ts class extends is imported into that module, and the kit entry re-exports the runtime surface), their
 * transport types, and on Go the names the client file and option.go declare (box's `forbidden` was ForbiddenError).
 */
const RUNTIME_ERROR_CLASSES = ["MissingCredentialError", "RedirectRefusedError", "StreamError", "WebhookVerificationError"];
const CODE_RESERVED: Readonly<Record<CodeTarget, ReadonlySet<string>>> = {
  ts: new Set([...GENERATED_ERROR_TYPES, ...RUNTIME_ERROR_CLASSES, ...GENERATED_TS_RUNTIME_TYPES]),
  python: new Set([...GENERATED_ERROR_TYPES, ...RUNTIME_ERROR_CLASSES, ...GENERATED_PY_RUNTIME_TYPES]),
  go: new Set([...GO_PACKAGE_OWN_NAMES, "Client", "APIError", "MissingCredentialError"]),
};

/** Names an error code may not take on each target: the kit's type and class names, which the planner settles first. */
export type CodeNamesTaken = Partial<Record<CodeTarget, ReadonlySet<string>>>;

/**
 * The code's words and `error`; a name that is taken adds `code` (ForbiddenCodeError), then a counter. Unique per
 * target across the codes, so two codes that spell alike (`not_found`, `NotFound`) get two classes.
 */
function codeSymbol(code: string, target: CodeTarget, used: Set<string>): TargetSymbol | undefined {
  const stem = words(code);
  if (!stem.length) return undefined;
  const plain = PROFILES[target].spell([...stem, "error"], "type");
  let name = used.has(plain) ? PROFILES[target].spell([...stem, "code", "error"], "type") : plain;
  for (let n = 2; used.has(name); n += 1) name = `${PROFILES[target].spell([...stem, "code", "error"], "type")}${n}`;
  used.add(name);
  return { name, path: [name], rule: name === plain ? "path" : "collision", pinned: false };
}

function errorCodesOf(graph: ApiGraph, taken: CodeNamesTaken, clientClass: string): ErrorCodePlan[] {
  const used = Object.fromEntries(CODE_TARGETS.map((target) => [target, new Set([...CODE_RESERVED[target], ...(taken[target] ?? []), clientClass])])) as Record<CodeTarget, Set<string>>;
  const statusesOf = new Map<ErrorTypeId, StatusKey[]>();
  for (const node of graph.operations.values()) {
    for (const error of node.errors) {
      if (!error.errorType) continue;
      const list = statusesOf.get(error.errorType) ?? [];
      if (!list.includes(error.status)) list.push(error.status);
      statusesOf.set(error.errorType, list);
    }
  }
  const out: ErrorCodePlan[] = [];
  const seen = new Set<string>();
  for (const decl of graph.errorTypes.values()) {
    if (!decl.code) continue;
    const values = enumAt(graph, decl.body, decl.code.value);
    if (!values) continue;
    for (const code of values) {
      if (seen.has(code)) continue;
      seen.add(code);
      const names: Partial<Record<TargetId, TargetSymbol>> = {};
      for (const target of CODE_TARGETS) {
        const symbol = codeSymbol(code, target, used[target]);
        if (symbol) names[target] = symbol;
      }
      out.push({ code, statuses: [...(statusesOf.get(decl.id) ?? [])], errorType: decl.id, names });
    }
  }
  return out.length > MAX_ERROR_CODES ? [] : out;
}

/** graph.auth.default as scheme ids, the form TransportPlan.defaultAuth and descriptors carry. */
export function defaultAuthOf(graph: ApiGraph): SchemeId[][] {
  return graph.auth.default.map((requirement) => requirement.schemes.map((entry) => entry.scheme));
}

/** Top-level member names of the declared stream events (unions followed one level). */
function streamEventFields(graph: ApiGraph): Set<string> {
  const out = new Set<string>();
  const visit = (use: Use | undefined, depth: number): void => {
    if (!use || depth > 3) return;
    const decl = declOf(graph, use);
    if (!decl) return;
    if (decl.shape.kind === "object") for (const field of decl.shape.fields) out.add(field.wire);
    else if (decl.shape.kind === "union") for (const variant of decl.shape.variants) visit(variant, depth + 1);
  };
  for (const operation of graph.operations.values()) visit(operation.stream?.event, 0);
  return out;
}

/** Pure. Rules in design-pr6 section 5.12. */
export function transportPlan(graph: ApiGraph, config: ClientConfig, identity: KitIdentity, taken: CodeNamesTaken = {}): TransportPlan {
  const apiVersion = apiVersionOf(graph, config);
  const webhooks = webhooksOf(graph, identity);
  const oauth = oauthOf(graph, identity);
  const errorDocUrl = config.sdk?.errorDocUrl;
  return {
    baseUrl: graph.api.baseUrl,
    ...(apiVersion ? { apiVersion } : {}),
    requestIdHeaders: requestIdHeadersOf(graph, config),
    platformHeaders: config.sdk?.platformHeaders ?? true,
    streamDialect: config.sdk?.streamDialect ?? "default",
    ...(config.sdk?.streamDialect === undefined && streamEventFields(graph).has("error") ? { eventFieldsShadowingErrors: ["error"] } : {}),
    ...(webhooks ? { webhooks } : {}),
    ...(oauth ? { oauth } : {}),
    errorCodes: errorCodesOf(graph, taken, identity.clientClass.ts),
    ...(errorDocUrl ? { errorDocUrl } : {}),
    logEnv: `${identity.envPrefix}${LOG_ENV_SUFFIX}`,
    defaultAuth: defaultAuthOf(graph),
  };
}
