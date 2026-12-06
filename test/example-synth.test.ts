import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { buildDocCall } from "../src/doc-calls.js";
import {
  EXAMPLE_TIMESTAMP,
  EXAMPLE_UUID,
  ExampleFile,
  findPlaceholders,
  synthesize,
  synthesizeBody,
} from "../src/example-synth.js";
import { viewExampleHints } from "../src/graph/legacy.js";
import { kitIdentity } from "../src/client/identity.js";
import { parseLlmsTxt } from "../src/surfaces/docs/llms.js";
import { validateSkill } from "../src/surfaces/docs/skills.js";
import { literalGraph } from "./support/graph-literal.js";
import { specView } from "./helpers/kit-gen.js";

/** The kit identity of a spec with this title (src/client/identity.ts), which names every brand string. */
function identityOf(title: string) {
  return kitIdentity(literalGraph({ title, operations: [] }));
}
const envPrefixFor = (title: string): string => identityOf(title).envPrefix;
const productNameFor = (title: string): string => identityOf(title).product;

const harbor = specView("harbor", readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8"));

describe("example synthesizer", () => {
  const schemas = harbor.schemas;
  const string = (format?: string) => ({ kind: "string" as const, nullable: false, ...(format ? { format } : {}) });

  it("answers each common format with a value of that format", () => {
    expect(synthesize(string("email"), "contact", { schemas })).toBe("ada@example.com");
    expect(synthesize(string("uuid"), "ref", { schemas })).toBe(EXAMPLE_UUID);
    expect(synthesize(string("date-time"), "when", { schemas })).toBe(EXAMPLE_TIMESTAMP);
    expect(synthesize(string("date"), "when", { schemas })).toBe("2026-01-15");
    expect(synthesize(string("uri"), "avatar_url", { schemas })).toBe("https://example.com/images/logo.png");
    expect(synthesize(string("binary"), "file", { schemas })).toBeInstanceOf(ExampleFile);
  });

  it("reads the field name when the schema says only string", () => {
    expect(synthesize(string(), "phone_number", { schemas })).toBe("+14155550123");
    expect(synthesize(string(), "currency", { schemas })).toBe("USD");
    expect(synthesize(string(), "firstName", { schemas })).toBe("Ada");
    expect(synthesize(string(), "created_at", { schemas })).toBe(EXAMPLE_TIMESTAMP);
    expect(synthesize(string(), "name", { schemas, subject: "customer" })).toBe("Ada Lovelace");
    expect(synthesize(string(), "name", { schemas, subject: "project" })).toBe("Example project");
  });

  it("never writes a value that looks like a real credential", () => {
    for (const field of ["password", "api_key", "apiKey", "client_secret", "access_token", "webhookSecret", "private_key"]) {
      const value = synthesize(string(), field, { schemas });
      expect(value, field).toMatch(/^your-[a-z0-9-]+$/);
    }
    expect(synthesize(string("password"), "pw", { schemas })).toBe("your-pw");
    // An id that names a token is an id, not a secret.
    expect(synthesize(string(), "token_id", { schemas })).toBe("token_123");
  });

  it("points an id field at a row the reference store holds", () => {
    const op = harbor.resources.flatMap((resource) => resource.operations).find((row) => row.id === "createOrder")!;
    const orders = harbor.resources.find((resource) => resource.name === "orders")!;
    const call = buildDocCall(harbor, orders, op, { ts: { resource: "orders", method: "create" } });
    expect(call.args.body).toEqual({ customer_id: "customer_1" });
  });

  it("is deterministic", () => {
    const op = harbor.resources.flatMap((resource) => resource.operations).find((row) => row.id === "createCustomer")!;
    const first = synthesizeBody(op, { schemas });
    expect(synthesizeBody(op, { schemas })).toEqual(first);
    expect(first).toEqual({ email: "ada@example.com", name: "Ada Lovelace" });
  });

  it("uses a spec example only when it validates, field by field", () => {
    const text = `openapi: 3.0.3
info: { title: Hinted, version: "1" }
paths:
  /voices:
    post:
      operationId: createVoice
      requestBody:
        required: true
        content:
          application/json:
            schema: { $ref: "#/components/schemas/NewVoice" }
      responses:
        "201": { description: ok, content: { application/json: { schema: { type: object, properties: { id: { type: string } } } } } }
components:
  schemas:
    NewVoice:
      type: object
      required: [name, model_id, stability, labels]
      properties:
        name: { type: string, example: "Rachel" }
        model_id: { type: string, example: "eleven_multilingual_v2" }
        stability: { type: number, example: "high" }
        labels: { type: array, items: { type: string, example: "calm" } }
`;
    const api = specView("hinted", text);
    const op = api.resources[0]!.operations[0]!;
    const body = synthesizeBody(op, { schemas: api.schemas, hints: viewExampleHints(api, text) });
    // `stability: "high"` contradicts its own number schema, so the synthesizer ignores it.
    expect(body).toEqual({ name: "Rachel", model_id: "eleven_multilingual_v2", stability: 0.5, labels: ["calm"] });
  });
});

describe("docs conventions", () => {
  // The llms.txt and skill rules moved with the contract docs renderer (src/surfaces/docs/llms.ts and skills.ts).
  it("rejects an llms.txt that breaks the convention", () => {
    expect(parseLlmsTxt("no heading\n").errors[0]).toMatch(/must start with an H1/);
    expect(parseLlmsTxt("# A\n\n> s\n\n## Docs\n\nprose under a section\n").errors[0]).toMatch(/only "- \[name\]\(url\)/);
    expect(parseLlmsTxt("# A\n\n## Docs\n\n- [x](x.md)\n").errors).toContain("no blockquote summary under the H1");
  });

  it("rejects a skill without Agent Skills frontmatter or with a name that is not its folder", () => {
    expect(validateSkill("# orders\n", "orders")).toEqual(["SKILL.md must start with YAML frontmatter between --- lines"]);
    expect(validateSkill('---\nname: Orders\ndescription: "x"\n---\n', "orders")).toHaveLength(2);
    expect(validateSkill('---\nname: harbor-orders\ndescription: "Create Harbor orders. Use when a task involves orders."\n---\n', "harbor-orders")).toEqual([]);
  });

  it("flags the placeholders a reader can tell a generator made up", () => {
    expect(findPlaceholders('await client.orders.create({ ... })').map((row) => row.id)).toEqual(["ellipsis-object"]);
    expect(findPlaceholders('headers: { "X-Key": "..." }').map((row) => row.id)).toEqual(["ellipsis-string"]);
    expect(findPlaceholders('{ "name": "string" }').map((row) => row.id)).toEqual(["type-name-string"]);
    expect(findPlaceholders('client.orders.create({ customer_id: "customer_1" })')).toEqual([]);
    // ElevenLabs createEnvironmentVariable: "string" is a member of the type enum.
    expect(findPlaceholders('createEnvironmentVariable({ type: "string", label: "example" })')).toEqual([]);
    expect(findPlaceholders('{"data_type": "string", "label": "string"}').map((row) => row.id)).toEqual(["type-name-string"]);
  });

  it("names the brand from the spec title, never the generator", () => {
    expect(envPrefixFor("Harbor")).toBe("HARBOR");
    expect(envPrefixFor("ElevenLabs API Documentation")).toBe("ELEVENLABS");
    expect(envPrefixFor("OpenAI API")).toBe("OPENAI");
    expect(envPrefixFor("Vercel REST API")).toBe("VERCEL");
    expect(envPrefixFor("PokéAPI")).toBe("POKEAPI");
    expect(envPrefixFor("123 Cloud")).toBe("API_123_CLOUD");
    // Docs say "the Vercel API", never "the Vercel API API".
    expect(productNameFor("Vercel API")).toBe("Vercel");
    expect(productNameFor("ElevenLabs API Documentation")).toBe("ElevenLabs");
    expect(productNameFor("Vercel REST API")).toBe("Vercel");
    expect(productNameFor("API")).toBe("API");
    expect(productNameFor("Harbor")).toBe("Harbor");
  });
});
