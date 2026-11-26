/**
 * How code outside the SDK calls one native TypeScript method: the binding
 * (path values, then one params object, then the request options) and the
 * call expression the CLI and MCP emitters write from it.
 *
 * One source for the shape: the pack reports the binding to the kernel host
 * from here, and the CLI and MCP tables spell their calls from the same
 * binding, so a method signature change moves every caller together.
 */
import type { OperationContract, WireField } from "../../client/model.js";
import { nativeCredentialsDeclaration } from "../../wirekit/params.js";
import type { ArgSlot, OpBinding, ParamsField } from "../../wirekit/protocol.js";

const PARAMS_LOCATION = { query: "query", header: "headers", cookie: "cookies", body: "body" } as const;

export type TsBinding = Extract<OpBinding, { kind: "ts" }>;

/** The SDK spelling of a field: its TypeScript symbol, else its wire name. */
export function fieldName(field: WireField): string {
  return field.symbols.ts?.name ?? field.wire;
}

/** The field that holds the whole body when the body is passed as one value (mode "value"). */
export function valueBodyOf(contract: OperationContract): WireField | undefined {
  return contract.body?.mode === "value" ? contract.fields.find((field) => field.in !== "path" && field.id === "body") : undefined;
}

/**
 * The kernel binding of a method at `path` (the accessor chain, then the method name): path values in URL order,
 * then a params object when the method takes one, holding every non-path field under its SDK name.
 */
export function tsBindingOf(contract: OperationContract, path: readonly string[] = contract.names.ts?.path ?? []): TsBinding {
  const args: ArgSlot[] = contract.fields.filter((field) => field.in === "path").map((field) => ({ slot: "path", name: field.wire }));
  const paramFields = contract.fields.filter((field) => field.in !== "path");
  if (paramFields.length) {
    const valueBody = valueBodyOf(contract);
    // A wire name two locations use (Spotify's `ids` in the query and the body) is renamed per location.
    const shared = new Set(paramFields.filter((field) => paramFields.some((other) => other !== field && other.wire === field.wire && other.in !== field.in)).map((field) => field.wire));
    const fields: ParamsField[] = paramFields
      .filter((field) => field !== valueBody && fieldName(field) !== field.wire)
      .map((field) => ({ wire: field.wire, name: fieldName(field), ...(shared.has(field.wire) ? { in: PARAMS_LOCATION[field.in as Exclude<WireField["in"], "path">] } : {}) }));
    const body = contract.body
      ? valueBody ? { mode: "value" as const, name: fieldName(valueBody) } : { mode: "fields" as const }
      : undefined;
    args.push({ slot: "params", fields, ...(body ? { body } : {}) });
  }
  return { kind: "ts", path: [...path], args };
}

/** Expressions, in the caller's generated code, that hold each part of one call's input, keyed by wire name. */
export interface TsCallSources {
  /** The expression of one path value, by its wire name. */
  path(wire: string): string;
  query?: string;
  headers?: string;
  cookies?: string;
  /** The request body: an object in mode "fields", the whole value in mode "value". */
  body?: string;
  /** Extra params entries by wire name, for example a dual-mode stream flag: `{ stream: "true" }`. */
  extra?: Readonly<Record<string, string>>;
  /** The RequestOptions expression. */
  options?: string;
}

/**
 * The call `client.<path>(<path values>, <params>, <options>)` for one binding, with every argument cast to `never`.
 * The params object is built at run time by `paramsObject`, the one params rule (src/wirekit/params.ts), which a
 * file holding such a call declares once (paramsObjectDeclaration).
 */
export function tsCallExpression(client: string, binding: TsBinding, sources: TsCallSources): string {
  const args: string[] = [];
  for (const slot of binding.args) {
    if (slot.slot === "path") args.push(`${sources.path(slot.name)} as never`);
    else if (slot.slot === "params") {
      const values: string[] = [];
      if (sources.query) values.push(`query: ${sources.query} as Record<string, unknown> | undefined`);
      if (sources.headers) values.push(`headers: ${sources.headers} as Record<string, unknown> | undefined`);
      if (sources.cookies) values.push(`cookies: ${sources.cookies} as Record<string, unknown> | undefined`);
      if (sources.body && slot.body) values.push(`body: ${sources.body}`);
      const extra = Object.entries(sources.extra ?? {});
      if (extra.length) values.push(`extra: { ${extra.map(([wire, value]) => `${JSON.stringify(wire)}: ${value}`).join(", ")} }`);
      const shape = JSON.stringify({ fields: slot.fields, ...(slot.body ? { body: slot.body } : {}) });
      args.push(`paramsObject(${shape}, { ${values.join(", ")} }) as never`);
    }
  }
  if (sources.options) args.push(sources.options);
  const member = binding.path.map((segment) => `[${JSON.stringify(segment)}]`).join("");
  return `${client}${member}(${args.join(", ")})`;
}

/**
 * The `newClient(init)` function the CLI and the MCP server emit: it turns their client init (a token, a map of
 * per-scheme credentials by scheme name, headers) into the native client's options.
 */
export function nativeNewClient(className: string, initType: string): string {
  return `${nativeCredentialsDeclaration()}

function newClient(init: ${initType}): ${className} {
  const schemes: Record<string, string> = {};
  let basic: { username: string; password: string } | undefined;
  for (const [name, value] of Object.entries((init as unknown as { auth?: Record<string, { kind: string; token?: string; value?: string; username?: string; password?: string }> }).auth ?? {})) {
    if (value.kind === "basic") basic = { username: value.username ?? "", password: value.password ?? "" };
    else {
      const secret = value.kind === "bearer" ? value.token : value.value;
      if (secret !== undefined) schemes[name] = secret;
    }
  }
  const { token, headers, auth: _auth, ...rest } = init as unknown as { token?: string; headers?: Record<string, string>; auth?: unknown } & Record<string, unknown>;
  return new ${className}({
    ...rest,
    ...nativeCredentials({ ...(token !== undefined ? { token } : {}), schemes, ...(basic ? { basic } : {}), ...(headers ? { headers } : {}) }),
  } as ConstructorParameters<typeof ${className}>[0]);
}`;
}
