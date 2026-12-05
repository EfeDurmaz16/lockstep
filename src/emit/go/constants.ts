/**
 * The one generated file of the vendored Go runtime: constants.go, the kit's
 * KitConstants as a typed `runtime.Constants` literal (design-pr6 4.1 and
 * 5.9; the shape of the repo fixture runtime/go/internal/runtime/constants.go).
 *
 * The literal is built from the KitConstants data by a table of the Go types
 * (GO_CONSTANTS below mirrors runtime/go/internal/runtime/contract.go, key for
 * key). A key the table does not know throws, so a KitConstants field added
 * without a Go field fails here, not in a kit. Pure.
 */
import { code, indent, lines, SourceFile, type Code, type Part } from "../../codegen/file.js";
import { goKeyed, goString } from "../../codegen/writers/go.js";
import type { KitConstants } from "../contract.js";
import type { JsonValue } from "../../source/json.js";
import { GO_RUNTIME_DIR, type GoKit } from "./kit.js";

type GoSchema =
  | { readonly kind: "string" | "int" | "float" | "bool" | "placement" | "kind" }
  | { readonly kind: "slice"; readonly type: string; readonly elem: GoSchema }
  | { readonly kind: "map"; readonly type: string; readonly key: "string" | "kind"; readonly elem: GoSchema }
  | { readonly kind: "struct"; readonly type: string; readonly pointer?: boolean; readonly fields: readonly (readonly [string, string, GoSchema])[] };

const STRING = { kind: "string" } as const;
const INT = { kind: "int" } as const;
const FLOAT = { kind: "float" } as const;
const BOOL = { kind: "bool" } as const;
const STRINGS: GoSchema = { kind: "slice", type: "[]string", elem: STRING };
const DIALECT: GoSchema = {
  kind: "struct", type: "StreamDialect", fields: [
    ["sentinel", "Sentinel", STRING], ["skipEvents", "SkipEvents", STRINGS], ["errorEvent", "ErrorEvent", STRING],
    ["errorCodePath", "ErrorCodePath", STRINGS], ["errorMessagePath", "ErrorMessagePath", STRINGS],
  ],
};
const PLACEMENT = { kind: "placement" } as const;

const CONTRACT: GoSchema = {
  kind: "struct", type: "Contract", fields: [
    ["schema", "Schema", STRING],
    ["retry", "Retry", {
      kind: "struct", type: "RetryContract", fields: [
        ["maxRetries", "MaxRetries", INT], ["initialDelayMs", "InitialDelayMs", INT], ["maxDelayMs", "MaxDelayMs", INT],
        ["jitter", "Jitter", FLOAT], ["statuses", "Statuses", { kind: "slice", type: "[]int", elem: INT }],
        ["minServerStatus", "MinServerStatus", INT], ["retryAfterCapMs", "RetryAfterCapMs", INT],
        ["headers", "Headers", { kind: "struct", type: "RetryHeaders", fields: [["retryAfter", "RetryAfter", STRING], ["retryAfterMs", "RetryAfterMs", STRING], ["shouldRetry", "ShouldRetry", STRING]] }],
        ["attemptHeader", "AttemptHeader", STRING], ["maxTotalDelayMs", "MaxTotalDelayMs", INT],
        ["budget", "Budget", { kind: "struct", type: "RetryBudgetLimit", fields: [["windowMs", "WindowMs", INT], ["maxRetries", "MaxRetries", INT]] }],
      ],
    }],
    ["timeouts", "Timeouts", { kind: "struct", type: "TimeoutContract", fields: [["requestMs", "RequestMs", INT]] }],
    ["idempotency", "Idempotency", { kind: "struct", type: "IdempotencyContract", fields: [["keyPrefix", "KeyPrefix", STRING], ["unsafeMethods", "UnsafeMethods", STRINGS]] }],
    ["requestIdHeaders", "RequestIDs", STRINGS],
    ["platform", "Platform", {
      kind: "struct", type: "PlatformContract", fields: [["suffixes", "Suffixes", {
        kind: "struct", type: "PlatformSuffixes", fields: [
          ["lang", "Lang", STRING], ["packageVersion", "PackageVersion", STRING], ["os", "OS", STRING],
          ["arch", "Arch", STRING], ["runtime", "Runtime", STRING], ["runtimeVersion", "RuntimeVersion", STRING],
        ],
      }]],
    }],
    ["env", "Env", { kind: "struct", type: "EnvContract", fields: [["logSuffix", "LogSuffix", STRING]] }],
    ["deprecation", "Deprecation", { kind: "struct", type: "DeprecationContract", fields: [["headers", "Headers", STRINGS]] }],
    ["redact", "Redact", { kind: "struct", type: "RedactContract", fields: [["headers", "Headers", STRINGS], ["queryNamePattern", "QueryNamePattern", STRING], ["bodyKeyPattern", "BodyKeyPattern", STRING]] }],
    ["streamDialects", "StreamDialects", { kind: "map", type: "map[string]StreamDialect", key: "string", elem: DIALECT }],
    ["errors", "Errors", {
      kind: "struct", type: "ErrorContract", fields: [
        ["byStatus", "ByStatus", { kind: "map", type: "map[string]ErrorKind", key: "string", elem: { kind: "kind" } }],
        ["names", "Names", { kind: "map", type: "map[ErrorKind]map[string]string", key: "kind", elem: { kind: "map", type: "map[string]string", key: "string", elem: STRING } }],
      ],
    }],
    ["webhooks", "Webhooks", { kind: "struct", type: "WebhookContract", fields: [["toleranceS", "ToleranceS", INT]] }],
  ],
};

/** runtime.Constants, key for key (contract.go). */
export const GO_CONSTANTS: GoSchema = {
  kind: "struct", type: "Constants", fields: [
    ["product", "Product", STRING], ["slug", "Slug", STRING], ["version", "Version", STRING], ["runtimeVersion", "RuntimeVersion", STRING],
    ["baseUrl", "BaseURL", STRING], ["baseUrlEnv", "BaseURLEnv", STRING], ["credentialEnv", "CredentialEnv", STRING],
    ["extraCredentialEnv", "ExtraCredentialEnv", { kind: "map", type: "map[string]string", key: "string", elem: STRING }],
    ["logEnv", "LogEnv", STRING], ["userAgent", "UserAgent", STRING], ["platformHeaderPrefix", "PlatformHeaderPrefix", STRING],
    ["requestIdHeaders", "RequestIDHeaders", STRINGS],
    ["apiVersion", "APIVersion", { kind: "struct", type: "APIVersion", pointer: true, fields: [["header", "Header", STRING], ["value", "Value", STRING]] }],
    ["authSchemes", "AuthSchemes", { kind: "slice", type: "[]AuthScheme", elem: { kind: "struct", type: "AuthScheme", fields: [["id", "ID", STRING], ["placement", "Placement", PLACEMENT], ["env", "Env", STRING]] } }],
    ["authFallback", "AuthFallback", { kind: "struct", type: "AuthFallback", pointer: true, fields: [["placement", "Placement", PLACEMENT], ["env", "Env", STRING]] }],
    ["defaultAuth", "DefaultAuth", { kind: "slice", type: "[][]string", elem: STRINGS }],
    ["authRequired", "AuthRequired", BOOL],
    ["oauth", "OAuth", {
      kind: "struct", type: "OAuthSettings", pointer: true, fields: [
        ["tokenUrl", "TokenURL", STRING], ["scopes", "Scopes", STRINGS], ["clientIdEnv", "ClientIDEnv", STRING], ["clientSecretEnv", "ClientSecretEnv", STRING],
      ],
    }],
    ["streamDialect", "StreamDialect", DIALECT],
    ["errorDocUrl", "ErrorDocURL", STRING],
    ["contract", "Contract", CONTRACT],
  ],
};

const INLINE = 100;

function scalarText(schema: GoSchema, value: JsonValue, at: string): string {
  switch (schema.kind) {
    case "string": case "kind":
      if (typeof value !== "string") throw new Error(`go constants: ${at} must be a string`);
      return goString(value);
    case "int":
      if (typeof value !== "number" || !Number.isInteger(value)) throw new Error(`go constants: ${at} must be an integer`);
      return String(value);
    case "float":
      if (typeof value !== "number") throw new Error(`go constants: ${at} must be a number`);
      return String(value);
    case "bool":
      if (typeof value !== "boolean") throw new Error(`go constants: ${at} must be true or false`);
      return String(value);
    default:
      throw new Error(`go constants: ${at} is not a scalar`);
  }
}

/** A short composite on one line when it holds only scalars; else multi-line through goKeyed. */
function literal(schema: GoSchema, value: JsonValue, at: string, elide: boolean): Part {
  switch (schema.kind) {
    case "placement": {
      if (value === "bearer" || value === "basic") return `Placement{Kind: ${goString(value)}}`;
      if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`go constants: ${at} is not a placement`);
      const [[kind, name] = []] = Object.entries(value);
      if (typeof name !== "string") throw new Error(`go constants: ${at} is not a placement`);
      return `Placement{Kind: ${goString(kind!)}, Name: ${goString(name)}}`;
    }
    case "slice": {
      if (!Array.isArray(value)) throw new Error(`go constants: ${at} must be a list`);
      const items = value.map((item, position) => literal(schema.elem, item, `${at}[${position}]`, true));
      const head = elide ? "" : schema.type;
      if (items.every((item) => typeof item === "string")) {
        const inline = `${head}{${items.join(", ")}}`;
        if (inline.length <= INLINE) return inline;
      }
      return code`${head}{\n${indent(lines(items.map((item) => code`${item},`)))}\n}`;
    }
    case "map": {
      if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`go constants: ${at} must be an object`);
      const keys = Object.keys(value).sort();
      const head = elide ? "" : schema.type;
      const rows = keys.map((key) => ({ key: goString(key), value: literal(schema.elem, value[key]!, `${at}.${key}`, true) }));
      if (rows.every((row) => typeof row.value === "string")) {
        const inline = `${head}{${rows.map((row) => `${row.key}: ${row.value as string}`).join(", ")}}`;
        if (inline.length <= INLINE) return inline;
      }
      return goKeyed(head, rows);
    }
    case "struct": {
      if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`go constants: ${at} must be an object`);
      const known = new Set(schema.fields.map(([key]) => key));
      const unknown = Object.keys(value).filter((key) => !known.has(key) && value[key] !== undefined);
      if (unknown.length) throw new Error(`go constants: ${at} has ${unknown.join(", ")}, which runtime.${schema.type} does not declare`);
      const rows = schema.fields.flatMap(([key, field, inner]) => {
        const item = value[key];
        if (item === undefined) return [];
        return [{ key: field, value: literal(inner, item, `${at}.${key}`, false) }];
      });
      const head = `${schema.pointer ? "&" : ""}${elide && !schema.pointer ? "" : schema.type}`;
      if (rows.every((row) => typeof row.value === "string")) {
        const inline = `${head}{${rows.map((row) => `${row.key}: ${row.value as string}`).join(", ")}}`;
        if (inline.length <= INLINE) return inline;
      }
      return goKeyed(head, rows);
    }
    default:
      return scalarText(schema, value, at);
  }
}

/** The `var KitConstants = Constants{...}` declaration. */
export function constantsLiteral(constants: KitConstants): Code {
  const data = JSON.parse(JSON.stringify(constants)) as JsonValue;
  return code`var KitConstants = ${literal(GO_CONSTANTS, data, "constants", false)}`;
}

/** constants.go for the vendored runtime package. */
export function constantsFile(kit: GoKit): SourceFile {
  const file = new SourceFile({ path: `${GO_RUNTIME_DIR}/constants.go`, module: `${GO_RUNTIME_DIR}/constants`, writer: kit.writer, pkg: "runtime" });
  file.add([
    `// KitConstants are this kit's constants: its identity, environment variable\n`,
    `// names, auth schemes and the runtime contract it was generated with. The\n`,
    `// kit's root package passes them to [New].\n`,
    constantsLiteral(kit.ctx.constants),
  ]);
  return file;
}
