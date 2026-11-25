/**
 * Name the format of an input before the parser sees it.
 *
 * Lockstep reads OpenAPI 3.x, Swagger 2.0 and GraphQL SDL. Everything else used to
 * reach the YAML parser and fail with a parser message ("Implicit keys need to be on a
 * single line") or with "is not an OpenAPI document", which reads as a broken spec
 * rather than a different format. The sniffer looks at the text (and, for a URL, the
 * response content type), names what it saw, and the caller refuses with a message
 * that says what to do next.
 *
 * The sniffer only refuses formats it positively recognizes. Anything it cannot place
 * goes on to the parser, which keeps the final word on what an OpenAPI document is.
 */

export type SpecFormatId =
  | "openapi"
  | "swagger"
  | "graphql-sdl"
  | "html"
  | "xml"
  | "wsdl"
  | "protobuf"
  | "asyncapi"
  | "postman"
  | "har"
  | "graphql-introspection"
  | "json-schema"
  | "swagger-1"
  | "raml"
  | "api-blueprint"
  | "insomnia"
  | "binary"
  | "empty"
  | "unknown";

export interface SpecSniff {
  format: SpecFormatId;
  /** Human name of the format, with a version when the document states one. */
  label: string;
  /** True when Lockstep's parsers read this format, or when the sniffer cannot tell. */
  readable: boolean;
  version?: string;
  /** What the sniffer saw, quoted in the refusal so the reader can check it. */
  evidence: string;
  /** For HTML: links on the page that look like an OpenAPI or Swagger document. */
  links?: string[];
}

export interface SniffHints {
  /** File path or URL. Only the extension is read. */
  path?: string;
  /** HTTP response content type, when the text came from a URL. */
  contentType?: string;
}

const READABLE = new Set<SpecFormatId>(["openapi", "swagger", "graphql-sdl", "unknown"]);

function result(format: SpecFormatId, label: string, evidence: string, extra?: Partial<SpecSniff>): SpecSniff {
  return { format, label, readable: READABLE.has(format), evidence, ...extra };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function extensionOf(path?: string): string {
  if (!path) return "";
  const clean = path.replace(/[?#].*$/, "");
  const match = /\.([A-Za-z0-9]+)$/.exec(clean);
  return match ? match[1]!.toLowerCase() : "";
}

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function looksBinary(text: string): boolean {
  const sample = text.slice(0, 4096);
  if (!sample.length) return false;
  let control = 0;
  for (let i = 0; i < sample.length; i += 1) {
    const code = sample.charCodeAt(i);
    if (code === 0) return true;
    if (code < 9 || (code > 13 && code < 32)) control += 1;
  }
  return control / sample.length > 0.1;
}

/** Spec-looking links on an HTML page: Redoc spec-url, Swagger UI url, plain hrefs. */
export function specLinksInHtml(html: string, baseUrl?: string): string[] {
  const found: string[] = [];
  const add = (raw: string | undefined) => {
    if (!raw) return;
    const value = raw.trim().replace(/&amp;/g, "&");
    if (!value || value.startsWith("#") || /^(?:javascript|data|mailto):/i.test(value)) return;
    let resolved = value;
    if (baseUrl) {
      try {
        resolved = new URL(value, baseUrl).toString();
      } catch {
        return;
      }
    }
    if (!found.includes(resolved)) found.push(resolved);
  };
  for (const match of html.matchAll(/\bspec-url\s*=\s*["']([^"']+)["']/gi)) add(match[1]);
  for (const match of html.matchAll(/\b(?:url|specUrl|spec_url|configUrl)\s*:\s*["']([^"']+\.(?:json|ya?ml)(?:\?[^"']*)?)["']/g)) add(match[1]);
  for (const match of html.matchAll(/\b(?:href|src|data-url|data-spec-url)\s*=\s*["']([^"']+)["']/gi)) {
    const value = match[1] ?? "";
    if (/(?:openapi|swagger|api-docs|spec)[^"'/]*\.(?:json|ya?ml)(?:\?|$)/i.test(value) || /\/(?:openapi|swagger)(?:\.json|\.ya?ml)?(?:\?|$)/i.test(value) || /\/v\d+\/api-docs(?:\?|$)/i.test(value)) {
      add(value);
    }
  }
  return found.slice(0, 5);
}

/** Top-level YAML keys, read line by line without parsing the document. */
function yamlTopLevel(text: string): Map<string, string> {
  const keys = new Map<string, string>();
  const lines = text.split(/\r?\n/);
  for (const line of lines) {
    if (!line || line.startsWith("#") || line.startsWith(" ") || line.startsWith("\t") || line.startsWith("-")) continue;
    if (line.startsWith("---") || line.startsWith("...")) continue;
    const match = /^(?:"([^"]+)"|'([^']+)'|([A-Za-z_$][\w$.-]*))\s*:(?:\s+(.*))?$/.exec(line);
    if (!match) continue;
    const key = match[1] ?? match[2] ?? match[3] ?? "";
    const value = (match[4] ?? "").replace(/\s+#.*$/, "").trim().replace(/^["']|["']$/g, "");
    if (!keys.has(key)) keys.set(key, value);
  }
  return keys;
}

function sniffJson(doc: unknown): SpecSniff | undefined {
  if (Array.isArray(doc)) return undefined;
  if (!isRecord(doc)) return undefined;
  if (typeof doc.openapi === "string") return result("openapi", `OpenAPI ${doc.openapi}`, `top-level "openapi": "${doc.openapi}"`, { version: doc.openapi });
  if (typeof doc.swagger === "string") {
    if (doc.swagger.startsWith("1.")) return result("swagger-1", `Swagger ${doc.swagger} document`, `top-level "swagger": "${doc.swagger}"`, { version: doc.swagger });
    return result("swagger", `Swagger ${doc.swagger}`, `top-level "swagger": "${doc.swagger}"`, { version: doc.swagger });
  }
  if (typeof doc.swaggerVersion === "string") {
    return result("swagger-1", `Swagger ${doc.swaggerVersion} document`, `top-level "swaggerVersion": "${doc.swaggerVersion}"`, { version: doc.swaggerVersion });
  }
  if (typeof doc.asyncapi === "string") return result("asyncapi", `AsyncAPI ${doc.asyncapi} document`, `top-level "asyncapi": "${doc.asyncapi}"`, { version: doc.asyncapi });
  const info = isRecord(doc.info) ? doc.info : undefined;
  const schema = typeof info?.schema === "string" ? info.schema : "";
  if (typeof info?._postman_id === "string" || /getpostman\.com/i.test(schema)) {
    const version = /collection\/v(\d+(?:\.\d+)*)/.exec(schema)?.[1];
    return result("postman", `Postman collection${version ? ` v${version}` : ""}`, schema ? `info.schema ${schema}` : "info._postman_id", { version });
  }
  if (Array.isArray(doc.requests) && Array.isArray(doc.order) && typeof doc.name === "string") {
    return result("postman", "Postman collection v1", "top-level requests and order arrays", { version: "1" });
  }
  const log = isRecord(doc.log) ? doc.log : undefined;
  if (log && Array.isArray(log.entries)) {
    const version = typeof log.version === "string" ? log.version : undefined;
    return result("har", `HAR${version ? ` ${version}` : ""} traffic recording`, `log.entries with ${log.entries.length} request${log.entries.length === 1 ? "" : "s"}`, { version });
  }
  const data = isRecord(doc.data) ? doc.data : undefined;
  if (isRecord(doc.__schema) || isRecord(data?.__schema)) {
    return result("graphql-introspection", "GraphQL introspection result", isRecord(doc.__schema) ? "top-level __schema" : "data.__schema");
  }
  if (doc._type === "export" && doc.__export_format !== undefined) {
    return result("insomnia", "Insomnia export", `_type "export", __export_format ${String(doc.__export_format)}`);
  }
  if (isRecord(doc.paths) || isRecord(doc.webhooks)) return undefined;
  if (typeof doc.$schema === "string" && /json-schema\.org/i.test(doc.$schema)) {
    return result("json-schema", "JSON Schema document", `$schema ${doc.$schema}`);
  }
  return undefined;
}

function sniffYaml(keys: Map<string, string>): SpecSniff | "paths" | undefined {
  const openapi = keys.get("openapi");
  if (openapi !== undefined) return result("openapi", `OpenAPI ${openapi}`, `top-level openapi: ${openapi}`, { version: openapi || undefined });
  const swagger = keys.get("swagger");
  if (swagger !== undefined) {
    if (swagger.startsWith("1.")) return result("swagger-1", `Swagger ${swagger} document`, `top-level swagger: ${swagger}`, { version: swagger });
    return result("swagger", `Swagger ${swagger}`, `top-level swagger: ${swagger}`, { version: swagger || undefined });
  }
  const asyncapi = keys.get("asyncapi");
  if (asyncapi !== undefined) return result("asyncapi", `AsyncAPI ${asyncapi} document`, `top-level asyncapi: ${asyncapi}`, { version: asyncapi || undefined });
  if (keys.has("paths") || keys.has("webhooks")) return "paths";
  if (keys.get("_type") === "export" && keys.has("__export_format")) {
    return result("insomnia", "Insomnia export", `_type: export, __export_format: ${keys.get("__export_format")}`);
  }
  return undefined;
}

const SDL_DEFINITION = /^\s*(?:extend\s+)?(?:schema|type|interface|enum|union|input|scalar|directive)\b[^\n]*$/m;
const SDL_ROOT = /^\s*(?:extend\s+)?(?:type\s+(?:Query|Mutation|Subscription)\b|schema\s*(?:@[^{]*)?\{)/m;

function sniffText(text: string, ext: string): SpecSniff | undefined {
  const head = text.slice(0, 2048);
  if (/^#%RAML\s*([\d.]+)?/.test(head)) {
    const version = /^#%RAML\s*([\d.]+)/.exec(head)?.[1];
    return result("raml", `RAML${version ? ` ${version}` : ""} document`, `first line ${head.split(/\r?\n/)[0]}`, { version });
  }
  if (/^FORMAT:\s*1A\b/m.test(head) || ext === "apib") {
    return result("api-blueprint", "API Blueprint document", ext === "apib" ? "file extension .apib" : "FORMAT: 1A header");
  }
  // Anchored at column 0: an OpenAPI description can quote a .proto file indented.
  const syntax = /^(?:syntax\s*=\s*["'](proto[23])["']|edition\s*=\s*["'](\d+)["'])\s*;/m.exec(text);
  if (syntax || ext === "proto" || (/^package\s+[\w.]+\s*;/m.test(text) && /^(?:message|service)\s+\w+\s*\{/m.test(text))) {
    const version = syntax?.[1] ?? (syntax?.[2] ? `edition ${syntax[2]}` : undefined);
    return result(
      "protobuf",
      `Protocol Buffers file${version ? ` (${version})` : ""}`,
      syntax ? syntax[0].trim() : ext === "proto" ? "file extension .proto" : "package and message or service declarations",
      { version },
    );
  }
  return undefined;
}

/**
 * A sniff and, when naming the format took a JSON read of the whole text, the value that read gave.
 * `json` is set only where `parseSpecText` would give an equal value (an object, no byte order mark), so
 * the loader can take it instead of parsing a multi-megabyte spec a second time.
 */
export interface SniffedSpec {
  sniff: SpecSniff;
  json?: unknown;
}

/**
 * Name the format of `text`. Cheap: JSON is parsed natively, YAML is scanned line by
 * line for top-level keys, and nothing else is parsed.
 */
export function sniffSpecFormat(rawText: string, hints: SniffHints = {}): SpecSniff {
  return sniffSpec(rawText, hints).sniff;
}

/** sniffSpecFormat, keeping the JSON value it read on the way. */
export function sniffSpec(rawText: string, hints: SniffHints = {}): SniffedSpec {
  const kept: { json?: unknown } = {};
  const sniff = sniffWith(rawText, hints, kept);
  return "json" in kept ? { sniff, json: kept.json } : { sniff };
}

function sniffWith(rawText: string, hints: SniffHints, kept: { json?: unknown }): SpecSniff {
  const text = stripBom(rawText);
  const ext = extensionOf(hints.path);
  const contentType = (hints.contentType ?? "").toLowerCase();
  const trimmed = text.trimStart();
  if (!trimmed.trim()) return result("empty", "an empty file", text.length ? "only whitespace" : "0 bytes");
  if (looksBinary(text)) return result("binary", "a binary file", "NUL or control bytes in the first 4 KB");

  const lead = trimmed.slice(0, 1024).toLowerCase();
  // Markup only when the text opens with a tag: a YAML description may mention <body>.
  const markupHtml = lead.startsWith("<") && (lead.startsWith("<!doctype html") || /<(?:html|head|body)[\s>]/.test(lead));
  // A mislabeled server (YAML sent as text/html) is judged by its bytes.
  if (markupHtml || (contentType.includes("text/html") && lead.startsWith("<"))) {
    return result(
      "html",
      "an HTML page",
      contentType.includes("text/html") ? `content-type ${hints.contentType}` : `starts with ${JSON.stringify(trimmed.slice(0, 15))}`,
      { links: specLinksInHtml(text, hints.path && /^https?:\/\//i.test(hints.path) ? hints.path : undefined) },
    );
  }
  if (lead.startsWith("<")) {
    if (/<(?:\w+:)?definitions[\s>]/.test(lead) || /wsdl/.test(lead)) return result("wsdl", "WSDL (SOAP) document", "XML with a wsdl definitions root");
    return result("xml", "an XML document", `starts with ${JSON.stringify(trimmed.slice(0, 15))}`);
  }

  // An introspection result saved as .graphql still names itself below.
  if ((ext === "graphql" || ext === "gql" || ext === "graphqls" || ext === "sdl") && !trimmed.startsWith("{")) {
    return result("graphql-sdl", "GraphQL SDL", `file extension .${ext}`);
  }

  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const doc = JSON.parse(text) as unknown;
      // parseSpecText reads the same text with JSON.parse when it opens with "{" and has no byte order mark.
      if (text === rawText && trimmed.startsWith("{")) kept.json = doc;
      return sniffJson(doc) ?? result("unknown", "JSON", "JSON with no format marker Lockstep knows");
    } catch {
      // YAML flow style or broken JSON. The parser reports it.
      return result("unknown", "unparsed text", "starts like JSON but does not parse as JSON");
    }
  }

  // Version keys first: a real spec may quote other formats inside its descriptions.
  const yaml = sniffYaml(yamlTopLevel(text));
  if (yaml === "paths") return result("unknown", "YAML with paths", "top-level paths or webhooks without a version key");
  if (yaml && yaml.format !== "insomnia") return yaml;
  const textual = sniffText(text, ext);
  if (textual) return textual;
  if (yaml) return yaml;
  if (SDL_ROOT.test(text) && SDL_DEFINITION.test(text) && !/^[A-Za-z_][\w-]*\s*:\s/m.test(text)) {
    return result("graphql-sdl", "GraphQL SDL", "a type Query, Mutation, Subscription or schema block");
  }
  return result("unknown", "unrecognized text", "no format marker Lockstep knows");
}

const READS = "Lockstep reads OpenAPI 3.x, Swagger 2.0 and GraphQL SDL.";

/** What to do with each format Lockstep does not read. Plain, tool-agnostic, and true. */
function advice(sniff: SpecSniff): string[] {
  switch (sniff.format) {
    case "html":
      return [
        ...(sniff.links?.length
          ? ["This page links to what looks like a spec:", ...sniff.links.map((link) => `  ${link}`), `Try: lockstep inspect ${sniff.links[0]}`]
          : ["If this is a docs site, find the OpenAPI file it renders from (often /openapi.json, /openapi.yaml, or the url in the Swagger UI or Redoc config) and pass that."]),
      ];
    case "postman":
      return ["A Postman collection lists requests, not a contract.", "Export or convert the collection to OpenAPI 3 (Postman and several open source converters can), then pass the OpenAPI file."];
    case "har":
      return ["HAR is recorded traffic, not a spec. It only shows the calls that were made.", "Turn the recording into an OpenAPI 3 draft with a traffic-to-spec tool, review it, then pass the draft."];
    case "protobuf":
      return ["Protocol Buffers describe gRPC services, not HTTP routes.", "If the service has google.api.http annotations, generate OpenAPI from it (for example grpc-gateway's protoc-gen-openapiv2) and pass that."];
    case "asyncapi":
      return ["AsyncAPI describes event channels, not request and response HTTP calls.", "If the API also has an OpenAPI document, pass that. Inbound webhooks belong in OpenAPI 3.1 webhooks."];
    case "graphql-introspection":
      return ["This is a GraphQL introspection result. Lockstep reads the schema as SDL.", "Print the SDL from it (graphql-js: printSchema(buildClientSchema(result.data))) into schema.graphql and pass that."];
    case "json-schema":
      return ["JSON Schema describes data, not operations.", "Reference it from an OpenAPI document's components and pass the OpenAPI document."];
    case "swagger-1":
      return ["Swagger 1.x is not read. Convert it to Swagger 2.0 or OpenAPI 3 first, then pass the result."];
    case "raml":
      return ["Convert the RAML to OpenAPI 3 first (several open source converters can), then pass the result."];
    case "api-blueprint":
      return ["Convert the API Blueprint to OpenAPI 3 first (several open source converters can), then pass the result."];
    case "insomnia":
      return ["An Insomnia export lists requests, not a contract. Export the design document as OpenAPI from Insomnia, then pass that."];
    case "wsdl":
      return ["WSDL describes SOAP services. Lockstep generates and checks HTTP APIs described in OpenAPI or GraphQL."];
    case "xml":
      return ["Pass the API's OpenAPI document (YAML or JSON) or GraphQL SDL instead."];
    case "binary":
      return ["Pass the text of the API description, not an archive or a compiled descriptor."];
    case "empty":
      return ["Pass a file that contains the API description."];
    default:
      return [];
  }
}

export function unsupportedFormatMessage(source: string, sniff: SpecSniff): string {
  const article = /^(?:an?|the)\s/i.test(sniff.label) ? "" : /^[AEIOU]/i.test(sniff.label) ? "an " : "a ";
  return [
    `${source} is ${article}${sniff.label}, not an API description Lockstep reads (saw ${sniff.evidence}).`,
    READS,
    ...advice(sniff),
  ].join("\n");
}

export class SpecFormatError extends Error {
  readonly sniff: SpecSniff;
  readonly source: string;
  constructor(source: string, sniff: SpecSniff) {
    super(unsupportedFormatMessage(source, sniff));
    this.name = "SpecFormatError";
    this.sniff = sniff;
    this.source = source;
  }
}

/** Sniff, and refuse a format Lockstep does not read. Returns the sniff for readable input. */
export function assertReadableSpec(source: string, text: string, hints: SniffHints = {}): SpecSniff {
  return readableSpec(source, text, hints).sniff;
}

/** assertReadableSpec, keeping the JSON value the sniff read (see SniffedSpec). */
export function readableSpec(source: string, text: string, hints: SniffHints = {}): SniffedSpec {
  const sniffed = sniffSpec(text, { path: hints.path ?? source, contentType: hints.contentType });
  if (!sniffed.sniff.readable) throw new SpecFormatError(source, sniffed.sniff);
  return sniffed;
}
