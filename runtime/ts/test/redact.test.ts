import assert from "node:assert/strict";
import { test } from "node:test";
import { Upload } from "../src/multipart.ts";
import { SENSITIVE_HEADER_NAMES, bodyCredentialLike, credentialLike, redactBody, redactHeaders, redactUrl } from "../src/redact.ts";

test("headers: the always-sensitive set and credential-like names are redacted, others kept", () => {
  const out = redactHeaders({ Authorization: "Bearer sk", cookie: "a=b", "x-api-key": "k", "x-session-token": "t", accept: "application/json" });
  assert.deepEqual(out, { Authorization: "[REDACTED]", cookie: "[REDACTED]", "x-api-key": "[REDACTED]", "x-session-token": "[REDACTED]", accept: "application/json" });
});

test("the header set comes from the kit's auth schemes plus the fixed four", () => {
  assert.deepEqual([...SENSITIVE_HEADER_NAMES], ["authorization", "cookie", "proxy-authorization", "set-cookie"]);
});

test("credential-like names", () => {
  for (const name of ["password", "private_key", "client-secret", "api_key", "accessToken", "credentials", "webhook_signature"]) assert.equal(credentialLike(name), true, name);
  for (const name of ["name", "email", "monkey_business"]) assert.equal(credentialLike(name), false, name);
  assert.equal(bodyCredentialLike("PASSWORD"), true);
});

test("url: credential query values and credential-named path segments are redacted", () => {
  const url = new URL("https://api.example.com/v1/keys/sk_live_1/items?api_key=abc&limit=10&token=t");
  assert.equal(redactUrl(url, "/v1/keys/{secret_key}/items"), "https://api.example.com/v1/keys/[REDACTED]/items?api_key=%5BREDACTED%5D&limit=10&token=%5BREDACTED%5D");
  assert.equal(redactUrl(new URL("https://h/v1/orders/o_1"), "/v1/orders/{id}"), "https://h/v1/orders/o_1");
});

test("body: credential keys, binary values, upload data and cycles", () => {
  const cyclic: Record<string, unknown> = { name: "a" };
  cyclic.self = cyclic;
  assert.deepEqual(redactBody({ password: "p", nested: { client_secret: "s", ok: 1 }, list: [{ token: "t" }] }), { password: "[REDACTED]", nested: { client_secret: "[REDACTED]", ok: 1 }, list: [{ token: "[REDACTED]" }] });
  assert.equal(redactBody(new Uint8Array([1, 2])), "[BINARY]");
  assert.deepEqual(redactBody({ file: new Upload("bytes", "a.txt", "text/plain") }), { file: { data: "[BINARY]", filename: "a.txt", contentType: "text/plain" } });
  assert.deepEqual(redactBody(cyclic), { name: "a", self: "[CIRCULAR]" });
  assert.equal(redactBody("plain"), "plain");
});
