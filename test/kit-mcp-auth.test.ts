// The MCP server's token verifier (design-pr7 5.15) against real local servers: an authorization server on
// 127.0.0.1 serves its metadata, its JWKS and an introspection endpoint over node:http. Nothing here mocks fetch;
// the verifier gets the real global fetch and an injected clock.
import { createHmac, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  bearerOf,
  checkScopes,
  createTokenVerifier,
  isTokenFailure,
  protectedResourceMetadata,
  requiredScopes,
  resourceMetadataUrl,
  type AuthorizationConfig,
  type TokenFailure,
  type VerifiedToken,
} from "../src/kit-runtime/mcp/verify-token.js";

const PUBLIC_URL = "https://mcp.example.test/mcp";
const T0 = Date.UTC(2026, 11, 5, 12, 0, 0);

interface Signer { kid: string; alg: "RS256" | "ES256" | "EdDSA"; key: KeyObject; jwk: Record<string, unknown> }

function signer(kid: string, alg: Signer["alg"], modulusLength = 2048): Signer {
  const pair = alg === "RS256"
    ? generateKeyPairSync("rsa", { modulusLength })
    : alg === "ES256"
      ? generateKeyPairSync("ec", { namedCurve: "P-256" })
      : generateKeyPairSync("ed25519");
  return { kid, alg, key: pair.privateKey, jwk: { ...pair.publicKey.export({ format: "jwk" }), kid, use: "sig", alg } };
}

const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

function jwt(s: Signer, claims: Record<string, unknown>, header: Record<string, unknown> = {}): string {
  const head = b64({ alg: s.alg, typ: "at+jwt", kid: s.kid, ...header });
  const body = b64(claims);
  const data = Buffer.from(`${head}.${body}`);
  const signature = s.alg === "RS256"
    ? sign("sha256", data, s.key)
    : s.alg === "ES256"
      ? sign("sha256", data, { key: s.key, dsaEncoding: "ieee-p1363" })
      : sign(null, data, s.key);
  return `${head}.${body}.${signature.toString("base64url")}`;
}

interface AuthServer {
  issuer: string;
  counts: { metadata: number; jwks: number; introspect: number };
  keys: Array<Record<string, unknown>>;
  introspection: Map<string, Record<string, unknown>>;
  basic: string[];
  close(): Promise<void>;
}

async function body(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

async function startAuthServer(path = ""): Promise<AuthServer> {
  const state = {
    counts: { metadata: 0, jwks: 0, introspect: 0 },
    keys: [] as Array<Record<string, unknown>>,
    introspection: new Map<string, Record<string, unknown>>(),
    basic: [] as string[],
  };
  let issuer = "";
  const server: Server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const json = (status: number, value: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(value));
      };
      if (req.method === "GET" && url.pathname === `/.well-known/oauth-authorization-server${path}`) {
        state.counts.metadata += 1;
        return json(200, { issuer, jwks_uri: `${issuer}/jwks`, introspection_endpoint: `${issuer}/introspect` });
      }
      if (req.method === "GET" && url.pathname === `${path}/jwks`) {
        state.counts.jwks += 1;
        return json(200, { keys: state.keys });
      }
      if (req.method === "POST" && url.pathname === `${path}/introspect`) {
        state.counts.introspect += 1;
        state.basic.push(req.headers.authorization ?? "");
        const form = new URLSearchParams(await body(req));
        return json(200, state.introspection.get(form.get("token") ?? "") ?? { active: false });
      }
      json(404, { error: "not_found" });
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`;
  return {
    issuer,
    ...state,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

let as: AuthServer;
let clock = T0;
const rsa = signer("rsa-1", "RS256");
const ec = signer("ec-1", "ES256");
const ed = signer("ed-1", "EdDSA");

const claims = (extra: Record<string, unknown> = {}) => ({
  iss: as.issuer,
  sub: "user-1",
  aud: PUBLIC_URL,
  exp: Math.floor(clock / 1000) + 300,
  iat: Math.floor(clock / 1000),
  scope: "repos:read issues:write",
  ...extra,
});

function verifier(config: Partial<AuthorizationConfig> = {}, env: Record<string, string> = {}) {
  return createTokenVerifier({ servers: [as.issuer], ...config }, { fetch, now: () => clock, publicUrl: PUBLIC_URL, env });
}

function failure(value: VerifiedToken | TokenFailure): TokenFailure {
  if (!isTokenFailure(value)) throw new Error(`expected a failure, got ${JSON.stringify(value)}`);
  return value;
}

/** The description of a 401; any other result fails the test. */
function why(value: VerifiedToken | TokenFailure): string {
  const result = failure(value);
  if (result.status !== 401) throw new Error(`expected a 401, got ${JSON.stringify(result)}`);
  return result.description;
}

beforeAll(async () => {
  as = await startAuthServer();
});
afterAll(async () => {
  await as.close();
});
beforeEach(() => {
  clock = T0;
  as.keys.splice(0, as.keys.length, rsa.jwk, ec.jwk, ed.jwk);
  as.counts.metadata = 0;
  as.counts.jwks = 0;
  as.counts.introspect = 0;
  as.introspection.clear();
  as.basic.length = 0;
});

describe("JWT verification against a local JWKS", () => {
  it("accepts RS256, ES256 and EdDSA tokens signed by the issuer's keys", async () => {
    const check = verifier();
    for (const s of [rsa, ec, ed]) {
      const result = await check.verify(jwt(s, claims()));
      expect(result).toEqual({ issuer: as.issuer, subject: "user-1", scopes: ["repos:read", "issues:write"], expiresAt: Math.floor(T0 / 1000) + 300 });
    }
  });

  it("gives 401 to a token whose audience is another server", async () => {
    const check = verifier();
    const result = failure(await check.verify(jwt(rsa, claims({ aud: "https://other.example.test/mcp" }))));
    expect(result).toEqual({ status: 401, error: "invalid_token", description: "the token is not meant for this server" });
    const header = check.challenge(result, resourceMetadataUrl(PUBLIC_URL));
    expect(header).toBe(
      'Bearer error="invalid_token", resource_metadata="https://mcp.example.test/.well-known/oauth-protected-resource/mcp", error_description="the token is not meant for this server"',
    );
    // An array audience that contains this server passes; a configured audience replaces the public URL.
    expect(isTokenFailure(await check.verify(jwt(rsa, claims({ aud: ["https://other.example.test", `${PUBLIC_URL}/`] }))))).toBe(false);
    const fixed = verifier({ audience: "api://harbor" });
    expect(failure(await fixed.verify(jwt(rsa, claims()))).status).toBe(401);
    expect(isTokenFailure(await fixed.verify(jwt(rsa, claims({ aud: "api://harbor" }))))).toBe(false);
  });

  it("gives 403 insufficient_scope naming the missing scope, with the resource metadata URL in the challenge", async () => {
    const check = verifier({ scopes: ["mcp"] });
    const token = await check.verify(jwt(ec, claims({ scope: "mcp repos:read" })));
    if (isTokenFailure(token)) throw new Error("token should verify");
    const row = { auth: { required: true, scopes: [["repos:write", "admin"], ["repos:write", "org:write", "x"]] } };
    const need = requiredScopes(row, ["mcp"]);
    expect(need).toEqual([["mcp", "repos:write", "admin"], ["mcp", "repos:write", "org:write", "x"]]);
    const denied = failure(checkScopes(token, need));
    expect(denied).toEqual({ status: 403, error: "insufficient_scope", missing: ["repos:write", "admin"], scope: "mcp repos:write admin repos:read" });
    expect(check.challenge(denied, resourceMetadataUrl(PUBLIC_URL))).toBe(
      'Bearer error="insufficient_scope", scope="mcp repos:write admin repos:read", resource_metadata="https://mcp.example.test/.well-known/oauth-protected-resource/mcp", error_description="missing scope: repos:write admin"',
    );
    // The scp claim (array) is read when scope is absent, and one satisfied alternative is enough.
    const scp = await check.verify(jwt(ed, claims({ scope: undefined, scp: ["mcp", "repos:write", "admin"] })));
    if (isTokenFailure(scp)) throw new Error("scp token should verify");
    expect(checkScopes(scp, need)).toBe(scp);
    // An operation with no scopes needs the baseline only.
    expect(requiredScopes({ auth: { required: true } }, ["mcp"])).toEqual([["mcp"]]);
    expect(failure(checkScopes({ ...scp, scopes: [] }, requiredScopes({ auth: { required: false } }, ["mcp"])))).toMatchObject({ status: 403, missing: ["mcp"] });
  });

  it("refuses alg none and HS256 before asking the issuer for keys", async () => {
    const check = verifier();
    const head = (alg: string) => b64({ alg, typ: "JWT", kid: "rsa-1" });
    const payload = b64(claims());
    expect(why(await check.verify(`${head("none")}.${payload}.`))).toBe("the token's algorithm is not accepted");
    // The classic confusion: an HMAC keyed with the issuer's public key.
    const secret = JSON.stringify(rsa.jwk);
    const hs = createHmac("sha256", secret).update(`${head("HS256")}.${payload}`).digest("base64url");
    expect(why(await check.verify(`${head("HS256")}.${payload}.${hs}`))).toBe("the token's algorithm is not accepted");
    for (const alg of ["HS384", "HS512", "RS512", "PS256", "ES384", "Ed25519"]) {
      expect(failure(await check.verify(`${head(alg)}.${payload}.${hs}`)).status).toBe(401);
    }
    expect(as.counts).toEqual({ metadata: 0, jwks: 0, introspect: 0 });
  });

  it("fetches the JWKS once for 100 calls", async () => {
    const check = verifier();
    const token = jwt(rsa, claims());
    const results = await Promise.all(Array.from({ length: 50 }, () => check.verify(token)));
    for (let index = 0; index < 50; index += 1) results.push(await check.verify(token));
    expect(results.filter(isTokenFailure)).toEqual([]);
    expect(results).toHaveLength(100);
    expect(as.counts).toEqual({ metadata: 1, jwks: 1, introspect: 0 });
  });

  it("refetches on an unknown kid at most once a minute, and picks up a rotated key", async () => {
    const check = verifier();
    expect(isTokenFailure(await check.verify(jwt(rsa, claims())))).toBe(false);
    expect(as.counts.jwks).toBe(1);
    const next = signer("rsa-2", "RS256");
    // Within the minute an unknown kid fails without a fetch.
    clock += 30_000;
    expect(why(await check.verify(jwt(next, claims())))).toBe("no key of the issuer matches the token");
    expect(as.counts.jwks).toBe(1);
    // After the minute one refetch; the key is not published yet, so it still fails.
    clock += 31_000;
    for (let index = 0; index < 20; index += 1) expect(failure(await check.verify(jwt(next, claims({ jti: String(index) })))).status).toBe(401);
    expect(as.counts.jwks).toBe(2);
    // The issuer rotates: the next minute's refetch finds the key.
    as.keys.push(next.jwk);
    clock += 30_000;
    expect(failure(await check.verify(jwt(next, claims()))).status).toBe(401);
    expect(as.counts.jwks).toBe(2);
    clock += 31_000;
    expect(isTokenFailure(await check.verify(jwt(next, claims())))).toBe(false);
    expect(as.counts.jwks).toBe(3);
    // Unknown-kid refetches reuse the metadata; only the 10 minute expiry asks for it again.
    expect(as.counts.metadata).toBe(1);
    clock += 10 * 60_000;
    expect(isTokenFailure(await check.verify(jwt(rsa, claims())))).toBe(false);
    expect(as.counts).toMatchObject({ metadata: 2, jwks: 4 });
  });

  it("checks issuer, signature, expiry and not-before", async () => {
    const check = verifier();
    const stranger = await startAuthServer();
    try {
      stranger.keys.push(rsa.jwk);
      expect(why(await check.verify(jwt(rsa, claims({ iss: stranger.issuer }))))).toBe("the token's issuer is not accepted");
      expect(stranger.counts.metadata + stranger.counts.jwks).toBe(0);
    } finally {
      await stranger.close();
    }
    const [head, , sig] = jwt(rsa, claims()).split(".");
    const forged = `${head}.${b64(claims({ scope: "admin" }))}.${sig}`;
    expect(why(await check.verify(forged))).toBe("the token's signature is not valid");
    const now = Math.floor(clock / 1000);
    expect(why(await check.verify(jwt(ec, claims({ exp: now - 61 }))))).toBe("the token has expired");
    expect(isTokenFailure(await check.verify(jwt(ec, claims({ exp: now - 59 }))))).toBe(false);
    expect(why(await check.verify(jwt(ec, claims({ exp: undefined }))))).toBe("the token has no valid expiry");
    expect(why(await check.verify(jwt(ed, claims({ nbf: now + 61 }))))).toBe("the token is not valid yet");
    expect(isTokenFailure(await check.verify(jwt(ed, claims({ nbf: now + 59 }))))).toBe(false);
    expect(failure(await check.verify(jwt(rsa, claims(), { crit: ["exp"] }))).status).toBe(401);
    expect(failure(await check.verify(jwt(rsa, claims(), { typ: "dpop+jwt" }))).status).toBe(401);
    expect(why(await check.verify("not-a-token"))).toBe("the token is malformed");
  });

  it("refuses an RSA key under 2048 bits and a key whose alg or use does not match", async () => {
    const weak = signer("weak", "RS256", 1024);
    const misuse = signer("enc", "ES256");
    as.keys.push(weak.jwk, { ...misuse.jwk, use: "enc" });
    const check = verifier();
    expect(why(await check.verify(jwt(weak, claims())))).toBe("no key of the issuer matches the token");
    expect(why(await check.verify(jwt(misuse, claims())))).toBe("no key of the issuer matches the token");
    // An ES256 key listed for RS256 is not used for an RS256 token.
    const mislabeled = { ...ec.jwk, kid: "mislabeled" };
    as.keys.push(mislabeled);
    expect(failure(await check.verify(jwt({ ...rsa, kid: "mislabeled" }, claims()))).status).toBe(401);
  });

  it("finds keys of an issuer with a path through RFC 8414 path insertion", async () => {
    const tenant = await startAuthServer("/tenant-a");
    try {
      tenant.keys.push(ed.jwk);
      const check = createTokenVerifier({ servers: [tenant.issuer] }, { fetch, now: () => clock, publicUrl: PUBLIC_URL });
      expect(isTokenFailure(await check.verify(jwt(ed, { ...claims(), iss: tenant.issuer })))).toBe(false);
      expect(tenant.counts).toMatchObject({ metadata: 1, jwks: 1 });
    } finally {
      await tenant.close();
    }
  });

  it("fails closed when the issuer cannot be reached", async () => {
    const gone = await startAuthServer();
    const issuer = gone.issuer;
    await gone.close();
    const check = createTokenVerifier({ servers: [issuer] }, { fetch, now: () => clock, publicUrl: PUBLIC_URL });
    expect(failure(await check.verify(jwt(rsa, { ...claims(), iss: issuer }))).status).toBe(401);
  });
});

describe("introspection (RFC 7662)", () => {
  const env = { HARBOR_MCP_CLIENT_ID: "mcp-server", HARBOR_MCP_CLIENT_SECRET: "s3cret:with/odd chars" };
  const config = () => ({
    introspection: { url: `${as.issuer}/introspect`, clientIdEnv: "HARBOR_MCP_CLIENT_ID", clientSecretEnv: "HARBOR_MCP_CLIENT_SECRET" },
  });

  it("gives 401 when the endpoint answers active false", async () => {
    const check = verifier(config(), env);
    as.introspection.set("opaque-revoked", { active: false, aud: PUBLIC_URL, scope: "repos:read" });
    expect(failure(await check.verify("opaque-revoked"))).toEqual({ status: 401, error: "invalid_token", description: "the token is not active" });
    expect(why(await check.verify("opaque-unknown"))).toBe("the token is not active");
    expect(as.counts.introspect).toBe(2);
    const expected = `Basic ${Buffer.from(`mcp-server:${encodeURIComponent(env.HARBOR_MCP_CLIENT_SECRET)}`).toString("base64")}`;
    expect(as.basic).toEqual([expected, expected]);
  });

  it("accepts an active token for this audience and checks aud, iss and exp", async () => {
    const check = verifier(config(), env);
    const now = Math.floor(clock / 1000);
    as.introspection.set("ok", { active: true, iss: as.issuer, aud: [PUBLIC_URL], scope: "repos:read", sub: "u", client_id: "c", exp: now + 60 });
    expect(await check.verify("ok")).toEqual({ issuer: as.issuer, scopes: ["repos:read"], subject: "u", clientId: "c", expiresAt: now + 60 });
    as.introspection.set("other-aud", { active: true, aud: "https://other.example.test" });
    expect(why(await check.verify("other-aud"))).toBe("the token is not meant for this server");
    as.introspection.set("no-aud", { active: true, scope: "repos:read" });
    expect(why(await check.verify("no-aud"))).toBe("the token is not meant for this server");
    as.introspection.set("stranger", { active: true, iss: "https://stranger.example.test", aud: PUBLIC_URL });
    expect(why(await check.verify("stranger"))).toBe("the token's issuer is not accepted");
    as.introspection.set("old", { active: true, aud: PUBLIC_URL, exp: now - 120 });
    expect(why(await check.verify("old"))).toBe("the token has expired");
    as.introspection.set("truthy", { active: "true", aud: PUBLIC_URL });
    expect(why(await check.verify("truthy"))).toBe("the token is not active");
  });

  it("refuses to start without the client credentials or with a plain http endpoint", () => {
    expect(() => verifier(config(), {})).toThrow(/needs HARBOR_MCP_CLIENT_ID and HARBOR_MCP_CLIENT_SECRET/);
    expect(() => verifier({ introspection: { ...config().introspection, url: "http://as.example.test/introspect" } }, env)).toThrow(/must be an https URL/);
  });
});

describe("start-time config and metadata", () => {
  it("refuses a config it cannot check safely", () => {
    expect(() => createTokenVerifier({ servers: [] }, { fetch, now: () => clock, publicUrl: PUBLIC_URL })).toThrow(/at least one issuer/);
    expect(() => createTokenVerifier({ servers: ["http://as.example.test"] }, { fetch, now: () => clock, publicUrl: PUBLIC_URL })).toThrow(/https URL/);
    expect(() => createTokenVerifier({ servers: ["https://as.example.test"] }, { fetch, now: () => clock })).toThrow(/audience/);
  });

  it("serves RFC 9728 metadata and a challenge for a request without a token", () => {
    const config = { servers: ["https://as.example.test"], scopes: ["mcp"] };
    expect(protectedResourceMetadata(config, PUBLIC_URL, { scopes: ["repos:read"], name: "Harbor" })).toEqual({
      resource: PUBLIC_URL,
      resource_name: "Harbor",
      authorization_servers: ["https://as.example.test"],
      scopes_supported: ["mcp", "repos:read"],
      bearer_methods_supported: ["header"],
    });
    expect(resourceMetadataUrl("https://mcp.example.test/")).toBe("https://mcp.example.test/.well-known/oauth-protected-resource");
    const check = createTokenVerifier(config, { fetch, now: () => clock, publicUrl: PUBLIC_URL });
    expect(check.challenge(undefined, resourceMetadataUrl(PUBLIC_URL))).toBe(
      'Bearer scope="mcp", resource_metadata="https://mcp.example.test/.well-known/oauth-protected-resource/mcp"',
    );
    expect(bearerOf("Bearer abc.def-ghi")).toBe("abc.def-ghi");
    expect(bearerOf("bearer   abc")).toBe("abc");
    expect(bearerOf("Basic abc")).toBeUndefined();
    expect(bearerOf("Bearer a b")).toBeUndefined();
  });
});
