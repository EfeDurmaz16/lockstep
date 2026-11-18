import { parseYaml } from "./source/yaml.js";
import { HTTP_METHODS } from "./ir.js";

export const OPENAPI_INVENTORY_VERSION = 1;

export interface SpecInventory {
  openapi_version: string;
  paths: number;
  operations: number;
  schemas: number;
  parameters: number;
  responses: number;
  header_params: number;
  cookie_params: number;
  query_params: number;
  path_params: number;
  auth_schemes: string[];
  local_refs: number;
  file_refs: number;
  remote_refs: number;
  oneOf: number;
  anyOf: number;
  allOf: number;
  discriminator: number;
  nullable: number;
  enums: number;
  webhooks: number;
  callbacks: number;
  servers: number;
  content_types: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseDoc(text: string): unknown {
  return text.trimStart().startsWith("{") ? JSON.parse(text) : parseYaml(text);
}

/** Inventory structural OpenAPI features without adding timestamps or source paths. */
export function inventorySpec(text: string): SpecInventory {
  const doc = parseDoc(text);
  const root = isRecord(doc) ? doc : {};
  const paths = isRecord(root.paths) ? root.paths : {};
  const components = isRecord(root.components) ? root.components : {};
  const schemas = isRecord(components.schemas)
    ? components.schemas
    : isRecord(root.definitions)
      ? root.definitions
      : {};
  const security = isRecord(components.securitySchemes)
    ? components.securitySchemes
    : isRecord(root.securityDefinitions)
      ? root.securityDefinitions
      : {};
  const inventory: SpecInventory = {
    openapi_version: typeof root.openapi === "string" ? root.openapi : typeof root.swagger === "string" ? root.swagger : "unknown",
    paths: Object.keys(paths).length,
    operations: 0,
    schemas: Object.keys(schemas).length,
    parameters: 0,
    responses: 0,
    header_params: 0,
    cookie_params: 0,
    query_params: 0,
    path_params: 0,
    auth_schemes: [],
    local_refs: 0,
    file_refs: 0,
    remote_refs: 0,
    oneOf: 0,
    anyOf: 0,
    allOf: 0,
    discriminator: 0,
    nullable: 0,
    enums: 0,
    webhooks: isRecord(root.webhooks) ? Object.keys(root.webhooks).length : 0,
    callbacks: 0,
    servers: Array.isArray(root.servers) ? root.servers.length : root.host ? 1 : 0,
    content_types: [],
  };
  for (const [name, scheme] of Object.entries(security)) {
    if (!isRecord(scheme)) continue;
    const type = typeof scheme.type === "string" ? scheme.type : "unknown";
    const location = typeof scheme.in === "string" ? scheme.in : "";
    inventory.auth_schemes.push(location ? `${name}:${type}:${location}` : `${name}:${type}`);
  }
  inventory.auth_schemes.sort();

  const contentTypes = new Set<string>();
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    if (!isRecord(node)) return;
    if (typeof node.$ref === "string") {
      if (node.$ref.startsWith("#")) inventory.local_refs += 1;
      else if (/^https?:\/\//i.test(node.$ref)) inventory.remote_refs += 1;
      else inventory.file_refs += 1;
    }
    if (Array.isArray(node.oneOf)) inventory.oneOf += 1;
    if (Array.isArray(node.anyOf)) inventory.anyOf += 1;
    if (Array.isArray(node.allOf)) inventory.allOf += 1;
    if (node.discriminator || isRecord(node.discriminator)) inventory.discriminator += 1;
    if (node.nullable === true) inventory.nullable += 1;
    if (Array.isArray(node.enum)) inventory.enums += 1;
    if (isRecord(node.callbacks)) inventory.callbacks += Object.keys(node.callbacks).length;
    if (isRecord(node.content)) {
      for (const type of Object.keys(node.content)) contentTypes.add(type);
    }
    if (typeof node.in === "string" && typeof node.name === "string") {
      const scheme = typeof node.type === "string" ? node.type : "";
      if (scheme === "apiKey" || scheme === "http" || scheme === "oauth2" || scheme === "openIdConnect") {
        return;
      }
      inventory.parameters += 1;
      if (node.in === "header") inventory.header_params += 1;
      if (node.in === "cookie") inventory.cookie_params += 1;
      if (node.in === "query") inventory.query_params += 1;
      if (node.in === "path") inventory.path_params += 1;
    }
    if (isRecord(node.responses)) inventory.responses += Object.keys(node.responses).length;
    for (const value of Object.values(node)) walk(value);
  };
  for (const item of Object.values(paths)) {
    if (!isRecord(item)) continue;
    for (const method of HTTP_METHODS) {
      if (isRecord(item[method])) inventory.operations += 1;
    }
    walk(item);
  }
  walk(components);
  walk(root.webhooks);
  inventory.content_types = [...contentTypes].sort();
  return inventory;
}
