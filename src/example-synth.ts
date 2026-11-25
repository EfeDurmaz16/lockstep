/**
 * The one place a documented example value comes from. README, the per-resource
 * reference, TSDoc, docstrings, CLI help, llms-full.txt and the migration guide all
 * call this module, so a value a reader copies is the value the checks run.
 *
 * Order of evidence, strongest first: a spec example or default that validates
 * against the field's schema, an enum member, the declared `format`, the field
 * name, then the type. Values are deterministic (no clock, no randomness) and
 * never look like a real credential: a secret-named field gets `your-<name>`.
 */
import type { Operation, Param, Schema } from "./ir.js";
import { declaredArg, resolveSchema } from "./schema.js";
import type { SpecConstraints } from "./graph/values.js";

/** A file upload in an example. Renderers turn it into each language's upload type. */
export class ExampleFile {
  constructor(
    readonly filename: string,
    readonly content: string,
    readonly contentType: string,
  ) {}
}

export interface PropertyHint {
  readonly example?: unknown;
  readonly default?: unknown;
}

/** Spec-authored example material the IR does not carry. Built from the graph by legacyExampleHints (src/graph/legacy.ts). */
export interface ExampleHints {
  /** Whole request-body examples by route, `POST /v1/orders`. Used only when valid. */
  readonly bodies: ReadonlyMap<string, unknown>;
  /** Property examples and defaults by named schema, then property name. */
  readonly properties: ReadonlyMap<string, ReadonlyMap<string, PropertyHint>>;
  /** Object-level `example` on a named schema, used when it is the request body. */
  readonly objects?: ReadonlyMap<string, unknown>;
  /** Pattern, bounds and lengths by route, which the IR drops. Documented requests are conformed to them. */
  readonly constraints?: SpecConstraints;
}

export interface SynthOptions {
  readonly schemas: Record<string, Schema>;
  readonly hints?: ExampleHints;
  /** An id that exists for a referenced noun (`customer` for `customer_id`). */
  readonly idFor?: (noun: string) => string | number | undefined;
  /** The resource the value belongs to, for generic names: `Example order`. */
  readonly subject?: string;
}

export type Scalar = string | number | boolean;

/** A query value: one scalar, or a list for an array parameter. */
export type QueryValue = Scalar | readonly Scalar[];

/** The documented arguments of one call: required inputs only, plus a body. */
export interface ExampleArgs {
  readonly path: ReadonlyArray<{ readonly name: string; readonly value: Scalar }>;
  readonly body?: unknown;
  readonly query: Readonly<Record<string, QueryValue>>;
  readonly headers: Readonly<Record<string, Scalar>>;
  readonly cookies: Readonly<Record<string, Scalar>>;
}

const MAX_DEPTH = 6;
/** Required fields keep the walk going past MAX_DEPTH, up to this. */
const HARD_DEPTH = 16;
const PERSON_NOUNS = new Set(["customer", "user", "person", "contact", "member", "author", "owner", "employee", "candidate", "lead", "recipient", "sender", "student", "patient", "account", "profile", "subscriber", "speaker", "agent", "admin", "guest", "buyer", "seller", "driver", "client"]);
const SALIENT_FIELDS = ["name", "title", "email", "description", "text", "content", "message", "summary", "label", "status", "amount", "quantity"];

export const EXAMPLE_TIMESTAMP = "2026-01-15T09:30:00Z";
export const EXAMPLE_DATE = "2026-01-15";
export const EXAMPLE_UUID = "3fa85f64-5717-4562-b3fc-2c963f66afa6";

interface FieldName {
  readonly raw: string;
  readonly lower: string;
  readonly tokens: readonly string[];
  readonly last: string;
}

export function fieldName(raw: string): FieldName {
  const tokens = raw
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((token) => token.toLowerCase());
  return { raw, lower: raw.toLowerCase(), tokens, last: tokens.at(-1) ?? "" };
}

function has(name: FieldName, ...words: string[]): boolean {
  return words.some((word) => name.tokens.includes(word));
}

function humanize(raw: string): string {
  const words = fieldName(raw).tokens.filter((token) => token !== "id");
  return words.join(" ");
}

function kebab(raw: string): string {
  return fieldName(raw).tokens.join("-") || "value";
}

function nounOf(name: FieldName): string {
  return name.tokens.filter((token) => token !== "id" && token !== "ids").join("_");
}

function isIdName(name: FieldName): boolean {
  return name.last === "id" || name.last === "ids" || /[a-z0-9](Id|ID|Ids|IDs)$/.test(name.raw) || name.lower === "uid";
}

function isSecretName(name: FieldName): boolean {
  if (isIdName(name)) return false;
  if (has(name, "password", "passwd", "passphrase", "secret", "token", "credential", "credentials", "otp", "pin", "signature", "private")) return true;
  if (name.lower === "apikey" || name.lower === "api_key" || (has(name, "api") && has(name, "key"))) return true;
  return name.lower === "key" ? false : name.tokens.join("") === "accesskey";
}

function personSubject(subject: string | undefined): boolean {
  return Boolean(subject && PERSON_NOUNS.has(subject.toLowerCase()));
}

function urlFor(name: FieldName): string {
  if (has(name, "image", "avatar", "logo", "icon", "photo", "picture", "thumbnail", "banner")) return "https://example.com/images/logo.png";
  if (has(name, "webhook", "callback", "notify", "notification", "hook")) return "https://example.com/webhooks";
  if (has(name, "redirect", "return", "success", "cancel")) return "https://example.com/return";
  if (has(name, "repo", "repository", "git")) return "https://github.com/example/example";
  return "https://example.com";
}

function emailFor(name: FieldName): string {
  if (has(name, "to", "recipient", "cc", "bcc", "invitee")) return "grace@example.com";
  if (has(name, "support", "billing", "reply")) return "support@example.com";
  return "ada@example.com";
}

/** A string for a field with no enum, hint or known format. */
function stringFor(name: FieldName, opts: SynthOptions): string {
  if (isSecretName(name)) return `your-${kebab(name.raw)}`;
  if (has(name, "email", "e-mail") || ["from", "to", "cc", "bcc", "sender", "recipient", "reply_to", "replyto"].includes(name.lower)) return emailFor(name);
  if (isIdName(name)) {
    const noun = nounOf(name);
    const existing = noun ? opts.idFor?.(noun) : undefined;
    if (existing !== undefined) return String(existing);
    return `${noun || "item"}_123`;
  }
  if (has(name, "url", "uri", "link", "href", "website", "homepage", "endpoint", "site")) return urlFor(name);
  if (has(name, "phone", "mobile", "tel", "telephone", "fax", "sms", "msisdn")) return "+14155550123";
  if (has(name, "first", "given", "forename") && has(name, "name")) return "Ada";
  if (has(name, "last", "family", "surname") && (has(name, "name") || name.lower === "surname")) return "Lovelace";
  if (has(name, "username", "handle", "login", "nickname", "screen") || (has(name, "user") && has(name, "name"))) return "ada";
  if (has(name, "company", "organization", "organisation", "org", "business", "employer", "merchant", "vendor")) return "Example Inc.";
  if (has(name, "name") || name.lower === "fullname" || name.lower === "displayname") {
    const prefix = name.tokens.filter((token) => token !== "name");
    if (has(name, "full", "display", "legal", "contact", "person", "customer", "author", "owner", "member", "billing", "shipping") || (!prefix.length && personSubject(opts.subject))) {
      return "Ada Lovelace";
    }
    if (has(name, "file")) return "report.pdf";
    const noun = prefix.length ? prefix.join(" ") : opts.subject?.replace(/[_-]+/g, " ");
    return noun ? `Example ${noun}` : "Example";
  }
  if (has(name, "title", "headline")) return "Getting started";
  if (name.lower === "subject") return "Welcome aboard";
  if (has(name, "description", "summary", "about", "bio", "details", "overview", "caption")) return "A short description.";
  if (has(name, "note", "notes", "comment", "memo", "reason", "instructions", "remark")) return "Example note.";
  if (has(name, "html")) return "<p>Hello, world!</p>";
  if (has(name, "markdown")) return "# Hello, world!";
  if (has(name, "prompt", "text", "message", "content", "body", "input", "question", "utterance", "transcript")) return "Hello, world!";
  if (has(name, "query", "search", "q", "keyword", "keywords", "term")) return "example";
  if (has(name, "currency")) return "USD";
  if (has(name, "country")) return "US";
  if (has(name, "locale")) return "en-US";
  if (has(name, "language", "lang")) return "en";
  if (has(name, "timezone", "tz") || (has(name, "time") && has(name, "zone"))) return "UTC";
  if (has(name, "line2") || (has(name, "address", "line") && has(name, "2"))) return "Suite 100";
  if (has(name, "address", "street", "line1")) return "123 Market Street";
  if (has(name, "city", "town", "locality")) return "San Francisco";
  if (has(name, "province", "region")) return "CA";
  if (has(name, "postal", "zip", "zipcode", "postcode")) return "94105";
  if (has(name, "ip")) return "192.0.2.10";
  if (has(name, "domain", "hostname", "host")) return "example.com";
  if (has(name, "filename") || (has(name, "file") && has(name, "name"))) return "report.pdf";
  if (has(name, "path", "filepath", "directory", "dir", "folder")) return "/docs/getting-started";
  if (has(name, "mime", "mimetype") || (has(name, "content", "media") && has(name, "type"))) return "application/json";
  if (has(name, "color", "colour")) return "#3366FF";
  if (has(name, "slug")) return "getting-started";
  if (has(name, "sku")) return "SKU-1001";
  if (has(name, "carrier")) return "UPS";
  if (has(name, "tracking")) return "1Z999AA10123456784";
  if (has(name, "coupon", "promo", "discount", "voucher")) return "WELCOME10";
  if (has(name, "version")) return "1.0.0";
  if (has(name, "status", "state")) return "active";
  if (has(name, "role")) return "member";
  if (has(name, "event")) return "created";
  if (has(name, "tag", "tags", "label", "labels", "category", "topic")) return "example";
  if (has(name, "model")) return "default";
  if (has(name, "at", "timestamp", "datetime") || (has(name, "time") && !has(name, "zone"))) return EXAMPLE_TIMESTAMP;
  if (has(name, "date", "day", "on", "birthday", "dob")) return EXAMPLE_DATE;
  if (has(name, "type", "kind", "mode", "method", "source", "channel", "plan", "tier", "level")) return "standard";
  if (has(name, "idempotency")) return EXAMPLE_UUID;
  if (has(name, "key")) return "example-key";
  if (has(name, "code")) return "EXAMPLE";
  const words = humanize(name.raw);
  return words ? `Example ${words}` : "Example";
}

function formatted(format: string, name: FieldName): unknown {
  const f = format.toLowerCase();
  if (f === "date-time" || f === "datetime" || f === "timestamp") return EXAMPLE_TIMESTAMP;
  if (f === "date") return EXAMPLE_DATE;
  if (f === "time") return "09:30:00";
  if (f === "duration") return "PT30M";
  if (f === "email" || f === "idn-email") return emailFor(name);
  if (f.startsWith("uuid") || f === "guid") return EXAMPLE_UUID;
  if (f === "uri" || f === "url" || f === "iri" || f === "uri-reference" || f === "iri-reference") return urlFor(name);
  if (f === "hostname" || f === "idn-hostname") return "api.example.com";
  if (f === "ipv4" || f === "ip") return "192.0.2.10";
  if (f === "ipv6") return "2001:db8::10";
  if (f === "byte" || f === "base64") return "SGVsbG8sIHdvcmxkIQ==";
  if (f === "binary") return new ExampleFile("report.pdf", "Hello, world!", "application/pdf");
  if (f === "password") return `your-${kebab(name.raw)}`;
  if (f === "phone" || f === "tel") return "+14155550123";
  if (f === "currency" || f === "iso-4217") return "USD";
  if (f === "country" || f === "iso-3166") return "US";
  return undefined;
}

function numberFor(name: FieldName, integer: boolean, opts: SynthOptions): number {
  if (isIdName(name)) {
    const existing = opts.idFor?.(nounOf(name));
    if (typeof existing === "number") return existing;
    return 1;
  }
  if (has(name, "lat", "latitude")) return integer ? 37 : 37.7749;
  if (has(name, "lng", "lon", "long", "longitude")) return integer ? -122 : -122.4194;
  if (has(name, "temperature")) return integer ? 1 : 0.7;
  if (has(name, "top") && has(name, "p")) return 1;
  if (has(name, "tokens")) return 256;
  if (has(name, "amount", "price", "total", "cost", "fee", "balance", "subtotal", "revenue", "budget")) return integer ? 2000 : 19.99;
  if (has(name, "limit", "size", "per", "first", "take", "count") && (has(name, "page", "limit", "per", "first", "take"))) return 10;
  if (has(name, "limit", "max")) return 10;
  if (has(name, "page")) return 1;
  if (has(name, "offset", "skip", "start")) return 0;
  if (has(name, "quantity", "qty", "units", "seats", "count", "number")) return 1;
  if (has(name, "age")) return 30;
  if (has(name, "year")) return 2026;
  if (has(name, "month")) return 1;
  if (has(name, "day")) return 15;
  if (has(name, "hour")) return 9;
  if (has(name, "minute", "minutes")) return 30;
  if (has(name, "port")) return 443;
  if (has(name, "ms", "millis", "milliseconds")) return 1000;
  if (has(name, "timeout", "ttl", "duration", "seconds", "delay", "interval", "expires", "expiry")) return 30;
  if (has(name, "percent", "percentage")) return 10;
  if (has(name, "rate", "ratio", "probability", "threshold", "confidence", "weight", "stability", "similarity", "boost", "strength")) return integer ? 1 : 0.5;
  if (has(name, "rating", "score", "stars")) return integer ? 5 : 4.5;
  return 1;
}

/** A named scalar for a field the IR does not model, for the constraint values (src/graph/values.ts). */
export function exampleScalar(field: string, kind: "string" | "integer" | "number" | "boolean", format?: string): unknown {
  const name = fieldName(field);
  const opts: SynthOptions = { schemas: {} };
  if (kind === "boolean") return booleanFor(name);
  if (kind === "integer" || kind === "number") return numberFor(name, kind === "integer", opts);
  const byFormat = format ? formatted(format, name) : undefined;
  return byFormat instanceof ExampleFile ? stringFor(name, opts) : byFormat ?? stringFor(name, opts);
}

function booleanFor(name: FieldName): boolean {
  return !has(name, "dry", "test", "sandbox", "archived", "deleted", "disabled", "private", "hidden", "skip", "force", "draft", "muted", "blocked", "locked", "debug");
}

function propertyHint(objectName: string | undefined, field: string, opts: SynthOptions): PropertyHint | undefined {
  if (!objectName) return undefined;
  return opts.hints?.properties.get(objectName)?.get(field);
}

function firstValid(candidates: unknown[], schema: Schema, opts: SynthOptions, field: string): unknown {
  for (const candidate of candidates) {
    if (candidate === undefined || !acceptsAuthored(schema, field, candidate, opts)) continue;
    if (validateExample(schema, candidate, opts.schemas).length === 0) return candidate;
  }
  return undefined;
}

/**
 * Whether a spec-authored scalar may stand in a documented call. Never on a
 * secret-named field: a spec that ships `api_key: "sk_live_..."` as its example
 * would otherwise put a key-shaped value in every doc. Never a string where the
 * field takes a file: OpenAI's `image: "<binary image file>"` is prose, not bytes.
 */
function acceptsAuthored(schema: Schema, field: string, value: unknown, opts: SynthOptions): boolean {
  if (typeof value === "object" && value !== null) return true;
  if (isSecretName(fieldName(field))) return false;
  const resolved = resolveSchema(schema, opts.schemas);
  // A union accepts the scalar only through a variant that is not a file.
  if (resolved.kind === "union") {
    return resolved.variants.some((variant) => validateExample(variant, value, opts.schemas).length === 0 && acceptsAuthored(variant, field, value, opts));
  }
  return !(resolved.kind === "string" && resolved.format === "binary" && typeof value === "string");
}

/**
 * One value for one schema. `field` is the property or parameter name the value
 * sits under; `required` says whether the caller must send it (a required
 * nullable field still gets a real value, never null).
 */
export function synthesize(
  schema: Schema,
  field: string,
  opts: SynthOptions,
  depth = 0,
  seen: ReadonlySet<Schema> = new Set(),
  authored?: unknown,
): unknown {
  const resolved = resolveSchema(schema, opts.schemas);
  const name = fieldName(field);
  // A spec-authored value for exactly this position wins when it is a valid
  // scalar. Objects and arrays still go through the minimal walk below, which
  // reads the authored children key by key.
  if (authored !== undefined && authored !== null && typeof authored !== "object" && acceptsAuthored(resolved, field, authored, opts) && validateExample(resolved, authored, opts.schemas).length === 0) {
    return authored;
  }
  if (resolved.kind === "any") return depth === 0 ? {} : stringFor(name, opts);
  if (resolved.kind === "ref") return {};
  if (resolved.kind === "string") {
    if (resolved.enum?.length) return resolved.enum[0];
    const byFormat = resolved.format ? formatted(resolved.format, name) : undefined;
    if (byFormat !== undefined) return byFormat;
    return stringFor(name, opts);
  }
  if (resolved.kind === "integer") return Math.round(numberFor(name, true, opts));
  if (resolved.kind === "number") return numberFor(name, resolved.format === "int32" || resolved.format === "int64", opts);
  if (resolved.kind === "boolean") return booleanFor(name);
  if (resolved.kind === "array") {
    if (depth >= MAX_DEPTH || seen.has(resolved)) return [];
    const itemField = name.last.endsWith("s") && name.last.length > 3 ? field.replace(/s$/i, "") : field;
    const next = new Set(seen).add(resolved);
    return [synthesize(resolved.items, itemField, opts, depth + 1, next, Array.isArray(authored) ? authored[0] : undefined)];
  }
  if (resolved.kind === "union") {
    const variants = resolved.variants;
    // Vercel's `anyOf` of required-only parts parses to a union of `any`: still an
    // object body, never a bare string.
    if (variants.every((item) => allAny(item, opts.schemas))) return depth === 0 ? {} : stringFor(name, opts);
    const disc = resolved.discriminator;
    if (disc) {
      for (const { tag, variant } of discriminatorChoices(resolved, opts.schemas)) {
        const inner = synthesize(variant, field, opts, depth + 1, new Set(seen).add(resolved), authored);
        if (!isRecord(inner)) continue;
        const value = { ...inner, [disc.property]: tag };
        if (validateExample(resolved, value, opts.schemas).length === 0) return value;
      }
    }
    // The authored value names its variant when one accepts it. Otherwise objects
    // first, then anything typed. Each candidate must validate against its own
    // variant: a walk that hit the depth guard or followed an authored value
    // from a sibling variant is discarded, not shipped.
    const accepting = authored !== undefined
      ? variants.filter((item) => validateExample(item, authored, opts.schemas).length === 0)
      : [];
    const ranked = [
      ...accepting,
      ...variants.filter((item) => resolveSchema(item, opts.schemas).kind === "object"),
      ...variants.filter((item) => resolveSchema(item, opts.schemas).kind !== "any"),
      ...variants,
    ].filter((item, index, all) => all.indexOf(item) === index);
    const next = new Set(seen).add(resolved);
    let first: unknown;
    for (const variant of ranked) {
      // A variant that models nothing, or the variant of a top-level body, stands in at
      // this depth: the body stays an object and still gets its one salient field.
      const value = synthesize(variant, field, opts, depth === 0 || allAny(variant, opts.schemas) ? depth : depth + 1, next, accepting.includes(variant) ? authored : undefined);
      first ??= value;
      if (validateExample(variant, value, opts.schemas).length === 0) return value;
    }
    return first ?? {};
  }
  // object. Past the depth guard, or on a cycle, only required scalars are
  // filled: enough to validate, never an endless walk.
  if (depth >= MAX_DEPTH || seen.has(resolved)) {
    if (depth >= HARD_DEPTH) return {};
    const stub: Record<string, unknown> = {};
    for (const key of resolved.required) {
      const property = resolved.properties[key];
      stub[key] = property ? synthesize(property, key, opts, depth + 1, seen) : stringFor(fieldName(key), opts);
    }
    return stub;
  }
  const next = new Set(seen).add(resolved);
  const record: Record<string, unknown> = {};
  const source = isRecord(authored) ? authored : undefined;
  let keys = [...resolved.required];
  if (!keys.length && depth === 0 && source) {
    // An authored body with nothing required: keep what the author chose to show.
    keys = Object.keys(source).filter((key) => key in resolved.properties).slice(0, 3);
  }
  if (!keys.length && depth === 0) {
    // A body with nothing required documents best with the field a reader came
    // for. Two salient scalars at most: an example is not a schema dump.
    const scalars = Object.entries(resolved.properties).filter(([, value]) => {
      const kind = resolveSchema(value, opts.schemas).kind;
      return kind === "string" || kind === "integer" || kind === "number" || kind === "boolean";
    });
    const ranked = [...scalars].sort(([left], [right]) => salience(left) - salience(right));
    keys = ranked.slice(0, scalars.length > 1 && salience(ranked[1]![0]) < SALIENT_FIELDS.length ? 2 : 1).map(([key]) => key);
    // No scalar to show (OpenAI's thread create takes messages, tool_resources and
    // metadata): one field still beats documenting `{}` for a write.
    if (!keys.length) {
      const fields = Object.keys(resolved.properties).filter((key) => key !== "metadata");
      const first = [...fields].sort((left, right) => salience(left) - salience(right))[0] ?? Object.keys(resolved.properties)[0];
      if (first) keys = [first];
    }
  }
  for (const key of keys) {
    const property = resolved.properties[key] ?? { kind: "string" as const, nullable: false };
    const hint = propertyHint(resolved.name, key, opts);
    const hinted = hint ? firstValid([hint.example, hint.default], property, opts, key) : undefined;
    record[key] = hinted !== undefined && source?.[key] === undefined
      ? hinted
      : synthesize(property, key, { ...opts, subject: subjectFor(resolved.name, opts.subject) }, depth + 1, next, source?.[key] ?? hint?.example);
  }
  return record;
}

type UnionSchema = Extract<Schema, { kind: "union" }>;

function variantNamed(union: UnionSchema, target: string, schemas: Record<string, Schema>): Schema | undefined {
  return union.variants.find((item) => (item.kind === "object" || item.kind === "ref") && item.name === target) ?? schemas[target];
}

/** The discriminator property's own declared values on one variant, without the tags the parser stamped from schema names. */
function declaredTags(union: UnionSchema, variant: Schema, schemas: Record<string, Schema>): string[] {
  const disc = union.discriminator;
  if (!disc) return [];
  const object = resolveSchema(variant, schemas);
  if (object.kind !== "object") return [];
  const property = object.properties[disc.property];
  const resolved = property ? resolveSchema(property, schemas) : undefined;
  const values = resolved?.kind === "string" ? resolved.enum ?? [] : resolved?.kind === "union"
    ? resolved.variants.flatMap((item) => { const inner = resolveSchema(item, schemas); return inner.kind === "string" ? inner.enum ?? [] : []; })
    : [];
  return values.filter((value) => !isImplicitTag(union, value, schemas));
}

/**
 * A mapping key the parser filled in because the spec declared no mapping: the
 * schema name itself. OpenAPI calls that the implicit tag, but an API that also
 * declares the property's own enum (OpenAI's `role: [developer]`) accepts only that.
 */
function isImplicitTag(union: UnionSchema, tag: string, schemas: Record<string, Schema>): boolean {
  return union.discriminator?.mapping[tag] === tag && tag in schemas;
}

/**
 * Tag and variant pairs in mapping order. An explicit mapping key comes first; an
 * implicit schema-name key is replaced by the variant's own declared value when it
 * has one, so the documented tag is the one the API accepts.
 */
function discriminatorChoices(union: UnionSchema, schemas: Record<string, Schema>): Array<{ tag: string; variant: Schema }> {
  const out: Array<{ tag: string; variant: Schema }> = [];
  for (const [tag, target] of Object.entries(union.discriminator?.mapping ?? {})) {
    const variant = variantNamed(union, target, schemas);
    if (!variant) continue;
    const own = isImplicitTag(union, tag, schemas) ? declaredTags(union, variant, schemas)[0] : undefined;
    out.push({ tag: own ?? tag, variant });
  }
  return out;
}

/** `any`, or a union of nothing but `any`: the IR models no shape here. */
function allAny(schema: Schema, schemas: Record<string, Schema>, depth = 0): boolean {
  const resolved = resolveSchema(schema, schemas);
  if (resolved.kind === "any") return true;
  return depth < 8 && resolved.kind === "union" && resolved.variants.every((item) => allAny(item, schemas, depth + 1));
}

function salience(key: string): number {
  const name = fieldName(key);
  const index = SALIENT_FIELDS.findIndex((word) => name.tokens.includes(word));
  return index < 0 ? SALIENT_FIELDS.length : index;
}

function subjectFor(schemaName: string | undefined, fallback: string | undefined): string | undefined {
  if (!schemaName) return fallback;
  const tokens = fieldName(schemaName).tokens.filter((token) => !["new", "create", "update", "request", "input", "params", "body", "payload", "data", "patch"].includes(token));
  return tokens.at(-1) ?? fallback;
}

/** The request body a reader copies: a valid spec example when there is one, else synthesized. */
export function synthesizeBody(op: Operation, opts: SynthOptions): unknown | undefined {
  if (!op.body) return undefined;
  const route = `${op.method.toUpperCase()} ${op.path}`;
  const resolved = resolveSchema(op.body, opts.schemas);
  const named = resolved.kind === "object" ? resolved.name : undefined;
  const authored = opts.hints?.bodies.get(route) ?? (named ? opts.hints?.objects?.get(named) : undefined);
  const value = synthesize(op.body, "body", opts, 0, new Set(), authored);
  // The walk can only drop fields, so a valid result is the norm. If the spec's
  // own example misleads it (an invalid authored scalar), fall back to a clean walk.
  return validateExample(op.body, value, opts.schemas).length === 0 ? value : synthesize(op.body, "body", { ...opts, hints: undefined });
}

function isScalar(value: unknown): value is Scalar {
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean";
}

/** A required parameter's documented value. A declared example, default or enum wins. */
export function synthesizeParam(param: Param, opts: SynthOptions): QueryValue {
  // A secret-named parameter never shows the spec's own example: it may be a real key.
  const declared = isSecretName(fieldName(param.name)) ? undefined : declaredArg(param);
  if (declared !== undefined) return declared;
  const value = synthesize(param.schema, param.name, opts);
  if (isScalar(value)) return value;
  if (Array.isArray(value) && value.every(isScalar)) return value;
  return JSON.stringify(value);
}

/** A header or cookie carries one string on the wire, so a list is joined. */
function scalarParam(param: Param, opts: SynthOptions): Scalar {
  const value = synthesizeParam(param, opts);
  return Array.isArray(value) ? value.join(",") : (value as Scalar);
}

/**
 * The arguments for one documented call. Path params come from `pathValue` (the
 * caller decides which ids exist); query, header and cookie params are the
 * required ones only.
 */
export function synthesizeArgs(
  op: Operation,
  opts: SynthOptions,
  pathValue: (param: Param) => Scalar = (param) => scalarParam(param, opts),
): ExampleArgs {
  const pick = <T>(params: readonly Param[], value: (param: Param) => T): Record<string, T> =>
    Object.fromEntries(params.filter((param) => param.required).map((param) => [param.name, value(param)]));
  const body = op.body && op.method !== "get" ? synthesizeBody(op, opts) : undefined;
  return {
    path: op.pathParams.map((param) => ({ name: param.name, value: pathValue(param) })),
    ...(body !== undefined ? { body } : {}),
    query: pick(op.queryParams, (param) => synthesizeParam(param, opts)),
    headers: pick(op.headerParams, (param) => scalarParam(param, opts)),
    cookies: pick(op.cookieParams, (param) => scalarParam(param, opts)),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof ExampleFile);
}

const DATE_TIME = /^\d{4}-\d{2}-\d{2}[Tt ]\d{2}:\d{2}:\d{2}(\.\d+)?([Zz]|[+-]\d{2}:?\d{2})$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

function formatError(format: string, value: string): string | undefined {
  const f = format.toLowerCase();
  if ((f === "date-time" || f === "datetime") && !DATE_TIME.test(value)) return "not an RFC 3339 date-time";
  if (f === "date" && !DATE.test(value)) return "not a full-date";
  if (f.startsWith("uuid") && !UUID.test(value)) return "not a UUID";
  if ((f === "email" || f === "idn-email") && !EMAIL.test(value)) return "not an email address";
  if (f === "uri" || f === "url") {
    try {
      new URL(value);
    } catch {
      return "not an absolute URI";
    }
  }
  return undefined;
}

/**
 * Does `value` satisfy `schema`? Returns one message per violation, empty when it
 * does. Strict where the IR is precise (types, required keys, enums, the common
 * formats, closed objects) and lenient where it is not (bounds and patterns are
 * not in the IR).
 */
export function validateExample(schema: Schema, value: unknown, schemas: Record<string, Schema>, path = "$", depth = 0): string[] {
  if (depth > 32) return [];
  const resolved = resolveSchema(schema, schemas);
  if (resolved.kind === "any" || resolved.kind === "ref") return [];
  if (value === null) return resolved.nullable ? [] : [`${path}: null is not allowed`];
  if (value === undefined) return [`${path}: missing value`];
  // A union holds a file when one of its variants does; the union case checks each.
  if (value instanceof ExampleFile && resolved.kind !== "union") {
    return resolved.kind === "string" && resolved.format === "binary" ? [] : [`${path}: a file where the schema wants ${resolved.kind}`];
  }
  switch (resolved.kind) {
    case "string": {
      if (typeof value !== "string") return [`${path}: expected string, got ${typeof value}`];
      if (resolved.enum?.length && !resolved.enum.includes(value)) return [`${path}: ${JSON.stringify(value)} is not one of ${resolved.enum.join(", ")}`];
      const bad = resolved.format ? formatError(resolved.format, value) : undefined;
      return bad ? [`${path}: ${JSON.stringify(value)} is ${bad}`] : [];
    }
    case "integer":
      return typeof value === "number" && Number.isInteger(value) ? [] : [`${path}: expected integer`];
    case "number":
      return typeof value === "number" && Number.isFinite(value) ? [] : [`${path}: expected number`];
    case "boolean":
      return typeof value === "boolean" ? [] : [`${path}: expected boolean`];
    case "array":
      if (!Array.isArray(value)) return [`${path}: expected array`];
      return value.flatMap((item, index) => validateExample(resolved.items, item, schemas, `${path}[${index}]`, depth + 1));
    case "union": {
      if (resolved.discriminator && isRecord(value)) {
        const property = resolved.discriminator.property;
        const tag = value[property];
        const target = typeof tag === "string" ? resolved.discriminator.mapping[tag] : undefined;
        // An own-value tag ("developer") reaches its variant through the stamped enum
        // even when the mapping only lists schema names.
        const own = typeof tag === "string" && !target
          ? Object.values(resolved.discriminator.mapping).find((name) => {
              const variant = variantNamed(resolved, name, schemas);
              return variant ? declaredTags(resolved, variant, schemas).includes(tag) : false;
            })
          : undefined;
        if (!target && !own) return [`${path}.${property}: ${JSON.stringify(tag)} names no variant`];
        if (typeof tag === "string" && target && isImplicitTag(resolved, tag, schemas)) {
          const variant = variantNamed(resolved, target, schemas);
          const declared = variant ? declaredTags(resolved, variant, schemas) : [];
          if (declared.length) return [`${path}.${property}: ${JSON.stringify(tag)} is the schema name; the API's value is ${declared.map((item) => JSON.stringify(item)).join(" or ")}`];
        }
      }
      const results = resolved.variants.map((variant) => validateExample(variant, value, schemas, path, depth + 1));
      if (results.some((errors) => errors.length === 0)) return [];
      return results.sort((left, right) => left.length - right.length)[0] ?? [`${path}: matches no variant`];
    }
    case "object": {
      if (!isRecord(value)) return [`${path}: expected object`];
      const errors: string[] = [];
      for (const key of resolved.required) {
        if (!(key in value)) errors.push(`${path}.${key}: required field missing`);
      }
      for (const [key, item] of Object.entries(value)) {
        const property = resolved.properties[key];
        if (property) errors.push(...validateExample(property, item, schemas, `${path}.${key}`, depth + 1));
        else if (!resolved.additional && Object.keys(resolved.properties).length) errors.push(`${path}.${key}: not a declared field`);
      }
      return errors;
    }
  }
  return [];
}

/**
 * Values a reader can tell were made up by a generator. The docs gate fails on any
 * of them inside a fenced example: `{ ... }`, a bare `"..."` or `"string"`, and the
 * reference store's `<field>_<n>` stamp in an input. Seeded ids passed as path
 * arguments are real rows on the reference server and are not inputs we invent.
 */
export const PLACEHOLDER_PATTERNS: ReadonlyArray<{ id: string; pattern: RegExp }> = [
  { id: "ellipsis-object", pattern: /\{\s*\.\.\.\s*\}/ },
  { id: "ellipsis-string", pattern: /["']\.\.\.["']/ },
  // A field filled with its own type name. A key that itself names a type
  // (`type`, `data_type`, `kind`, `format`) may legally hold "string" as an enum value.
  { id: "type-name-string", pattern: /(?<!(?:type|kind|format)["']?\s*):\s*"string"/i },
  { id: "ellipsis-argument", pattern: /\(\s*\.\.\.\s*\)/ },
];

export function findPlaceholders(text: string): Array<{ id: string; line: string }> {
  const out: Array<{ id: string; line: string }> = [];
  for (const line of text.split("\n")) {
    for (const { id, pattern } of PLACEHOLDER_PATTERNS) {
      if (pattern.test(line)) out.push({ id, line: line.trim() });
    }
  }
  return out;
}

const TS_IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const INLINE_WIDTH = 72;

/** A value as a TypeScript expression. `Upload` must be imported where a file appears. */
export function tsLiteral(value: unknown, indent = ""): string {
  if (value instanceof ExampleFile) {
    return `new Upload(new Blob([${JSON.stringify(value.content)}], { type: ${JSON.stringify(value.contentType)} }), ${JSON.stringify(value.filename)})`;
  }
  if (value === undefined) return "undefined";
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) {
    const items = value.map((item) => tsLiteral(item, `${indent}  `));
    const inline = `[${items.join(", ")}]`;
    if (inline.length + indent.length <= INLINE_WIDTH && !inline.includes("\n")) return inline;
    return `[\n${items.map((item) => `${indent}  ${item},`).join("\n")}\n${indent}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>).map(([key, item]) =>
    `${TS_IDENT.test(key) ? key : JSON.stringify(key)}: ${tsLiteral(item, `${indent}  `)}`,
  );
  if (!entries.length) return "{}";
  const inline = `{ ${entries.join(", ")} }`;
  if (inline.length + indent.length <= INLINE_WIDTH && !inline.includes("\n")) return inline;
  return `{\n${entries.map((entry) => `${indent}  ${entry},`).join("\n")}\n${indent}}`;
}

/** A value as a Python expression. `Upload` must be imported where a file appears. */
export function pyLiteral(value: unknown, indent = ""): string {
  if (value instanceof ExampleFile) return `Upload(${JSON.stringify(value.content)}.encode(), ${JSON.stringify(value.filename)}, ${JSON.stringify(value.contentType)})`;
  if (value === null || value === undefined) return "None";
  if (value === true) return "True";
  if (value === false) return "False";
  if (typeof value === "number") return String(value);
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) {
    const items = value.map((item) => pyLiteral(item, `${indent}    `));
    const inline = `[${items.join(", ")}]`;
    if (inline.length + indent.length <= INLINE_WIDTH && !inline.includes("\n")) return inline;
    return `[\n${items.map((item) => `${indent}    ${item},`).join("\n")}\n${indent}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>).map(([key, item]) => `${JSON.stringify(key)}: ${pyLiteral(item, `${indent}    `)}`);
  if (!entries.length) return "{}";
  const inline = `{${entries.join(", ")}}`;
  if (inline.length + indent.length <= INLINE_WIDTH && !inline.includes("\n")) return inline;
  return `{\n${entries.map((entry) => `${indent}    ${entry},`).join("\n")}\n${indent}}`;
}

/** JSON with files swapped for their filename, for `--body` and curl `-d`. */
export function wireJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => (item instanceof ExampleFile ? item.filename : item));
}

/** POSIX single-quote a shell word. */
export function shellQuote(word: string): string {
  if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(word)) return word;
  return `'${word.replace(/'/g, `'\\''`)}'`;
}

export function containsFile(value: unknown): boolean {
  if (value instanceof ExampleFile) return true;
  if (Array.isArray(value)) return value.some(containsFile);
  if (isRecord(value)) return Object.values(value).some(containsFile);
  return false;
}
