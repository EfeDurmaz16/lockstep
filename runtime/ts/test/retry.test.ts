import assert from "node:assert/strict";
import { test } from "node:test";
import { CONSTANTS } from "../src/constants.ts";
import { RetryBudget, backoffDelay, isSafeMethod, mintIdempotencyKey, retryAfterMs, retryDelay } from "../src/retry.ts";

const contract = CONSTANTS.contract;

test("backoff: min(initial * 2^n, max) less up to jitter, from the contract", () => {
  assert.equal(backoffDelay(contract, 0, () => 0), contract.retry.initialDelayMs);
  assert.equal(backoffDelay(contract, 0, () => 1), contract.retry.initialDelayMs * (1 - contract.retry.jitter));
  assert.equal(backoffDelay(contract, 10, () => 0), contract.retry.maxDelayMs);
});

test("retry-after: ms first, then seconds or an HTTP date, all capped; garbage is ignored", () => {
  assert.equal(retryAfterMs(contract, { "retry-after-ms": "1200", "retry-after": "10" }), 1200);
  assert.equal(retryAfterMs(contract, { "Retry-After": "2" }), 2000);
  assert.equal(retryAfterMs(contract, new Headers({ "retry-after": "Thu, 01 Jan 2026 00:00:05 GMT" }), Date.parse("Thu, 01 Jan 2026 00:00:00 GMT")), 5000);
  assert.equal(retryAfterMs(contract, { "retry-after": "Wed, 21 Oct 2015 07:28:00 GMT" }), 0);
  assert.equal(retryAfterMs(contract, { "retry-after": "3600" }), contract.retry.retryAfterCapMs);
  assert.equal(retryAfterMs(contract, { "retry-after": "soon" }), undefined);
  assert.equal(retryDelay(contract, 1, undefined, () => 0), contract.retry.initialDelayMs * 2);
});

test("budget: at most budget.maxRetries in one window, then room again after it", () => {
  const budget = new RetryBudget(contract);
  for (let i = 0; i < contract.retry.budget.maxRetries; i += 1) assert.equal(budget.take(1000), true);
  assert.equal(budget.take(1000), false);
  assert.equal(budget.take(1000 + contract.retry.budget.windowMs), true);
});

test("minted keys carry the contract prefix and a UUID v4; safe methods", () => {
  assert.match(mintIdempotencyKey(contract), /^harbor-retry-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.notEqual(mintIdempotencyKey(contract), mintIdempotencyKey(contract));
  assert.deepEqual(["GET", "get", "QUERY", "HEAD", "POST", "PATCH", "DELETE"].map(isSafeMethod), [true, true, true, false, false, false, false]);
});
