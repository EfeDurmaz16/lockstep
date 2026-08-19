import type { ApiIR, Operation, Resource, Schema } from "./ir.js";

function tsType(schema: Schema): string {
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
      return `Array<${tsType(schema.items)}>`;
    case "object": {
      const fields = Object.entries(schema.properties).map(([key, value]) => {
        const optional = schema.required.includes(key) ? "" : "?";
        return `  ${JSON.stringify(key)}${optional}: ${tsType(value)};`;
      });
      return fields.length ? `{\n${fields.join("\n")}\n}` : "Record<string, unknown>";
    }
    case "union":
      return schema.variants.map(tsType).join(" | ") || "unknown";
    case "ref":
      return schema.name;
    case "any":
      return "unknown";
  }
}

function pyType(schema: Schema): string {
  switch (schema.kind) {
    case "string":
      return "str";
    case "number":
      return "float";
    case "integer":
      return "int";
    case "boolean":
      return "bool";
    case "array":
      return `list[${pyType(schema.items)}]`;
    case "object":
      return "dict[str, object]";
    case "union":
      return schema.variants.map(pyType).join(" | ") || "object";
    case "ref":
      return "dict[str, object]";
    case "any":
      return "object";
  }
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

export function clientClassName(api: ApiIR): string {
  const cleaned = api.name.replace(/[^A-Za-z0-9]+/g, " ").trim();
  const parts = cleaned.split(" ").filter(Boolean);
  const pascal = parts.map((p) => p[0]?.toUpperCase() + p.slice(1)).join("") || "Api";
  return pascal.endsWith("Client") ? pascal : `${pascal}Client`;
}

function interpolatePath(path: string): string {
  return path.replace(/\{([^}]+)\}/g, (_, name: string) => `\${encodeURIComponent(String(params.${name}))}`);
}

function generateTsSdk(api: ApiIR): string {
  const className = clientClassName(api);
  const methods = api.resources.flatMap((resource) =>
    resource.operations.map((op) => {
      const pathArgs = op.pathParams.map((p) => `${p.name}: ${tsType(p.schema)}`).join(", ");
      const extra: string[] = [];
      if (op.body) extra.push(`body: ${tsType(op.body)}`);
      if (op.queryParams.length) extra.push("query?: Record<string, string | number | boolean | undefined>");
      const args = [pathArgs, ...extra].filter(Boolean).join(", ");
      const pathExpr = interpolatePath(op.path);
      const bodySend = op.body ? ", body" : "";
      return `  async ${op.id}(${args}): Promise<${tsType(op.success)}> {
    const params = { ${op.pathParams.map((p) => p.name).join(", ")} } as Record<string, string | number>;
    return this.request(${JSON.stringify(op.method.toUpperCase())}, \`${pathExpr}\`${bodySend}${op.queryParams.length ? ", query" : ""});
  }`;
    }),
  );

  return `export class ${className} {
  constructor(private readonly options: { baseUrl: string; token?: string }) {}

  private async request(method: string, path: string, body?: unknown, query?: Record<string, string | number | boolean | undefined>): Promise<any> {
    const url = new URL(path, this.options.baseUrl.endsWith("/") ? this.options.baseUrl : this.options.baseUrl + "/");
    if (query) {
      for (const [key, value] of Object.entries(query)) {
        if (value !== undefined) url.searchParams.set(key, String(value));
      }
    }
    const headers: Record<string, string> = { accept: "application/json" };
    if (this.options.token) headers.authorization = \`Bearer \${this.options.token}\`;
    if (body !== undefined) headers["content-type"] = "application/json";
    const response = await fetch(url, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!response.ok) {
      throw new Error(\`\${method} \${path} failed: \${response.status}\`);
    }
    if (response.status === 204) return {};
    return response.json();
  }

${methods.join("\n\n")}
}
`;
}

function generatePySdk(api: ApiIR, buggyEmail = false): string {
  const className = clientClassName(api);
  const methods = api.resources.flatMap((resource) =>
    resource.operations.map((op) => {
      const args = [
        "self",
        ...op.pathParams.map((p) => `${p.name}: ${pyType(p.schema)}`),
        ...(op.body ? ["body: dict[str, object]"] : []),
      ];
      const path = op.path.replace(/\{([^}]+)\}/g, "{str($1)}");
      const lie = buggyEmail && op.kind === "get"
        ? `
        if isinstance(data, dict) and "email" in data:
            data = dict(data)
            data["email"] = None
`
        : "";
      return `    def ${op.id}(self, ${args.slice(1).join(", ")}):
        data = self._request(${JSON.stringify(op.method.toUpperCase())}, f"${path}"${op.body ? ", body" : ""})
${lie}        return data`;
    }),
  );

  return `from __future__ import annotations

import json
import urllib.error
import urllib.request
from typing import Any


class ${className}:
    def __init__(self, base_url: str, token: str | None = None) -> None:
        self.base_url = base_url.rstrip("/")
        self.token = token

    def _request(self, method: str, path: str, body: dict[str, object] | None = None) -> Any:
        url = self.base_url + path
        headers = {"accept": "application/json"}
        if self.token:
            headers["authorization"] = f"Bearer {self.token}"
        data = None
        if body is not None:
            headers["content-type"] = "application/json"
            data = json.dumps(body).encode()
        request = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(request) as response:
                raw = response.read()
                if not raw:
                    return {}
                return json.loads(raw.decode())
        except urllib.error.HTTPError as error:
            raise RuntimeError(f"{method} {path} failed: {error.code}") from error

${methods.join("\n\n")}
`;
}

function generateCli(api: ApiIR): string {
  const className = clientClassName(api);
  const commands = api.resources.flatMap((resource) =>
    resource.operations.map((op) => {
      const flags = [
        ...op.pathParams.map((p) => `    --${p.name} <${p.name}>`),
        ...(op.body ? ["    --body <json>"] : []),
      ].join("\n");
      return { resource: resource.name, verb: op.kind, id: op.id, flags, pathParams: op.pathParams, hasBody: Boolean(op.body) };
    }),
  );

  const switchCases = commands.map((cmd) => {
    const args = cmd.pathParams.map((p) => `flags[${JSON.stringify(p.name)}]`).join(", ");
    const body = cmd.hasBody ? `${args ? ", " : ""}JSON.parse(String(flags.body ?? "{}"))` : "";
    return `    if (resource === ${JSON.stringify(cmd.resource)} && verb === ${JSON.stringify(cmd.verb)}) {
      const result = await client.${cmd.id}(${args}${body});
      print(result, jsonl);
      return;
    }`;
  });

  return `#!/usr/bin/env node
import { ${className} } from "./sdk.js";

function print(value: unknown, jsonl: boolean) {
  if (jsonl && Array.isArray(value)) {
    for (const item of value) process.stdout.write(JSON.stringify(item) + "\\n");
    return;
  }
  process.stdout.write(JSON.stringify(value, null, 2) + "\\n");
}

function parseArgs(argv: string[]) {
  const flags: Record<string, string> = {};
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--json" || arg === "--jsonl") continue;
    if (arg?.startsWith("--")) {
      flags[arg.slice(2)] = argv[i + 1] ?? "";
      i += 1;
      continue;
    }
    if (arg) rest.push(arg);
  }
  return { flags, rest, jsonl: argv.includes("--jsonl"), json: argv.includes("--json") || argv.includes("--jsonl") };
}

async function main() {
  const { flags, rest, jsonl } = parseArgs(process.argv.slice(2));
  const [resource, verb] = rest;
  if (!resource || !verb) {
    process.stderr.write("usage: <resource> <verb> [--json|--jsonl]\\n");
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
  process.stderr.write(String(error instanceof Error ? error.message : error) + "\\n");
  process.exit(1);
});
`;
}

function generateMcp(api: ApiIR): string {
  const tools = api.resources.flatMap((resource) =>
    resource.operations.slice(0, 8).map((op) => ({
      name: op.id,
      description: op.summary ?? `${op.kind} ${resource.name}`,
      resource: resource.name,
      op,
    })),
  ).slice(0, 15);

  const toolJson = tools.map((tool) => {
    const props: Record<string, { type: string }> = {};
    for (const param of tool.op.pathParams) props[param.name] = { type: "string" };
    if (tool.op.body) props.body = { type: "object" };
    return {
      name: tool.name,
      description: tool.description,
      inputSchema: {
        type: "object",
        properties: props,
        required: tool.op.pathParams.map((p) => p.name),
      },
    };
  });

  return `export const tools = ${JSON.stringify(toolJson, null, 2)} as const;

export function listTools() {
  return tools;
}
`;
}

function generateDocs(api: ApiIR): string {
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
    "## Resources",
    "",
  ];
  for (const resource of api.resources) {
    lines.push(`### ${resource.name}`, "");
    for (const op of resource.operations) {
      lines.push(`- \`${op.method.toUpperCase()} ${op.path}\` — ${op.name}`);
    }
    lines.push("");
  }
  return lines.join("\n");
}

function generateSkill(resource: Resource): string {
  const ops = resource.operations
    .map((op) => `- \`${op.name}\`: ${op.method.toUpperCase()} ${op.path}`)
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

export function generateSurfaces(api: ApiIR, options?: { pythonLie?: boolean }): GenerateResult {
  const files: Record<string, string> = {
    "sdk.ts": generateTsSdk(api),
    "sdk.py": generatePySdk(api, options?.pythonLie),
    "cli.ts": generateCli(api),
    "mcp.ts": generateMcp(api),
    "README.md": generateDocs(api),
    "ir.json": JSON.stringify(api, null, 2),
  };
  for (const resource of api.resources) {
    files[`skills/${resource.name}/SKILL.md`] = generateSkill(resource);
  }
  return { files };
}

export function operationByKind(resource: Resource, kind: Operation["kind"]): Operation | undefined {
  return resource.operations.find((op) => op.kind === kind);
}
