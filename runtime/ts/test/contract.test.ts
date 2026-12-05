import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { CONSTANTS } from "../src/constants.ts";
import type { ErrorKind, RuntimeContract } from "../src/descriptor.ts";
import { KIND_CLASSES } from "../src/errors.ts";

// The runtime agrees with runtime/contract.json and with Lockstep's own kitConstants: each error kind has the
// class the contract names. That the constants fixture equals kitConstants of the Harbor example is checked from
// src by test/runtime-drift.test.ts.

const here = dirname(fileURLToPath(import.meta.url));
const contract = JSON.parse(readFileSync(resolve(here, "../../contract.json"), "utf8")) as RuntimeContract;

test("every error kind has the class runtime/contract.json names for TypeScript", () => {
  for (const [kind, names] of Object.entries(contract.errors.names) as Array<[ErrorKind, { ts: string }]>) {
    const Class = KIND_CLASSES[kind];
    assert.equal(Class.name, names.ts, kind);
    assert.equal(new Class({ message: "m" }).kind, kind);
  }
  assert.deepEqual(Object.keys(KIND_CLASSES).sort(), Object.keys(contract.errors.names).sort());
});

test("the fixture's contract block is runtime/contract.json with <slug> filled in", () => {
  const expected = { ...contract, idempotency: { ...contract.idempotency, keyPrefix: contract.idempotency.keyPrefix.replace("<slug>", CONSTANTS.slug) } };
  assert.deepEqual(CONSTANTS.contract, expected);
});

test("every TypeScript descriptor and constants value in runtime/vectors/descriptors.lock has only fields the runtime types name", () => {
  const descriptorKeys = new Set(["id", "key", "method", "path", "fields", "body", "response", "accept", "page", "retry", "idempotency", "auth", "dispatch", "errorStatuses", "deprecated", "renamedFrom"]);
  const constantKeys = new Set(Object.keys(CONSTANTS).concat(["apiVersion", "authFallback", "oauth", "errorDocUrl", "platformHeaderPrefix"]));
  const lock = JSON.parse(readFileSync(resolve(here, "../../vectors/descriptors.lock"), "utf8")) as { specs: Record<string, { ts?: { constants: Record<string, unknown>; operations: Record<string, Record<string, unknown>> } }> };
  let operations = 0;
  for (const [spec, targets] of Object.entries(lock.specs)) {
    const kit = targets.ts;
    assert.ok(kit, spec);
    for (const key of Object.keys(kit.constants)) assert.ok(constantKeys.has(key), `${spec} constants.${key}`);
    for (const [opKey, descriptor] of Object.entries(kit.operations)) {
      operations += 1;
      for (const key of Object.keys(descriptor)) assert.ok(descriptorKeys.has(key), `${spec} ${opKey}.${key}`);
    }
  }
  assert.ok(operations > 50);
});
