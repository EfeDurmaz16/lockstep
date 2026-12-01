/**
 * The TypeScript client and the kit's entry files (design-pr6 1.3 and 5.11):
 *
 *   sdk/client.ts          the client class: extends the runtime's BaseClient, passes the kit constants, lazy
 *                          accessors for the top-level resources, the root's own operations
 *   sdk/core/constants.ts  the one generated runtime input (KitConstants), vendored beside the runtime
 *   sdk/errors.ts          one subclass per planned error code (TransportPlan.errorCodes), when there are any
 *   sdk/lib/hooks.ts       the user's hooks; written only when absent (ownership "user")
 *   sdk/index.ts           the package entry: client, runtime surface, models, resources
 *   sdk.ts                 `export * from "./sdk/index.ts";` until PR 5 stage 3 (decision 0.13)
 */
import { posix } from "node:path";
import { code, indent, join, kitFile, lines, SourceFile, type Part } from "../../codegen/file.js";
import { TS_RUNTIME_CLIENT_MEMBERS } from "../../client/targets/registry.js";
import { Scope } from "../../codegen/scope.js";
import { sym } from "../../codegen/sym.js";
import type { KitFile } from "../../kit/generate.js";
import type { JsonValue } from "../../source/json.js";
import type { ErrorKind } from "../contract.js";
import type { EmitContext } from "../pack.js";
import {
  CLIENT_MODULE, CORE, CORE_ROOT, ERRORS_MODULE, HOOKS_FILE, INDEX_MODULE, SDK_REEXPORT_FILE, TS_KIT_WRITER, coreValue, isIdentifier, tsPath,
} from "./layout.js";
import { kitErrorBody } from "../error-body.js";
import { typeSym } from "./models.js";
import { classParts, CLIENT_SELF } from "./resources.js";
import { kitPlan } from "./plan.js";

const writer = TS_KIT_WRITER;
const HOOKS_MODULE = "sdk/lib/hooks";

/**
 * Members of the runtime's BaseClient (runtime/ts/src/client.ts), public, protected and private: a root
 * operation or a top-level resource with one of these names would shadow it. A clash is a CodegenCollision.
 */
export const BASE_CLIENT_MEMBERS: readonly string[] = TS_RUNTIME_CLIENT_MEMBERS;

/** Runtime exports the package entry re-exports by name (design 4.12). Error classes come from the contract. */
const CORE_VALUE_EXPORTS = ["APIPromise", "JSON_NULL", "Page", "PagePromise", "Stream", "toFile", "fileFromStream", "isUploadable", "verifyWebhook", "WebhookVerificationError"];
const CORE_TYPE_EXPORTS = ["ClientOptions", "JsonNull", "RequestOptions", "Uploadable", "FileStream", "Hooks", "HookContext", "Logger", "LogLevel", "TracerLike", "SpanLike", "WebhookVerifyInput", "WebhookScheme"];

/** A relative module specifier from one kit module to another, with the kit's `.ts` extension. */
export function specifierOf(from: string, to: string): string {
  const dir = posix.dirname(from);
  const relative = posix.relative(dir === "." ? "" : dir, to);
  return writer.string(`${relative.startsWith(".") ? relative : `./${relative}`}.ts`);
}

/** The constants module text (vendorRuntime takes it as a string). */
export function constantsText(ctx: EmitContext): string {
  const module = `${CORE_ROOT}/constants`;
  const file = new SourceFile({ path: tsPath(module), module, writer });
  file.declare(CORE.CONSTANTS, code`export const CONSTANTS: ${CORE.KitConstants} = ${writer.literal(ctx.constants as unknown as JsonValue)};`);
  return file.render();
}

/** The model's declared error body (src/emit/error-body.ts) as a TypeScript type, when the API declares one. */
function errorBodyOf(ctx: EmitContext): ReturnType<typeof typeSym> {
  const ref = kitErrorBody(ctx.model, ctx.graph);
  return ref ? typeSym(ctx, ref.id, "output") : undefined;
}

/**
 * The error classes a kit with a declared error body types with it: ApiError and the class of every kind an error
 * status maps to (the contract's byStatus kinds and "server"). Transport failures, LogicalError (a 2xx body) and the
 * other kinds carry no error response, so they keep the runtime's untyped body.
 */
export function typedErrorNames(ctx: EmitContext): string[] {
  const kinds = new Set<ErrorKind>(["api", "server", ...Object.values(ctx.contract.errors.byStatus)]);
  return [...kinds].map((kind) => ctx.contract.errors.names[kind].ts);
}

function errorCodesFile(ctx: EmitContext, exports: Scope): SourceFile | undefined {
  const codes = ctx.model.transport.errorCodes.filter((plan) => plan.names.ts);
  const body = errorBodyOf(ctx);
  if (!codes.length && !body) return undefined;
  const file = new SourceFile({ path: tsPath(ERRORS_MODULE), module: ERRORS_MODULE, writer });
  const renamed = ctx.inputs.options.errorNames ?? {};
  /** The class a per-code class extends, by its kind's contract name: the typed one of this file, else the runtime's. */
  const bases = new Map<string, Part>();
  if (body) {
    // The runtime's classes under a namespace: this module declares the same names, typed with the declared body
    // (the runtime's class objects, so instanceof and isInstance are unchanged).
    file.add(lines(["import * as core from \"./core/index.ts\";", "", ""]));
    for (const runtimeName of typedErrorNames(ctx)) {
      const wanted = renamed[runtimeName];
      const name = exports.declare(wanted && isIdentifier(wanted) ? wanted : runtimeName, ERRORS_MODULE, "both", `the ${runtimeName} class`).name;
      const instance = runtimeName === "ApiError" ? code`core.ApiError<${body}>` : code`core.${runtimeName}<${body}>`;
      const doc = writer.doc({ summary: `${runtimeName === "ApiError" ? "Every failed call" : `The runtime's ${runtimeName}`}: \`body\` is the API's \`${body.name}\`, the error response decoded like a success body.` });
      file.declare(sym(ERRORS_MODULE, name, "both"), lines([
        doc,
        code`export const ${name}: core.ApiErrorClassOf<${body}, ${instance}> = core.typedApiError<${body}, ${instance}>(core.${runtimeName});`,
        code`export type ${name} = ${instance};`,
        "",
        "",
      ]));
      bases.set(runtimeName, name);
    }
  }
  for (const plan of codes) {
    const name = exports.declare(plan.names.ts!.name, ERRORS_MODULE, "value", `error code ${plan.code}`).name;
    const status = plan.statuses.find((status): status is number => typeof status === "number");
    const kind: ErrorKind = (status !== undefined ? ctx.contract.errors.byStatus[String(status)] : undefined) ?? "api";
    const runtimeName = ctx.contract.errors.names[kind].ts;
    const base = bases.get(runtimeName) ?? coreValue(runtimeName);
    const doc = writer.doc({ summary: `The API's \`${plan.code}\` error.` });
    file.declare(sym(ERRORS_MODULE, name, "value"), lines([doc, code`export class ${name} extends ${base} {}`, "", ""]));
  }
  return file;
}

function hooksFile(): KitFile {
  const file = new SourceFile({ path: HOOKS_FILE, module: HOOKS_MODULE, writer: { ...writer, fileHeader: "// This file is yours. Lockstep writes it once, when it is absent, and never again." } });
  const hooks = sym(HOOKS_MODULE, "hooks", "value");
  const type = sym(`${CORE_ROOT}/index`, "Hooks", "type");
  file.declare(hooks, lines([
    writer.doc({ summary: "Hooks every client of this kit runs: beforeRequest, afterResponse, onRetry and onError. A hook passed to the client constructor replaces these." }),
    code`export const hooks: ${type} = {};`,
  ]));
  return { ...kitFile(file), ownership: "user" };
}

export interface ClientFiles {
  readonly files: KitFile[];
  readonly methods: ReturnType<typeof classParts>["methods"];
}

/** The client class, the error code classes, the hooks stub, the package entry and the sdk.ts re-export. */
export function emitClient(ctx: EmitContext, resourceModules: readonly string[]): ClientFiles {
  const plan = kitPlan(ctx);
  const root = ctx.model.resources;
  const module = CLIENT_MODULE;
  const file = new SourceFile({ path: tsPath(module), module, writer });
  const scope = new Scope(`class ${root.classes.ts}`, { reserved: BASE_CLIENT_MEMBERS });
  const children = root.children.filter((child) => plan.chains.has(child));
  for (const child of children) scope.declare(plan.accessorOf(child), module, "value", `resource ${child.path.join(".")}`);
  const parts = classParts(ctx, plan, root, CLIENT_SELF, scope);
  const errors = errorCodesFile(ctx, plan.exports);
  const errorSyms = errors ? errors.declared.filter((declared) => declared.kind === "value") : [];
  const extras: Part = errorSyms.length
    ? code`, { errorCodes: { ${join(ctx.model.transport.errorCodes.filter((codePlan) => codePlan.names.ts).map((codePlan, index) => code`${writer.string(codePlan.code)}: ${errorSyms[index]!}`), ", ")} } }`
    : "";
  const hooks = sym(HOOKS_MODULE, "hooks", "value");
  const accessors = children.map((child) => {
    const name = plan.accessorOf(child);
    const cls = sym(plan.moduleOf(child), child.classes.ts, "value");
    return lines([
      code`get ${name}(): ${cls} {`,
      indent(lines([
        code`const value = new ${cls}(this, (key, message) => this.warnOnce(key, message));`,
        code`Object.defineProperty(this, ${writer.string(name)}, { value });`,
        "return value;",
      ])),
      "}",
    ]);
  });
  const doc = writer.doc({
    summary: `The ${ctx.model.identity.product} client.`,
    description: `Reads the credential from \`${ctx.model.identity.credentialEnv}\` and the base URL from \`${ctx.model.identity.baseUrlEnv}\` when the options leave them out.`,
  });
  const cls = sym(module, root.classes.ts, "value");
  file.declare(cls, lines([
    ...parts.head,
    doc,
    code`export class ${root.classes.ts} extends ${CORE.BaseClient} {`,
    indent(lines([
      code`constructor(options?: ${CORE.ClientOptions}) {`,
      indent(code`super({ hooks: ${hooks}, ...options }, ${CORE.CONSTANTS}${extras});`),
      "}",
      accessors.length || parts.members.length ? "" : undefined,
      join([...accessors, ...parts.members], "\n\n"),
    ])),
    "}",
  ]));

  const files: KitFile[] = [kitFile(file), hooksFile(), kitFile(indexFile(ctx, resourceModules, Boolean(errors))), sdkReexport()];
  if (errors) files.push(kitFile(errors));
  return { files, methods: parts.methods };
}

function indexFile(ctx: EmitContext, resourceModules: readonly string[], errors: boolean): SourceFile {
  const file = new SourceFile({ path: tsPath(INDEX_MODULE), module: INDEX_MODULE, writer });
  const from = (to: string): string => specifierOf(INDEX_MODULE, to);
  // naming.errors in lockstep.yaml renames an error class at the package root: the kit exports the runtime class
  // under the user's name (the class itself keeps its contract name, so sdk/core and the runtime agree).
  const renamed = ctx.inputs.options.errorNames ?? {};
  // LogicalError (DECISIONS.md S5) is an ApiError of kind "api" with a class of its own, outside the contract's kinds.
  // The classes sdk/errors.ts declares typed with the API's error body leave the runtime's list.
  const typed = new Set(errors && errorBodyOf(ctx) !== undefined ? typedErrorNames(ctx) : []);
  const errorNames = [...new Set([...Object.values(ctx.contract.errors.names).map((names) => names.ts), "LogicalError"])].sort()
    .filter((name) => !typed.has(name))
    .map((name) => {
      const to = renamed[name];
      return to && to !== name && isIdentifier(to) ? `${name} as ${to}` : name;
    });
  const core = `${CORE_ROOT}/index`;
  const out: Part[] = [
    `export { ${ctx.model.resources.classes.ts} } from ${from(CLIENT_MODULE)};`,
    `export { ${[...CORE_VALUE_EXPORTS, ...errorNames].join(", ")} } from ${from(core)};`,
    `export type { ${CORE_TYPE_EXPORTS.join(", ")} } from ${from(core)};`,
    ...(errors ? [`export * from ${from(ERRORS_MODULE)};`] : []),
    ...[...ctx.types.modules.keys()].map((module) => `export type * from ${from(module)};`),
    ...resourceModules.map((module) => `export * from ${from(module)};`),
  ];
  file.add(lines(out));
  return file;
}

function sdkReexport(): KitFile {
  const text = `${writer.fileHeader}\n// The single-file entry of earlier kits, kept as a re-export until PR 5 stage 3.\nexport * from "./sdk/index.ts";\n`;
  return { path: SDK_REEXPORT_FILE, text: () => text };
}
