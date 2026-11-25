import assert from "node:assert/strict";
import { test } from "node:test";
import { RETRY_DEFAULTS, applyIdempotencyKey, backoffDelay, parseRetryAfter, responseDelay, retryLimit, retryableStatus } from "../src/retry.ts";

test("backoff: doubles from 1 s, caps at 8 s, jitter takes off at most 20 percent", () => {
  const expected = [1000, 2000, 4000, 8000, 8000, 8000];
  expected.forEach((base, attempt) => {
    assert.equal(backoffDelay(attempt, () => 0), base, `attempt ${attempt} without jitter`);
    const low = backoffDelay(attempt, () => 0.999999);
    assert.ok(low <= base && low >= base * (1 - RETRY_DEFAULTS.jitter), `attempt ${attempt} with full jitter: ${low}`);
  });
  for (let index = 0; index < 200; index += 1) {
    const delay = backoffDelay(index % 8);
    assert.ok(delay >= 0 && delay <= RETRY_DEFAULTS.maxDelayMs);
  }
});

test("retry-after: milliseconds header, seconds, HTTP date; the wait is capped at 60 s", () => {
  assert.equal(parseRetryAfter({ "retry-after-ms": "250", "retry-after": "9" }), 250);
  assert.equal(parseRetryAfter({ "retry-after": "2" }), 2000);
  assert.equal(parseRetryAfter({ "retry-after": "-1" }), undefined);
  assert.equal(parseRetryAfter({ "retry-after": "soon" }), undefined);
  const date = parseRetryAfter({ "retry-after": new Date(Date.now() + 5000).toUTCString() });
  assert.ok(date !== undefined && date > 3000 && date <= 5000, String(date));
  assert.equal(parseRetryAfter({ "retry-after": new Date(Date.now() - 5000).toUTCString() }), 0);
  assert.equal(responseDelay(0, 120_000), 60_000);
  assert.equal(responseDelay(1, undefined, () => 0), 2000);
});

test("retryable status: 408, 409, 429 and 5xx; x-should-retry wins", () => {
  for (const status of [408, 409, 429, 500, 503, 599]) assert.equal(retryableStatus(status, {}), true, String(status));
  for (const status of [400, 401, 404, 422]) assert.equal(retryableStatus(status, {}), false, String(status));
  assert.equal(retryableStatus(503, { "x-should-retry": "false" }), false);
  assert.equal(retryableStatus(400, { "x-should-retry": "TRUE" }), true);
});

test("retry limit: an unsafe call without a key is sent once whatever the caller asks", () => {
  const base = { requestMaxRetries: undefined, clientMaxRetries: undefined };
  assert.equal(retryLimit({ ...base, unsafe: false, idempotent: true, hasKey: false }), 2);
  assert.equal(retryLimit({ ...base, unsafe: true, idempotent: false, hasKey: false, requestMaxRetries: 5 }), 0);
  assert.equal(retryLimit({ ...base, unsafe: true, idempotent: false, hasKey: true }), 2);
  assert.equal(retryLimit({ ...base, unsafe: true, idempotent: true, hasKey: false, clientMaxRetries: 4 }), 4);
  assert.equal(retryLimit({ ...base, unsafe: false, idempotent: false, hasKey: false }), 0);
  assert.throws(() => retryLimit({ ...base, unsafe: false, idempotent: true, hasKey: false, requestMaxRetries: 1.5 }), TypeError);
});

test("idempotency key: the option wins over a header, the name is lower case, safe calls are untouched", () => {
  const headers: Record<string, string> = { "Idempotency-Key": "from-header" };
  assert.equal(applyIdempotencyKey(headers, true, "from-option"), "from-option");
  assert.deepEqual(headers, { "idempotency-key": "from-option" });
  const fromHeader: Record<string, string> = { "IDEMPOTENCY-KEY": "h" };
  assert.equal(applyIdempotencyKey(fromHeader, true, undefined), "h");
  assert.deepEqual(fromHeader, { "idempotency-key": "h" });
  const none: Record<string, string> = {};
  assert.equal(applyIdempotencyKey(none, true, undefined), undefined);
  assert.deepEqual(none, {});
  const safe: Record<string, string> = { "Idempotency-Key": "k" };
  assert.equal(applyIdempotencyKey(safe, false, "x"), undefined);
  assert.deepEqual(safe, { "Idempotency-Key": "k" });
});
