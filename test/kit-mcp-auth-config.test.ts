// `mcp.authorization` in lockstep.yaml (design-pr7 5.15): the audience and the introspection block, validated like
// the issuers, and unknown keys refused so a typo cannot quietly switch a token check off.
import { describe, expect, it } from "vitest";
import { parseMcpServerConfig } from "../src/mcp-server-config.js";

const parse = (authorization: unknown) => parseMcpServerConfig({ authorization })?.authorization;

describe("mcp.authorization", () => {
  it("keeps today's issuers and scopes, and reads audience and introspection", () => {
    expect(parse({ servers: ["https://as.example.test"] })).toEqual({ servers: ["https://as.example.test"], scopes: [] });
    expect(parse({
      servers: ["https://as.example.test", "http://127.0.0.1:9000/realm"],
      scopes: ["mcp"],
      audience: "https://mcp.example.test/mcp",
      introspection: { url: "https://as.example.test/introspect", clientIdEnv: "HARBOR_MCP_CLIENT_ID", clientSecretEnv: "HARBOR_MCP_CLIENT_SECRET" },
    })).toEqual({
      servers: ["https://as.example.test", "http://127.0.0.1:9000/realm"],
      scopes: ["mcp"],
      audience: "https://mcp.example.test/mcp",
      introspection: { url: "https://as.example.test/introspect", clientIdEnv: "HARBOR_MCP_CLIENT_ID", clientSecretEnv: "HARBOR_MCP_CLIENT_SECRET" },
    });
  });

  it("refuses a plain http audience or introspection URL, as it refuses such an issuer", () => {
    expect(() => parse({ servers: ["http://as.example.test"] })).toThrow("mcp.authorization.servers: http://as.example.test must be an https URL");
    expect(() => parse({ servers: ["https://as.example.test"], audience: "http://mcp.example.test" })).toThrow("mcp.authorization.audience: http://mcp.example.test must be an https URL");
    const introspection = { url: "http://as.example.test/introspect", clientIdEnv: "A_ID", clientSecretEnv: "A_SECRET" };
    expect(() => parse({ servers: ["https://as.example.test"], introspection })).toThrow("mcp.authorization.introspection.url: http://as.example.test/introspect must be an https URL");
  });

  it("refuses unknown keys, bad env names and a missing field", () => {
    expect(() => parse({ servers: ["https://as.example.test"], audiance: "https://x.test" })).toThrow("mcp.authorization.audiance is not a known setting");
    const base = { url: "https://as.example.test/introspect", clientIdEnv: "A_ID", clientSecretEnv: "A_SECRET" };
    expect(() => parse({ servers: ["https://as.example.test"], introspection: { ...base, secret: "x" } })).toThrow("mcp.authorization.introspection.secret is not a known setting");
    expect(() => parse({ servers: ["https://as.example.test"], introspection: { ...base, clientIdEnv: "a-id" } })).toThrow("clientIdEnv must be upper case");
    expect(() => parse({ servers: ["https://as.example.test"], introspection: { ...base, clientSecretEnv: "A_ID" } })).toThrow("must differ");
    expect(() => parse({ servers: ["https://as.example.test"], introspection: { url: base.url, clientIdEnv: "A_ID" } })).toThrow("clientSecretEnv must be a non-empty string");
    expect(() => parse({ servers: ["https://as.example.test"], audience: "" })).toThrow("audience must be a non-empty string");
  });
});
