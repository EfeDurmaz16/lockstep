import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { WebhookVerificationError, verifyWebhook, verifyWebhookSync, type WebhookScheme, type WebhookVerifyInput } from "../src/webhooks.ts";

// The declared HMAC schemes a kit's lockstep.yaml can name (webhooks.signature): hmac-sha256 or hmac-sha512, a
// literal signature prefix such as `v1=`, the timestamp tolerance, any header names and a signed-content template.
// runtime/testdata/webhook-schemes.json holds the cases in the shape of the pure vectors; Python and Go run the
// same file. Both entry points run every case: verifyWebhook (WebCrypto) and verifyWebhookSync (node:crypto).

const here = dirname(fileURLToPath(import.meta.url));
interface SchemeCase { id: string; input: Record<string, unknown>; expect: { valid: boolean; reason?: string } }
const cases = JSON.parse(readFileSync(resolve(here, "../../testdata/webhook-schemes.json"), "utf8")) as SchemeCase[];

function inputOf(given: Record<string, unknown>): WebhookVerifyInput {
  const kind = given.scheme === "hmac-sha512" ? "hmac-sha512" : "hmac-sha256";
  const scheme: WebhookScheme = {
    kind,
    signatureHeader: String(given.signatureHeader),
    timestampHeader: String(given.timestampHeader),
    encoding: given.encoding === "base64" ? "base64" : "hex",
    signedContent: String(given.signedContent),
    ...(typeof given.prefix === "string" ? { prefix: given.prefix } : {}),
  };
  return { payload: String(given.body), headers: given.headers as Record<string, string | string[]>, secret: String(given.secret), toleranceS: Number(given.toleranceS), nowS: Number(given.nowS), scheme };
}

function outcome(run: () => unknown): { valid: boolean; reason?: string } {
  try {
    run();
    return { valid: true };
  } catch (error) {
    if (error instanceof WebhookVerificationError) return { valid: false, reason: error.reason };
    throw error;
  }
}

test("the scheme case file covers sha512, prefixes, tolerance, repeats and templates", () => {
  assert.ok(cases.length >= 25);
  assert.ok(cases.some((entry) => entry.input.scheme === "hmac-sha512" && entry.expect.valid));
  assert.ok(cases.some((entry) => entry.input.prefix === "v1=" && entry.expect.valid));
});

for (const entry of cases) {
  test(`${entry.id} (verifyWebhook)`, async () => {
    let got: { valid: boolean; reason?: string };
    try {
      await verifyWebhook(inputOf(entry.input));
      got = { valid: true };
    } catch (error) {
      if (!(error instanceof WebhookVerificationError)) throw error;
      got = { valid: false, reason: error.reason };
    }
    assert.deepEqual(got, entry.expect);
  });
  test(`${entry.id} (verifyWebhookSync)`, () => {
    assert.deepEqual(outcome(() => verifyWebhookSync(inputOf(entry.input))), entry.expect);
  });
}

test("a verified delivery whose body is not JSON is refused, not returned as text", async () => {
  const input = inputOf(cases.find((entry) => entry.id === "unit/webhook-sha512-valid")!.input);
  const text = { ...input, payload: "not json" };
  await assert.rejects(verifyWebhook(text), (error: unknown) => error instanceof WebhookVerificationError);
  assert.throws(() => verifyWebhookSync(text), (error: unknown) => error instanceof WebhookVerificationError);
});

test("the sync verifier returns the parsed payload and reads a Headers bag", () => {
  const input = inputOf(cases.find((entry) => entry.id === "unit/webhook-prefix-valid")!.input);
  const headers = new Headers(input.headers as Record<string, string>);
  assert.deepEqual(verifyWebhookSync({ ...input, headers }), { type: "order.paid", data: { id: "ord_1", total: 4200 } });
});

test("a rejection never carries the secret or the signature", () => {
  const input = inputOf(cases.find((entry) => entry.id === "unit/webhook-tampered-body")!.input);
  const signature = String((input.headers as Record<string, string>)["x-hook-signature"]);
  try {
    verifyWebhookSync(input);
    assert.fail("accepted a tampered body");
  } catch (error) {
    const message = error instanceof Error ? `${error.message} ${error.stack ?? ""}` : String(error);
    assert.ok(!message.includes(input.secret));
    assert.ok(!message.includes(signature));
  }
});
