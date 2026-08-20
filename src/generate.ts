import type { ApiIR, Operation, Resource, Schema } from "./ir.js";
import { goIdent, jsIdent, pyIdent } from "./ident.js";
import { generateAdapterPy, generateAdapterTs } from "./adapter.js";
import { asObject, resolveSchema } from "./schema.js";

export interface GenerateOptions {
  pythonLie?: boolean;
  sanitizeIds?: boolean;
}

function schemaTypeName(name: string): string {
  return jsIdent(name.replace(/\.(ya?ml|json)$/i, ""));
}

function schemaAliases(api: ApiIR): Map<string, string> {
  const reserved = new Set(["ApiError", clientClassName(api)]);
  const used = new Set(reserved);
  const aliases = new Map<string, string>();
  for (const name of Object.keys(api.schemas).sort()) {
    let base = schemaTypeName(name);
    if (used.has(base)) base = `${base}Schema`;
    let ident = base;
    let n = 2;
    while (used.has(ident)) {
      ident = `${base}${n}`;
      n += 1;
    }
    used.add(ident);
    aliases.set(name, ident);
  }
  return aliases;
}

function namedType(schema: Schema, aliases: Map<string, string>): string | undefined {
  if (schema.kind === "ref") return aliases.get(schema.name) ?? schemaTypeName(schema.name);
  if (schema.kind === "object" && schema.name && aliases.has(schema.name)) {
    const ident = aliases.get(schema.name);
    if (!ident) return undefined;
    return schema.nullable ? `${ident} | null` : ident;
  }
  return undefined;
}

function tsType(schema: Schema, aliases: Map<string, string>, depth = 0, expand = false): string {
  if (!expand) {
    const named = namedType(schema, aliases);
    if (named) return named;
  }
  if (depth > 8) return "unknown";
  switch (schema.kind) {
    case "string":
      return schema.enum?.map((v) => JSON.stringify(v)).join(" | ") || "string";
    case "number":
      return "number";
    case "integer":
      return "number";
    case "boolean":
      return "boolean";
    case "array":
      return `Array<${tsType(schema.items, aliases, depth + 1)}>`;
    case "object": {
      const entries = Object.entries(schema.properties);
      if (entries.length > 48) return "Record<string, unknown>";
      const fields = entries.map(([key, value]) => {
        const optional = schema.required.includes(key) ? "" : "?";
        return `  ${tsPropKey(key)}${optional}: ${tsType(value, aliases, depth + 1)};`;
      });
      return fields.length ? `{\n${fields.join("\n")}\n}` : "Record<string, unknown>";
    }
    case "union":
      return schema.variants.map((variant) => tsType(variant, aliases, depth + 1)).join(" | ") || "unknown";
    case "ref":
      return aliases.get(schema.name) ?? schemaTypeName(schema.name);
    case "any":
      return "unknown";
  }
}

function emitTsTypes(api: ApiIR, aliases: Map<string, string>): string {
  const parts: string[] = [];
  for (const name of Object.keys(api.schemas).sort()) {
    const schema = api.schemas[name];
    if (!schema) continue;
    const ident = aliases.get(name) ?? schemaTypeName(name);
    const body = tsType(schema, aliases, 0, true);
    if (schema.kind === "object" && body.startsWith("{") && !schema.nullable) {
      parts.push(`export interface ${ident} ${body}`);
    } else {
      parts.push(`export type ${ident} = ${schema.kind === "object" && schema.nullable && body.startsWith("{") ? `${body} | null` : body};`);
    }
  }
  return parts.length ? `${parts.join("\n\n")}\n\n` : "";
}

function pySchemaAliases(api: ApiIR): Map<string, string> {
  const reserved = new Set(["ApiError", "TypedDict", "NotRequired", "Any", clientClassName(api)]);
  const used = new Set(reserved);
  const aliases = new Map<string, string>();
  for (const name of Object.keys(api.schemas).sort()) {
    let base = pyIdent(name.replace(/\.(ya?ml|json)$/i, ""));
    if (used.has(base)) base = `${base}_schema`;
    let ident = base;
    let n = 2;
    while (used.has(ident)) {
      ident = `${base}${n}`;
      n += 1;
    }
    used.add(ident);
    aliases.set(name, ident);
  }
  return aliases;
}

function pyNamedType(schema: Schema, aliases: Map<string, string>): string | undefined {
  if (schema.kind === "ref") return aliases.get(schema.name) ?? pyIdent(schema.name.replace(/\.(ya?ml|json)$/i, ""));
  if (schema.kind === "object" && schema.name && aliases.has(schema.name)) {
    const ident = aliases.get(schema.name);
    if (!ident) return undefined;
    return schema.nullable ? `${ident} | None` : ident;
  }
  return undefined;
}

function pyType(schema: Schema, aliases: Map<string, string> = new Map(), expand = false): string {
  if (!expand) {
    const named = pyNamedType(schema, aliases);
    if (named) return named;
  }
  switch (schema.kind) {
    case "string":
      return schema.enum?.length
        ? `Literal[${schema.enum.map((value) => JSON.stringify(value)).join(", ")}]`
        : "str";
    case "number":
      return "float";
    case "integer":
      return "int";
    case "boolean":
      return "bool";
    case "array":
      return `list[${pyType(schema.items, aliases)}]`;
    case "object":
      return "dict[str, object]";
    case "union":
      return schema.variants.map((variant) => pyType(variant, aliases)).join(" | ") || "object";
    case "ref":
      return aliases.get(schema.name) ?? "dict[str, object]";
    case "any":
      return "object";
  }
}

function emitPyTypes(api: ApiIR, aliases: Map<string, string>): string {
  const parts: string[] = [];
  for (const name of Object.keys(api.schemas).sort()) {
    const schema = api.schemas[name];
    if (!schema) continue;
    const ident = aliases.get(name) ?? pyIdent(name);
    if (schema.kind === "object") {
      const entries = Object.entries(schema.properties);
      if (!entries.length || entries.length > 48) {
        parts.push(`${ident} = dict[str, object]`);
        continue;
      }
      const classOk = entries.every(([key]) => pyIdent(key) === key);
      const fields = entries.map(([key, value]) => {
        const ty = pyType(value, aliases);
        const annotated = schema.required.includes(key) ? ty : `NotRequired[${ty}]`;
        return classOk ? `    ${key}: ${annotated}` : `    ${JSON.stringify(key)}: ${annotated},`;
      });
      parts.push(
        classOk
          ? `class ${ident}(TypedDict):\n${fields.join("\n")}`
          : `${ident} = TypedDict(${JSON.stringify(ident)}, {\n${fields.join("\n")}\n})`,
      );
    } else {
      parts.push(`${ident} = ${pyType(schema, aliases, true)}`);
    }
  }
  return parts.length ? `${parts.join("\n\n")}\n\n` : "";
}

function assertObject(value: unknown, path: string): asserts value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${path}: expected object`);
  }
}

export function validateValue(schema: Schema, value: unknown, path = "$"): unknown {
  if (schema.kind !== "any" && schema.kind !== "ref" && schema.nullable && value === null) {
    return null;
  }
  switch (schema.kind) {
    case "string":
      if (typeof value !== "string") throw new Error(`${path}: expected string`);
      if (schema.enum && !schema.enum.includes(value)) {
        throw new Error(`${path}: expected one of ${schema.enum.join(", ")}`);
      }
      return value;
    case "number":
    case "integer":
      if (typeof value !== "number" || (schema.kind === "integer" && !Number.isInteger(value))) {
        throw new Error(`${path}: expected ${schema.kind}`);
      }
      return value;
    case "boolean":
      if (typeof value !== "boolean") throw new Error(`${path}: expected boolean`);
      return value;
    case "array":
      if (!Array.isArray(value)) throw new Error(`${path}: expected array`);
      return value.map((item, i) => validateValue(schema.items, item, `${path}[${i}]`));
    case "object": {
      assertObject(value, path);
      const out: Record<string, unknown> = {};
      for (const key of schema.required) {
        if (!(key in value)) throw new Error(`${path}.${key}: missing required field`);
      }
      for (const [key, field] of Object.entries(schema.properties)) {
        if (key in value) out[key] = validateValue(field, value[key], `${path}.${key}`);
      }
      return out;
    }
    case "union": {
      const errors: string[] = [];
      for (const variant of schema.variants) {
        try {
          return validateValue(variant, value, path);
        } catch (error) {
          errors.push(error instanceof Error ? error.message : String(error));
        }
      }
      throw new Error(`${path}: no union variant matched (${errors.join("; ")})`);
    }
    case "ref":
    case "any":
      return value;
  }
}

function asciiName(name: string): string {
  return name.normalize("NFKD").replace(/\p{M}/gu, "").replace(/[^A-Za-z0-9]+/g, " ").trim();
}

export function clientClassName(api: ApiIR): string {
  const parts = asciiName(api.name.replace(/\bOpen\s*API\b/gi, " ")).split(" ").filter(Boolean);
  if (parts.at(-1)?.toLowerCase() === "api") parts.pop();
  const pascal = parts.map((p) => p[0]?.toUpperCase() + p.slice(1)).join("") || "Api";
  return pascal.endsWith("Client") ? pascal : `${pascal}Client`;
}

function interpolatePath(path: string, sanitize: boolean): string {
  return path.replace(/\{([^}]+)\}/g, (_, name: string) => {
    const key = sanitize ? jsIdent(name) : name;
    return `\${encodeURIComponent(String(params.${key})).replace(/%2F/gi, "/")}`;
  });
}

function resourceAlias(resource: Resource, op: Operation, lang: "js" | "py", sanitize: boolean): string {
  const same = resource.operations.filter((item) => item.kind === op.kind);
  if (same.length === 1 && op.kind !== "action") return op.kind;
  if (same.length === 1 && op.kind === "action") {
    if (op.method === "get") return "get";
    if (op.method === "delete") return "delete";
    return "run";
  }
  return methodId(op, lang, sanitize);
}

function methodId(op: Operation, lang: "js" | "py", sanitize: boolean): string {
  if (!sanitize) return op.id;
  return lang === "js" ? jsIdent(op.id) : pyIdent(op.id);
}

function camelToSnake(raw: string): string {
  return raw
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^_|_$/g, "")
    .toLowerCase();
}

function listAllId(op: Operation, lang: "js" | "py", sanitize: boolean): string {
  const base = methodId(op, lang, sanitize);
  if (lang === "js") return base.startsWith("list") ? `listAll${base.slice(4)}` : `listAll${base[0]?.toUpperCase()}${base.slice(1)}`;
  const snake = camelToSnake(base);
  if (snake.startsWith("list_")) return `list_all_${snake.slice(5)}`;
  if (snake.startsWith("list") && snake.length > 4) return `list_all_${snake.slice(4)}`;
  return `list_all_${snake}`;
}

function tsPropKey(key: string): string {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key) ? key : JSON.stringify(key);
}

function tsListItemType(op: Operation, api: ApiIR, aliases: Map<string, string>): string {
  const success = resolveSchema(op.success, api.schemas);
  const itemsPath = op.pagination?.itemsPath ?? (success.kind === "array" ? "$" : "$.data");
  if (itemsPath === "$") {
    return success.kind === "array" ? tsType(success.items, aliases) : "unknown";
  }
  const key = itemsPath.replace(/^\$\./, "").split(".")[0];
  if (!key) return "unknown";
  const field = asObject(success, api.schemas)?.properties[key];
  if (!field) return "unknown";
  const resolved = resolveSchema(field, api.schemas);
  return resolved.kind === "array" ? tsType(resolved.items, aliases) : "unknown";
}

function tsListAll(op: Operation, api: ApiIR, sanitize: boolean, aliases: Map<string, string>): string {
  const id = listAllId(op, "js", sanitize);
  const list = methodId(op, "js", sanitize);
  const items = op.pagination?.itemsPath ?? "$";
  const style = op.pagination?.style ?? "cursor";
  const cursorKey = op.pagination?.param ?? "cursor";
  const limitKey = op.pagination?.limitParam ?? "limit";
  const item = tsListItemType(op, api, aliases);
  const queryType = op.queryParams.length ? tsQueryType(op.queryParams, sanitize, aliases) : undefined;
  const rows = items === "$" ? "Array.isArray(page) ? page : []" : items === "$.items" ? "page?.items ?? []" : "page?.data ?? []";
  if (!op.pagination) {
    const call = queryType ? `this.${list}(query)` : `this.${list}()`;
    const args = queryType ? `query: ${queryType} = {}` : "";
    return `  async *${id}(${args}): AsyncGenerator<${item}> {
    const page = await ${call};
    const rows = ${rows};
    for (const row of rows) yield row;
  }`;
  }
  const next = "page?.next_cursor ?? page?.cursor ?? page?.pagination?.next";
  if (style === "page") {
    return `  async *${id}(query: ${queryType ?? "Record<string, string | number | boolean | undefined>"} = {}): AsyncGenerator<${item}> {
    let pageNo = 1;
    const limit = query[${JSON.stringify(limitKey)}] ?? 100;
    for (;;) {
      const page = await this.${list}({ ...query, ${JSON.stringify(cursorKey)}: pageNo, ${JSON.stringify(limitKey)}: limit });
      const rows = ${rows};
      for (const row of rows) yield row;
      if (rows.length < Number(limit)) break;
      pageNo += 1;
    }
  }`;
  }
  return `  async *${id}(query: ${queryType ?? "Record<string, string | number | boolean | undefined>"} = {}): AsyncGenerator<${item}> {
    let cursor = query[${JSON.stringify(cursorKey)}];
    const limit = query[${JSON.stringify(limitKey)}] ?? 100;
    for (;;) {
      const page = await this.${list}({ ...query, ${JSON.stringify(cursorKey)}: cursor, ${JSON.stringify(limitKey)}: limit });
      const rows = ${rows};
      for (const row of rows) yield row;
      const next = ${next};
      if (!next || rows.length === 0) break;
      cursor = next;
    }
  }`;
}

function pyListAllFn(op: Operation, sanitize: boolean): string {
  const id = listAllId(op, "py", sanitize);
  const list = methodId(op, "py", sanitize);
  const items = op.pagination?.itemsPath ?? "$";
  const style = op.pagination?.style ?? "cursor";
  const cursorKey = op.pagination?.param ?? "cursor";
  const limitKey = op.pagination?.limitParam ?? "limit";
  const rows = items === "$"
    ? "page if isinstance(page, list) else []"
    : items === "$.items"
      ? "page.get(\"items\", []) if isinstance(page, dict) else []"
      : "page.get(\"data\", []) if isinstance(page, dict) else []";
  if (!op.pagination) {
    if (!op.queryParams.length) {
      return `    def ${id}(self):
        page = self.${list}()
        rows = ${rows}
        yield from rows`;
    }
    return `    def ${id}(self, query: dict[str, object] | None = None):
        page = self.${list}(query)
        rows = ${rows}
        yield from rows`;
  }
  if (style === "page") {
    return `    def ${id}(self, query: dict[str, object] | None = None):
        q = dict(query or {})
        page_no = 1
        limit = q.get(${JSON.stringify(limitKey)}, 100)
        while True:
            page = self.${list}({**q, ${JSON.stringify(cursorKey)}: page_no, ${JSON.stringify(limitKey)}: limit})
            rows = ${rows}
            yield from rows
            if len(rows) < int(limit):
                break
            page_no += 1`;
  }
  return `    def ${id}(self, query: dict[str, object] | None = None):
        q = dict(query or {})
        cursor = q.get(${JSON.stringify(cursorKey)})
        limit = q.get(${JSON.stringify(limitKey)}, 100)
        while True:
            page = self.${list}({**q, ${JSON.stringify(cursorKey)}: cursor, ${JSON.stringify(limitKey)}: limit})
            rows = ${rows}
            yield from rows
            nxt = (page.get("next_cursor") or page.get("cursor")) if isinstance(page, dict) else None
            if not nxt or not rows:
                break
            cursor = nxt`;
}

function tsQueryType(
  params: { name: string; schema: Schema; required: boolean }[],
  sanitize: boolean,
  aliases: Map<string, string>,
): string {
  const fields = params.map((param) => {
    const name = sanitize ? jsIdent(param.name) : param.name;
    return `${name}${param.required ? "" : "?"}: ${tsType(param.schema, aliases)}`;
  });
  return `{ ${fields.join("; ")} }`;
}

function generateTsSdk(api: ApiIR, sanitize: boolean): string {
  const className = clientClassName(api);
  const typeAliases = schemaAliases(api);
  const methods = api.resources.flatMap((resource) =>
    resource.operations.map((op) => {
      const id = methodId(op, "js", sanitize);
      const pathArgs = op.pathParams.map((p) => `${sanitize ? jsIdent(p.name) : p.name}: ${tsType(p.schema, typeAliases)}`).join(", ");
      const extra: string[] = [];
      if (op.body) extra.push(`body: ${tsType(op.body, typeAliases)}`);
      if (op.queryParams.length) extra.push(`query?: ${tsQueryType(op.queryParams, sanitize, typeAliases)}`);
      const args = [pathArgs, ...extra].filter(Boolean).join(", ");
      const pathExpr = interpolatePath(op.path, sanitize);
      const bodyArg = op.body ? "body" : "undefined";
      const queryArg = op.queryParams.length ? "query" : "undefined";
      const paramFields = op.pathParams.map((p) => (sanitize ? jsIdent(p.name) : p.name)).join(", ");
      const ret = tsType(op.success, typeAliases);
      return `  async ${id}(${args}): Promise<${ret}> {
    const params = { ${paramFields} } as Record<string, string | number>;
    return this.request<${ret}>(${JSON.stringify(op.method.toUpperCase())}, \`${pathExpr}\`, ${bodyArg}, ${queryArg}, ${op.idempotent ? "true" : "false"});
  }`;
    }),
  );
  const listAll = api.resources.flatMap((resource) =>
    resource.operations
      .filter((op) => op.kind === "list" && op.pathParams.length === 0)
      .map((op) => tsListAll(op, api, sanitize, typeAliases)),
  );

  const resourceFields = api.resources.map((resource) => {
    const fields = resource.operations.map((op) => {
      const alias = resourceAlias(resource, op, "js", sanitize);
      const id = methodId(op, "js", sanitize);
      return `    ${JSON.stringify(alias)}: (...args: Parameters<${className}["${id}"]>) => ReturnType<${className}["${id}"]>;`;
    });
    const lists = resource.operations.filter((op) => op.kind === "list" && op.pathParams.length === 0);
    if (lists.length === 1 && lists[0]) {
      const item = tsListItemType(lists[0], api, typeAliases);
      const queryType = lists[0].queryParams.length ? tsQueryType(lists[0].queryParams, sanitize, typeAliases) : undefined;
      fields.push(
        queryType
          ? `    listAll: (query?: ${queryType}) => AsyncGenerator<${item}>;`
          : `    listAll: () => AsyncGenerator<${item}>;`,
      );
    }
    return `  ${jsIdent(resource.name)}: {\n${fields.join("\n")}\n  };`;
  }).join("\n");

  const aliases = api.resources.map((resource) => {
    const fields = resource.operations.map((op) => {
      const alias = resourceAlias(resource, op, "js", sanitize);
      return `    ${JSON.stringify(alias)}: (...args: Parameters<${className}["${methodId(op, "js", sanitize)}"]>) => this.${methodId(op, "js", sanitize)}(...args),`;
    });
    const lists = resource.operations.filter((op) => op.kind === "list" && op.pathParams.length === 0);
    if (lists.length === 1 && lists[0]) {
      const queryType = lists[0].queryParams.length ? tsQueryType(lists[0].queryParams, sanitize, typeAliases) : undefined;
      fields.push(
        queryType
          ? `    "listAll": (query?: ${queryType}) => this.${listAllId(lists[0], "js", sanitize)}(query),`
          : `    "listAll": () => this.${listAllId(lists[0], "js", sanitize)}(),`,
      );
    }
    return `    this.${jsIdent(resource.name)} = {\n${fields.join("\n")}\n    };`;
  });

  return `${emitTsTypes(api, typeAliases)}export class ApiError extends Error {
  readonly status: number;
  readonly body: unknown;
  readonly requestId?: string;
  constructor(status: number, body: unknown, requestId?: string) {
    super(requestId ? \`\${status} \${requestId}\` : String(status));
    this.name = "ApiError";
    this.status = status;
    this.body = body;
    this.requestId = requestId;
  }
}

export class ${className} {
  lastRequest?: { method: string; url: string; headers: Record<string, string>; body?: unknown };
${resourceFields}
  constructor(private readonly options: { baseUrl: string; token?: string }) {
${aliases.join("\n")}
  }

  private async request<T>(method: string, path: string, body?: unknown, query?: Record<string, string | number | boolean | undefined>, retry = false): Promise<T> {
    const root = this.options.baseUrl.endsWith("/") ? this.options.baseUrl.slice(0, -1) : this.options.baseUrl;
    const url = new URL(root + (path.startsWith("/") ? path : \`/\${path}\`));
    if (query) {
      for (const [key, value] of Object.entries(query)) {
        if (value !== undefined) url.searchParams.set(key, String(value));
      }
    }
    const headers: Record<string, string> = { accept: "application/json", "user-agent": "lockstep-generated/0.1" };
    if (this.options.token) headers.authorization = \`Bearer \${this.options.token}\`;
    if (body !== undefined) headers["content-type"] = "application/json";
    this.lastRequest = { method, url: url.toString(), headers, body };
    let last: ApiError | undefined;
    for (let attempt = 0; attempt < (retry ? 2 : 1); attempt += 1) {
      const response = await fetch(url, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (response.ok) {
        if (response.status === 204) return {} as T;
        return await response.json() as T;
      }
      let parsed: unknown = undefined;
      const requestId = response.headers.get("x-request-id") ?? undefined;
      try { parsed = await response.json(); } catch { parsed = await response.text(); }
      last = new ApiError(response.status, parsed, requestId);
      if (!retry || (response.status !== 429 && response.status < 500)) break;
    }
    throw last ?? new ApiError(0, undefined);
  }

${methods.join("\n\n")}

${listAll.join("\n\n")}
}
`;
}

function generatePySdk(api: ApiIR, buggyEmail = false, sanitize = false): string {
  const className = clientClassName(api);
  const typeAliases = pySchemaAliases(api);
  const methods = api.resources.flatMap((resource) =>
    resource.operations.map((op) => {
      const id = methodId(op, "py", sanitize);
      const args = [
        "self",
        ...op.pathParams.map((p) => `${sanitize ? pyIdent(p.name) : p.name}: ${pyType(p.schema, typeAliases)}`),
        ...(op.body ? [`body: ${pyType(op.body, typeAliases)}`] : []),
        ...(op.queryParams.length ? ["query: dict[str, object] | None = None"] : []),
      ];
      const path = op.path.replace(/\{([^}]+)\}/g, (_, name: string) => `{str(${sanitize ? pyIdent(name) : name})}`);
      const lie = buggyEmail && op.kind === "get"
        ? `
        if isinstance(data, dict) and "email" in data:
            data = dict(data)
            data["email"] = None
`
        : "";
      const bodyArg = op.body ? "body" : "None";
      const queryArg = op.queryParams.length ? "query" : "None";
      return `    def ${id}(${args.join(", ")}) -> ${pyType(op.success, typeAliases)}:
        data = self._request(${JSON.stringify(op.method.toUpperCase())}, f"${path}", ${bodyArg}, ${queryArg}, ${op.idempotent ? "True" : "False"})
${lie}        return data`;
    }),
  );
  const pyListAll = api.resources.flatMap((resource) =>
    resource.operations
      .filter((op) => op.kind === "list" && op.pathParams.length === 0)
      .map((op) => pyListAllFn(op, sanitize)),
  );

  const pyAliases = api.resources.map((resource) => {
    const fields = resource.operations.map((op) => {
      const alias = resourceAlias(resource, op, "py", sanitize);
      return `            ${alias}=self.${methodId(op, "py", sanitize)}`;
    });
    const lists = resource.operations.filter((op) => op.kind === "list" && op.pathParams.length === 0);
    if (lists.length === 1 && lists[0]) {
      fields.push(`            list_all=self.${listAllId(lists[0], "py", sanitize)}`);
    }
    return `        self.${pyIdent(resource.name)} = SimpleNamespace(\n${fields.join(",\n")}\n        )`;
  });

  const types = emitPyTypes(api, typeAliases);
  const extras = ["Any"];
  if (types.includes("Literal[")) extras.push("Literal");
  if (types.includes("TypedDict")) extras.push("TypedDict");
  const typing = types.includes("TypedDict")
    ? `from typing import ${extras.join(", ")}

try:
    from typing import NotRequired
except ImportError:
    from typing_extensions import NotRequired`
    : `from typing import ${extras.join(", ")}`;
  return `from __future__ import annotations

import json
import urllib.error
import urllib.request
from types import SimpleNamespace
${typing}

${types}class ApiError(RuntimeError):
    def __init__(self, status: int, body: object = None, request_id: str | None = None) -> None:
        self.status = status
        self.body = body
        self.request_id = request_id
        super().__init__(f"{status}" + (f" {request_id}" if request_id else ""))


class ${className}:
    def __init__(self, base_url: str, token: str | None = None) -> None:
        self.base_url = base_url.rstrip("/")
        self.token = token
        self.last_request = None
${pyAliases.join("\n")}

    def _request(self, method: str, path: str, body: dict[str, object] | None = None, query: dict[str, object] | None = None, retry: bool = False) -> Any:
        url = self.base_url + path
        if query:
            from urllib.parse import urlencode
            encoded = urlencode({key: value for key, value in query.items() if value is not None})
            if encoded:
                url = url + ("&" if "?" in url else "?") + encoded
        headers = {"accept": "application/json", "user-agent": "lockstep-generated/0.1"}
        if self.token:
            headers["authorization"] = f"Bearer {self.token}"
        data = None
        if body is not None:
            headers["content-type"] = "application/json"
            data = json.dumps(body).encode()
        self.last_request = {"method": method, "url": url, "headers": headers, "body": body}
        last: ApiError | None = None
        attempts = 2 if retry else 1
        for attempt in range(attempts):
            request = urllib.request.Request(url, data=data, headers=headers, method=method)
            try:
                with urllib.request.urlopen(request) as response:
                    raw = response.read()
                    if not raw:
                        return {}
                    return json.loads(raw.decode())
            except urllib.error.HTTPError as error:
                raw_error = error.read()
                parsed: object
                try:
                    parsed = json.loads(raw_error.decode()) if raw_error else None
                except Exception:
                    parsed = raw_error.decode() if raw_error else None
                request_id = error.headers.get("X-Request-Id") if error.headers else None
                last = ApiError(error.code, parsed, request_id)
                if not retry or (error.code != 429 and error.code < 500) or attempt == attempts - 1:
                    raise last from error
        raise last if last else ApiError(0)

${methods.join("\n\n")}

${pyListAll.join("\n\n")}
`;
}

function cliFlags(op: Operation): string {
  return [
    ...op.pathParams.map((p) => `--${p.name} <${p.name}>`),
    ...op.queryParams.map((p) => `--${p.name} <${p.name}>`),
    ...(op.body ? ["--body <json>"] : []),
  ].join(" ");
}

function cliResourceHelp(resource: Resource, sanitize: boolean): string {
  const lines = [resource.name, ""];
  for (const op of resource.operations) {
    const verb = resourceAlias(resource, op, "js", sanitize);
    const flags = cliFlags(op);
    lines.push(`  ${verb}${flags ? ` ${flags}` : ""}`);
  }
  const list = resource.operations.find((op) => op.kind === "list");
  const get = resource.operations.find((op) => op.kind === "get" && op.pathParams[0]);
  lines.push("", "Examples");
  if (list) lines.push(`  ${resource.name} ${resourceAlias(resource, list, "js", sanitize)} --json`);
  if (get && get.pathParams[0]) {
    lines.push(`  ${resource.name} ${resourceAlias(resource, get, "js", sanitize)} --${get.pathParams[0].name} ID --json`);
  }
  if (!list && !get) lines.push(`  ${resource.name} ${resourceAlias(resource, resource.operations[0]!, "js", sanitize)} --json`);
  return lines.join("\n");
}

function cliRootHelp(api: ApiIR, sanitize: boolean): string {
  const lines = [
    `${api.name} CLI`,
    "",
    "Usage",
    "  <resource> <command> [flags] [--json|--jsonl]",
    "  <resource> --help",
    "",
    "Env",
    "  LOCKSTEP_BASE_URL  LOCKSTEP_TOKEN",
    "",
    "Exit",
    "  0 ok",
    "  1 API error",
    "  2 usage",
    "",
    "Resources",
  ];
  for (const resource of api.resources) {
    const verbs = resource.operations.map((op) => resourceAlias(resource, op, "js", sanitize)).join(", ");
    lines.push(`  ${resource.name.padEnd(16)} ${verbs}`);
  }
  return lines.join("\n");
}

function generateCli(api: ApiIR, sanitize: boolean): string {
  const className = clientClassName(api);
  const commands = api.resources.flatMap((resource) =>
    resource.operations.map((op) => {
      const verb = resourceAlias(resource, op, "js", sanitize);
      return {
        resource: resource.name,
        verb,
        id: methodId(op, "js", sanitize),
        pathParams: op.pathParams.map((p) => p.name),
        queryParams: op.queryParams.map((p) => p.name),
        hasBody: Boolean(op.body),
      };
    }),
  );
  const resourceHelp = Object.fromEntries(api.resources.map((resource) => [resource.name, cliResourceHelp(resource, sanitize)]));
  const rootHelp = cliRootHelp(api, sanitize);

  const switchCases = commands.map((cmd) => {
    const args = cmd.pathParams.map((p) => `flags[${JSON.stringify(p)}]`).join(", ");
    const body = cmd.hasBody ? `${args ? ", " : ""}JSON.parse(String(flags.body ?? "{}"))` : "";
    const query = cmd.queryParams.length
      ? `${args || cmd.hasBody ? ", " : ""}Object.fromEntries(${JSON.stringify(cmd.queryParams)}.map((name) => [name, flags[name]]).filter(([, value]) => value !== undefined && value !== ""))`
      : "";
    return `    if (resource === ${JSON.stringify(cmd.resource)} && verb === ${JSON.stringify(cmd.verb)}) {
      const result = await client.${cmd.id}(${args}${body}${query});
      print(result, jsonl);
      return;
    }`;
  });

  return `#!/usr/bin/env node
import { ${className} } from "./sdk.js";

function print(value: unknown, jsonl: boolean) {
  if (jsonl) {
    const rows = Array.isArray(value) ? value : value && typeof value === "object" ? (value as { data?: unknown[]; items?: unknown[] }).data ?? (value as { items?: unknown[] }).items : undefined;
    if (Array.isArray(rows)) {
      for (const item of rows) process.stdout.write(JSON.stringify(item) + "\\n");
      return;
    }
  }
  process.stdout.write(JSON.stringify(value, null, 2) + "\\n");
}

function parseArgs(argv: string[]) {
  const flags: Record<string, string> = {};
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--json" || arg === "--jsonl" || arg === "--help" || arg === "-h") continue;
    if (arg?.startsWith("--")) {
      flags[arg.slice(2)] = argv[i + 1] ?? "";
      i += 1;
      continue;
    }
    if (arg) rest.push(arg);
  }
  return { flags, rest, jsonl: argv.includes("--jsonl"), help: argv.includes("--help") || argv.includes("-h") };
}

const RESOURCE_HELP: Record<string, string> = ${JSON.stringify(resourceHelp, null, 2)};
const ROOT_HELP = ${JSON.stringify(rootHelp)};

async function main() {
  const { flags, rest, jsonl, help } = parseArgs(process.argv.slice(2));
  const [resource, verb] = rest;
  if (help && resource && RESOURCE_HELP[resource]) {
    process.stdout.write(RESOURCE_HELP[resource] + "\\n");
    process.exit(0);
  }
  if (help || !resource) {
    process.stdout.write(ROOT_HELP + "\\n");
    process.exit(help ? 0 : 2);
  }
  if (!verb) {
    process.stdout.write((RESOURCE_HELP[resource] ?? ROOT_HELP) + "\\n");
    process.exit(2);
  }
  const client = new ${className}({
    baseUrl: process.env.LOCKSTEP_BASE_URL ?? ${JSON.stringify(api.baseUrl)},
    token: process.env.LOCKSTEP_TOKEN,
  });
${switchCases.join("\n")}
  process.stderr.write(\`unknown command: \${resource} \${verb}\\n\`);
  process.exit(2);
}

main().catch((error) => {
  const err = error as { status?: number; message?: string };
  process.stderr.write(JSON.stringify({ error: err.message ?? String(error), status: err.status }) + "\\n");
  process.exit(1);
});
`;
}

function generateGoSdk(api: ApiIR): string {
  const className = clientClassName(api);
  const methods = api.resources.flatMap((resource) =>
    resource.operations.map((op) => {
      const id = goIdent(op.id);
      const params = op.pathParams.map((p) => `${goIdent(p.name)} string`).join(", ");
      const extra: string[] = [];
      if (op.body) extra.push("body any");
      const args = [params, ...extra].filter(Boolean).join(", ");
      let path = op.path;
      for (const param of op.pathParams) {
        path = path.replace(`{${param.name}}`, `" + strings.ReplaceAll(url.PathEscape(${goIdent(param.name)}), "%2F", "/") + "`);
      }
      const bodyArg = op.body ? "body" : "nil";
      return `func (c *${className}) ${id}(${args}) (any, error) {
	return c.request(${JSON.stringify(op.method.toUpperCase())}, "${path}", ${bodyArg})
}`;
    }),
  );

  return `package lockstep

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
)

type ${className} struct {
	BaseURL string
	Token   string
	HTTP    *http.Client
}

func (c *${className}) request(method, path string, body any) (any, error) {
	client := c.HTTP
	if client == nil {
		client = http.DefaultClient
	}
	var reader io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		reader = bytes.NewReader(raw)
	}
	req, err := http.NewRequest(method, strings.TrimRight(c.BaseURL, "/")+path, reader)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "lockstep-generated/0.1")
	if c.Token != "" {
		req.Header.Set("Authorization", "Bearer "+c.Token)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	res, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode >= 300 {
		return nil, fmt.Errorf("%s %s failed: %d", method, path, res.StatusCode)
	}
	if res.StatusCode == 204 {
		return map[string]any{}, nil
	}
	var out any
	if err := json.NewDecoder(res.Body).Decode(&out); err != nil {
		return nil, err
	}
	return out, nil
}

${methods.join("\n\n")}
`;
}

function mcpToolFor(op: Operation): "get" | "list" | "create" | "update" | "delete" | "run" {
  if (op.kind === "action") return "run";
  return op.kind;
}

function generateMcp(api: ApiIR, sanitize: boolean): string {
  const catalog = api.resources.flatMap((resource) =>
    resource.operations.map((op) => ({
      resource: resource.name,
      tool: mcpToolFor(op),
      operation: methodId(op, "js", sanitize),
      operationId: op.id,
      method: op.method.toUpperCase(),
      path: op.path,
      summary: op.summary ?? `${resource.name} ${resourceAlias(resource, op, "js", sanitize)}`,
    })),
  );
  const kinds = [...new Set(catalog.map((row) => row.tool))];
  const resources = api.resources.map((resource) => resource.name);
  const describe: Record<string, string> = {
    get: "Fetch one record. Set resource and id.",
    list: "List records. Set resource. Add id for a nested collection. Add query for filters and pages.",
    create: "Create a record. Set resource and body. Add id when creating under a parent.",
    update: "Update a record. Set resource, id, and body.",
    delete: "Delete a record. Set resource and id.",
    run: "Run an action such as health. Set resource.",
  };
  const tools = [
    {
      name: "list_resources",
      description: `List ${api.name} resources and the operations on each. Call this first.`,
      inputSchema: { type: "object", properties: {}, required: [] as string[] },
    },
    ...kinds.map((kind) => ({
      name: kind,
      description: describe[kind] ?? kind,
      inputSchema: {
        type: "object",
        properties: {
          resource: { type: "string", enum: resources },
          ...(kind === "get" || kind === "update" || kind === "delete" || kind === "list" || kind === "create" || kind === "run"
            ? { id: { type: "string" } }
            : {}),
          ...(kind === "list" ? { query: { type: "object" } } : {}),
          ...(kind === "create" || kind === "update" ? { body: { type: "object" } } : {}),
        },
        required: [
          "resource",
          ...(kind === "get" || kind === "update" || kind === "delete" ? ["id"] : []),
          ...(kind === "create" || kind === "update" ? ["body"] : []),
        ],
      },
    })),
  ].slice(0, 15);

  return `export const catalog = ${JSON.stringify(catalog, null, 2)} as const;

export const tools = ${JSON.stringify(tools, null, 2)} as const;

export function listTools() {
  return tools;
}
`;
}

function exampleCall(api: ApiIR): { ts: string; py: string } | undefined {
  const resource = api.resources.find((item) => item.operations.some((op) => op.kind === "get" || op.kind === "list"))
    ?? api.resources[0];
  const op = resource?.operations.find((item) => item.kind === "get")
    ?? resource?.operations.find((item) => item.kind === "list")
    ?? resource?.operations[0];
  if (!resource || !op) return undefined;
  const ns = jsIdent(resource.name);
  const pyNs = pyIdent(resource.name);
  const verb = resourceAlias(resource, op, "js", true);
  const pyVerb = resourceAlias(resource, op, "py", true);
  const tsArgs = [
    ...op.pathParams.map((param) => JSON.stringify(param.name)),
    ...(op.body ? ["{ /* body */ }"] : []),
  ].join(", ");
  const pyArgs = [
    ...op.pathParams.map((param) => JSON.stringify(param.name)),
    ...(op.body ? ["{}"] : []),
  ].join(", ");
  return {
    ts: `const row = await client.${ns}.${verb}(${tsArgs});`,
    py: `row = client.${pyNs}.${pyVerb}(${pyArgs})`,
  };
}

function generateDocs(api: ApiIR): string {
  const className = clientClassName(api);
  const example = exampleCall(api);
  const lines = [
    `# ${api.name}`,
    "",
    api.description ?? "Generated by Lockstep.",
    "",
    `- Version: ${api.version}`,
    `- Base URL: ${api.baseUrl}`,
    `- Auth: ${api.auth}`,
    `- Operations: ${api.source.operationCount}`,
    "",
  ];
  if (example) {
    lines.push(
      "## Use",
      "",
      "Token comes from `LOCKSTEP_TOKEN`. Do not put it in this file.",
      "",
      "### TypeScript",
      "",
      "```ts",
      `import { ${className} } from "./sdk.js";`,
      "",
      `const client = new ${className}({`,
      `  baseUrl: ${JSON.stringify(api.baseUrl)},`,
      "  token: process.env.LOCKSTEP_TOKEN,",
      "});",
      example.ts,
      "```",
      "",
      "### Python",
      "",
      "```python",
      "import os",
      `from sdk import ${className}`,
      "",
      `client = ${className}(${JSON.stringify(api.baseUrl)}, token=os.environ.get("LOCKSTEP_TOKEN"))`,
      example.py,
      "```",
      "",
    );
  }
  lines.push("## Resources", "");
  for (const resource of api.resources) {
    lines.push(`### ${resource.name}`, "");
    for (const op of resource.operations) {
      const verb = resourceAlias(resource, op, "js", true);
      const label = op.summary ?? `${resource.name} ${verb}`;
      lines.push(`- \`${resource.name} ${verb}\` - \`${op.method.toUpperCase()} ${op.path}\` - ${label}`);
    }
    lines.push("");
  }
  return `${lines.join("\n")}\n`;
}

function generateSkill(resource: Resource): string {
  const ops = resource.operations
    .map((op) => {
      const verb = resourceAlias(resource, op, "js", true);
      return `- \`${resource.name} ${verb}\`: ${op.method.toUpperCase()} ${op.path}${op.summary ? ` - ${op.summary}` : ""}`;
    })
    .join("\n");
  return `# ${resource.name}

Use this command family when the task is about ${resource.singular} records.

${ops}

Prefer \`--json\` for agents. Use \`--jsonl\` for lists.
Do not invent identifiers. If a required path parameter is missing, ask.
`;
}

export interface GenerateResult {
  files: Record<string, string>;
}

export function generateSurfaces(api: ApiIR, options?: GenerateOptions): GenerateResult {
  const sanitize = options?.sanitizeIds !== false;
  const files: Record<string, string> = {
    "sdk.ts": generateTsSdk(api, sanitize),
    "sdk.py": generatePySdk(api, options?.pythonLie, sanitize),
    "sdk.go": generateGoSdk(api),
    "cli.ts": generateCli(api, sanitize),
    "mcp.ts": generateMcp(api, sanitize),
    "adapter.ts": generateAdapterTs(api),
    "adapter.py": generateAdapterPy(api),
    "README.md": generateDocs(api),
  };
  try {
    const irJson = JSON.stringify(api, null, 2);
    if (irJson.length < 1_500_000) files["ir.json"] = irJson;
    else files["ir.skipped.txt"] = `ir.json omitted (${irJson.length} bytes)\n`;
  } catch (error) {
    files["ir.skipped.txt"] = `ir.json omitted: ${error instanceof Error ? error.message : String(error)}\n`;
  }
  for (const resource of api.resources) {
    files[`skills/${resource.name}/SKILL.md`] = generateSkill(resource);
  }
  return { files };
}

export function operationByKind(resource: Resource, kind: Operation["kind"]): Operation | undefined {
  return resource.operations.find((op) => op.kind === kind);
}
