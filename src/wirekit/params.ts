/**
 * The one rule for building a native TypeScript method's params object, and the one rule for turning a
 * reference credential into a native client's options (design-pr6 4.12; review finding F1.5).
 *
 * Each rule is written once, as JavaScript source text, and everything that needs it runs that text:
 *   - the kernel TS host (src/wirekit/hosts/ts.ts) and check's harness (src/harness.ts) call the functions below,
 *     which are compiled from the text;
 *   - the README examples (src/doc-calls.ts) build their literal params object with paramsObject;
 *   - the runtime vector host (runtime/ts/test/vector-host.ts) imports this module;
 *   - the generated CLI and MCP code embeds the same text (paramsObjectDeclaration, nativeCredentialsDeclaration),
 *     typed by the declaration it is assigned to.
 * So a wire name two locations supply is refused the same way everywhere: ArgShapeError, never "the last one wins".
 *
 * The text may reference nothing outside itself, and must type-check in a kit's strict tsconfig once its
 * parameters are typed by the declaration.
 */

import type { ArgSlot } from "./protocol.js";

/** A `params` ArgSlot (src/wirekit/protocol.ts), the part the rule reads. */
export type ParamsSlot = Pick<Extract<ArgSlot, { slot: "params" }>, "fields" | "body">;

/** One call's values by wire name, per location. `extra` holds entries the caller adds by wire name (a stream flag). */
export interface ParamsArgs {
  readonly query?: Readonly<Record<string, unknown>> | undefined;
  readonly headers?: Readonly<Record<string, unknown>> | undefined;
  readonly cookies?: Readonly<Record<string, unknown>> | undefined;
  readonly body?: unknown;
  readonly extra?: Readonly<Record<string, unknown>> | undefined;
}

/** The error name of a call whose values cannot be put in the binding's shape; the SDK is not called. */
export const ARG_SHAPE_ERROR = "ArgShapeError";

const PARAMS_OBJECT_JS = `function paramsObject(slot, args) {
  const triples = [];
  const locations = [["query", args.query], ["headers", args.headers], ["cookies", args.cookies]];
  for (const [where, values] of locations) {
    if (typeof values === "object" && values !== null) for (const [wire, value] of Object.entries(values)) triples.push([where, wire, value]);
  }
  if (slot.body !== undefined && args.body !== undefined) {
    if (slot.body.mode === "value") triples.push(["body", slot.body.name, args.body]);
    else if (typeof args.body === "object" && args.body !== null && !Array.isArray(args.body)) {
      for (const [wire, value] of Object.entries(args.body)) triples.push(["body", wire, value]);
    } else throw Object.assign(new Error("params body mode fields needs a JSON object body"), { name: "ArgShapeError" });
  }
  if (typeof args.extra === "object" && args.extra !== null) for (const [wire, value] of Object.entries(args.extra)) triples.push(["extra", wire, value]);
  const from = new Map();
  const entries = [];
  for (const [where, wire, value] of triples) {
    if (value === undefined) continue;
    let name = wire;
    for (const field of slot.fields) {
      if (field.wire === wire && (field.in === undefined || field.in === where)) {
        name = field.name;
        break;
      }
    }
    const earlier = from.get(name);
    if (earlier !== undefined) throw Object.assign(new Error("params field " + name + " is given by both " + earlier + " and " + where), { name: "ArgShapeError" });
    from.set(name, where);
    entries.push([name, value]);
  }
  return Object.fromEntries(entries);
}`;

/** The reference credential, sorted by what it is for: the API key, per-scheme values, a basic pair, OAuth client credentials. */
export interface CredentialInput {
  readonly token?: string | undefined;
  readonly schemes?: Readonly<Record<string, string>> | undefined;
  readonly basic?: { readonly username: string; readonly password: string } | undefined;
  readonly clientId?: string | undefined;
  readonly clientSecret?: string | undefined;
  readonly headers?: Readonly<Record<string, string>> | undefined;
}

/** The native client's own option names for them (runtime/ts ClientOptions). */
export interface NativeCredentialOptions {
  apiKey?: string;
  credentials?: Record<string, string>;
  username?: string;
  password?: string;
  clientId?: string;
  clientSecret?: string;
  defaultHeaders?: Record<string, string>;
}

const NATIVE_CREDENTIALS_JS = `function nativeCredentials(input) {
  const schemes = Object.entries(input.schemes === undefined ? {} : input.schemes);
  return {
    ...(input.token !== undefined ? { apiKey: input.token } : {}),
    ...(schemes.length ? { credentials: Object.fromEntries(schemes) } : {}),
    ...(input.basic !== undefined ? { username: input.basic.username, password: input.basic.password } : {}),
    ...(input.clientId !== undefined ? { clientId: input.clientId } : {}),
    ...(input.clientSecret !== undefined ? { clientSecret: input.clientSecret } : {}),
    ...(input.headers !== undefined ? { defaultHeaders: { ...input.headers } } : {}),
  };
}`;

/** Compiles one rule's text: it is plain JavaScript that names nothing outside itself. */
const compile = <T>(source: string): T => new Function(`"use strict"; return (${source});`)() as T;

/** The params object of one call. Throws an Error named ArgShapeError when two locations supply one name. */
export const paramsObject: (slot: ParamsSlot, args: ParamsArgs) => Record<string, unknown> = compile(PARAMS_OBJECT_JS);

/** The native client options of a reference credential. */
export const nativeCredentials: (input: CredentialInput) => NativeCredentialOptions = compile(NATIVE_CREDENTIALS_JS);

/** True for the error paramsObject throws. */
export function isArgShapeError(error: unknown): error is Error {
  return error instanceof Error && error.name === ARG_SHAPE_ERROR;
}

/** `const paramsObject = ...;` for generated TypeScript: the same text, typed by the declaration. */
export function paramsObjectDeclaration(): string {
  return `/** The params object of a native method call (Lockstep's one rule): a name two locations supply is refused. */
const paramsObject: (
  slot: { readonly fields: readonly { readonly wire: string; readonly name: string; readonly in?: string }[]; readonly body?: { readonly mode: "fields" } | { readonly mode: "value"; readonly name: string } },
  args: { readonly query?: Readonly<Record<string, unknown>>; readonly headers?: Readonly<Record<string, unknown>>; readonly cookies?: Readonly<Record<string, unknown>>; readonly body?: unknown; readonly extra?: Readonly<Record<string, unknown>> },
) => Record<string, unknown> = ${PARAMS_OBJECT_JS};`;
}

/** `const nativeCredentials = ...;` for generated TypeScript: the same text, typed by the declaration. */
export function nativeCredentialsDeclaration(): string {
  return `/** The native client options of a credential (Lockstep's one rule). */
const nativeCredentials: (input: {
  readonly token?: string;
  readonly schemes?: Readonly<Record<string, string>>;
  readonly basic?: { readonly username: string; readonly password: string };
  readonly clientId?: string;
  readonly clientSecret?: string;
  readonly headers?: Readonly<Record<string, string>>;
}) => { apiKey?: string; credentials?: Record<string, string>; username?: string; password?: string; clientId?: string; clientSecret?: string; defaultHeaders?: Record<string, string> } = ${NATIVE_CREDENTIALS_JS};`;
}
