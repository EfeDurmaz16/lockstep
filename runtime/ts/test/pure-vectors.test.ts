import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { ParamStyleName, RuntimeContract } from "../src/descriptor.ts";
import { ValidationError } from "../src/errors.ts";
import { redactBody, redactHeaders, redactText, redactUrl, rulesFromContract } from "../src/redact.ts";
import { fillPath, queryPairs } from "../src/request.ts";
import { retryDelay } from "../src/retry.ts";
import { WebhookVerificationError, verifyWebhook, type WebhookScheme } from "../src/webhooks.ts";

// The pure cases of runtime/vectors/pure (design 4.8): webhook signatures, redaction, query serialization,
// backoff bounds and path encoding, run through this runtime's own functions with no socket. `lockstep vectors
// run --pure` starts this file with LOCKSTEP_PURE_VECTORS naming the case directory.

const here = dirname(fileURLToPath(import.meta.url));
const dir = process.env.LOCKSTEP_PURE_VECTORS ?? resolve(here, "../../vectors/pure");
const contract = JSON.parse(readFileSync(resolve(here, "../../contract.json"), "utf8")) as RuntimeContract;

interface PureCase { id: string; kind: "webhook" | "redact" | "query" | "backoff" | "path"; input: Record<string, unknown>; expect: Record<string, unknown> }
const cases: PureCase[] = readdirSync(dir).filter((name) => name.endsWith(".json")).sort().flatMap((name) => JSON.parse(readFileSync(join(dir, name), "utf8")) as PureCase[]);

test("the pure case directory holds cases of every kind", () => {
  assert.deepEqual([...new Set(cases.map((entry) => entry.kind))].sort(), ["backoff", "path", "query", "redact", "webhook"]);
});

function at(value: unknown, dotted: string): unknown {
  return dotted.split(".").reduce<unknown>((from, key) => (from !== null && typeof from === "object" ? (from as Record<string, unknown>)[key] : undefined), value);
}

async function webhook(input: Record<string, unknown>): Promise<{ valid: boolean; reason?: string }> {
  const scheme: WebhookScheme = input.scheme === "standard-webhooks"
    ? { kind: "standard-webhooks" }
    : { kind: "hmac-sha256", signatureHeader: String(input.signatureHeader), timestampHeader: String(input.timestampHeader), encoding: input.encoding === "base64" ? "base64" : "hex", signedContent: String(input.signedContent) };
  try {
    await verifyWebhook({ payload: String(input.body), headers: input.headers as Record<string, string>, secret: String(input.secret), toleranceS: Number(input.toleranceS), nowS: Number(input.nowS), scheme });
    return { valid: true };
  } catch (error) {
    if (error instanceof WebhookVerificationError) return { valid: false, reason: error.reason };
    throw error;
  }
}

function redact(input: Record<string, unknown>, expect: Record<string, unknown>): void {
  const rules = rulesFromContract(contract, (input.credentialHeaders as string[] | undefined) ?? []);
  const redacted = (expect.redacted as string[] | undefined) ?? [];
  const kept = (expect.kept as Record<string, string> | undefined) ?? {};
  let output: string;
  if (input.headers) {
    const original = input.headers as Record<string, string>;
    const out = redactHeaders(original, rules);
    for (const name of redacted) assert.notEqual(out[name], original[name], `header ${name} is redacted`);
    for (const [name, value] of Object.entries(kept)) assert.equal(out[name], value, `header ${name} is kept`);
    output = JSON.stringify(out);
  } else if (input.url) {
    const original = new URL(String(input.url));
    const out = new URL(redactUrl(original, rules));
    for (const name of redacted) assert.notEqual(out.searchParams.get(name), original.searchParams.get(name), `query ${name} is redacted`);
    for (const [name, value] of Object.entries(kept)) assert.equal(out.searchParams.get(name), value, `query ${name} is kept`);
    output = out.toString();
  } else if (input.body) {
    const out = redactBody(input.body, rules);
    for (const path of redacted) assert.notEqual(at(out, path), at(input.body, path), `body ${path} is redacted`);
    for (const [path, value] of Object.entries(kept)) assert.deepEqual(at(out, path), value, `body ${path} is kept`);
    output = JSON.stringify(out);
  } else {
    output = redactText(String(input.message), [String(input.secret)]);
  }
  for (const text of (expect.excludes as string[] | undefined) ?? []) assert.ok(!output.includes(text), `the output must not contain ${text}: ${output}`);
  for (const text of (expect.includes as string[] | undefined) ?? []) assert.ok(output.includes(text), `the output must contain ${text}: ${output}`);
}

function query(input: Record<string, unknown>, expect: Record<string, unknown>): void {
  const pairs: Array<[string, string]> = [];
  for (const param of input.params as Array<{ name: string; value: unknown; style?: ParamStyleName; explode?: boolean; nullable?: boolean }>) {
    const style = param.style ?? "form";
    pairs.push(...queryPairs(param.name, param.value, style, param.explode ?? (style === "form" || style === "deepObject"), param.nullable ?? false));
  }
  assert.deepEqual(pairs, expect.pairs);
  // The pairs survive the wire: encoded into a query string and decoded back unchanged.
  assert.deepEqual([...new URLSearchParams(new URLSearchParams(pairs).toString())], expect.pairs);
}

function backoff(input: Record<string, unknown>, expect: Record<string, unknown>): void {
  const headers = (input.headers ?? {}) as Record<string, string>;
  const now = typeof input.nowMs === "number" ? input.nowMs : Date.now();
  for (const random of [0, 0.5, 0.999999]) {
    const delay = retryDelay(contract, Number(input.attempt), headers, () => random, now);
    assert.ok(delay >= Number(expect.minMs) && delay <= Number(expect.maxMs), `random ${random}: ${delay} ms is outside [${String(expect.minMs)}, ${String(expect.maxMs)}]`);
  }
}

function path(input: Record<string, unknown>, expect: Record<string, unknown>): void {
  const run = (): string => fillPath(String(input.template), input.values as Record<string, unknown>);
  if (expect.error === "validation") assert.throws(run, ValidationError);
  else assert.equal(run(), expect.path);
}

for (const entry of cases) {
  test(entry.id, async () => {
    switch (entry.kind) {
      case "webhook":
        assert.deepEqual(await webhook(entry.input), entry.expect);
        return;
      case "redact":
        redact(entry.input, entry.expect);
        return;
      case "query":
        query(entry.input, entry.expect);
        return;
      case "backoff":
        backoff(entry.input, entry.expect);
        return;
      case "path":
        path(entry.input, entry.expect);
        return;
    }
  });
}
