/**
 * The Go client package files (design-pr6 1.3, 4.12, 5.11): client.go (the
 * Client, NewClient and the service roster), option.go (the runtime's
 * user-facing names re-exported from the root package, every (H) spelling of
 * src/wirekit/hosts/go.ts kept), errors.go (error kinds, predicates and the
 * API's error code constants), and the user-owned hooks.go.
 *
 * NewClient returns one value, the form the kernel Go host calls: an error
 * runtime.New met (a missing credential) is kept on the client, returned by
 * Err and by every call.
 *
 * Pure.
 */
import { code, join, lines, SourceFile, type Code, type Part } from "../../codegen/file.js";
import { goConstBlock, goStruct, goWriterFor } from "../../codegen/writers/go.js";
import { external, type Sym } from "../../codegen/sym.js";
import type { KitFile } from "../../kit/generate.js";
import type { WebhookPlan } from "../../client/transport.js";
import { ERROR_KINDS, type ErrorKind } from "../contract.js";
import { PROFILES } from "../../client/targets/registry.js";
import { words } from "../../client/names/words.js";
import { GO_ROOT, rootModule, rt, STD, type GoKit } from "./kit.js";
import { kitErrorBody } from "../error-body.js";
import type { GoModels, GoType } from "./models.js";
import { plainProse } from "./prose.js";

const OPTION = rootModule("option");
const ERRORS = rootModule("errors");
const CLIENT = rootModule("client");
const HOOKS = rootModule("hooks");

/** One service field of the client. */
export interface GoService {
  readonly field: string;
  readonly type: Sym;
  readonly doc?: string;
}

/** What client.go must provide for the resource files: which helpers they call. */
export interface ClientNeeds {
  readonly pager: boolean;
  readonly stream: boolean;
  readonly compact: boolean;
}

/** The root re-exports and the client helpers, declared before any resource file is rendered. */
export interface GoRoot {
  /** The root alias of a runtime name, or the runtime's own symbol when a model type took the name. */
  name(runtimeName: string): Sym;
  readonly client: Sym;
  readonly option: Sym;
  readonly call: Sym;
  readonly callPointer: Sym;
  readonly callValue: Sym;
  readonly paginate: Sym;
  readonly openStream: Sym;
  readonly compact: Sym;
  readonly hookOptions: Sym;
  /**
   * The API's declared error body (src/emit/error-body.ts) when the kit has its own APIError: a struct over the
   * runtime's error whose Body is this type, filled by errors.As through runtime.WithErrorAs and `errorAs`.
   */
  readonly errorBody?: { readonly type: GoType; readonly errorAs: Sym };
}

interface Alias { readonly name: string; readonly generic?: string; readonly doc: string }

/** Runtime types the root package re-exports as aliases. */
const TYPE_ALIASES: readonly Alias[] = [
  { name: "Option", doc: "Option configures a client (NewClient, Client.WithOptions) or one call." },
  { name: "HTTPDoer", doc: "HTTPDoer sends HTTP requests: a *http.Client or anything with its Do method." },
  { name: "Hooks", doc: "Hooks run around every attempt of a call. Pass them with WithHooks." },
  { name: "HookContext", doc: "HookContext says which operation and attempt a hook runs for." },
  { name: "RetryInfo", doc: "RetryInfo describes one retry to Hooks.OnRetry." },
  { name: "Tracer", doc: "Tracer opens one span per call. The otel module adapts an OpenTelemetry tracer." },
  { name: "APIError", doc: "APIError is every failure of a call except a missing credential. Read it with errors.As." },
  { name: "MissingCredentialError", doc: "MissingCredentialError names the option and the environment variable to set." },
  { name: "ErrorKind", doc: "ErrorKind is the language-neutral kind of a failed call." },
  { name: "File", doc: "File is a file part of an upload: a reader, a file name and a content type." },
  { name: "Opt", generic: "T any", doc: "Opt is an optional request value with three states: absent, null and set." },
  { name: "Stream", generic: "T any", doc: "Stream reads the events of a streaming operation. Close it when done. An event whose data is not JSON is yielded with CurrentErr set to a decode APIError whose Body holds the text." },
];

interface OptionFunc { readonly name: string; readonly params: Part; readonly args: string; readonly doc: string; readonly when?: (kit: GoKit) => boolean }

function optionFuncs(name: (runtimeName: string) => Sym): readonly OptionFunc[] {
  return [
    { name: "WithBaseURL", params: "baseURL string", args: "baseURL", doc: "WithBaseURL sends requests to baseURL instead of the API's default." },
    { name: "WithHTTPClient", params: code`doer ${name("HTTPDoer")}`, args: "doer", doc: "WithHTTPClient sends requests through doer." },
    { name: "WithAPIKey", params: "key string", args: "key", doc: "WithAPIKey sets the API credential." },
    { name: "WithAPIKeyFunc", params: code`fn func(ctx ${STD.context}) (string, error)`, args: "fn", doc: "WithAPIKeyFunc reads the API credential from fn on every attempt, for rotating tokens." },
    { name: "WithCredential", params: "scheme, value string", args: "scheme, value", doc: "WithCredential sets the credential of one security scheme of the API description." },
    { name: "WithClientCredentials", params: "clientID, clientSecret string", args: "clientID, clientSecret", doc: "WithClientCredentials sets the OAuth client credentials the client exchanges for a token.", when: (kit) => kit.ctx.constants.oauth !== undefined },
    { name: "WithHeader", params: "name, value string", args: "name, value", doc: "WithHeader sets a request header." },
    { name: "WithoutHeader", params: "name string", args: "name", doc: "WithoutHeader removes a header the client would send." },
    { name: "WithQuery", params: "name, value string", args: "name, value", doc: "WithQuery adds a query parameter the API description does not declare." },
    { name: "WithMaxRetries", params: "n int", args: "n", doc: "WithMaxRetries caps automatic retries. Zero turns them off." },
    { name: "WithTimeout", params: code`d ${STD.duration}`, args: "d", doc: "WithTimeout bounds each attempt." },
    { name: "WithIdempotencyKey", params: "key string", args: "key", doc: "WithIdempotencyKey sends key as the idempotency key of one call and lets the call be retried." },
    { name: "WithResponseInto", params: code`dst **${STD.response}`, args: "dst", doc: "WithResponseInto stores the final HTTP response of a call in dst." },
    { name: "WithRequestIDInto", params: "dst *string", args: "dst", doc: "WithRequestIDInto stores the server's request ID of a call in dst." },
    { name: "WithAPIVersion", params: "version string", args: "version", doc: "WithAPIVersion sends version in the API's version header.", when: (kit) => kit.ctx.constants.apiVersion !== undefined },
    { name: "WithLogger", params: code`logger *${STD.slogLogger}`, args: "logger", doc: "WithLogger logs attempts, retries and deprecation warnings through logger." },
    { name: "WithHooks", params: code`hooks ${name("Hooks")}`, args: "hooks", doc: "WithHooks runs hooks around every attempt." },
    { name: "WithTracer", params: code`tracer ${name("Tracer")}`, args: "tracer", doc: "WithTracer opens one span per call through tracer." },
    { name: "WithPageToken", params: "token string", args: "token", doc: "WithPageToken resumes a list from the NextPageToken of an earlier page." },
    { name: "WithBody", params: "body any", args: "body", doc: "WithBody sends body as the whole request body of one call, in place of the method's body: an empty map sends {}, JSONNull sends null." },
  ];
}

const KIND_CONSTANTS: Readonly<Record<ErrorKind, string>> = {
  "bad-request": "KindBadRequest", authentication: "KindAuthentication", "permission-denied": "KindPermissionDenied",
  "not-found": "KindNotFound", conflict: "KindConflict", unprocessable: "KindUnprocessable", "rate-limit": "KindRateLimit",
  server: "KindServer", api: "KindAPI", connection: "KindConnection", timeout: "KindTimeout", aborted: "KindAborted",
  "redirect-refused": "KindRedirectRefused", "missing-credential": "KindMissingCredential", decode: "KindDecode",
  validation: "KindValidation", stream: "KindStream",
};

/** Declares the root names in the package scope (after the model types, so a model name wins and the alias is skipped). */
export function declareRoot(kit: GoKit, models: GoModels): GoRoot {
  const scope = kit.scope;
  const errorRef = kitErrorBody(kit.ctx.model, kit.ctx.graph);
  const errorType = errorRef ? models.typeOf(errorRef, "output") : undefined;
  const typedError = errorType?.kind === "struct" ? errorType : undefined;
  const aliases = new Map<string, Sym>();
  for (const alias of TYPE_ALIASES) {
    const own = alias.name === "APIError" && typedError !== undefined;
    const symbol = scope.tryDeclare(alias.name, own ? ERRORS : OPTION, "type", own ? "the API error type" : "runtime alias");
    if (symbol) aliases.set(alias.name, symbol);
  }
  const errorBody = typedError && aliases.get("APIError")?.module === ERRORS
    ? { type: typedError, errorAs: scope.declare("errorAs", ERRORS, "value", "errors.As hook") }
    : undefined;
  for (const fn of aliases.has("Opt") ? ["Some", "Null", "Ptr"] : ["Ptr"]) {
    const symbol = scope.tryDeclare(fn, OPTION, "value", "runtime alias");
    if (symbol) aliases.set(fn, symbol);
  }
  const name = (runtimeName: string): Sym => aliases.get(runtimeName) ?? rt(runtimeName);
  models.opt = name("Opt");
  models.file = name("File");
  return {
    name,
    client: scope.declare(kit.ctx.model.identity.clientClass.go || "Client", CLIENT, "type", "the client"),
    option: name("Option"),
    call: scope.declare("callOperation", CLIENT, "value", "client helper"),
    callPointer: scope.declare("callForPointer", CLIENT, "value", "client helper"),
    callValue: scope.declare("callForValue", CLIENT, "value", "client helper"),
    paginate: scope.declare("paginateOperation", CLIENT, "value", "client helper"),
    openStream: scope.declare("openOperationStream", CLIENT, "value", "client helper"),
    compact: scope.declare("presentValues", CLIENT, "value", "client helper"),
    hookOptions: scope.declare("hookOptions", HOOKS, "value", "hooks.go"),
    ...(errorBody ? { errorBody } : {}),
  };
}

/** option.go: the root re-exports of the runtime's user-facing names. */
export function emitOptions(kit: GoKit, root: GoRoot): SourceFile {
  const file = new SourceFile({ path: `${GO_ROOT}/option.go`, module: OPTION, writer: kit.writer, pkg: kit.pkg });
  const parts: Part[] = [];
  const add = (part: Part): void => {
    parts.push(part);
  };
  for (const alias of TYPE_ALIASES) {
    const symbol = root.name(alias.name);
    if (symbol.module !== OPTION) continue;
    const target = rt(alias.name, "type");
    add(alias.generic
      ? code`// ${alias.doc}\ntype ${alias.name}[${alias.generic}] = ${target}[T]`
      : code`// ${alias.doc}\ntype ${alias.name} = ${target}`);
  }
  if (root.name("Some").module === OPTION) add(code`// Some returns an Opt set to value.\nfunc Some[T any](value T) Opt[T] {\n\treturn ${rt("Some", "value")}(value)\n}`);
  if (root.name("Null").module === OPTION) add(code`// Null returns an Opt that sends JSON null.\nfunc Null[T any]() Opt[T] {\n\treturn ${rt("Null", "value")}[T]()\n}`);
  if (root.name("Ptr").module === OPTION) add(code`// Ptr returns a pointer to value, for optional request fields.\nfunc Ptr[T any](value T) *T {\n\treturn &value\n}`);
  if (kit.scope.tryDeclare("JSONNull", OPTION, "value", "runtime alias")) {
    add(code`// JSONNull is a request body that is JSON null, as a body or through WithBody. A nil body sends no body.\nvar JSONNull = ${rt("JSONNull", "value")}`);
  }
  for (const fn of optionFuncs(root.name)) {
    if (fn.when && !fn.when(kit)) continue;
    if (!kit.scope.tryDeclare(fn.name, OPTION, "value", "option")) continue;
    add(code`// ${fn.doc}\nfunc ${fn.name}(${fn.params}) ${root.option} {\n\treturn ${rt(fn.name, "value")}(${fn.args})\n}`);
  }
  file.add(join(parts, "\n\n"));
  return file;
}

/** errors.go: the error kinds, one predicate per kind (the contract's Go names) and the API's error code constants. */
export function emitErrors(kit: GoKit, root: GoRoot): SourceFile {
  const file = new SourceFile({ path: `${GO_ROOT}/errors.go`, module: ERRORS, writer: kit.writer, pkg: kit.pkg });
  const contract = kit.ctx.contract;
  const kind = root.name("ErrorKind");
  const kinds = ERROR_KINDS.flatMap((errorKind) => {
    const constant = KIND_CONSTANTS[errorKind];
    return kit.scope.tryDeclare(constant, ERRORS, "value", "error kind") ? [{ name: constant, value: code`${rt(constant, "value")}` }] : [];
  });
  const parts: Part[] = [];
  if (root.errorBody) {
    const { type, errorAs } = root.errorBody;
    const apiError = root.name("APIError").name;
    parts.push(lines([
      `// ${apiError} is every failure of a call except a missing credential. Read it`,
      `// with errors.As. Body is the API's ${type.text}, decoded from the error response`,
      "// like a success body; it is zero when no response arrived or the body is not",
      `// one. The embedded runtime error keeps the raw bytes in ${apiError}.${apiError}.Body.`,
      code`type ${apiError} struct {
	*${rt("APIError", "type")}
	// Body is the error response decoded as ${type.text}.
	Body ${type.expr}
}`,
    ]));
    parts.push(code`// ${errorAs.name} lets errors.As fill an *${apiError} from the runtime's error.
func ${errorAs.name}(err *${rt("APIError", "type")}, target any) bool {
	out, ok := target.(**${apiError})
	if !ok {
		return false
	}
	typed := &${apiError}{APIError: err}
	if err.StatusCode > 0 {
		_ = err.DecodeBody(&typed.Body)
	}
	*out = typed
	return true
}`);
  }
  if (kinds.length) {
    const kindType = kind.module === ERRORS || kind.module === OPTION ? kind.name : `runtime.${kind.name}`;
    parts.push(code`// The error kinds a failed call reports in APIError.Kind.\n${goConstBlock(kindType, kinds)}`);
  }
  for (const errorKind of ERROR_KINDS) {
    const predicate = contract.errors.names[errorKind].go;
    if (!kit.scope.tryDeclare(predicate, ERRORS, "value", "error predicate")) continue;
    parts.push(code`// ${predicate} reports whether err is a failure of kind ${errorKind}.\nfunc ${predicate}(err error) bool {\n\treturn ${rt(predicate, "value")}(err)\n}`);
  }
  // A 2xx whose declared success field is false (DECISIONS.md S5): an APIError of KindAPI the runtime marks logical.
  if (kit.scope.tryDeclare("IsLogicalError", ERRORS, "value", "error predicate")) {
    parts.push(code`// IsLogicalError reports a 2xx whose declared success field (ok, success) is false.\nfunc IsLogicalError(err error) bool {\n\treturn ${rt("IsLogicalError", "value")}(err)\n}`);
  }
  if (kit.scope.tryDeclare("KindOf", ERRORS, "value", "error kind reader")) {
    parts.push(code`// KindOf returns the kind of a failure returned by this SDK, or "" for nil.\nfunc KindOf(err error) ${kind} {\n\treturn ${rt("KindOf", "value")}(err)\n}`);
  }
  const codes = kit.ctx.model.transport.errorCodes.flatMap((plan) => {
    const name = plan.names.go?.name;
    if (!name) return [];
    kit.scope.declare(name, ERRORS, "value", `error code ${plan.code}`);
    return [{ name, value: kit.writer.string(plan.code) }];
  });
  if (codes.length) {
    parts.push(code`// Error codes the API description documents. Compare them with APIError.Code.\n${goConstBlock("", codes)}`);
  }
  const webhooks = kit.ctx.model.transport.webhooks;
  if (webhooks && kit.scope.tryDeclare("VerifyWebhook", ERRORS, "value", "webhook verifier")) parts.push(goVerifyWebhook(kit, webhooks));
  file.add(join(parts, "\n\n"));
  return file;
}

/**
 * VerifyWebhook over the vendored runtime, configured with the scheme the model planned: Standard Webhooks, or the
 * HMAC scheme lockstep.yaml declares (algorithm, headers, prefix, signed content, tolerance). The runtime does every
 * check; the kit's code only names the scheme.
 */
function goVerifyWebhook(kit: GoKit, plan: WebhookPlan): Code {
  const signature = (header: Part, tolerance: Part, body: Part): Code => code`func VerifyWebhook(payload []byte, header ${header}, secret string, tolerance ${tolerance}) error {\n${body}\n}`;
  if (plan.scheme === "standard-webhooks") {
    return code`// VerifyWebhook checks a Standard Webhooks signature in constant time and the\n// timestamp within tolerance (zero means the contract's default).\n${signature(STD.header, STD.duration, code`\treturn ${rt("VerifyWebhook", "value")}(payload, header, secret, tolerance)`)}`;
  }
  const str = (value: string) => kit.writer.string(value);
  const fields: Part[] = [
    code`Algorithm: ${str(plan.scheme)}`,
    code`SignatureHeader: ${str(plan.signatureHeader ?? "")}`,
    ...(plan.timestampHeader ? [code`TimestampHeader: ${str(plan.timestampHeader)}`] : []),
    ...(plan.prefix ? [code`Prefix: ${str(plan.prefix)}`] : []),
    code`Encoding: ${str(plan.encoding ?? "hex")}`,
    code`SignedContent: ${str(plan.payload)}`,
  ];
  const toleranceS = plan.toleranceS ?? 300;
  const doc = `// VerifyWebhook checks a delivery signed with the scheme lockstep.yaml declares\n// (${plan.scheme} in ${plan.signatureHeader ?? ""}), in constant time, and the timestamp\n// within tolerance (zero means the declared ${toleranceS} seconds).`;
  const body = code`\tif tolerance <= 0 {\n\t\ttolerance = ${toleranceS} * ${external("time", "Second", "value")}\n\t}\n\treturn ${rt("VerifyHMACWebhook", "value")}(payload, header, secret, ${rt("HMACWebhook", "type")}{${join(fields, ", ")}}, tolerance)`;
  return code`${doc}\n${signature(STD.header, STD.duration, body)}`;
}

/** client.go: the package doc, Version, the Client with its services, NewClient and the helpers the services call. */
export function emitClient(kit: GoKit, root: GoRoot, services: readonly GoService[], needs: ClientNeeds): SourceFile {
  const file = new SourceFile({ path: `${GO_ROOT}/client.go`, module: CLIENT, writer: kit.writer, pkg: kit.pkg });
  const identity = kit.ctx.model.identity;
  const client = root.client.name;
  const runtimeClient = rt("Client", "type");
  const operation = rt("Operation", "type");
  const input = rt("Input", "type");
  const option = root.option;
  const env = [identity.credentialEnv, identity.baseUrlEnv].filter(Boolean).join(" and ");
  const version = kit.scope.declare("Version", CLIENT, "value", "the SDK version");
  const fields = services.map((service) => ({ name: service.field, type: code`*${service.type}`, doc: { summary: `${service.field} groups the ${service.field} operations.` } }));
  const parts: Part[] = [
    code`// ${version.name} is the version of this SDK. It is sent in the User-Agent header.\nconst ${version.name} = ${kit.writer.string(identity.version)}`,
    lines([
      `// ${client} is the ${identity.product} API client. Create one with NewClient and share it:`,
      "// it is safe for concurrent use, and its configuration never changes.",
      goStruct(client, [{ name: "runtime", type: code`*${runtimeClient}` }, { name: "err", type: "error" }, ...fields]),
    ]),
    code`// NewClient returns a client. It reads ${env || "the kit's environment variables"} once, here;\n// options win over them. The options of hooks.go come first.\nfunc NewClient(opts ...${option}) *${client} {\n\tclient, err := ${rt("New", "value")}(${rt("KitConstants", "value")}, ${root.errorBody ? code`append(append(${root.hookOptions}(), opts...), ${rt("WithErrorAs", "value")}(${root.errorBody.errorAs}))...` : code`append(${root.hookOptions}(), opts...)...`})\n\treturn (&${client}{runtime: client, err: err}).services()\n}`,
    code`// WithOptions returns a client with opts applied on top of this one's. The\n// original is unchanged; the two share the retry budget and the OAuth token.\nfunc (c *${client}) WithOptions(opts ...${option}) *${client} {\n\tif c.err != nil {\n\t\treturn c\n\t}\n\treturn (&${client}{runtime: c.runtime.WithOptions(opts...)}).services()\n}`,
    code`// Err returns the error NewClient met, such as a missing credential. Every\n// call returns it too.\nfunc (c *${client}) Err() error {\n\treturn c.err\n}`,
    code`// Do sends a request the API description does not declare, with the\n// client's credentials, headers and retry rules. path is joined to the base\n// URL as given; out receives the decoded JSON.\nfunc (c *${client}) Do(ctx ${STD.context}, method, path string, body, out any, opts ...${option}) error {\n\tif c.err != nil {\n\t\treturn c.err\n\t}\n\treturn c.runtime.Do(ctx, method, path, ${input}{Body: body}, out, opts...)\n}`,
    code`func (c *${client}) services() *${client} {\n${lines(services.map((service) => code`\tc.${service.field} = &${service.type}{client: c}`))}${services.length ? "\n" : ""}\treturn c\n}`,
    code`// ${root.call.name} sends op through the runtime. An optional body left nil is not sent.\nfunc ${root.call.name}(ctx ${STD.context}, c *${client}, op *${operation}, in ${input}, out any, opts []${option}) error {\n\tif c.err != nil {\n\t\treturn c.err\n\t}\n\top, in = bodyless(op, in)\n\treturn c.runtime.Call(ctx, op, in, out, opts...)\n}`,
    code`// ${root.callPointer.name} sends op and decodes the answer into a new T.\nfunc ${root.callPointer.name}[T any](ctx ${STD.context}, c *${client}, op *${operation}, in ${input}, opts []${option}) (*T, error) {\n\tvar out T\n\tif err := ${root.call.name}(ctx, c, op, in, &out, opts); err != nil {\n\t\treturn nil, err\n\t}\n\treturn &out, nil\n}`,
    code`// ${root.callValue.name} sends op and decodes the answer into a T value.\nfunc ${root.callValue.name}[T any](ctx ${STD.context}, c *${client}, op *${operation}, in ${input}, opts []${option}) (T, error) {\n\tvar out T\n\terr := ${root.call.name}(ctx, c, op, in, &out, opts)\n\treturn out, err\n}`,
    code`// bodyless is the call without its body when the body is left nil, so an\n// optional body that is not set sends no request body at all.\nfunc bodyless(op *${operation}, in ${input}) (*${operation}, ${input}) {\n\tif op.Body == nil || !absent(in.Body) {\n\t\treturn op, in\n\t}\n\tcopied := *op\n\tcopied.Body = nil\n\tin.Body = nil\n\treturn &copied, in\n}`,
    code`// absent reports a nil value, a nil pointer, a nil map or slice, and a value\n// whose IsZero says it is unset (an Opt).\nfunc absent(value any) bool {\n\tif value == nil {\n\t\treturn true\n\t}\n\tif zero, ok := value.(interface{ IsZero() bool }); ok {\n\t\treturn zero.IsZero()\n\t}\n\tv := ${reflectValueOf}(value)\n\tswitch v.Kind() {\n\tcase ${reflectKinds}:\n\t\treturn v.IsNil()\n\t}\n\treturn false\n}`,
  ];
  if (needs.pager) {
    parts.push(code`// ${root.paginate.name} walks every item of a list, fetching the next page only\n// when the loop reaches it.\nfunc ${root.paginate.name}[T any](ctx ${STD.context}, c *${client}, op *${operation}, in ${input}, opts []${option}) ${STD.seq2}[T, error] {\n\tif c.err != nil {\n\t\terr := c.err\n\t\treturn func(yield func(T, error) bool) {\n\t\t\tvar zero T\n\t\t\tyield(zero, err)\n\t\t}\n\t}\n\top, in = bodyless(op, in)\n\treturn ${rt("Paginate", "value")}[T](ctx, c.runtime, op, in, opts...).All()\n}`);
  }
  if (needs.stream) {
    parts.push(code`// ${root.openStream.name} opens the event stream of op.\nfunc ${root.openStream.name}[T any](ctx ${STD.context}, c *${client}, op *${operation}, in ${input}, opts []${option}) (*${rt("Stream", "type")}[T], error) {\n\tif c.err != nil {\n\t\treturn nil, c.err\n\t}\n\top, in = bodyless(op, in)\n\treturn ${rt("OpenStream", "value")}[T](ctx, c.runtime, op, in, opts...)\n}`);
  }
  if (needs.compact) {
    parts.push(code`// ${root.compact.name} drops the parameters a call leaves unset, so only the\n// ones it sets reach the request.\nfunc ${root.compact.name}(values map[string]any) map[string]any {\n\tfor name, value := range values {\n\t\tif absent(value) {\n\t\t\tdelete(values, name)\n\t\t}\n\t}\n\treturn values\n}`);
  }
  file.add(join(parts, "\n\n"));
  return file;
}

const reflectValueOf = external("reflect", "ValueOf", "value");
const reflectKinds = join(["Pointer", "Map", "Slice", "Interface", "Func"].map((kind) => external("reflect", kind, "value")), ", ");

/**
 * doc.go: the package doc. It is written as plain text because a package doc must sit directly above the
 * package clause, and a SourceFile puts a blank line after its header.
 */
export function emitPackageDoc(kit: GoKit): KitFile {
  const identity = kit.ctx.model.identity;
  const description = plainProse(kit.ctx.graph.api.description);
  const doc = [
    `Package ${kit.pkg} is the Go SDK of the ${identity.product} API.`,
    "",
    "Create a client once and share it:",
    "",
    `\tclient := ${kit.pkg}.NewClient(${kit.pkg}.WithAPIKey(key))`,
    "",
    `Every method takes a context first. A failed call returns an *APIError; ask a`,
    `predicate such as IsNotFound, or read APIError.Kind.`,
    ...(description ? ["", ...description.split("\n")] : []),
  ];
  const text = `${kit.writer.fileHeader}\n\n${doc.map((line) => (!line ? "//" : line.startsWith("\t") ? `//${line}` : `// ${line}`)).join("\n")}\npackage ${kit.pkg}\n`;
  return { path: `${GO_ROOT}/doc.go`, text: () => text };
}

/** hooks.go: the user's file. Lockstep writes it once; a later generate never overwrites it. */
export function emitHooks(kit: GoKit, root: GoRoot): SourceFile {
  const writer = goWriterFor({ modulePath: kit.modulePath, root: GO_ROOT, packageNames: { [GO_ROOT]: kit.pkg }, header: "// Lockstep wrote this file once. It is yours: a later generate never overwrites it." });
  const file = new SourceFile({ path: `${GO_ROOT}/hooks.go`, module: HOOKS, writer, pkg: kit.pkg });
  file.add(code`// ${root.hookOptions.name} returns the options every client NewClient builds starts\n// with: add hooks, a logger or a tracer here. Options passed to NewClient win.\nfunc ${root.hookOptions.name}() []${root.option} {\n\treturn nil\n}`);
  return file;
}

/** A service field name's words, for file names. */
export function serviceFileStem(field: string): string {
  return words(field).join("_") || PROFILES.go.spell(["service"], "field").toLowerCase();
}

export type { Code };
