import assert from "node:assert/strict";
import { test } from "node:test";
import { CONSTANTS } from "../src/constants.ts";
import { REDACTED, redactBody, redactHeaders, redactText, redactUrl, rulesOf } from "../src/redact.ts";

const kit = { ...CONSTANTS, authSchemes: [...CONSTANTS.authSchemes, { id: "key", placement: { header: "X-Kit-Key" }, env: "K" }] };

test("headers: the contract list and the kit's own credential headers, any case", () => {
  assert.ok(rulesOf(kit).headers.has("x-kit-key"));
  const out = redactHeaders(new Headers({ Authorization: "Bearer s", "X-Kit-Key": "k", accept: "application/json" }), kit);
  assert.deepEqual(out, { accept: "application/json", authorization: REDACTED, "x-kit-key": REDACTED });
});

test("url: query names by the contract pattern; similar names kept", () => {
  const out = new URL(redactUrl("https://h/p?api_key=a&access-token=b&keyword=c&monkey=d", CONSTANTS));
  assert.equal(out.searchParams.get("api_key"), REDACTED);
  assert.equal(out.searchParams.get("access-token"), REDACTED);
  assert.equal(out.searchParams.get("keyword"), "c");
  assert.equal(out.searchParams.get("monkey"), "d");
});

test("body and text: sensitive keys at any depth, binary, cycles and every sent secret", () => {
  const cyclic: Record<string, unknown> = { user: "ada" };
  cyclic.self = cyclic;
  assert.deepEqual(redactBody({ password: "p", nested: { refresh_token: "r", note: "key sk_123456 here" }, bytes: new Uint8Array([1]) }, CONSTANTS, ["sk_123456"]), { password: REDACTED, nested: { refresh_token: REDACTED, note: `key ${REDACTED} here` }, bytes: "[BINARY]" });
  assert.deepEqual(redactBody(cyclic, CONSTANTS), { user: "ada", self: "[CIRCULAR]" });
  assert.equal(redactText("the key sk_live_1 failed", ["sk_live_1"]), `the key ${REDACTED} failed`);
  assert.equal(redactText("abc", ["ab"]), "abc");
});
