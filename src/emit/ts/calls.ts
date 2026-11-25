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
import type { ArgSlot, KwField, OpBinding } from "../../wirekit/protocol.js";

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
    const fields: KwField[] = paramFields
      .filter((field) => field !== valueBody && fieldName(field) !== field.wire)
      .map((field) => ({ wire: field.wire, name: fieldName(field) }));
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

/** `...source`, with the wire names the binding renames spelled as the SDK spells them. */
function spread(source: string, renames: readonly KwField[]): string {
  if (!renames.length) return `...(${source} as Record<string, unknown> | undefined)`;
  const table = JSON.stringify(Object.fromEntries(renames.map((field) => [field.wire, field.name])));
  return `...Object.fromEntries(Object.entries((${source} ?? {}) as Record<string, unknown>).map(([key, value]) => [(${table} as Record<string, string>)[key] ?? key, value]))`;
}

/** The call `client.<path>(<path values>, <params>, <options>)` for one binding, with every argument cast to `never`. */
export function tsCallExpression(client: string, binding: TsBinding, sources: TsCallSources): string {
  const args: string[] = [];
  for (const slot of binding.args) {
    if (slot.slot === "path") args.push(`${sources.path(slot.name)} as never`);
    else if (slot.slot === "params") {
      const entries: string[] = [];
      for (const source of [sources.query, sources.headers, sources.cookies]) if (source) entries.push(spread(source, slot.fields));
      if (sources.body && slot.body?.mode === "fields") entries.push(spread(sources.body, slot.fields));
      if (sources.body && slot.body?.mode === "value") entries.push(`${JSON.stringify(slot.body.name)}: ${sources.body}`);
      for (const [wire, value] of Object.entries(sources.extra ?? {})) {
        const name = slot.fields.find((field) => field.wire === wire)?.name ?? wire;
        entries.push(`${JSON.stringify(name)}: ${value}`);
      }
      args.push(`{ ${entries.join(", ")} } as never`);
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
  return `function newClient(init: ${initType}): ${className} {
  const credentials: Record<string, string> = {};
  let username: string | undefined;
  let password: string | undefined;
  for (const [name, value] of Object.entries((init as unknown as { auth?: Record<string, { kind: string; token?: string; value?: string; username?: string; password?: string }> }).auth ?? {})) {
    if (value.kind === "basic") {
      username = value.username;
      password = value.password;
    } else {
      const secret = value.kind === "bearer" ? value.token : value.value;
      if (secret !== undefined) credentials[name] = secret;
    }
  }
  const { token, headers, auth: _auth, ...rest } = init as unknown as { token?: string; headers?: Record<string, string>; auth?: unknown } & Record<string, unknown>;
  return new ${className}({
    ...rest,
    ...(token !== undefined ? { apiKey: token } : {}),
    ...(Object.keys(credentials).length ? { credentials } : {}),
    ...(username !== undefined ? { username } : {}),
    ...(password !== undefined ? { password } : {}),
    ...(headers ? { defaultHeaders: headers } : {}),
  } as ConstructorParameters<typeof ${className}>[0]);
}`;
}
