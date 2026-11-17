// GitHub App authentication: an RS256 JSON Web Token signed with the App's
// private key, built on WebCrypto only.
//
// GitHub hands out the private key as a PKCS#1 PEM ("BEGIN RSA PRIVATE KEY").
// WebCrypto imports RSA private keys only as PKCS#8, so a PKCS#1 key is wrapped
// in a PKCS#8 PrivateKeyInfo here. That wrapper is fixed DER: version 0, the
// rsaEncryption algorithm identifier with NULL parameters, and the PKCS#1 bytes
// inside an OCTET STRING.
//
// Claims follow GitHub's documentation: `iat` 60 seconds in the past against
// clock drift, `exp` at most 10 minutes ahead (this code uses 9), `iss` the
// App's client ID (recommended) or numeric App ID.

import { base64Decode, base64UrlEncode, utf8 } from "./bytes.js";

// The WebCrypto key type, named without depending on the DOM lib or on how
// @types/node declares the CryptoKey global.
export type SigningKey = Awaited<ReturnType<typeof crypto.subtle.importKey>>;

export class KeyFormatError extends Error {
  override name = "KeyFormatError";
}

const PKCS1_LABEL = "RSA PRIVATE KEY";
const PKCS8_LABEL = "PRIVATE KEY";

// SEQUENCE { OBJECT IDENTIFIER 1.2.840.113549.1.1.1 rsaEncryption, NULL }
const RSA_ALGORITHM_IDENTIFIER = Uint8Array.from([
  0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00,
]);
// INTEGER 0
const VERSION_ZERO = Uint8Array.from([0x02, 0x01, 0x00]);

export type PemKey = { format: "pkcs1" | "pkcs8"; der: Uint8Array };

// Accepts a PEM as stored in an environment binding. Secrets pasted into a
// dashboard often arrive with literal "\n" sequences instead of newlines, so
// those are normalized first. Encrypted keys and anything that is not an RSA
// private key are refused with a message that never echoes key material.
export function parsePrivateKeyPem(input: string): PemKey {
  const text = input.replace(/\\n/g, "\n").trim();
  if (/ENCRYPTED/.test(text)) {
    throw new KeyFormatError("encrypted private keys are not supported; store the unencrypted PEM as a secret");
  }
  const match = /^-----BEGIN ([A-Z ]+)-----\s*([A-Za-z0-9+/=\s]+?)\s*-----END ([A-Z ]+)-----$/.exec(text);
  if (match === null) throw new KeyFormatError("private key is not a PEM block");
  const [, begin, body, end] = match;
  if (begin !== end) throw new KeyFormatError("private key PEM labels do not match");
  if (begin !== PKCS1_LABEL && begin !== PKCS8_LABEL) {
    throw new KeyFormatError(`unsupported PEM label; expected "${PKCS1_LABEL}" or "${PKCS8_LABEL}"`);
  }
  let der: Uint8Array;
  try {
    der = base64Decode((body as string).replace(/\s+/g, ""));
  } catch {
    throw new KeyFormatError("private key PEM body is not base64");
  }
  if (der.length === 0 || der[0] !== 0x30) throw new KeyFormatError("private key DER does not start with a SEQUENCE");
  return { format: begin === PKCS1_LABEL ? "pkcs1" : "pkcs8", der };
}

function derLength(length: number): Uint8Array {
  if (length < 0x80) return Uint8Array.from([length]);
  const bytes: number[] = [];
  let rest = length;
  while (rest > 0) {
    bytes.unshift(rest & 0xff);
    rest = Math.floor(rest / 256);
  }
  return Uint8Array.from([0x80 | bytes.length, ...bytes]);
}

function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

export function pkcs1ToPkcs8(pkcs1: Uint8Array): Uint8Array {
  const octetString = concat([Uint8Array.from([0x04]), derLength(pkcs1.length), pkcs1]);
  const inner = concat([VERSION_ZERO, RSA_ALGORITHM_IDENTIFIER, octetString]);
  return concat([Uint8Array.from([0x30]), derLength(inner.length), inner]);
}

export async function importRs256PrivateKey(pem: string): Promise<SigningKey> {
  const key = parsePrivateKeyPem(pem);
  const pkcs8 = key.format === "pkcs1" ? pkcs1ToPkcs8(key.der) : key.der;
  try {
    return await crypto.subtle.importKey(
      "pkcs8",
      pkcs8,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["sign"],
    );
  } catch {
    throw new KeyFormatError("private key could not be imported as an RSA signing key");
  }
}

// Signs `<base64url header>.<base64url payload>` and returns the compact JWS.
// The header and payload strings are taken as given so a published test vector
// (RFC 7515 appendix A.2, whose payload contains CR LF) can be reproduced byte
// for byte.
export async function signCompactRs256(key: SigningKey, headerJson: string, payloadJson: string): Promise<string> {
  const signingInput = `${base64UrlEncode(utf8(headerJson))}.${base64UrlEncode(utf8(payloadJson))}`;
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, utf8(signingInput));
  return `${signingInput}.${base64UrlEncode(new Uint8Array(signature))}`;
}

export type AppJwtClaims = { iat: number; exp: number; iss: string };

export const JWT_BACKDATE_SECONDS = 60;
export const JWT_LIFETIME_SECONDS = 540;

export function appJwtClaims(issuer: string, nowSeconds: number): AppJwtClaims {
  return { iat: nowSeconds - JWT_BACKDATE_SECONDS, exp: nowSeconds + JWT_LIFETIME_SECONDS, iss: issuer };
}

export async function createAppJwt(key: SigningKey, issuer: string, nowSeconds: number): Promise<string> {
  const claims = appJwtClaims(issuer, nowSeconds);
  return signCompactRs256(key, JSON.stringify({ alg: "RS256", typ: "JWT" }), JSON.stringify(claims));
}

// Mints App JWTs and reuses one until a minute before it expires. Holds the
// imported key, never the PEM text.
export class AppJwtSigner {
  #key: Promise<SigningKey> | null = null;
  #cached: { token: string; exp: number } | null = null;

  constructor(
    private readonly issuer: string,
    private readonly privateKeyPem: string,
    private readonly nowSeconds: () => number,
  ) {}

  async token(): Promise<string> {
    const now = this.nowSeconds();
    if (this.#cached !== null && this.#cached.exp - 60 > now) return this.#cached.token;
    this.#key ??= importRs256PrivateKey(this.privateKeyPem);
    let key: SigningKey;
    try {
      key = await this.#key;
    } catch (error) {
      this.#key = null;
      throw error;
    }
    const token = await createAppJwt(key, this.issuer, now);
    this.#cached = { token, exp: now + JWT_LIFETIME_SECONDS };
    return token;
  }
}
