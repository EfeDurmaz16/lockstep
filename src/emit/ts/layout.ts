/**
 * Where things live in a native TypeScript kit (design-pr6 1.3), and the
 * runtime symbols generated code refers to. One place, so the resource,
 * client, model and test emitters agree on every module path.
 *
 * Every kit file imports with `.ts` specifiers: the vendored runtime does
 * (it runs under Node's type stripping as written), and the kit's own files
 * follow it, so `node --test` runs the emitted tests with no build step.
 */
import { tsWriterFor } from "../../codegen/writers/ts.js";
import { sym, external, type Sym } from "../../codegen/sym.js";
import type { LanguageWriter, Part } from "../../codegen/file.js";
import { capitalize } from "../../client/names/words.js";

/** The writer every file of a TypeScript kit is rendered with. */
export const TS_KIT_WRITER: LanguageWriter = tsWriterFor({ extension: ".ts" });

export const SDK_ROOT = "sdk";
export const CORE_ROOT = "sdk/core";
export const CLIENT_MODULE = "sdk/client";
export const INDEX_MODULE = "sdk/index";
export const ERRORS_MODULE = "sdk/errors";
export const HOOKS_FILE = "sdk/lib/hooks.ts";
export const RESOURCES_ROOT = "sdk/resources";
export const TESTS_ROOT = "tests/ts";
/** The runtime's testing server is vendored here (role "testing"). */
export const TESTS_SUPPORT = "tests/ts/support";
export const SDK_REEXPORT_FILE = "sdk.ts";

const CORE_INDEX = `${CORE_ROOT}/index`;
const CORE_DESCRIPTOR = `${CORE_ROOT}/descriptor`;
const CORE_CONSTANTS = `${CORE_ROOT}/constants`;

/** Runtime symbols, imported through sdk/core/index.ts (the runtime's public surface, design 4.12). */
export const CORE = {
  BaseClient: sym(CORE_INDEX, "BaseClient", "value"),
  APIPromise: sym(CORE_INDEX, "APIPromise", "type"),
  PagePromise: sym(CORE_INDEX, "PagePromise", "type"),
  Stream: sym(CORE_INDEX, "Stream", "type"),
  RequestOptions: sym(CORE_INDEX, "RequestOptions", "type"),
  ClientOptions: sym(CORE_INDEX, "ClientOptions", "type"),
  Uploadable: sym(CORE_INDEX, "Uploadable", "type"),
  ApiErrorClass: sym(CORE_INDEX, "ApiErrorClass", "type"),
  OperationDescriptor: sym(CORE_DESCRIPTOR, "OperationDescriptor", "type"),
  KitConstants: sym(CORE_DESCRIPTOR, "KitConstants", "type"),
  CONSTANTS: sym(CORE_CONSTANTS, "CONSTANTS", "value"),
} as const;

/** The error classes of the runtime, by name, as sdk/core/index.ts exports them. */
export function coreValue(name: string): Sym {
  return sym(CORE_INDEX, name, "value");
}

/** node: built-ins the emitted tests use. */
export const NODE = {
  test: external("node:test", "test", "value"),
} as const;

/** The module of one resource node's file: sdk/resources/<path joined by "/">. */
export function resourceModule(path: readonly string[]): string {
  return `${RESOURCES_ROOT}/${path.join("/")}`;
}

/** The kit path of a module. */
export function tsPath(module: string): string {
  return `${module}.ts`;
}

/**
 * The params type of a method (design 4.7): the resource class without its "Resource" suffix, the method symbol
 * in Pascal case, then "Params".
 */
export function paramsTypeName(resourceClass: string, method: string): string {
  const base = resourceClass.endsWith("Resource") ? resourceClass.slice(0, -"Resource".length) : resourceClass;
  return `${base}${capitalize(method)}Params`;
}

/** A key of an object type or literal: as written when it is an identifier, else quoted. */
export function propertyKey(name: string, writer: LanguageWriter = TS_KIT_WRITER): string {
  return isIdentifier(name) ? name : writer.string(name);
}

/** A property access on `target`: `target.name`, or `target["na-me"]`. */
export function member(target: string, name: string, writer: LanguageWriter = TS_KIT_WRITER): string {
  return isIdentifier(name) ? `${target}.${name}` : `${target}[${writer.string(name)}]`;
}

export function isIdentifier(name: string): boolean {
  if (!name) return false;
  for (let index = 0; index < name.length; index += 1) {
    const ch = name.charCodeAt(index);
    const letter = (ch >= 65 && ch <= 90) || (ch >= 97 && ch <= 122) || ch === 36 || ch === 95;
    const digit = ch >= 48 && ch <= 57;
    if (!letter && !(digit && index > 0)) return false;
  }
  return true;
}

/** One-line text of any length stays on one line: the writer wraps no prose, so a block form would only add the two fence lines. */
const SHORT_DOC_WIDTH = Number.POSITIVE_INFINITY;

/**
 * A field or one-line doc comment: `/** text *\/` on one line when the text is one line that cannot close the
 * comment, else the writer's block form. Nothing when there is no text.
 */
export function shortDoc(text: string | undefined, deprecated?: string | true, width = SHORT_DOC_WIDTH, writer: LanguageWriter = TS_KIT_WRITER): Part {
  const tag = deprecated === undefined ? "" : deprecated === true ? "@deprecated" : `@deprecated ${deprecated}`;
  const line = [text?.trim(), tag].filter(Boolean).join(" ");
  if (!line) return undefined;
  if (!line.includes("\n") && !line.includes("*/") && line.length <= width) return `/** ${line} */`;
  return writer.doc({ ...(text ? { summary: text } : {}), ...(deprecated !== undefined ? { deprecated } : {}) });
}
