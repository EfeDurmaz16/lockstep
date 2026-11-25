// installLegacyGuards: process.env cut down to the allowlisted view, and the global fetch wrapped with
// the runtime's address and redirect rules. Real sockets: wirekit recording servers on loopback.
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { classifyAddress, type AddressClass } from "../src/runtime/address.js";
import { createRuntimeContext, type RuntimeContext } from "../src/runtime/context.js";
import { installLegacyGuards, type LegacyGuardOptions } from "../src/runtime/legacy.js";
import { NetRefused } from "../src/runtime/net.js";
import { startRecordingServer, type RecordingServer } from "../src/wirekit/index.js";

const SECRET = "legacy_guard_secret_token_value";
let a: RecordingServer;
let b: RecordingServer;
let undo: (() => void) | undefined;
let lines: string[] = [];

function runtime(env: Record<string, string> = {}): RuntimeContext {
  const ctx = createRuntimeContext({ processEnv: { PATH: process.env.PATH, HOME: process.env.HOME, LOCKSTEP_TOKEN: SECRET, ...env } });
  ctx.creds.add("LOCKSTEP_TOKEN", SECRET, { from: "env" });
  return ctx;
}

function install(options: Partial<LegacyGuardOptions> = {}, ctx = runtime()): void {
  lines = [];
  undo = installLegacyGuards(ctx, { allowPrivateHosts: false, stderr: { write: (text: string) => lines.push(text) }, ...options });
}

/** The fetch as code in a legacy file sees it: whatever global fetch is installed when it runs. */
function legacyFetch(input: string, init?: RequestInit): Promise<Response> {
  return globalThis.fetch(input, init);
}

async function refusal(promise: Promise<unknown>): Promise<NetRefused> {
  const error = await promise.then(
    () => undefined,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(TypeError);
  expect((error as Error).message).toMatch(/^refused: /);
  const cause = (error as Error & { cause?: unknown }).cause;
  expect(cause).toBeInstanceOf(NetRefused);
  return cause as NetRefused;
}

beforeAll(async () => {
  a = await startRecordingServer();
  b = await startRecordingServer();
  b.load({ steps: [], fallback: { status: 200, headers: { "content-type": "application/json" }, body: { json: { at: "b" } } } });
});

afterEach(() => {
  undo?.();
  undo = undefined;
});

afterAll(async () => {
  await a.close();
  await b.close();
});

describe("installLegacyGuards: the environment", () => {
  it("cuts process.env down to the view, adds env-file names, and undo puts it back", () => {
    const before = { ...process.env };
    process.env.LEGACY_FOREIGN_CANARY = "foreign_value";
    try {
      const ctx = createRuntimeContext({ processEnv: { ...process.env, LOCKSTEP_FROM_VIEW: "view_value" } });
      install({}, ctx);
      expect(process.env.LEGACY_FOREIGN_CANARY).toBeUndefined();
      expect(process.env.LOCKSTEP_FROM_VIEW).toBe("view_value");
      expect(Object.keys(process.env).every((name) => ctx.env.has(name))).toBe(true);
      expect(installLegacyGuards(ctx, { allowPrivateHosts: false })).toBe(undo);
      undo!();
      undo = undefined;
      expect(process.env.LEGACY_FOREIGN_CANARY).toBe("foreign_value");
      expect(process.env.LOCKSTEP_FROM_VIEW).toBeUndefined();
    } finally {
      delete process.env.LEGACY_FOREIGN_CANARY;
      expect(process.env).toEqual(before);
    }
  });
});

describe("installLegacyGuards: the global fetch", () => {
  it("follows a redirect between two loopback origins and drops the credential headers on the way", async () => {
    a.load({ steps: [], fallback: { status: 302, headers: { location: `${b.url}/landed` } } });
    install();
    const response = await legacyFetch(`${a.url}/start`, { headers: { "x-api-key": SECRET, authorization: `Bearer ${SECRET}`, accept: "application/json" } });
    expect(response.status).toBe(200);
    expect(response.redirected).toBe(true);
    expect(response.url).toBe(`${b.url}/landed`);
    expect(await response.json()).toEqual({ at: "b" });
    const atA = a.exchanges().at(-1)!.request.headers;
    expect(atA).toContainEqual(["x-api-key", SECRET]);
    const atB = b.exchanges().at(-1)!.request.headers;
    expect(atB.some(([, value]) => value.includes(SECRET))).toBe(false);
    expect(atB).toContainEqual(["accept", "application/json"]);
  });

  it("refuses a redirect to a metadata address and to an IPv6 form of loopback, with one stderr line each", async () => {
    install();
    const seenAtB = b.exchanges().length;
    for (const location of ["http://169.254.169.254/latest/meta-data/", `http://[::ffff:127.0.0.1]:${b.port}/mapped`]) {
      a.load({ steps: [], fallback: { status: 302, headers: { location } } });
      const refused = await refusal(legacyFetch(`${a.url}/hop`));
      expect(refused.code).toBe("address");
      expect(refused.message).toMatch(/not a public host/);
    }
    expect(b.exchanges().length).toBe(seenAtB);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^lockstep: refused http:\/\/169\.254\.169\.254\/latest\/meta-data\/: .*a metadata address/);
    expect(lines[1]).toMatch(/^lockstep: refused http:\/\/\[::ffff:7f00:1\]:\d+\/mapped: .*an IPv6 form of 127\.0\.0\.1/);
  });

  it("refuses 0.0.0.0, IPv6 forms of loopback and of the metadata address on the first URL", async () => {
    install();
    const seen = b.exchanges().length;
    for (const url of [`http://0.0.0.0:${b.port}/zero`, `http://[::ffff:127.0.0.1]:${b.port}/mapped`, "https://[::ffff:169.254.169.254]/x", "http://[fd00:ec2::254]/", "http://[::]/"]) {
      const refused = await refusal(legacyFetch(url));
      expect(refused.code, url).toBe("address");
    }
    expect(b.exchanges().length).toBe(seen);
  });

  it("refuses a redirect from a first URL that is not loopback to a loopback one", async () => {
    // The injected classifier calls 127.0.0.1 public, so the first URL is not loopback; localhost is.
    const classify = (address: string): AddressClass => (address === "127.0.0.1" ? "public" : classifyAddress(address));
    install({ classify });
    a.load({ steps: [], fallback: { status: 302, headers: { location: `http://localhost:${b.port}/internal` } } });
    const seen = b.exchanges().length;
    const refused = await refusal(legacyFetch(`${a.url}/public`));
    expect(refused.detail).toMatch(/loopback address and the first URL was not loopback/);
    expect(b.exchanges().length).toBe(seen);
  });

  it("checks every address a name resolves to (injected lookup), and private needs --allow-private-hosts", async () => {
    const lookup = async (host: string): Promise<string[]> => (host === "intranet.example.test" ? ["10.0.0.7"] : host === "meta.example.test" ? ["93.184.215.14", "169.254.169.254"] : ["93.184.215.14"]);
    install({ lookup });
    expect((await refusal(legacyFetch("https://intranet.example.test/x"))).detail).toMatch(/resolves to 10\.0\.0\.7, a private address, not a public host \(--allow-private-hosts allows it\)/);
    expect((await refusal(legacyFetch("https://meta.example.test/x"))).detail).toMatch(/169\.254\.169\.254, a metadata address/);
    undo!();
    // With the flag a private address is let through to the request itself (which here fails on DNS, not on the guard).
    install({ lookup, allowPrivateHosts: true });
    const error = await legacyFetch("https://intranet.example.test/x").then(() => undefined, (caught: unknown) => caught as Error);
    expect(error?.message ?? "").not.toMatch(/^refused/);
  });

  it("refuses a registered token over plain http to a host that is not loopback, and sends nothing", async () => {
    install({ classify: (address) => (address === "127.0.0.1" ? "public" : classifyAddress(address)) });
    b.load({ steps: [], fallback: { status: 200, body: { json: {} } } });
    const seen = b.exchanges().length;
    const refused = await refusal(legacyFetch(`${b.url}/plain`, { headers: { "x-api-key": SECRET } }));
    expect(refused.code).toBe("credential");
    expect(refused.detail).toBe(`a token over plain http to 127.0.0.1:${b.port}; use https or a loopback address`);
    expect(b.exchanges().length).toBe(seen);
    // Without a token the same request goes out.
    expect((await legacyFetch(`${b.url}/plain`)).status).toBe(200);
  });

  it("turns a 303 and a 302 after POST into GET without the body, and leaves redirect: manual to the caller", async () => {
    install();
    a.load({ steps: [{ match: { path: "/see-other" }, respond: [{ status: 303, headers: { location: `${b.url}/after` } }] }, { match: { path: "/manual" }, respond: [{ status: 302, headers: { location: "http://169.254.169.254/" } }] }] });
    const response = await legacyFetch(`${a.url}/see-other`, { method: "POST", body: "payload", headers: { "content-type": "text/plain" } });
    expect(response.status).toBe(200);
    const last = b.exchanges().at(-1)!.request;
    expect(last.method).toBe("GET");
    expect(last.bodyBytes).toBe(0);
    const manual = await legacyFetch(`${a.url}/manual`, { redirect: "manual" });
    expect(manual.status).toBe(302);
    expect(manual.headers.get("location")).toBe("http://169.254.169.254/");
  });

  it("stops after five hops", async () => {
    install();
    a.load({ steps: [], fallback: { status: 302, headers: { location: "/again" } } });
    const refused = await refusal(legacyFetch(`${a.url}/loop`));
    expect(refused.code).toBe("redirect");
    expect(refused.detail).toMatch(/redirected more than 5 times/);
  });

  it("undo puts the original fetch back", async () => {
    const original = globalThis.fetch;
    install();
    expect(globalThis.fetch).not.toBe(original);
    undo!();
    undo = undefined;
    expect(globalThis.fetch).toBe(original);
  });
});
