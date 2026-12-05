/**
 * The Python client modules (design-pr6 1.3 and 5.11): `_client.py` (the sync
 * and async client classes over the runtime's clients, the constants passed
 * in, top-level resources as lazy cached properties), the package
 * `__init__.py` (clients, errors and version eager, every type through a lazy
 * table), `_types.py` (the per-call keyword arguments), the generated
 * `_runtime/_constants.py`, the user-owned `lib/hooks.py`, and the kit-root
 * `sdk.py` re-export (decision 0.13).
 */
import { code, indent, join, kitFile, lines, SourceFile, type Part } from "../../codegen/file.js";
import { Scope } from "../../codegen/scope.js";
import { sym, type Sym } from "../../codegen/sym.js";
import { pyString, pyWriter } from "../../codegen/writers/py.js";
import { PROFILES, PY_RUNTIME_OWN_MEMBERS } from "../../client/targets/registry.js";
import type { KitFile } from "../../kit/generate.js";
import type { JsonValue } from "../../source/json.js";
import type { ErrorKind } from "../contract.js";
import type { EmitContext } from "../pack.js";
import { kitErrorBody } from "../error-body.js";
import { localImports, T, type PyLayout } from "./layout.js";
import { rootExports } from "./models.js";
import { pyIdentifier, type Typing } from "./typing.js";
import { childAccessors, lazyAccessor, typeCheckingBlock, type PyResources } from "./resources.js";

/** The runtime's error classes a kit exports from its package root (contract.errors.names, Python column). */
function errorNames(ctx: EmitContext): string[] {
  // LogicalError (DECISIONS.md S5) is an ApiError of kind "api" with a class of its own, outside the contract's kinds.
  const names = new Set<string>(["ApiError", "LogicalError"]);
  for (const row of Object.values(ctx.contract.errors.names)) {
    const python = (row as { python?: string }).python;
    if (python) names.add(python);
  }
  return [...names].sort();
}

/**
 * Public members of the runtime's SyncAPIClient and AsyncAPIClient. The planner reserves the same list
 * (PY_CLIENT_MEMBERS), so a resource never takes one; the scope here still throws CodegenCollision if one does.
 */
export const RUNTIME_CLIENT_MEMBERS: readonly string[] = PY_RUNTIME_OWN_MEMBERS;

/**
 * The client keyword of a scheme id, the runtime's own rule (`_auth.option_name`): a break before an upper-case
 * letter that follows a lower-case letter or digit, every other run of non-alphanumerics one underscore, edges
 * trimmed, lower case. Written as a character loop (decision 0.5: no RegExp in the emitter).
 */
export function credentialOption(schemeId: string): string {
  const alnum = (ch: string) => (ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || (ch >= "0" && ch <= "9");
  let out = "";
  for (let index = 0; index < schemeId.length; index += 1) {
    const ch = schemeId[index]!;
    const previous = index > 0 ? schemeId[index - 1]! : "";
    if (!alnum(ch)) {
      if (!out.endsWith("_")) out += "_";
      continue;
    }
    if (ch >= "A" && ch <= "Z" && ((previous >= "a" && previous <= "z") || (previous >= "0" && previous <= "9"))) out += "_";
    out += ch.toLowerCase();
  }
  let start = 0;
  let end = out.length;
  while (start < end && out[start] === "_") start += 1;
  while (end > start && out[end - 1] === "_") end -= 1;
  return out.slice(start, end);
}

/**
 * The credential keywords the client takes besides `api_key`, named the way the runtime reads them
 * (runtime/python/lockstep_runtime/_auth.py): one per scheme that does not read the kit's main credential
 * variable, or per scheme when several read it, `username` and `password` for basic auth, `client_id` and `client_secret` for OAuth client
 * credentials. Spelled out, so a misspelled option raises TypeError instead of passing as a credential.
 */
export function credentialKeywords(ctx: EmitContext): string[] {
  const out = new Set<string>();
  const keyed = ctx.constants.authSchemes.filter((scheme) => scheme.placement !== "basic");
  // api_key fills every scheme on the main variable; when two share it, each also takes its own keyword.
  const shared = keyed.filter((scheme) => scheme.env === ctx.constants.credentialEnv).length > 1;
  for (const scheme of ctx.constants.authSchemes) {
    if (scheme.placement === "basic") {
      out.add("username");
      out.add("password");
      continue;
    }
    if (scheme.env === ctx.constants.credentialEnv && !shared) continue;
    out.add(credentialOption(scheme.id));
  }
  if (ctx.constants.oauth) {
    out.add("client_id");
    out.add("client_secret");
  }
  out.delete("api_key");
  return [...out];
}

export interface PyClient {
  readonly files: KitFile[];
  /** User-owned files (written only when absent). */
  readonly userOwned: KitFile[];
  /** The text of `_runtime/_constants.py`: vendorRuntime writes it. */
  readonly constantsText: string;
  readonly optionsType: Sym;
}

export function optionsTypeOf(layout: PyLayout): Sym {
  return sym(`${layout.pkg}/_types`, "RequestOptionsArgs", "type");
}

/** The per-call options of a method whose JSON body is passed field by field: RequestOptionsArgs and the whole body. */
export function bodyOptionsTypeOf(layout: PyLayout): Sym {
  return sym(`${layout.pkg}/_types`, "BodyRequestOptionsArgs", "type");
}

export function constantsText(ctx: EmitContext, layout: PyLayout): string {
  const module = `${layout.pkg}/_runtime/_constants`;
  const file = new SourceFile({ path: `src/${module}.py`, module, writer: pyWriter });
  const build = sym(`${layout.pkg}/_runtime/_descriptor`, "kit_constants", "value");
  file.add(lines([
    `"""The KitConstants rendered for this kit. The one generated file under _runtime/."""`,
    "",
    code`CONSTANTS_DATA: ${T.Dict}[str, object] = ${pyWriter.literal(ctx.constants as unknown as JsonValue)}`,
    "",
    code`CONSTANTS = ${build}(CONSTANTS_DATA)`,
  ]));
  return file.render();
}

/**
 * The error classes a kit with a declared error body types with it (the Python names): ApiError and the class of every
 * kind an error status maps to (the contract's byStatus kinds and "server"). The others carry no error response.
 */
function typedErrorNames(ctx: EmitContext): string[] {
  const kinds = new Set<ErrorKind>(["api", "server", ...Object.values(ctx.contract.errors.byStatus)]);
  return [...kinds].flatMap((kind) => {
    const python = (ctx.contract.errors.names[kind] as { python?: string }).python;
    return python ? [python] : [];
  });
}

/**
 * `_errors.py` when the API declares an error schema (src/emit/error-body.ts): ApiError and the status classes as type
 * checkers see them, the runtime's classes with `body` typed as that model. At run time each name is the runtime's
 * class itself, so every error the runtime raises is an instance; the client decodes each error body as the model
 * (_error_body_type).
 */
function errorsFile(layout: PyLayout, body: Sym, names: readonly string[]): SourceFile {
  const module = `${layout.pkg}/_errors`;
  const file = new SourceFile({ path: `src/${module}.py`, module, writer: pyWriter });
  const property = ["", "@property", `def body(self) -> ${body.name}: ...`];
  const views = names.filter((name) => name !== "ApiError").map((name) => lines([
    "",
    `class ${name}(_runtime.${name}, ApiError):`,
    indent(lines([`"""The runtime's ${name}, with \`body\` typed as ${body.name}."""`, ...property])),
  ]));
  // The runtime's classes are reached through the module: this one declares the same names.
  file.add(lines([
    "from typing import TYPE_CHECKING",
    "",
    "from . import _runtime",
    "",
    "if TYPE_CHECKING:",
    indent(lines([
      ...localImports(pyWriter, module, [body]),
      "",
      "class ApiError(_runtime.ApiError):",
      indent(lines([
        `"""Base class of every error a call raises. \`body\` is the API's ${body.name}, decoded leniently from the error response; \`raw_body\` keeps the body as received."""`,
        ...property,
      ])),
      ...views,
    ])),
    "else:",
    indent(lines(names.map((name) => `${name} = _runtime.${name}`))),
  ]));
  return file;
}

export function emitClient(ctx: EmitContext, layout: PyLayout, resources: PyResources, types: ReadonlyMap<string, Sym>, typing: Typing): PyClient {
  const identity = ctx.model.identity;
  const files: KitFile[] = [];
  const optionsType = optionsTypeOf(layout);
  const errorRef = kitErrorBody(ctx.model, ctx.graph);
  const errorBody = errorRef ? typing.named(errorRef, "output")?.symbol : undefined;

  // _types.py: the keyword arguments every method takes (the runtime's make_options, as one TypedDict).
  const typesModule = `${layout.pkg}/_types`;
  const typesFile = new SourceFile({ path: `src/${typesModule}.py`, module: typesModule, writer: pyWriter });
  typesFile.declare(optionsType, lines([
    code`class RequestOptionsArgs(${T.TypedDict}, total=False):`,
    indent(lines([
      `"""Per-call options: extra headers (None deletes one), query and body members, timeout in seconds, retries and the idempotency key."""`,
      "",
      code`extra_headers: ${T.Mapping}[str, ${T.Optional}[str]]`,
      code`extra_query: ${T.Mapping}[str, object]`,
      code`extra_body: ${T.Mapping}[str, object]`,
      code`timeout: ${T.Union}[float, None, ${layout.rt("NotGiven", "type")}]`,
      code`max_retries: ${T.Union}[int, ${layout.rt("NotGiven", "type")}]`,
      code`idempotency_key: ${T.Optional}[str]`,
    ])),
  ]));
  typesFile.declare(bodyOptionsTypeOf(layout), lines([
    code`\n\n\nclass BodyRequestOptionsArgs(${optionsType}, total=False):`,
    indent(lines([
      `"""Per-call options of a method that takes its JSON body field by field, and \`body\`: the whole body, sent as given in place of the fields ({} sends {}, JSON_NULL sends null)."""`,
      "",
      code`body: ${T.Union}[${T.Mapping}[str, object], ${layout.rt("JsonNull", "type")}]`,
    ])),
  ]));
  files.push(kitFile(typesFile));

  // lib/hooks.py is the user's; lib/__init__.py marks the package.
  const hooksModule = `${layout.pkg}/lib/hooks`;
  const hooksSym = sym(hooksModule, "HOOKS", "value");
  const hooksFile = new SourceFile({ path: `src/${hooksModule}.py`, module: hooksModule, writer: pyWriter });
  hooksFile.declare(hooksSym, lines([
    `"""Your hooks. The generate command writes this file once, when it is absent, and never changes it again.`,
    "",
    "The client calls them around every request: before_request, after_response, on_retry, on_error.",
    `A hooks= argument to the client replaces these."""`,
    "",
    code`HOOKS: ${layout.rt("Hooks", "type")} = {}`,
  ]));
  const libInit = new SourceFile({ path: `src/${layout.pkg}/lib/__init__.py`, module: `${layout.pkg}/lib/__init__`, writer: pyWriter });
  libInit.add(`"""Code that is yours: the generate command never overwrites a file in this folder once it exists."""`);
  files.push(kitFile(libInit));

  // _client.py
  const clientModule = `${layout.pkg}/_client`;
  const clientFile = new SourceFile({ path: `src/${clientModule}.py`, module: clientModule, writer: pyWriter });
  const sync = sym(clientModule, identity.clientClass.python, "both");
  const asyncCls = sym(clientModule, identity.clientClass.pythonAsync, "both");
  const reserved = [...(PROFILES.python.runtimeNames.client ?? []), ...RUNTIME_CLIENT_MEMBERS];
  const top = childAccessors(ctx.model.resources.children, resources.classes);
  const scope = new Scope(identity.clientClass.python, { reserved });
  for (const child of top) scope.declare(child.name, clientModule, "value", `resource ${child.name}`);
  clientFile.add(typeCheckingBlock(clientModule, top.flatMap((child) => [child.sync, child.async])));
  const strict = ctx.inputs.client.sdk?.strictResponses ?? false;
  const credentials = credentialKeywords(ctx);
  for (const keyword of credentials) {
    if (!pyIdentifier(keyword)) throw new Error(`python pack: the credential keyword ${JSON.stringify(keyword)} is not a Python identifier`);
  }
  for (const mode of ["sync", "async"] as const) {
    const cls = mode === "sync" ? sync : asyncCls;
    const base = layout.rt(mode === "sync" ? "SyncAPIClient" : "AsyncAPIClient", "type");
    const http = mode === "sync" ? T.httpx : T.httpxAsync;
    const notGiven = layout.rt("NotGiven", "type");
    const params: Part[] = [
      "self",
      "*",
      code`api_key: ${T.Optional}[str] = None`,
      code`base_url: ${T.Optional}[str] = None`,
      code`timeout: ${T.Union}[float, None, ${notGiven}] = ${layout.rt("NOT_GIVEN")}`,
      code`max_retries: ${T.Optional}[int] = None`,
      code`default_headers: ${T.Optional}[${T.Mapping}[str, ${T.Optional}[str]]] = None`,
      code`default_query: ${T.Optional}[${T.Mapping}[str, object]] = None`,
      code`http_client: ${T.Optional}[${http}] = None`,
      code`api_version: ${T.Optional}[str] = None`,
      code`hooks: ${T.Optional}[${layout.rt("Hooks", "type")}] = None`,
      code`tracer: ${T.Optional}[${layout.rt("TracerLike", "type")}] = None`,
      code`log_level: ${T.Optional}[str] = None`,
      `strict_responses: bool = ${strict ? "True" : "False"}`,
      code`constants: ${layout.rt("KitConstants", "type")} = ${layout.rt("CONSTANTS")}`,
    ];
    const keywordScope = new Scope(`${cls.name}.__init__`, {
      reserved: ["self", "api_key", "base_url", "timeout", "max_retries", "default_headers", "default_query", "http_client", "api_version", "hooks", "tracer", "log_level", "strict_responses", "constants"],
    });
    for (const keyword of credentials) {
      keywordScope.declare(keyword, clientModule, "value", "credential keyword");
      params.splice(params.length - 1, 0, code`${keyword}: ${T.Optional}[str] = None`);
    }
    const args: Part[] = [
      "constants=constants", "base_url=base_url", "timeout=timeout", "max_retries=max_retries", "default_headers=default_headers",
      "default_query=default_query", "http_client=http_client", "api_version=api_version", code`hooks=${hooksSym} if hooks is None else hooks`,
      "tracer=tracer", "log_level=log_level", "strict_responses=strict_responses", "api_key=api_key",
      ...credentials.map((keyword) => `${keyword}=${keyword}`),
    ];
    const init = lines([
      code`def __init__(\n${indent(lines(params.map((param) => code`${param},`)))}\n) -> None:`,
      indent(lines([
        `"""Credentials come from the arguments, else from ${identity.credentialEnv}; the base URL from base_url, else ${identity.baseUrlEnv}."""`,
        code`super().__init__(\n${indent(lines(args.map((arg) => code`${arg},`)))}\n)`,
      ])),
    ]);
    const members: Part[] = [init];
    if (errorBody) {
      members.push(lines([
        "def _error_body_type(self) -> object:",
        indent(lines([...localImports(pyWriter, clientModule, [errorBody]), `return ${errorBody.name}`])),
      ]));
    }
    for (const child of top) {
      members.push(lazyAccessor(child.name, mode === "sync" ? child.sync : child.async, clientModule, (name) => code`${name}(self)`));
    }
    const doc = mode === "sync" ? `The ${identity.product} client.` : `The ${identity.product} client for asyncio.`;
    clientFile.declare(cls, code`\n\nclass ${cls.name}(${base}):\n${indent(lines([`"""${doc}"""`, "", join(members, "\n\n")]))}`);
  }
  files.push(kitFile(clientFile));

  // The package __init__.py: clients, errors and version eager; types lazy.
  const initModule = `${layout.pkg}/__init__`;
  const initFile = new SourceFile({ path: `src/${initModule}.py`, module: initModule, writer: pyWriter });
  const typed = new Set(errorBody ? typedErrorNames(ctx) : []);
  const errors = errorNames(ctx).map((name) => (typed.has(name) ? sym(`${layout.pkg}/_errors`, name, "both") : layout.rt(name, "both")));
  if (errorBody) files.push(kitFile(errorsFile(layout, errorBody, [...typed])));
  const eager: Sym[] = [sync, asyncCls, ...errors, layout.rt("NOT_GIVEN"), layout.rt("NotGiven", "type"), layout.rt("JSON_NULL"), layout.rt("JsonNull", "type"), layout.rt("BaseModel", "type"),
    layout.rt("SyncPage", "type"), layout.rt("AsyncPage", "type"), layout.rt("SyncPaginator", "type"), layout.rt("AsyncPaginator", "type"),
    layout.rt("Stream", "type"), layout.rt("AsyncStream", "type"), layout.rt("Upload", "type"), layout.rt("verify_webhook")];
  const packageScope = new Scope(initModule, { reserved: ["__version__", "__all__"] });
  for (const symbol of eager) packageScope.declare(symbol.name, initModule, symbol.kind, symbol.module);
  // Types are not re-exported here: `<import>.types` is their lazy table, so the root stays small.
  void types;
  initFile.add(rootExports(initModule, eager, [
    "",
    `"""Python SDK for ${identity.product}. ${sync.name} is the client, ${asyncCls.name} the asyncio client."""`,
    "",
    code`__version__ = ${pyString(identity.version)}`,
  ]));
  files.push(kitFile(initFile));
  // PEP 561: the package is typed. The vendored _runtime carries its own marker.
  files.push({ path: `src/${layout.pkg}/py.typed`, text: () => "" });

  const resourcesInit = new SourceFile({ path: `src/${layout.pkg}/resources/__init__.py`, module: `${layout.pkg}/resources/__init__`, writer: pyWriter });
  resourcesInit.add(`"""The resource classes. The client imports each one on first use."""`);
  files.push(kitFile(resourcesInit));

  // sdk.py at the kit root: the single-file entry kept until PR 5 stage 3, now a re-export of the package.
  const sdkText = [
    "# Generated by Lockstep. Do not edit by hand.",
    `"""The ${identity.product} SDK. The package under src/ is what ships; this file re-exports it."""`,
    "",
    "from __future__ import annotations",
    "",
    "import os as _os",
    "import sys as _sys",
    "",
    "_SRC = _os.path.join(_os.path.dirname(_os.path.abspath(__file__)), \"src\")",
    "if _SRC not in _sys.path:",
    "    _sys.path.insert(0, _SRC)",
    "",
    `from ${layout.importName} import *  # noqa: E402,F401,F403`,
    `from ${layout.importName}.types import *  # noqa: E402,F401,F403`,
    "",
  ].join("\n");
  files.push({ path: "sdk.py", text: () => sdkText });

  return { files, userOwned: [{ ...kitFile(hooksFile), ownership: "user" }], constantsText: constantsText(ctx, layout), optionsType };
}
