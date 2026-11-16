import { createPrivateKey, createPublicKey, verify } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  AppJwtSigner,
  JWT_BACKDATE_SECONDS,
  JWT_LIFETIME_SECONDS,
  KeyFormatError,
  createAppJwt,
  importRs256PrivateKey,
  parsePrivateKeyPem,
  pkcs1ToPkcs8,
  signCompactRs256,
} from "../src/jwt.js";
import { appKeys } from "./keys.js";

// RFC 7515 appendix A.2: "Example JWS Using RSASSA-PKCS1-v1_5 SHA-256".
// RS256 with PKCS#1 v1.5 padding is deterministic, so the RFC's signature is
// an exact known answer for this key and signing input.
const RFC_JWK = {
  kty: "RSA",
  n: "ofgWCuLjybRlzo0tZWJjNiuSfb4p4fAkd_wWJcyQoTbji9k0l8W26mPddxHmfHQp-Vaw-4qPCJrcS2mJPMEzP1Pt0Bm4d4QlL-yRT-SFd2lZS-pCgNMsD1W_YpRPEwOWvG6b32690r2jZ47soMZo9wGzjb_7OMg0LOL-bSf63kpaSHSXndS5z5rexMdbBYUsLA9e-KXBdQOS-UTo7WTBEMa2R2CapHg665xsmtdVMTBQY4uDZlxvb3qCo5ZwKh9kG4LT6_I5IhlJH7aGhyxXFvUK-DWNmoudF8NAco9_h9iaGNj8q2ethFkMLs91kzk2PAcDTW9gb54h4FRWyuXpoQ",
  e: "AQAB",
  d: "Eq5xpGnNCivDflJsRQBXHx1hdR1k6Ulwe2JZD50LpXyWPEAeP88vLNO97IjlA7_GQ5sLKMgvfTeXZx9SE-7YwVol2NXOoAJe46sui395IW_GO-pWJ1O0BkTGoVEn2bKVRUCgu-GjBVaYLU6f3l9kJfFNS3E0QbVdxzubSu3Mkqzjkn439X0M_V51gfpRLI9JYanrC4D4qAdGcopV_0ZHHzQlBjudU2QvXt4ehNYTCBr6XCLQUShb1juUO1ZdiYoFaFQT5Tw8bGUl_x_jTj3ccPDVZFD9pIuhLhBOneufuBiB4cS98l2SR_RQyGWSeWjnczT0QU91p1DhOVRuOopznQ",
  p: "4BzEEOtIpmVdVEZNCqS7baC4crd0pqnRH_5IB3jw3bcxGn6QLvnEtfdUdiYrqBdss1l58BQ3KhooKeQTa9AB0Hw_Py5PJdTJNPY8cQn7ouZ2KKDcmnPGBY5t7yLc1QlQ5xHdwW1VhvKn-nXqhJTBgIPgtldC-KDV5z-y2XDwGUc",
  q: "uQPEfgmVtjL0Uyyx88GZFF1fOunH3-7cepKmtH4pxhtCoHqpWmT8YAmZxaewHgHAjLYsp1ZSe7zFYHj7C6ul7TjeLQeZD_YwD66t62wDmpe_HlB-TnBA-njbglfIsRLtXlnDzQkv5dTltRJ11BKBBypeeF6689rjcJIDEz9RWdc",
  dp: "BwKfV3Akq5_MFZDFZCnW-wzl-CCo83WoZvnLQwCTeDv8uzluRSnm71I3QCLdhrqE2e9YkxvuxdBfpT_PI7Yz-FOKnu1R6HsJeDCjn12Sk3vmAktV2zb34MCdy7cpdTh_YVr7tss2u6vneTwrA86rZtu5Mbr1C1XsmvkxHQAdYo0",
  dq: "h_96-mK1R_7glhsum81dZxjTnYynPbZpHziZjeeHcXYsXaaMwkOlODsWa7I9xXDoRwbKgB719rrmI2oKr6N3Do9U0ajaHF-NKJnwgjMd2w9cjz3_-kyNlxAr2v4IKhGNpmM5iIgOS1VZnOZ68m6_pbLBSp3nssTdlqvd0tIiTHU",
  qi: "IYd7DHOhrWvxkwPQsRM2tOgrjbcrfvtQJipd-DlcxyVuuM9sQLdgjVk2oy26F0EmpScGLq2MowX7fhd_QJQ3ydy5cY7YIBi87w93IKLEdfnbJtoOPLUW0ITrJReOgo1cq9SbsxYawBgfp_gh6A5603k2-ZQwVK0JKSHuLFkuQ3U",
};
const RFC_HEADER = '{"alg":"RS256"}';
const RFC_PAYLOAD = '{"iss":"joe",\r\n "exp":1300819380,\r\n "http://example.com/is_root":true}';
const RFC_COMPACT =
  "eyJhbGciOiJSUzI1NiJ9" +
  ".eyJpc3MiOiJqb2UiLA0KICJleHAiOjEzMDA4MTkzODAsDQogImh0dHA6Ly9leGFtcGxlLmNvbS9pc19yb290Ijp0cnVlfQ" +
  ".cC4hiUPoj9Eetdgtv3hF80EGrhuB__dzERat0XF9g2VtQgr9PJbu3XOiZj5RZmh7" +
  "AAuHIm4Bh-0Qc_lF5YKt_O8W2Fp5jujGbds9uJdbF9CUAr7t1dnZcAcQjbKBYNX4" +
  "BAynRFdiuB--f_nZLgrnbyTyWzO75vRK5h6xBArLIARNPvkSjtQBMHlb1L07Qe7K" +
  "0GarZRmB_eSN9383LcOLn6_dO--xi12jzDwusC-eOkHWEsqtFZESc6BfI7noOPqv" +
  "hJ1phCnvWh6IeYI2w9QOYEUipUTI8np6LbgGY9Fs98rqVt5AXLIhWkWywlVmtVrB" +
  "p0igcN_IoypGlUPQGe77Rw";

const rfcKey = createPrivateKey({ key: RFC_JWK, format: "jwk" });
const RFC_PKCS1_PEM = rfcKey.export({ type: "pkcs1", format: "pem" }) as string;
const RFC_PKCS8_PEM = rfcKey.export({ type: "pkcs8", format: "pem" }) as string;

describe("RS256 against RFC 7515 appendix A.2", () => {
  it("reproduces the RFC signature from the PKCS#1 PEM GitHub hands out", async () => {
    const key = await importRs256PrivateKey(RFC_PKCS1_PEM);
    expect(await signCompactRs256(key, RFC_HEADER, RFC_PAYLOAD)).toBe(RFC_COMPACT);
  });

  it("reproduces the RFC signature from a PKCS#8 PEM", async () => {
    const key = await importRs256PrivateKey(RFC_PKCS8_PEM);
    expect(await signCompactRs256(key, RFC_HEADER, RFC_PAYLOAD)).toBe(RFC_COMPACT);
  });

  it("wraps PKCS#1 into the same PKCS#8 bytes Node's own encoder produces", () => {
    const pkcs1 = rfcKey.export({ type: "pkcs1", format: "der" });
    const pkcs8 = rfcKey.export({ type: "pkcs8", format: "der" });
    expect(Buffer.from(pkcs1ToPkcs8(new Uint8Array(pkcs1))).equals(pkcs8)).toBe(true);
  });

  it("wraps a freshly generated App key the same way", () => {
    const big = createPrivateKey({ key: appKeys().privateKey, format: "pem" });
    const pkcs1 = big.export({ type: "pkcs1", format: "der" });
    expect(Buffer.from(pkcs1ToPkcs8(new Uint8Array(pkcs1))).equals(big.export({ type: "pkcs8", format: "der" }))).toBe(true);
  });
});

describe("GitHub App JWT", () => {
  it("carries iat 60 s in the past, exp under 10 minutes, iss, and verifies with the App public key", async () => {
    const { privateKey, publicKey } = appKeys();
    const now = 1_794_906_000;
    const jwt = await createAppJwt(await importRs256PrivateKey(privateKey), "Iv23liExample", now);
    const [header, payload, signature] = jwt.split(".") as [string, string, string];
    expect(JSON.parse(Buffer.from(header, "base64url").toString())).toEqual({ alg: "RS256", typ: "JWT" });
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString()) as Record<string, number | string>;
    expect(claims).toEqual({ iat: now - JWT_BACKDATE_SECONDS, exp: now + JWT_LIFETIME_SECONDS, iss: "Iv23liExample" });
    expect((claims.exp as number) - now).toBeLessThan(600);
    expect(verify("RSA-SHA256", Buffer.from(`${header}.${payload}`), createPublicKey(publicKey), Buffer.from(signature, "base64url"))).toBe(true);
  });

  it("reuses a token until a minute before expiry, then mints a new one", async () => {
    const clock = { now: 1_794_906_000 };
    const signer = new AppJwtSigner("Iv23liExample", appKeys().privateKey, () => clock.now);
    const first = await signer.token();
    clock.now += JWT_LIFETIME_SECONDS - 61;
    expect(await signer.token()).toBe(first);
    clock.now += 2;
    expect(await signer.token()).not.toBe(first);
  });
});

describe("private key parsing", () => {
  it("accepts a PEM whose newlines were escaped as \\n in a dashboard secret", () => {
    const escaped = RFC_PKCS1_PEM.trim().replace(/\n/g, "\\n");
    expect(parsePrivateKeyPem(escaped).format).toBe("pkcs1");
  });

  it("refuses an encrypted key", () => {
    const encrypted = rfcKey.export({ type: "pkcs8", format: "pem", cipher: "aes-256-cbc", passphrase: "pw" }) as string;
    expect(() => parsePrivateKeyPem(encrypted)).toThrow(KeyFormatError);
  });

  it("refuses a public key, mismatched labels, and garbage without echoing key material", () => {
    const publicPem = createPublicKey(rfcKey).export({ type: "spki", format: "pem" }) as string;
    const body = RFC_PKCS1_PEM.split("\n")[1] as string;
    const cases = [publicPem, RFC_PKCS1_PEM.replace("END RSA PRIVATE KEY", "END PRIVATE KEY"), "not a key", `-----BEGIN RSA PRIVATE KEY-----\n${"A".repeat(64)}\n-----END RSA PRIVATE KEY-----`];
    for (const input of cases) {
      let message = "";
      try {
        parsePrivateKeyPem(input);
      } catch (error) {
        expect(error).toBeInstanceOf(KeyFormatError);
        message = (error as Error).message;
      }
      expect(message).not.toBe("");
      expect(message).not.toContain(body.slice(0, 16));
    }
  });
});
