import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { silentKeys, type Site } from "./keyword-ablation.js";

/**
 * The oracle the review asked for: it does not share the omission table. Each
 * key in each real fixture is deleted and changed; a key whose edits leave the
 * IR (degraded rows included) byte for byte the same, and that no row points
 * at, was dropped in silence. The list below is every exception, reviewed.
 */

type Json = Record<string, unknown>;

const isRecord = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);

function at(doc: unknown, pointer: string): unknown {
  let cur = doc;
  for (const raw of pointer.replace(/^#\/?/, "").split("/").filter(Boolean)) {
    const part = raw.replace(/~1/g, "/").replace(/~0/g, "~");
    cur = Array.isArray(cur) ? cur[Number(part)] : isRecord(cur) ? cur[part] : undefined;
  }
  return cur;
}


/** Annotation-only keys: they describe the API to a reader and change no type and no request. Reviewed by hand. */
const ANNOTATIONS = new Set(["description", "summary", "title", "example", "examples", "externalDocs", "$comment", "bearerFormat"]);

const typesOf = (schema: Json): unknown[] => (Array.isArray(schema.type) ? schema.type : [schema.type]);

/** Every other exception, with the reason the key changes nothing on the wire or in a type. */
const EXEMPT: Array<{ reason: string; applies: (site: Site, doc: unknown) => boolean }> = [
  {
    reason: "an empty list or object: deleting it deletes nothing",
    applies: ({ holder, key }) => {
      const value = holder[key];
      return (Array.isArray(value) && value.length === 0) || (isRecord(value) && Object.keys(value).length === 0);
    },
  },
  {
    reason: "required on a path parameter: a path parameter is always required",
    applies: ({ holder, key }) => key === "required" && holder.in === "path",
  },
  {
    reason: "explode on a parameter that is not an array or object: one value is written the same way either way",
    applies: ({ holder, key }) => key === "explode" && isRecord(holder.schema) && !typesOf(holder.schema).some((type) => type === "array" || type === "object"),
  },
  {
    reason: "items beside a type that is not array: JSON Schema applies items to arrays only",
    applies: ({ pointer }, doc) => {
      const index = pointer.lastIndexOf("/items");
      if (index < 0) return false;
      const schema = at(doc, pointer.slice(0, index));
      return isRecord(schema) && schema.type !== undefined && !typesOf(schema).includes("array");
    },
  },
  {
    reason: "required on a request body whose every schema is an empty closed object: there is nothing to send",
    applies: ({ holder, key }) => key === "required" && isRecord(holder.content) && Object.values(holder.content).every((media) => {
      const schema = isRecord(media) ? media.schema : undefined;
      return isRecord(schema) && schema.additionalProperties === false && (!isRecord(schema.properties) || !Object.keys(schema.properties).length);
    }),
  },
  {
    reason: "an OAuth 2 flow: the kit takes an access token, and how the token is issued is not part of a request",
    applies: ({ pointer }) => /^#\/(components\/securitySchemes|securityDefinitions)\/[^/]+\/(flows|flow|authorizationUrl|tokenUrl|scopes|refreshUrl)(\/|$)/.test(pointer),
  },
  {
    reason: "Swagger 2 consumes on an operation with no body or formData parameter: there is nothing to encode",
    applies: ({ holder, key }) => key === "consumes" && Array.isArray(holder.parameters)
      && !holder.parameters.some((param) => isRecord(param) && (param.in === "body" || param.in === "formData")),
  },
  {
    reason: "additionalProperties beside patternProperties: the object is open, which schema.patternProperties names",
    applies: ({ holder, key }) => key === "additionalProperties" && isRecord(holder.patternProperties) && Object.keys(holder.patternProperties).length > 0,
  },
  {
    reason: "a component parameter, response, request body or header that nothing references: it is in no request",
    applies: ({ pointer }, doc) => {
      const match = /^#\/components\/(parameters|responses|requestBodies|headers)\/[^/]+/.exec(pointer);
      return Boolean(match) && !JSON.stringify(doc).includes(`"${match![0]}"`);
    },
  },
  {
    reason: "the name of a Swagger 2 body parameter: a body has no name on the wire",
    applies: ({ holder, key }) => key === "name" && holder.in === "body",
  },
  {
    reason: "contentMediaType beside contentEncoding: the encoding decides the format (byte)",
    applies: ({ holder, key }) => key === "contentMediaType" && typeof holder.contentEncoding === "string",
  },
];

const exempt = (site: Site, doc: unknown): boolean =>
  ANNOTATIONS.has(site.key) || EXEMPT.some((rule) => rule.applies(site, doc));

const FIXTURES = [
  "stripe.json", "slack.json", "openai.json", "cloudflare.json", "anthropic.json", "square.json",
  "sentry.json", "snyk.json", "swagger2.yaml", "oas31.yaml", "oas32.yaml", "unmodeled.yaml", "unmodeled-swagger2.yaml",
];

describe("keyword ablation: every key in a real spec is read or named", () => {
  for (const name of FIXTURES) {
    it(name, () => {
      const text = readFileSync(new URL(`./fixtures/parse-fidelity/${name}`, import.meta.url), "utf8");
      const silent = silentKeys(name, text, exempt);
      expect(silent.map((entry) => entry.pointer), `keys no edit changed and no row names in ${name}`).toEqual([]);
    }, 60_000);
  }

  it("reports a key the reader ignores and keeps one it reads", () => {
    // A reader that keeps the title and ignores the version: the oracle must say so without knowing either.
    const reader = (_name: string, doc: unknown): string => JSON.stringify({ title: (at(doc, "#/info/title") ?? null) });
    const text = JSON.stringify({ openapi: "3.1.0", info: { title: "T", version: "1" } });
    expect(silentKeys("probe.json", text, () => false, reader)).toEqual([
      { pointer: "#/openapi", key: "openapi" },
      { pointer: "#/info/version", key: "version" },
    ]);
  });
});
