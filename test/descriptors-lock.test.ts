/**
 * The frozen descriptors lock (runtime/vectors/descriptors.lock, part of the vectors sha256) is what
 * descriptorOf renders for every fixture spec. Without this check a descriptor change (a retry class, a
 * response kind) went past the frozen lock: the runtime subject regenerates descriptors on every run.
 * A change here goes through the stick procedure: re-export the lock, recompute the vectors sha256.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { canonicalJson } from "../src/corpus-registry.js";
import { vectorSpecNames } from "../src/vectors/load.js";
import { descriptorsLock } from "../src/vectors/subjects.js";

const ROOT = join(import.meta.dirname, "..");

test("vectors export equals the frozen runtime/vectors/descriptors.lock byte for byte", () => {
  const exported = `${canonicalJson(descriptorsLock(ROOT, vectorSpecNames(ROOT)))}\n`;
  expect(exported).toBe(readFileSync(join(ROOT, "runtime/vectors/descriptors.lock"), "utf8"));
});
