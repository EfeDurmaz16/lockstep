// A local OAuth authorization server for the MCP token check tests (design-pr7 5.15): RFC 8414 metadata, a JWKS
// and an RFC 7662 introspection endpoint over node:http on 127.0.0.1, plus key pairs and a JWT signer. Real sockets;
// nothing mocks fetch.
import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export interface Signer { kid: string; alg: "RS256" | "ES256" | "EdDSA"; key: KeyObject; jwk: Record<string, unknown> }

export function signer(kid: string, alg: Signer["alg"], modulusLength = 2048): Signer {
  const pair = alg === "RS256"
    ? generateKeyPairSync("rsa", { modulusLength })
    : alg === "ES256"
      ? generateKeyPairSync("ec", { namedCurve: "P-256" })
      : generateKeyPairSync("ed25519");
  return { kid, alg, key: pair.privateKey, jwk: { ...pair.publicKey.export({ format: "jwk" }), kid, use: "sig", alg } };
}

export const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

export function jwt(s: Signer, claims: Record<string, unknown>, header: Record<string, unknown> = {}): string {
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

export interface AuthServer {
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

export async function startAuthServer(path = ""): Promise<AuthServer> {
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
