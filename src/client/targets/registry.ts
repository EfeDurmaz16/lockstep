/**
 * The one language and target registry (design-pr3 3.7). Every target a name
 * is pinned for has one profile here: how it cases each kind of name, which
 * words its language reserves, which names its runtime owns, and what its
 * emitter can carry. The data below was moved, not copied: the files it came
 * from import it back and re-export what they exported before.
 *
 * Data only, plus two pure spelling functions per profile. No file read, no
 * environment read, no module state.
 */
import type { SurfaceName } from "../../surface/manifest.js";
import type { OperationKind } from "../../ir.js";
import type { PaginationScheme, ParamStyle } from "../../graph/types.js";
import { goExported, goUnexported, kebab, pascal, pyMember, PY_MEMBER_KEYWORDS, screaming, snake, tsMember } from "../names/words.js";
import { CLI_COMMANDS, RESERVED_FLAGS } from "../cli-verbs.js";

/** The six outputs a name is pinned for. The first five are PR 1's SurfaceName; docs is the sixth. */
export type TargetId = SurfaceName | "docs";
export const TARGETS: readonly TargetId[] = Object.freeze(["ts", "python", "go", "cli", "mcp", "docs"] as const);

/** Every language Lockstep generates or reads. The only language id type; other files alias or derive from it. */
export type LanguageId = "ts" | "js" | "python" | "go" | "php" | "ruby" | "java" | "csharp";
export interface LanguageInfo {
  id: LanguageId;
  label: string;
  aliases: readonly string[];
  extensions: readonly string[];
  ecosystem: "npm" | "pypi" | "go" | "packagist" | "rubygems" | "maven" | "nuget";
  /** True for the languages `generate` writes an SDK in. */
  generated: boolean;
}

export const LANGUAGES: readonly LanguageInfo[] = Object.freeze([
  { id: "ts", label: "TypeScript", aliases: ["typescript", "tsx"], extensions: [".ts", ".mts", ".cts", ".tsx"], ecosystem: "npm", generated: true },
  // The TypeScript kit ships compiled JavaScript, but JavaScript is its build output, not a language Lockstep writes.
  { id: "js", label: "JavaScript", aliases: ["javascript", "node", "nodejs", "jsx"], extensions: [".js", ".mjs", ".cjs", ".jsx"], ecosystem: "npm", generated: false },
  { id: "python", label: "Python", aliases: ["py", "python3"], extensions: [".py", ".pyi"], ecosystem: "pypi", generated: true },
  { id: "go", label: "Go", aliases: ["golang"], extensions: [".go"], ecosystem: "go", generated: true },
  { id: "php", label: "PHP", aliases: [], extensions: [".php"], ecosystem: "packagist", generated: false },
  { id: "ruby", label: "Ruby", aliases: ["rb"], extensions: [".rb"], ecosystem: "rubygems", generated: false },
  { id: "java", label: "Java", aliases: [], extensions: [".java"], ecosystem: "maven", generated: false },
  { id: "csharp", label: "C#", aliases: ["c#", "cs", "dotnet", ".net"], extensions: [".cs"], ecosystem: "nuget", generated: false },
] satisfies LanguageInfo[]);

/** A language by the long word reports, the GitHub integration and the SDK quality gate spell it in: "typescript" for ts. */
export type LanguageWord<L extends LanguageId = LanguageId> = L extends "ts" ? "typescript" : L extends "js" ? "javascript" : L;

/** The languages `generate` writes an SDK in, by their long word. */
export type GeneratedLanguageWord = LanguageWord<"ts" | "python" | "go">;

/** "typescript", "py", "golang", "TypeScript" and "C#" resolve here. Undefined for anything else. */
export function languageOf(nameOrAlias: string): LanguageInfo | undefined {
  const wanted = nameOrAlias.trim().toLowerCase();
  if (!wanted) return undefined;
  return LANGUAGES.find((language) => language.id === wanted || language.label.toLowerCase() === wanted || language.aliases.includes(wanted));
}

export type NameRole = "namespace" | "accessor" | "method" | "pager" | "type" | "field" | "param" | "flag" | "command" | "tool" | "anchor" | "env" | "package";
/** `lower` is the words joined in lower case with no separator: a Go package name (`hetznercloud`). */
export type Casing = "camel" | "pascal" | "snake" | "kebab" | "screaming" | "lower";

export interface Capabilities {
  auth: ReadonlySet<"bearer" | "basic" | "apiKey.header" | "apiKey.query" | "apiKey.cookie" | "oauth2.clientCredentials">;
  bodies: ReadonlySet<"json" | "form" | "multipart" | "bytes" | "text">;
  responses: ReadonlySet<"json" | "empty" | "bytes" | "text" | "sse" | "jsonOrSse" | "jsonl">;
  paging: ReadonlySet<PaginationScheme["kind"]>;
  paramStyles: ReadonlySet<ParamStyle["style"]>;
  /** A `2XX` success. */
  statusRanges: boolean;
  webhooks: boolean;
  nestedResources: boolean;
}

/** Scopes where a runtime owns names an operation, a resource or a type may not take. */
export type RuntimeScope = "client" | "resource" | "params" | "command" | "types" | "model";

export interface TargetProfile {
  readonly id: TargetId;
  readonly language?: LanguageId;
  readonly casing: Readonly<Record<NameRole, Casing>>;
  /** House verbs per operation kind for this target: Go { create: "New", get: "Get" }. Empty means the canonical verb. */
  readonly verbs: Readonly<Partial<Record<Exclude<OperationKind, "action">, string>>>;
  /** Language keywords and the identifiers a name of this language must not shadow. */
  readonly reserved: ReadonlySet<string>;
  /** Names the runtime owns in a given scope and no operation may take: "request", "raw", "with_options", CLI builtins. */
  readonly runtimeNames: Readonly<Partial<Record<RuntimeScope, ReadonlySet<string>>>>;
  /**
   * Separator between namespace segments when a target has no real nesting: "_" for MCP tool names, " " for CLI
   * commands (each segment is its own argument), "-" for docs anchors, "" for Go (one exported service name).
   * "." on the targets that nest, where it is the member access.
   */
  readonly joiner: string;
  /** MCP tool names: 64. */
  readonly maxLength?: number;
  readonly capabilities: Capabilities;
  /** Words to one identifier for this role. Applies casing, then `escape` when the result is reserved. */
  spell(words: readonly string[], role: NameRole): string;
  /** Repairs an identifier the role cannot hold as written. Returns it unchanged when it can. */
  escape(identifier: string, role: NameRole): string;
}

/* ------------------------------------------------------------------------
 * Reserved and runtime-owned names, moved here from the files named on each.
 * --------------------------------------------------------------------- */

/** JavaScript keywords a binding (a parameter, a local) may not take. Moved from src/ident.ts. */
export const JS_RESERVED = new Set([
  "break", "case", "catch", "class", "const", "continue", "debugger", "default",
  "delete", "do", "else", "enum", "export", "extends", "false", "finally", "for",
  "function", "if", "import", "in", "instanceof", "new", "null", "return",
  "super", "switch", "this", "throw", "true", "try", "typeof", "var", "void",
  "while", "with", "yield", "implements", "interface", "let", "package",
  "private", "protected", "public", "static", "await",
]);

/** Type names a generated TypeScript type may not take. Moved from src/ident.ts. */
export const TS_TYPE_RESERVED = new Set([
  "string", "number", "boolean", "any", "unknown", "never", "void", "object",
  "undefined", "null", "bigint", "symbol", "Promise", "Array", "Record", "Map",
  "Set", "Date", "Error", "Object", "Function", "String", "Number", "Boolean",
  "Symbol", "BigInt", "Partial", "Required", "Pick", "Omit", "Readonly",
  "ReadonlyArray", "Parameters", "ReturnType", "Awaited", "Iterable",
  "AsyncGenerator", "type", "interface", "enum", "namespace", "module",
  "declare", "abstract", "constructor",
  // Generated transport code refers to these ambient Web API types. A vendor
  // schema with the same name would change our annotations while `new URL`,
  // `instanceof Blob`, and friends still construct the ambient runtime value.
  "URL", "URLSearchParams", "FormData", "Blob", "ArrayBuffer", "ArrayBufferView",
  "Request", "RequestInit", "Response", "Headers", "AbortSignal", "AbortController",
  "RequestInfo", "ReadableStream", "ReadableStreamDefaultReader", "Uint8Array",
  "TextDecoder", "TextEncoder", "DOMException", "PromiseLike",
  "AsyncIterable", "AsyncIterableIterator", "IteratorResult", "Exclude",
  // redactBody annotates its `seen` parameter so the module declarations never say any.
  "WeakSet",
]);

/** Type names a generated Python type may not take. Moved from src/ident.ts. */
export const PY_TYPE_RESERVED = new Set([
  "Any", "Literal", "TypedDict", "NotRequired", "Optional", "Union", "list",
  "dict", "str", "int", "float", "bool", "object", "type", "None", "True",
  "False",
]);

/** Hard keywords (Python 3.13 `keyword.kwlist`). Never valid as a module segment. Moved from src/py-sdk/names.ts. */
export const PY_HARD_KEYWORDS: ReadonlySet<string> = new Set([
  "False", "None", "True", "and", "as", "assert", "async", "await", "break", "class", "continue", "def", "del", "elif", "else",
  "except", "finally", "for", "from", "global", "if", "import", "in", "is", "lambda", "nonlocal", "not", "or", "pass", "raise",
  "return", "try", "while", "with", "yield",
]);

/**
 * Soft keywords (`keyword.softkwlist`). Legal module names today, but a module
 * called `match` or `type` reads badly next to the statement and a future
 * Python may harden them, so the generator escapes them too. Moved from src/py-sdk/names.ts.
 */
export const PY_SOFT_KEYWORDS: ReadonlySet<string> = new Set(["_", "case", "match", "type"]);

/** Go keywords a package-level name must not shadow. Moved from src/go/names.ts. */
export const GO_KEYWORDS = new Set([
  "break", "case", "chan", "const", "continue", "default", "defer", "else", "fallthrough", "for",
  "func", "go", "goto", "if", "import", "interface", "map", "package", "range", "return", "select",
  "struct", "switch", "type", "var",
]);

/** Go predeclared identifiers. Moved from src/go/names.ts. */
export const GO_PREDECLARED = new Set([
  "any", "bool", "byte", "comparable", "complex64", "complex128", "error", "float32", "float64",
  "int", "int8", "int16", "int32", "int64", "rune", "string", "uint", "uint8", "uint16", "uint32",
  "uint64", "uintptr", "true", "false", "iota", "nil", "append", "cap", "clear", "close", "complex",
  "copy", "delete", "imag", "len", "make", "max", "min", "new", "panic", "print", "println", "real",
  "recover",
]);

/** Standard library package names the generated files import. A package named one of
 *  these would shadow the import inside its own files. Moved from src/go/names.ts. */
export const STDLIB_IMPORTS = new Set([
  "bufio", "bytes", "context", "errors", "fmt", "http", "io", "iter", "json", "math", "mime",
  "multipart", "os", "rand", "runtime", "slog", "sort", "strconv", "strings", "sync", "time", "url",
  "base64", "hex", "textproto", "httptest", "testing", "log",
]);

/** Locals the generated Go method bodies declare themselves. Moved from src/go/names.ts. */
export const RESERVED_LOCALS = new Set(["ctx", "opts", "params", "body", "out", "err", "r", "s", "q", "h", "res", "req"]);

/** Instance members the emitted JS client owns. A resource accessor may not shadow one. Moved from src/legacy-emit/shared.ts. */
/**
 * Members the native TypeScript runtime's BaseClient declares (runtime/ts/src/client.ts), public, protected and
 * private alike: a TypeScript `private` member still clashes with a subclass member of the same name, so no root
 * resource or root operation may take one.
 */
export const TS_RUNTIME_CLIENT_MEMBERS: readonly string[] = Object.freeze([
  "constructor", "baseUrl", "options", "constants", "extras", "shared", "credentials", "logger", "init", "withOptions", "call", "stream",
  "callOrStream", "list", "request", "warnOnce", "flagOn", "prepare", "handle", "handleOf", "decode", "reopen", "timeoutOf", "fetchOnce",
  "buildUrl", "baseHeaders", "send", "noticeDeprecation", "attempt", "follow",
]);
export const JS_CLIENT_MEMBERS = new Set(["request", "requestResult", "send", "raw", "lastRequest", "lastResponse", "lastEventId", "options", "constructor", "close", "call", "execute", "withOptions", "checkResponse", "responseValidator", ...TS_RUNTIME_CLIENT_MEMBERS]);
/** Members the native Python runtime client declares itself (runtime/python/lockstep_runtime/_async/_client.py). */
export const PY_RUNTIME_OWN_MEMBERS: readonly string[] = Object.freeze(["constants", "call", "list", "stream", "request", "warn_renamed", "error_classes"]);
/**
 * Every public member of the native Python client (AsyncAPIClient and its generated SyncAPIClient twin in
 * runtime/python/lockstep_runtime): a resource named like one takes a suffix, since the instance attribute would
 * shadow it. Exactly the runtime's members and nothing more: a resource named `copy` or `timeout` keeps its name,
 * because the native client has no such member. The request method is `request`; the rest are private.
 */
export const PY_CLIENT_MEMBERS: ReadonlySet<string> = Object.freeze(new Set([
  "base_url", "with_options", "with_raw_response", "with_streaming_response", "close", ...PY_RUNTIME_OWN_MEMBERS,
])) as ReadonlySet<string>;
/** The client members the PR 6 Python runtime owns (design-pr6 A7); one set with PY_CLIENT_MEMBERS. */
export const PY_RUNTIME_CLIENT_MEMBERS: ReadonlySet<string> = PY_CLIENT_MEMBERS;
export const GO_RUNTIME_CLIENT_MEMBERS: ReadonlySet<string> = Object.freeze(new Set(["WithOptions"])) as ReadonlySet<string>;
/**
 * Exported package-level names the Go client file declares itself (src/emit/go/client.ts and index.ts): the SDK
 * version constant and the constructor. A schema type or an error code may not take one (polar's `Version`).
 */
export const GO_PACKAGE_OWN_NAMES: ReadonlySet<string> = Object.freeze(new Set(["Version", "NewClient"])) as ReadonlySet<string>;
/** Parameter names a generated TypeScript method owns. Moved from src/legacy-emit/shared.ts. */
export const TS_OPERATION_CONTROL_NAMES = new Set(["body", "query", "headers", "cookies", "opts", "urlPath"]);
/** Parameter names a generated Python method owns. Moved from src/legacy-emit/shared.ts. */
export const PY_OPERATION_CONTROL_NAMES = new Set([
  "self", "body", "query", "headers", "cookies", "extra_body", "max_retries", "timeout", "idempotency_key", "last_event_id", "with_response",
  "extra_headers", "extra_query", "page_token",
]);
/** Members a pydantic model owns; a generated field may not take one. Moved from src/legacy-emit/shared.ts. */
export const PYDANTIC_MODEL_RESERVED = new Set([
  "construct", "copy", "dict", "from_orm", "json", "parse_file", "parse_obj", "parse_raw", "schema", "schema_json", "update_forward_refs", "validate",
]);

/**
 * Type and class names the generated TypeScript and Python runtimes declare themselves, so no schema type and no
 * resource class may take one. The one copy: src/legacy-emit/shared.ts re-exports these.
 */
export const GENERATED_ERROR_TYPES = [
  "ApiError", "AuthenticationError", "ForbiddenError", "RateLimitError",
  "BadRequestError", "UnprocessableEntityError", "TimeoutError", "RequestAbortedError", "ApiConnectionError", "AuthProviderError",
  "InternalServerError", "ResponseDecodeError", "NotFoundError", "ConflictError",
  "LogicalError", "GraphqlError", "ValidationError",
];
export const GENERATED_TS_RUNTIME_TYPES = [
  "APIResponse", "APIResponseHandle", "APIPromise", "ClientOptions", "Fetch", "Transport", "TransportContext",
  "RetryContext", "RetryPolicy", "BearerAuth", "ApiKeyAuth", "BasicAuth", "AuthCredential",
  "AuthProvider", "AuthContext", "AuthSchemeSpec", "AuthRequirementSpec", "SSEStream", "PagePromise", "ListPage",
  "WebhookEvent", "WebhookHeaderBag", "WebhookHeaders", "WebhookVerificationError", "VerifyWebhookOptions",
];
export const GENERATED_PY_RUNTIME_TYPES = [
  "ApiResponse", "BearerAuth", "ApiKeyAuth", "BasicAuth", "AuthCredential", "AuthProvider",
  "AsyncAuthProvider", "AuthConfig", "AsyncAuthConfig", "RetryContext", "Backoff", "AsyncBackoff",
  "Sleep", "AsyncSleep", "AuthProviderError", "UnprocessableEntityError",
];
/** Module-level names besides the runtime types that a TypeScript schema type may not take (schemaAliases). */
export const TS_MODULE_TYPE_NAMES: readonly string[] = Object.freeze(["Upload", "UploadValue", "RequestOptions", "JsonNull", "JSON_NULL"]);
/** Module-level names besides the runtime types that a Python schema type may not take (pySchemaAliases). */
export const PY_MODULE_TYPE_NAMES: readonly string[] = Object.freeze(["RawAPI", "AsyncRawAPI", "Upload", "_NotGiven", "NOT_GIVEN", "JsonNull", "JSON_NULL"]);
/** Module-level names a resource class may not take, beside the schema types and the runtime types (surfaceResourceClassNames). */
export const RESOURCE_CLASS_MODULE_NAMES: readonly string[] = Object.freeze(["Upload", "UploadValue", "RequestOptions", "RawAPI", "AsyncRawAPI"]);

/** Built-in command groups. An API resource with one of these names is renamed `<name>-api`. Moved from src/cli-kit/model.ts. */
export const CLI_BUILTINS = ["help", "auth", "completion"] as const;

/** Flags every command accepts. A param that would shadow one is renamed with its location. Moved from src/cli-kit/model.ts. */
export const CLI_GLOBAL_FLAGS = [
  "json", "jsonl", "human", "fields", "base-url", "profile", "timeout", "max-retries",
  "verbose", "debug", "dry-run", "yes", "no-input", "no-color", "help", "version",
] as const;

/* ------------------------------------------------------------------------
 * Capabilities: what each legacy emitter carries today, read from its code.
 * The ledger compares an operation's needs with these sets.
 * --------------------------------------------------------------------- */

const set = <T>(values: readonly T[]): ReadonlySet<T> => Object.freeze(new Set(values)) as ReadonlySet<T>;

/**
 * TypeScript (src/legacy-emit/ts.ts, ts-runtime.ts).
 * auth: the runtime's AuthSchemeSpec has bearer, basic, and apiKey in header, query or cookie; no OAuth2 flow is run.
 * bodies: json, form and multipart (`Upload` for binary parts), and the native runtime's raw bodies: text sent as a
 *   string, bytes (octet-stream and other byte media) sent as given.
 * responses: tsResponseKind gives json, sse, binary (a `Response`) and text; 204, 205 and a declared empty success return
 *   nothing; `streamJson` answers JSON unless the caller asks for the stream. No JSON Lines framing.
 * paging: the list walkers in ts.ts follow a cursor, `has_more` plus the last row's id, a page number and an offset, and a
 *   body `next` link checked against the API origin and path (continuationQuery). No Link header reader.
 * paramStyles: path params are simple, query params are written one key per item (form, explode). No runtime writes a
 *   csv, ssv, pipes or deepObject array (src/ir.ts ArrayFormat: parse records it as degraded).
 * statusRanges: no; the v1 IR has no 2XX success. webhooks: generateWebhooksTs. nestedResources: namespaces nest (ts-runtime.ts).
 */
const TS_CAPABILITIES: Capabilities = Object.freeze({
  auth: set(["bearer", "basic", "apiKey.header", "apiKey.query", "apiKey.cookie"] as const),
  bodies: set(["json", "form", "multipart", "bytes", "text"] as const),
  responses: set(["json", "empty", "bytes", "text", "sse", "jsonOrSse"] as const),
  paging: set(["cursor", "afterId", "page", "offset", "nextUrl"] as const),
  paramStyles: set(["simple", "form"] as const),
  statusRanges: false,
  webhooks: true,
  nestedResources: true,
});

/**
 * Python (src/legacy-emit/py.ts, src/py-sdk/runtime.ts).
 * auth: BearerAuth, BasicAuth and ApiKeyAuth in header, query or cookie. bodies: json, form, multipart with `Upload`,
 *   and raw text and bytes bodies (the native runtime).
 * responses: bytes for a binary media type (pyBinarySuccess), the declared type for text and JSON, events for SSE,
 *   JSON beside a stream when `streamJson`. paging: cursor, has_more plus last id (_has_more_next), page, offset and a
 *   same-origin body `next` link (_continuation_query). paramStyles, statusRanges: as TypeScript.
 * webhooks: generateWebhooksPy. nestedResources: a namespace that only holds children gets its own module (py.ts).
 */
const PY_CAPABILITIES: Capabilities = Object.freeze({
  auth: set(["bearer", "basic", "apiKey.header", "apiKey.query", "apiKey.cookie"] as const),
  bodies: set(["json", "form", "multipart", "bytes", "text"] as const),
  responses: set(["json", "empty", "bytes", "text", "sse", "jsonOrSse"] as const),
  paging: set(["cursor", "afterId", "page", "offset", "nextUrl"] as const),
  paramStyles: set(["simple", "form"] as const),
  statusRanges: false,
  webhooks: true,
  nestedResources: true,
});

/**
 * Go (src/go/emit.ts, src/go/runtime.ts).
 * auth: GoAuthSchemeSpec has bearer, basic and apiKey in header, query or cookie. bodies: json, form and multipart
 *   (encodeMultipart writes text parts; no io.Reader upload yet, DECISIONS 2026-11-17), and raw bodies: a string for
 *   text, an io.Reader for bytes (the native runtime).
 * responses: a struct or value for JSON, none for 204 and 205, a `Stream` for SSE, a download for any non-JSON media
 *   type. Text is read as a download (bytes), and an operation that answers JSON beside its stream is only streamed,
 *   so neither text nor jsonOrSse is in the set.
 * paging: cursor, page and offset (nextPageURL). A body `next` link is followed without an origin check, so nextUrl
 *   (which refuses another origin) is not in the set; has_more is not read, so afterId is not either.
 * paramStyles, statusRanges: as TypeScript. webhooks: no Go verifier (DECISIONS 2026-11-17).
 * nestedResources: services hang off one Client by flat resource name (`client.Orders`).
 */
const GO_CAPABILITIES: Capabilities = Object.freeze({
  auth: set(["bearer", "basic", "apiKey.header", "apiKey.query", "apiKey.cookie"] as const),
  bodies: set(["json", "form", "multipart", "bytes", "text"] as const),
  responses: set(["json", "empty", "bytes", "sse"] as const),
  paging: set(["cursor", "page", "offset"] as const),
  paramStyles: set(["simple", "form"] as const),
  statusRanges: false,
  webhooks: false,
  nestedResources: false,
});

/**
 * CLI (src/cli-kit/model.ts, runtime.ts). Commands call the bundled TypeScript SDK, so auth, paging and param styles
 * are the SDK's; `--all` walks the SDK pager. bodies: a binary multipart body is refused (runtime.ts: "binary multipart
 * uploads are not accepted as JSON"); text multipart parts go through. responses: output list, object, stream or empty,
 * printed from the SDK's return value. webhooks: none. nestedResources: one group level (`<resource> <command>`).
 */
const CLI_CAPABILITIES: Capabilities = Object.freeze({
  auth: TS_CAPABILITIES.auth,
  bodies: set(["json", "form", "multipart"] as const),
  responses: set(["json", "empty", "bytes", "text", "sse", "jsonOrSse"] as const),
  paging: TS_CAPABILITIES.paging,
  paramStyles: TS_CAPABILITIES.paramStyles,
  statusRanges: false,
  webhooks: false,
  nestedResources: false,
});

/**
 * MCP (src/legacy-emit/mcp-code.ts, src/mcp-server.ts). Code mode, the default, runs caller JavaScript against the
 * generated TypeScript SDK, so it carries what the SDK carries; its auth swap (AUTH_SCHEMES) knows bearer, basic and
 * apiKey in header, query or cookie. Classic mode pages a cursor in the query only and refuses a binary multipart
 * body; those limits belong to the classic tools, not to this set. Tool results are JSON text. webhooks: none.
 * nestedResources: tool names are flat (`inboxes_list_threads`).
 */
const MCP_CAPABILITIES: Capabilities = Object.freeze({
  auth: TS_CAPABILITIES.auth,
  // The tools are emitted from the legacy view, which knows json, form and multipart bodies only.
  bodies: set(["json", "form", "multipart"] as const),
  responses: TS_CAPABILITIES.responses,
  paging: TS_CAPABILITIES.paging,
  paramStyles: TS_CAPABILITIES.paramStyles,
  statusRanges: false,
  webhooks: false,
  nestedResources: false,
});

/**
 * Docs (src/legacy-emit/docs.ts, src/kit-docs.ts). Examples are written against the TypeScript SDK, Python and the
 * CLI, so docs carry what TypeScript carries; the README has a Webhooks section. Anchors are flat (`inboxes-list-threads`).
 */
const DOCS_CAPABILITIES: Capabilities = Object.freeze({ ...TS_CAPABILITIES, bodies: MCP_CAPABILITIES.bodies, nestedResources: false });

/* ------------------------------------------------------------------------
 * Profiles.
 * --------------------------------------------------------------------- */

const MEMBER_ROLES: ReadonlySet<NameRole> = new Set(["namespace", "accessor", "method", "pager", "field"]);

function casingTable(member: Casing, rest: Partial<Record<NameRole, Casing>>): Readonly<Record<NameRole, Casing>> {
  return Object.freeze({
    namespace: member, accessor: member, method: member, pager: member, field: member, param: member,
    type: "pascal", flag: "kebab", command: "kebab", tool: "snake", anchor: "kebab", env: "screaming", package: "kebab",
    ...rest,
  });
}

/** The plain casing of a word list, for the roles a target spells without a language rule. */
function cased(words: readonly string[], casing: Casing): string {
  switch (casing) {
    case "camel": return tsMember(words);
    case "pascal": return pascal(words);
    case "snake": return snake(words);
    case "kebab": return kebab(words);
    case "screaming": return screaming(words);
    case "lower": return words.join("").toLowerCase().replace(/[^a-z0-9]/g, "");
  }
}

const NO_NAMES: ReadonlySet<string> = Object.freeze(new Set<string>()) as ReadonlySet<string>;

/** TypeScript members are tsMember (only `constructor` is refused); a binding that is a keyword gets jsIdent's `_`. */
const TS_PROFILE: TargetProfile = Object.freeze({
  id: "ts",
  language: "ts",
  casing: casingTable("camel", {}),
  verbs: Object.freeze({}),
  reserved: JS_RESERVED,
  runtimeNames: Object.freeze({ client: JS_CLIENT_MEMBERS, params: TS_OPERATION_CONTROL_NAMES, types: TS_TYPE_RESERVED }),
  joiner: ".",
  capabilities: TS_CAPABILITIES,
  spell(words: readonly string[], role: NameRole): string {
    const casing = TS_PROFILE.casing[role];
    return TS_PROFILE.escape(cased(words, casing), role);
  },
  escape(identifier: string, role: NameRole): string {
    if (MEMBER_ROLES.has(role)) return identifier === "constructor" ? "construct" : identifier;
    if (role === "param" && JS_RESERVED.has(identifier)) return `${identifier}_`;
    return identifier;
  },
});

/**
 * Python members are pyMember (keywords and `match`, `case` get `_`). A type that is a keyword gets `_`. The import
 * package is lower case and takes a leading `_` before a digit or a keyword (package-artifacts.ts safePythonSegment).
 */
const PY_RESERVED_ALL: ReadonlySet<string> = Object.freeze(new Set([...PY_HARD_KEYWORDS, ...PY_SOFT_KEYWORDS])) as ReadonlySet<string>;
const PY_HARD_LOWER: ReadonlySet<string> = Object.freeze(new Set([...PY_HARD_KEYWORDS].map((word) => word.toLowerCase()))) as ReadonlySet<string>;
const PY_PROFILE: TargetProfile = Object.freeze({
  id: "python",
  language: "python",
  casing: casingTable("snake", { package: "snake" }),
  verbs: Object.freeze({}),
  reserved: PY_RESERVED_ALL,
  runtimeNames: Object.freeze({ client: PY_RUNTIME_CLIENT_MEMBERS, params: PY_OPERATION_CONTROL_NAMES, types: PY_TYPE_RESERVED, model: PYDANTIC_MODEL_RESERVED }),
  joiner: ".",
  capabilities: PY_CAPABILITIES,
  spell(words: readonly string[], role: NameRole): string {
    if (MEMBER_ROLES.has(role) || role === "param") return pyMember(words);
    return PY_PROFILE.escape(cased(words, PY_PROFILE.casing[role]), role);
  },
  escape(identifier: string, role: NameRole): string {
    if (MEMBER_ROLES.has(role) || role === "param") return PY_MEMBER_KEYWORDS.has(identifier) ? `${identifier}_` : identifier;
    if (role === "package") return /^[0-9]/.test(identifier) || PY_HARD_LOWER.has(identifier) ? `_${identifier}` : identifier;
    if (role === "type") return PY_RESERVED_ALL.has(identifier) ? `${identifier}_` : identifier;
    return identifier;
  },
});

/**
 * Go names are exported (goExported), so no keyword can match them. A local takes goLocal's `Value` suffix and the
 * package name goPackageName's `api` suffix when they would shadow a keyword, a predeclared name or an import.
 */
const GO_RESERVED_ALL: ReadonlySet<string> = Object.freeze(new Set([...GO_KEYWORDS, ...GO_PREDECLARED, ...STDLIB_IMPORTS])) as ReadonlySet<string>;
const GO_PROFILE: TargetProfile = Object.freeze({
  id: "go",
  language: "go",
  casing: casingTable("pascal", { param: "camel", package: "lower" }),
  verbs: Object.freeze({}),
  reserved: GO_RESERVED_ALL,
  runtimeNames: Object.freeze({ client: GO_RUNTIME_CLIENT_MEMBERS, params: RESERVED_LOCALS, types: GO_PACKAGE_OWN_NAMES }),
  joiner: "",
  capabilities: GO_CAPABILITIES,
  spell(words: readonly string[], role: NameRole): string {
    if (MEMBER_ROLES.has(role) || role === "type") return goExported(words);
    if (role === "param") return GO_PROFILE.escape(goUnexported(words), role);
    if (role === "package") return GO_PROFILE.escape(cased(words, "lower") || "client", role);
    return cased(words, GO_PROFILE.casing[role]);
  },
  escape(identifier: string, role: NameRole): string {
    if (role === "param") return GO_RESERVED_ALL.has(identifier) || RESERVED_LOCALS.has(identifier) ? `${identifier}Value` : identifier;
    if (role === "package") {
      const name = /^[0-9]/.test(identifier) ? `api${identifier}` : identifier;
      return GO_RESERVED_ALL.has(name) ? `${name}api` : name;
    }
    return identifier;
  },
});

/**
 * Every CLI name is kebab-case. The runtime names are the generated CLI's own (design-pr7 5.5 and 5.6,
 * src/client/cli-verbs.ts): the root commands it owns and every flag it owns, RESERVED_FLAGS. The flat ladder of
 * the legacy CLI renderer keeps reading CLI_BUILTINS and CLI_GLOBAL_FLAGS until stage x1-switch-cut.
 */
const CLI_PROFILE: TargetProfile = Object.freeze({
  id: "cli",
  casing: casingTable("kebab", {}),
  verbs: Object.freeze({}),
  reserved: NO_NAMES,
  runtimeNames: Object.freeze({ command: set<string>(CLI_COMMANDS), params: RESERVED_FLAGS }),
  joiner: " ",
  capabilities: CLI_CAPABILITIES,
  spell(words: readonly string[], role: NameRole): string {
    return cased(words, CLI_PROFILE.casing[role]);
  },
  escape(identifier: string): string {
    return identifier;
  },
});

/** MCP tool names are snake_case, the namespace joined to the verb by `_`, at most 64 characters. */
const MCP_PROFILE: TargetProfile = Object.freeze({
  id: "mcp",
  casing: casingTable("snake", {}),
  verbs: Object.freeze({}),
  reserved: NO_NAMES,
  runtimeNames: Object.freeze({}),
  joiner: "_",
  maxLength: 64,
  capabilities: MCP_CAPABILITIES,
  spell(words: readonly string[], role: NameRole): string {
    return cased(words, MCP_PROFILE.casing[role]);
  },
  escape(identifier: string): string {
    return identifier;
  },
});

/** Docs anchors are kebab-case, the namespace joined to the verb by `-`. */
const DOCS_PROFILE: TargetProfile = Object.freeze({
  id: "docs",
  casing: casingTable("kebab", {}),
  verbs: Object.freeze({}),
  reserved: NO_NAMES,
  runtimeNames: Object.freeze({}),
  joiner: "-",
  capabilities: DOCS_CAPABILITIES,
  spell(words: readonly string[], role: NameRole): string {
    return cased(words, DOCS_PROFILE.casing[role]);
  },
  escape(identifier: string): string {
    return identifier;
  },
});

export const PROFILES: Readonly<Record<TargetId, TargetProfile>> = Object.freeze({
  ts: TS_PROFILE,
  python: PY_PROFILE,
  go: GO_PROFILE,
  cli: CLI_PROFILE,
  mcp: MCP_PROFILE,
  docs: DOCS_PROFILE,
});
