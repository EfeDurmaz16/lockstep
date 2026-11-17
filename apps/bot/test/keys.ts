import { generateKeyPairSync } from "node:crypto";

let keys: { privateKey: string; publicKey: string } | null = null;

// GitHub hands out PKCS#1 PEM keys ("BEGIN RSA PRIVATE KEY"), so the test App
// key is PKCS#1 too. Generated once per test file, never written to disk.
export function appKeys(): { privateKey: string; publicKey: string } {
  keys ??= generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs1", format: "pem" },
  });
  return keys;
}
