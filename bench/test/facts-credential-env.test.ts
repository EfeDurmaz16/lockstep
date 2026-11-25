// The credential.env fact's three readings of a kit that does read one name: a basic credential on
// the wire (real HTTP to the recording server), the spec's own prose a README quotes, and a role whose
// operation the spec declares public.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startRecordingServer, type RecordingServer } from "../../src/wirekit/index.js";
import { carriesCredential, kitOwnText, sendsCredential } from "../facts/credential-env.js";
import type { IrOperation } from "../core/roles.js";

describe("credential.env reads a basic credential off the wire", () => {
  let server: RecordingServer;
  beforeAll(async () => {
    server = await startRecordingServer();
    server.load({ steps: [{ match: { method: "GET", path: "/things" }, respond: [{ status: 200, body: { json: {} } }] }] });
  });
  afterAll(async () => {
    await server?.close();
  });

  it("finds the canary inside Authorization: Basic, and not where it is absent", async () => {
    await fetch(`${server.url}/things`, { headers: { authorization: `Basic ${Buffer.from("bench-canary-1:").toString("base64")}` } });
    await fetch(`${server.url}/things`, { headers: { authorization: `Basic ${Buffer.from("someone-else:").toString("base64")}` } });
    await fetch(`${server.url}/things`, { headers: { authorization: "Bearer bench-canary-1" } });
    const [basic, other, bearer] = server.exchanges();
    expect(carriesCredential(basic!, "bench-canary-1")).toBe(true);
    expect(carriesCredential(other!, "bench-canary-1")).toBe(false);
    expect(carriesCredential(bearer!, "bench-canary-1")).toBe(true);
  });
});

describe("credential.env reads the kit's own words in a README", () => {
  it("drops the spec's prose between the verbatim markers", () => {
    const readme = [
      "# Adyen Checkout",
      "<!-- verbatim:start -->",
      "-H \"X-API-Key: YOUR_API_KEY\"",
      "<!-- verbatim:end -->",
      "export ADYEN_CHECKOUT_API_KEY=\"your-api-key\"",
    ].join("\n");
    const own = kitOwnText(readme);
    expect(own).not.toContain("YOUR_API_KEY");
    expect(own).toContain("ADYEN_CHECKOUT_API_KEY");
  });
});

describe("credential.env calls an operation that sends the credential", () => {
  const op = (method: string, authRequirements?: Array<{ schemes: unknown[] }>): IrOperation & { authRequirements?: Array<{ schemes: unknown[] }> } => ({
    id: "x", kind: "get", method, path: "/x", pathParams: [], queryParams: [], headerParams: [], cookieParams: [],
    ...(authRequirements ? { authRequirements } : {}),
  });
  const bearer = { authSchemes: { bearerAuth: { kind: "bearer" } }, authRequirements: [{ schemes: [{ name: "bearerAuth" }] }] };

  it("passes over a GET the spec declares public when the API declares a scheme", () => {
    expect(sendsCredential(op("get", []), bearer)).toBe(false);
    expect(sendsCredential(op("get"), bearer)).toBe(true);
    expect(sendsCredential(op("get", [{ schemes: [{ name: "bearerAuth" }] }]), bearer)).toBe(true);
    expect(sendsCredential(op("post"), bearer)).toBe(false);
  });

  it("keeps any GET when the API declares no scheme, since the kit sends its fallback", () => {
    expect(sendsCredential(op("get", []), {})).toBe(true);
  });
});
