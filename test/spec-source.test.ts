import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fetchSpecText, isNonPublicAddress, PrivateSpecUrlError, SpecSources } from "../src/spec-source.js";

const SPEC = "openapi: 3.0.3\ninfo: {title: T, version: '1'}\npaths: {}\n";

/** A fetch that answers from a table, so hosts can be public names without a network. */
function fakeFetch(routes: Record<string, () => Response>): { impl: typeof fetch; asked: string[] } {
  const asked: string[] = [];
  const impl = (async (input: string | URL | Request) => {
    const url = String(input);
    asked.push(url);
    const route = routes[url];
    return route ? route() : new Response("missing", { status: 404 });
  }) as typeof fetch;
  return { impl, asked };
}

const publicDns = async (host: string) => (host === "internal.example.com" ? ["10.0.0.5"] : ["93.184.216.34"]);

describe("isNonPublicAddress", () => {
  it.each(["127.0.0.1", "10.1.2.3", "172.20.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:7f00:1"])(
    "%s is not public",
    (address) => expect(isNonPublicAddress(address)).toBe(true),
  );
  it.each(["93.184.216.34", "8.8.8.8", "2606:4700::1111"])("%s is public", (address) => expect(isNonPublicAddress(address)).toBe(false));
});

// review of #89: api.spec in lockstep.yaml was fetched from any host, so a project
// file in a pull request could make a CI runner read an internal address.
describe("public hosts only, for a spec URL from a project file", () => {
  it("refuses a loopback, private or link-local host before any request", async () => {
    for (const url of ["http://127.0.0.1:9/spec", "http://169.254.169.254/latest/meta-data/", "http://localhost/spec", "http://[::ffff:127.0.0.1]/spec", "http://internal.example.com/spec"]) {
      const { impl, asked } = fakeFetch({});
      await expect(fetchSpecText(url, { fetchImpl: impl, publicHostsOnly: true, origin: "project", resolveHost: publicDns })).rejects.toBeInstanceOf(PrivateSpecUrlError);
      expect(asked).toEqual([]);
    }
  });

  it("names api.spec and the flag that allows it", async () => {
    await expect(fetchSpecText("http://127.0.0.1:9/spec", { publicHostsOnly: true, origin: "project" })).rejects.toThrow(
      /^api\.spec in lockstep\.yaml is http:\/\/127\.0\.0\.1:9\/spec, at 127\.0\.0\.1: a loopback, private or link-local address\..*--allow-private-spec-url\.$/,
    );
  });

  it("refuses a redirect from a public host to a private one, without requesting it", async () => {
    const { impl, asked } = fakeFetch({
      "https://specs.example.com/openapi.yaml": () => new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest/meta-data/" } }),
    });
    await expect(fetchSpecText("https://specs.example.com/openapi.yaml", { fetchImpl: impl, publicHostsOnly: true, origin: "project", resolveHost: publicDns })).rejects.toThrow(
      "which redirected to http://169.254.169.254/latest/meta-data/ at 169.254.169.254",
    );
    expect(asked).toEqual(["https://specs.example.com/openapi.yaml"]);
  });

  it("follows a redirect between public hosts and reports the final URL", async () => {
    const { impl } = fakeFetch({
      "https://specs.example.com/openapi.yaml": () => new Response(null, { status: 301, headers: { location: "/v2/openapi.yaml" } }),
      "https://specs.example.com/v2/openapi.yaml": () => new Response(SPEC, { headers: { "content-type": "application/yaml" } }),
    });
    const fetched = await fetchSpecText("https://specs.example.com/openapi.yaml", { fetchImpl: impl, publicHostsOnly: true, origin: "project", resolveHost: publicDns });
    expect(fetched.text).toBe(SPEC);
    expect(fetched.finalUrl).toBe("https://specs.example.com/v2/openapi.yaml");
  });

  it("leaves a URL typed on the command line alone", async () => {
    const { impl } = fakeFetch({ "http://127.0.0.1:9/spec": () => new Response(SPEC) });
    expect((await fetchSpecText("http://127.0.0.1:9/spec", { fetchImpl: impl })).text).toBe(SPEC);
  });
});

describe("fetchSpecText safety", () => {
  let server: Server;
  let base = "";
  beforeAll(async () => {
    server = createServer((req, res) => {
      if (req.url === "/chunked") {
        // No content-length: the body arrives in chunks, 4 x 1 KiB.
        res.setHeader("content-type", "text/plain");
        for (let i = 0; i < 4; i += 1) res.write("x".repeat(1024));
        res.end();
        return;
      }
      res.end(SPEC);
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", () => done()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((done) => server.close(() => done())));

  // review of #89: fetch refused the URL and its message quoted the password.
  it("refuses a URL with credentials and never prints the password", async () => {
    const url = `${base.replace("http://", "http://user:PASSW0RD@")}/openapi.yaml`;
    const error = await fetchSpecText(url).then(() => new Error("fetched"), (caught: unknown) => caught as Error);
    expect(error.message).toBe(`${base}/openapi.yaml: spec URLs with embedded credentials are not supported. Download the spec and pass the file.`);
    expect(error.message).not.toContain("PASSW0RD");
  });

  // review of #89: the limit was checked only against content-length, and a chunked
  // body was read whole before the size check.
  it("stops reading a chunked body past the byte limit", async () => {
    await expect(fetchSpecText(`${base}/chunked`, { maxBytes: 2048 })).rejects.toThrow(`GET ${base}/chunked sent more than 2048 bytes, over the limit for a spec.`);
    expect((await fetchSpecText(`${base}/chunked`, { maxBytes: 8192 })).text).toHaveLength(4096);
  });
});

describe("SpecSources.describeUnparsed", () => {
  it("describes a fetched body by size and type, not by its text", async () => {
    const body = "SECRET_KEY: hunter2\n  bad: [unclosed\n";
    const { impl } = fakeFetch({ "http://10.0.0.1/secret": () => new Response(body, { headers: { "content-type": "text/plain; charset=utf-8" } }) });
    const sources = new SpecSources({ fetchImpl: impl });
    await sources.prefetch(["http://10.0.0.1/secret"]);
    const message = sources.describeUnparsed("http://10.0.0.1/secret", "unrecognized text", new Error(`bad YAML: ${body}`)).message;
    expect(message).toBe("http://10.0.0.1/secret is not a spec Lockstep reads: unrecognized text, 37 bytes, content-type text/plain. Lockstep reads OpenAPI 3.x, Swagger 2.0 and GraphQL SDL.");
  });
});
