import { createServer } from "node:http";
import type { AddressInfo, LookupFunction } from "node:net";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { header, startRecordingServer, type RecordingServer } from "../src/wirekit/index.js";
import { classifyAddress, embeddedIPv4 } from "../src/runtime/address.js";
import { createCredentialStore } from "../src/runtime/credentials.js";
import { createPolicyFetch, NetRefused, type FetchInit, type PolicyFetch } from "../src/runtime/net.js";

const MiB = 1024 * 1024;

/** A resolver for names only tests use; the guard still classifies what it returns. */
const testLookup =
  (map: Record<string, string>): LookupFunction =>
  (hostname, options, callback) => {
    const address = map[hostname];
    if (!address) {
      const error: NodeJS.ErrnoException = new Error(`getaddrinfo ENOTFOUND ${hostname}`);
      error.code = "ENOTFOUND";
      callback(error, options.all ? [] : "", undefined);
      return;
    }
    if (options.all) callback(null, [{ address, family: 4 }]);
    else callback(null, address, 4);
  };

async function refusal(fetcher: PolicyFetch, url: string, init?: FetchInit): Promise<NetRefused> {
  try {
    await fetcher(url, init);
  } catch (error) {
    if (error instanceof NetRefused) return error;
    throw error;
  }
  throw new Error(`${url} was fetched`);
}

describe("runtime PolicyFetch on real sockets", () => {
  let a: RecordingServer;
  let b: RecordingServer;
  const creds = createCredentialStore();
  let fetcher: PolicyFetch;

  beforeAll(async () => {
    a = await startRecordingServer();
    b = await startRecordingServer();
    fetcher = createPolicyFetch({ credentials: creds, userAgent: "lockstep/test" });
    creds.add("TOKEN_A", "token-for-server-a-0001", { from: "env", origins: [a.url] });
  });
  afterAll(async () => {
    await a.close();
    await b.close();
  });
  beforeEach(() => {
    a.reset();
    b.reset();
  });

  it("sends the credential on hop 0 and drops it after a redirect to another origin", async () => {
    a.load({ steps: [{ match: { path: "/start" }, respond: [{ status: 302, headers: { location: `${b.url}/land` } }] }] });
    b.load({ steps: [{ match: { path: "/land" }, respond: [{ status: 200, body: { json: { ok: true } } }] }] });
    const result = await fetcher(`${a.url}/start`, { credential: "TOKEN_A", headers: { cookie: "session=1", "x-forward": "token-for-server-a-0001" } });
    expect(result.status).toBe(200);
    expect(result.json()).toEqual({ ok: true });
    expect(result.url).toBe(`${b.url}/land`);
    expect(result.hops.map((hop) => [hop.status, hop.credentialSent])).toEqual([[302, true], [200, false]]);
    const [first] = a.exchanges();
    expect(header(first!.request, "authorization")).toBe("Bearer token-for-server-a-0001");
    expect(header(first!.request, "user-agent")).toBe("lockstep/test");
    const [landed] = b.exchanges();
    expect(b.exchanges()).toHaveLength(1);
    expect(header(landed!.request, "authorization")).toBeUndefined();
    expect(header(landed!.request, "cookie")).toBeUndefined();
    expect(header(landed!.request, "x-forward")).toBeUndefined();
  });

  it("refuses the cross-origin hop under same-origin redirects", async () => {
    a.load({ steps: [{ match: { path: "/start" }, respond: [{ status: 302, headers: { location: `${b.url}/land` } }] }] });
    const refused = await refusal(fetcher, `${a.url}/start`, { credential: "TOKEN_A", policy: { redirects: "same-origin" } });
    expect(refused.code).toBe("redirect");
    expect(refused.message).toMatch(/^refused: /);
    expect(b.exchanges()).toHaveLength(0);
  });

  it("follows a same-origin redirect with the credential and stops after maxRedirects", async () => {
    a.load({
      steps: [
        { match: { path: "/one" }, respond: [{ status: 301, headers: { location: "/two" } }] },
        { match: { path: "/two" }, respond: [{ status: 200, body: { text: "two" } }] },
        { match: { path: "/loop" }, respond: [{ status: 302, headers: { location: "/loop" } }] },
      ],
    });
    const result = await fetcher(`${a.url}/one`, { credential: "TOKEN_A", policy: { redirects: "same-origin" } });
    expect(result.text()).toBe("two");
    expect(result.hops.every((hop) => hop.credentialSent)).toBe(true);
    const loop = await refusal(fetcher, `${a.url}/loop`, { policy: { maxRedirects: 3 } });
    expect(loop.code).toBe("redirect");
    expect(a.exchanges().filter((exchange) => exchange.request.path === "/loop")).toHaveLength(4);
  });

  it("refuses a redirect to loopback when the first URL was a public name", async () => {
    const lookup = testLookup({ "public.test": "127.0.0.1" });
    const publicFetch = createPolicyFetch({
      credentials: creds,
      userAgent: "lockstep/test",
      base: { httpsOnly: false },
      lookup,
      classify: (address, host) => (host === "public.test" ? "public" : classifyAddress(address)),
    });
    a.load({ steps: [{ match: { path: "/hop" }, respond: [{ status: 302, headers: { location: `http://127.0.0.1:${b.port}/internal` } }] }] });
    const refused = await refusal(publicFetch, `http://public.test:${a.port}/hop`);
    expect(refused.code).toBe("address");
    expect(refused.message).toMatch(/^refused: .*loopback/);
    expect(a.exchanges()).toHaveLength(1);
    expect(b.exchanges()).toHaveLength(0);
    // The same guard runs inside the socket's own lookup: a name that resolves to a private address never connects.
    const privateFetch = createPolicyFetch({ credentials: creds, userAgent: "lockstep/test", base: { httpsOnly: false }, lookup: testLookup({ "evil.test": "10.0.0.1" }) });
    const resolved = await refusal(privateFetch, "http://evil.test/");
    expect(resolved.code).toBe("address");
    expect(resolved.message).toMatch(/^refused: evil\.test resolves to 10\.0\.0\.1, a private address, not a public host/);
  });

  it("refuses private, link-local, metadata, unspecified and reserved literals before any socket", async () => {
    const cases: Array<[string, RegExp]> = [
      ["http://169.254.169.254/", /metadata/],
      ["http://[::ffff:169.254.169.254]/", /metadata/],
      ["http://[fd00:ec2::254]/", /metadata/],
      ["http://10.0.0.1/", /private/],
      ["http://[fc00::1]/", /private/],
      ["http://0.0.0.0/", /unspecified/],
      ["http://192.0.2.1/", /reserved/],
      ["http://[fe80::1]/", /link-local/],
      ["http://169.254.10.10/", /link-local/],
      ["http://[64:ff9b::a9fe:a9fe]/", /metadata/],
      ["http://[2002:a9fe:a9fe::1]/", /metadata/],
    ];
    for (const [url, words] of cases) {
      const refused = await refusal(fetcher, url);
      expect(refused.code, url).toBe("address");
      expect(refused.message, url).toMatch(/^refused: /);
      expect(refused.message, url).toMatch(words);
    }
    const mapped = await refusal(fetcher, "https://[::ffff:169.254.169.254]/");
    expect(mapped.message).toBe("refused: https://[::ffff:169.254.169.254]/ is a metadata address (an IPv6 form of 169.254.169.254), not a public host");
  });

  it("refuses loopback reached through an IPv4-mapped IPv6 literal (no request arrives)", async () => {
    a.load({ steps: [], fallback: { status: 200, body: { text: "internal" } } });
    const refused = await refusal(fetcher, `http://[::ffff:127.0.0.1]:${a.port}/`);
    expect(refused.code).toBe("address");
    expect(refused.message).toMatch(/loopback/);
    expect(a.exchanges()).toHaveLength(0);
  });

  it("classes decimal and hex IPv4 forms as loopback after URL parsing", async () => {
    a.load({ steps: [], fallback: { status: 200, body: { text: "local" } } });
    for (const url of [`http://2130706433:${a.port}/x`, `http://0x7f.1:${a.port}/y`]) {
      expect(new URL(url).hostname).toBe("127.0.0.1");
      const result = await fetcher(url);
      expect(result.text()).toBe("local");
    }
    expect(a.exchanges()).toHaveLength(2);
  });

  it("stops a 30 MiB body at a 1 MiB cap without reading it", async () => {
    a.load({ steps: [{ match: { path: "/big" }, respond: [{ status: 200, body: { base64: Buffer.alloc(30 * MiB, 7).toString("base64") } }] }] });
    const started = Date.now();
    const refused = await refusal(fetcher, `${a.url}/big`, { policy: { maxBodyBytes: MiB } });
    expect(refused.code).toBe("too-large");
    expect(Date.now() - started).toBeLessThan(5_000);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const [exchange] = a.exchanges();
    expect(exchange?.clientAborted).toBe(true);
  });

  it("counts the cap after decompression, so a gzip bomb stops at the cap", async () => {
    const bomb = gzipSync(Buffer.alloc(50 * MiB));
    // Deflate tops out near 1032 to 1, so 50 MiB of zeros needs about 50 KiB of gzip.
    expect(bomb.length).toBeLessThan(64 * 1024);
    a.load({ steps: [{ match: { path: "/bomb" }, respond: [{ status: 200, headers: { "content-encoding": "gzip" }, body: { base64: bomb.toString("base64") } }] }] });
    const refused = await refusal(fetcher, `${a.url}/bomb`, { policy: { maxBodyBytes: MiB } });
    expect(refused.code).toBe("too-large");
    const small = gzipSync(Buffer.from("hello gzip"));
    a.load({ steps: [{ match: { path: "/small" }, respond: [{ status: 200, headers: { "content-encoding": "gzip" }, body: { base64: small.toString("base64") } }] }] });
    expect((await fetcher(`${a.url}/small`)).text()).toBe("hello gzip");
  });

  // github.com answers HEAD with content-encoding: gzip and no body; piping nothing through gunzip threw
  // "unexpected end of file", so publicPageStatus never stored a status.
  it("does not decode a body that is not there: HEAD, 204, 304, a zero length or an empty chunked body", async () => {
    a.load({
      steps: [
        { match: { method: "HEAD", path: "/page" }, respond: [{ status: 200, headers: { "content-encoding": "gzip" } }] },
        { match: { path: "/none" }, respond: [{ status: 204, headers: { "content-encoding": "gzip" } }] },
        { match: { path: "/same" }, respond: [{ status: 304, headers: { "content-encoding": "br", etag: '"e1"' } }] },
        { match: { path: "/zero" }, respond: [{ status: 200, headers: { "content-encoding": "gzip", "content-length": "0" } }] },
      ],
    });
    const head = await fetcher(`${a.url}/page`, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.body.byteLength).toBe(0);
    expect((await fetcher(`${a.url}/none`)).status).toBe(204);
    expect((await fetcher(`${a.url}/same`, { etag: '"e1"' })).status).toBe(304);
    expect((await fetcher(`${a.url}/zero`)).text()).toBe("");
    const chunked = createServer((_request, response) => {
      response.writeHead(200, { "content-encoding": "gzip", "transfer-encoding": "chunked" });
      response.end();
    });
    await new Promise<void>((done) => chunked.listen(0, "127.0.0.1", done));
    try {
      const empty = await fetcher(`http://127.0.0.1:${(chunked.address() as AddressInfo).port}/empty`);
      expect(empty.status).toBe(200);
      expect(empty.body.byteLength).toBe(0);
    } finally {
      await new Promise<void>((done) => chunked.close(() => done()));
    }
    // A body that is there and is not gzip is still an error, not an empty answer.
    a.load({ steps: [{ match: { path: "/junk" }, respond: [{ status: 200, headers: { "content-encoding": "gzip" }, body: { text: "not gzip" } }] }] });
    await expect(fetcher(`${a.url}/junk`)).rejects.toThrow();
  });

  it("opens no socket for a write in read-only mode, and sends it to a listed write host", async () => {
    a.load({ steps: [], fallback: { status: 201, body: { json: { made: true } } } });
    const refused = await refusal(fetcher, `${a.url}/items`, { method: "POST", body: "{}" });
    expect(refused.code).toBe("method");
    expect(a.exchanges()).toHaveLength(0);
    const elsewhere = await refusal(fetcher, `${a.url}/items`, { method: "POST", body: "{}", policy: { mode: "read-write", writeHosts: ["api.example.com"] } });
    expect(elsewhere.code).toBe("method");
    expect(a.exchanges()).toHaveLength(0);
    const made = await fetcher(`${a.url}/items`, { method: "POST", body: "{\"a\":1}", headers: { "content-type": "application/json" }, policy: { mode: "read-write", writeHosts: ["127.0.0.1"] } });
    expect(made.status).toBe(201);
    expect(a.exchanges()[0]?.request.method).toBe("POST");
  });

  it("turns a POST into a GET on 303 and refuses plain http, other schemes, unlisted hosts and URL credentials", async () => {
    a.load({
      steps: [
        { match: { path: "/form", method: "POST" }, respond: [{ status: 303, headers: { location: "/done" } }] },
        { match: { path: "/done", method: "GET" }, respond: [{ status: 200, body: { text: "done" } }] },
      ],
    });
    const done = await fetcher(`${a.url}/form`, { method: "POST", body: "x=1", policy: { mode: "read-write", writeHosts: ["127.0.0.1"] } });
    expect(done.text()).toBe("done");
    expect(a.exchanges()[1]?.request.bodyBytes).toBe(0);
    expect((await refusal(fetcher, "http://example.com/")).code).toBe("scheme");
    expect((await refusal(fetcher, "file:///etc/passwd")).code).toBe("scheme");
    expect((await refusal(fetcher, `${a.url}/done`, { policy: { allowHosts: ["api.github.com"] } })).code).toBe("host");
    const withUser = await refusal(fetcher, `http://user:pw-secret@127.0.0.1:${a.port}/`);
    expect(withUser.code).toBe("credential");
    expect(withUser.message).not.toContain("pw-secret");
  });

  it("refuses to send a credential over plain http to a host that is not loopback", async () => {
    const lookup = testLookup({ "public.test": "127.0.0.1" });
    const publicFetch = createPolicyFetch({ credentials: creds, userAgent: "lockstep/test", base: { httpsOnly: false }, lookup, classify: () => "public" });
    creds.add("TOKEN_PUBLIC", "token-for-public-test-1", { from: "env" });
    a.load({ steps: [], fallback: { status: 200 } });
    const refused = await refusal(publicFetch, `http://public.test:${a.port}/`, { credential: "TOKEN_PUBLIC" });
    expect(refused.code).toBe("credential");
    expect(refused.message).toMatch(/^refused: .*https/);
    expect(a.exchanges()).toHaveLength(0);
  });

  it("gives up at the timeout, passes an ETag, and returns a 3xx when redirects are off", async () => {
    a.load({
      steps: [
        { match: { path: "/slow" }, respond: [{ status: 200 }], fault: { kind: "hang", ms: 3_000 } },
        { match: { path: "/etag", header: { "if-none-match": "^\"abc\"$" } }, respond: [{ status: 304 }] },
        { match: { path: "/moved" }, respond: [{ status: 302, headers: { location: "/elsewhere" } }] },
      ],
    });
    const slow = await refusal(fetcher, `${a.url}/slow`, { policy: { timeoutMs: 200 } });
    expect(slow.code).toBe("timeout");
    expect((await fetcher(`${a.url}/etag`, { etag: "\"abc\"" })).status).toBe(304);
    const moved = await fetcher(`${a.url}/moved`, { policy: { redirects: "none" } });
    expect(moved.status).toBe(302);
    expect(moved.headers.location).toBe("/elsewhere");
  });
});

describe("runtime address classes", () => {
  it("classifies literals and unwraps IPv6 forms that carry IPv4", () => {
    const table: Array<[string, string]> = [
      ["8.8.8.8", "public"],
      ["127.0.0.1", "loopback"],
      ["127.255.0.9", "loopback"],
      ["::1", "loopback"],
      ["[::1]", "loopback"],
      ["10.1.2.3", "private"],
      ["172.16.0.1", "private"],
      ["172.32.0.1", "public"],
      ["192.168.1.1", "private"],
      ["100.64.0.1", "private"],
      ["169.254.1.1", "link-local"],
      ["fe80::1%en0", "link-local"],
      ["169.254.169.254", "metadata"],
      ["169.254.170.2", "metadata"],
      ["100.100.100.200", "metadata"],
      ["fd00:ec2::254", "metadata"],
      ["fc00::1", "private"],
      ["fd12:3456::1", "private"],
      ["0.0.0.0", "unspecified"],
      ["::", "unspecified"],
      ["224.0.0.1", "multicast"],
      ["ff02::1", "multicast"],
      ["192.0.2.1", "reserved"],
      ["198.51.100.7", "reserved"],
      ["203.0.113.9", "reserved"],
      ["198.18.0.1", "reserved"],
      ["240.0.0.1", "reserved"],
      ["255.255.255.255", "reserved"],
      ["2001:db8::1", "reserved"],
      ["2606:4700::1111", "public"],
      ["::ffff:127.0.0.1", "loopback"],
      ["::ffff:7f00:1", "loopback"],
      ["::ffff:10.0.0.1", "private"],
      ["64:ff9b::7f00:1", "loopback"],
      ["2002:7f00:1::", "loopback"],
      ["not-an-ip", "reserved"],
    ];
    for (const [address, cls] of table) expect(classifyAddress(address), address).toBe(cls);
    expect(embeddedIPv4("::ffff:a9fe:a9fe")).toBe("169.254.169.254");
    expect(embeddedIPv4("2606:4700::1111")).toBeUndefined();
    expect(embeddedIPv4("::1")).toBeUndefined();
  });
});
