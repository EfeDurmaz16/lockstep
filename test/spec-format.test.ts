import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { assertReadableSpec, SpecFormatError, sniffSpecFormat, specLinksInHtml } from "../src/spec-format.js";

const fixture = (name: string) => readFileSync(resolve("test/fixtures/formats", name), "utf8");

function refusal(source: string, text: string, contentType?: string): string {
  try {
    assertReadableSpec(source, text, { contentType });
  } catch (error) {
    expect(error).toBeInstanceOf(SpecFormatError);
    return (error as Error).message;
  }
  throw new Error(`${source} was accepted`);
}

describe("spec format sniffer", () => {
  // The audit inputs (input-breadth.md section 1). Before the sniffer each one reached
  // the parser and read as a broken OpenAPI file or a raw YAML error.
  it.each([
    ["postman.json", "postman", "Postman collection v2.1.0", "convert the collection to OpenAPI 3"],
    ["traffic.har", "har", "HAR 1.2 traffic recording", "recorded traffic, not a spec"],
    ["notes.proto", "protobuf", "Protocol Buffers file (proto3)", "google.api.http"],
    ["asyncapi.yaml", "asyncapi", "AsyncAPI 2.6.0 document", "event channels"],
    ["introspection.json", "graphql-introspection", "GraphQL introspection result", "printSchema(buildClientSchema"],
    ["docs.html", "html", "HTML page", "find the OpenAPI file it renders from"],
  ])("names %s as %s and says what to do", (file, format, label, advice) => {
    const text = fixture(file);
    expect(sniffSpecFormat(text, { path: file })).toMatchObject({ format, readable: false });
    const message = refusal(file, text);
    expect(message).toContain(label);
    expect(message).toContain("Lockstep reads OpenAPI 3.x, Swagger 2.0 and GraphQL SDL.");
    expect(message).toContain(advice);
    expect(message).not.toContain("Implicit keys");
  });

  it.each([
    ["#%RAML 1.0\ntitle: Notes\nbaseUri: https://api.notes.test\n", "raml"],
    ["FORMAT: 1A\n\n# Notes API\n", "api-blueprint"],
    ['{"swaggerVersion":"1.2","apis":[]}', "swagger-1"],
    ['{"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object"}', "json-schema"],
    ['<?xml version="1.0"?><wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/"/>', "wsdl"],
    ['{"_type":"export","__export_format":4,"resources":[]}', "insomnia"],
    ["   \n", "empty"],
    ["PK\u0003\u0004\u0000\u0000binary", "binary"],
  ])("names %j as %s", (text, format) => {
    expect(sniffSpecFormat(text)).toMatchObject({ format, readable: false });
  });

  it("passes OpenAPI, Swagger and SDL through to the parsers", () => {
    expect(sniffSpecFormat(fixture("resend-trimmed.yaml"))).toMatchObject({ format: "openapi", version: "3.1.2", readable: true });
    expect(sniffSpecFormat('{"swagger":"2.0","info":{},"paths":{}}')).toMatchObject({ format: "swagger", readable: true });
    expect(sniffSpecFormat("type Query {\n  notes: [Note!]!\n}\ntype Note { id: ID! }\n")).toMatchObject({ format: "graphql-sdl" });
    expect(sniffSpecFormat("anything", { path: "schema.graphql" })).toMatchObject({ format: "graphql-sdl" });
    expect(sniffSpecFormat(fixture("introspection.json"), { path: "schema.graphql" })).toMatchObject({ format: "graphql-introspection" });
  });

  it("does not refuse a spec whose description quotes a proto file or HTML", () => {
    const spec = `openapi: 3.0.3
info:
  title: Mixed
  version: "1"
  description: |
    <body>Rendered</body>
    syntax = "proto3";
    package notes;
    message Note {}
paths: {}
`;
    expect(sniffSpecFormat(spec)).toMatchObject({ format: "openapi", readable: true });
  });

  it("judges a mislabeled text/html response by its bytes", () => {
    expect(sniffSpecFormat(fixture("resend-trimmed.yaml"), { contentType: "text/html; charset=utf-8" })).toMatchObject({ format: "openapi" });
    expect(sniffSpecFormat("<!doctype html><html></html>", { contentType: "text/html" })).toMatchObject({ format: "html" });
  });

  it("leaves text it cannot place to the parser", () => {
    expect(sniffSpecFormat("paths:\n  /a: {}\n")).toMatchObject({ format: "unknown", readable: true });
    expect(sniffSpecFormat('{"hello":"world"}')).toMatchObject({ format: "unknown", readable: true });
  });

  it("lists the spec links a docs page renders from", () => {
    const html = `<!doctype html><html><body>
      <redoc spec-url="/v1/openapi.yaml"></redoc>
      <script>SwaggerUIBundle({ url: "https://api.example.test/swagger.json" })</script>
      <a href="/pricing">Pricing</a></body></html>`;
    expect(specLinksInHtml(html, "https://docs.example.test/api/")).toEqual([
      "https://docs.example.test/v1/openapi.yaml",
      "https://api.example.test/swagger.json",
    ]);
    const message = refusal("https://docs.example.test/api/", html, "text/html");
    expect(message).toContain("Try: lockstep inspect https://docs.example.test/v1/openapi.yaml");
  });
});
