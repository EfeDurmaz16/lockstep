// `lockstep serve` through its command function: the banner, the server behind it, and what it
// says for a spec the stand-in cannot serve. Real sockets.
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { serve } from "../src/commands/serve.js";
import type { ServeHandle } from "../src/serve.js";

const DEPOT = join(process.cwd(), "test/fixtures/standin/depot.yaml");
const HARBOR = join(process.cwd(), "examples/harbor/openapi.yaml");
const LINEAR = join(process.cwd(), "examples/linear/schema.graphql");

describe("lockstep serve", () => {
  let server: ServeHandle | undefined;
  let out = "";
  let err = "";
  const capture = (): void => {
    out = "";
    err = "";
    vi.spyOn(process.stdout, "write").mockImplementation(((chunk: string | Uint8Array) => ((out += String(chunk)), true)) as typeof process.stdout.write);
    vi.spyOn(process.stderr, "write").mockImplementation(((chunk: string | Uint8Array) => ((err += String(chunk)), true)) as typeof process.stderr.write);
  };
  afterEach(async () => {
    vi.restoreAllMocks();
    await server?.close();
    server = undefined;
  });

  it("prints the banner with the address it listens on and the token it accepts", async () => {
    capture();
    server = await serve([HARBOR, "--port", "0"]);
    expect(server).toBeDefined();
    expect(out.split("\n")[0]).toBe(`Harbor reference server ${server!.url}`);
    expect(out).toContain(`auth: send header "Authorization: Bearer ${server!.token}"`);
    expect(out).toContain(`export HARBOR_API_KEY=${server!.token}`);
    expect(out).toContain("Ctrl-C to stop.");
    expect(err).toBe("");
    const listed = await fetch(`${server!.url}/v1/customers`, { headers: { authorization: `Bearer ${server!.token}` } });
    expect(listed.status).toBe(200);
    expect(await listed.json()).toHaveLength(3);
  });

  it("answers a request that breaks the spec with a 4xx the operation declares, in the declared shape", async () => {
    capture();
    server = await serve([DEPOT]);
    const headers = { authorization: `Bearer ${server!.token}`, "content-type": "application/json" };
    const broken = await fetch(`${server!.url}/widgets`, { method: "POST", headers, body: JSON.stringify({ name: "w", color: "green" }) });
    expect(broken.status).toBe(422);
    expect(broken.headers.get("content-type")).toMatch(/json/);
    const valid = await fetch(`${server!.url}/widgets`, { method: "POST", headers, body: JSON.stringify({ name: "w", color: "red" }) });
    expect(valid.status).toBe(201);
    const wrongToken = await fetch(`${server!.url}/widgets`, { headers: { authorization: "Bearer not-the-token" } });
    expect(wrongToken.status).toBe(401);
  });

  it("says why there is no server for GraphQL SDL and starts nothing", async () => {
    capture();
    server = await serve([LINEAR]);
    expect(server).toBeUndefined();
    expect(out).toBe("");
    expect(err).toMatch(/^lockstep serve: .*no OpenAPI or Swagger 2 document behind this API/);
  });
});
