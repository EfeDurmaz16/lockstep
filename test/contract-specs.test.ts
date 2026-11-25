import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { openContract } from "../src/contract/doc.js";
import type { ContractOperation, SchemaHandle } from "../src/contract/types.js";

/**
 * The contract on real documents: every operation builds, every schema an operation reaches
 * compiles, and the largest one stays inside the memory and time gate.
 *
 * The six regrade specs are pinned by sha256 (the pins of corpus/gate/manifest.json and
 * bench/data/corpus/specs53.lock.json). A pinned file is read from the bench cache
 * (BENCH_CACHE, default .bench-cache) and fetched from its public URL when it is not there.
 * A pinned spec that can be neither read nor fetched fails its test by name; it is not skipped.
 */
const CACHE = resolve(process.env.BENCH_CACHE ?? ".bench-cache");

interface Pin { name: string; sha256: string; format: "json" | "yaml"; url: string }

const PINS: readonly Pin[] = [
  { name: "Clerk Backend", sha256: "bbeddd1ad3a458d066162ddd56cfcd804e9b4eba40963f2fe2346a3fefcd557f", format: "yaml", url: "https://raw.githubusercontent.com/clerk/openapi-specs/94753d1d8a648806e4dc529beec8bb76daa13859/bapi/2021-02-05.yml" },
  { name: "Intercom 2.16", sha256: "b0f818d5a9e5c1c1ce750cca009f2b52477f9adf171b80b1a134d15d92b926f0", format: "yaml", url: "https://raw.githubusercontent.com/intercom/Intercom-OpenAPI/f569ff6432ccbe4f029275e78a849f077c460922/descriptions/2.16/api.intercom.io.yaml" },
  { name: "Whop", sha256: "b681d9c343657a936119cc99f12ed97a9a14ef620eb97e57704e77415ef4c2c1", format: "json", url: "https://raw.githubusercontent.com/whopio/whop-mcp-server/f4e42f90cf149b2a319807e509c07c7610d9bdc4/packages/server/inputs/openapi.json" },
  { name: "Adyen Checkout v71", sha256: "cc68947b5ef67aea4fd87abb9b7b3a2070e7659e81e0f997bb52b85849877f4c", format: "json", url: "https://raw.githubusercontent.com/Adyen/adyen-openapi/ee0cdd3511442c12c49394636e75be31e46cd915/json/CheckoutService-v71.json" },
  { name: "PayPal Orders v2", sha256: "14db0b9e0d7440e38595b823724599edc7ab8b7a2b41ac442463e81b7d477fd6", format: "json", url: "https://raw.githubusercontent.com/paypal/paypal-rest-api-specifications/90e8041ffe02d80c452d2b476bedd59a8d219bdc/openapi/checkout_orders_v2.json" },
];
/** The regrade Stripe document (612 operations). */
const STRIPE: Pin = { name: "Stripe", sha256: "7cff4cc46d0654101a36a3302f7544640f5f73e4f3cad6f264f0e23c19fa1776", format: "json", url: "https://raw.githubusercontent.com/stripe/openapi/bcfd59f49dcac84a84d63d304c62793dff6e5916/openapi/spec3.json" };

const LOCAL: ReadonlyArray<readonly [name: string, path: string]> = [
  ["Harbor", "examples/harbor/openapi.yaml"],
  ["trap anyof-required", "bench/criteria/check-engine/data/anyof-required.yaml"],
  ["trap query-styles", "bench/criteria/check-engine/data/query-styles.yaml"],
  ["fixture shop", "test/fixtures/contract/shop.yaml"],
  ["fixture notes (Swagger 2)", "test/fixtures/contract/notes-swagger2.yaml"],
];

const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

/** The pinned file on disk: from the cache, or fetched and checked. Throws with the reason when it cannot be had. */
async function pinned(pin: Pin): Promise<string> {
  const path = join(CACHE, "specs", `${pin.sha256}.${pin.format}`);
  if (existsSync(path) && sha256(readFileSync(path)) === pin.sha256) return path;
  let response: Response;
  try {
    response = await fetch(pin.url, { signal: AbortSignal.timeout(60_000) });
  } catch (error) {
    throw new Error(`${pin.name} is not in ${CACHE} and could not be fetched from ${pin.url}: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!response.ok) throw new Error(`${pin.name} is not in ${CACHE} and ${pin.url} answered ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (sha256(bytes) !== pin.sha256) throw new Error(`${pin.name}: ${pin.url} no longer serves the pinned bytes (sha256 ${sha256(bytes)})`);
  mkdirSync(join(CACHE, "specs"), { recursive: true });
  writeFileSync(path, bytes);
  return path;
}

/** Builds every operation and compiles every schema in the direction it is used. */
function exercise(spec: string): { operations: number; throws: string[]; schemas: number; refused: string[]; unrouted: string[] } {
  const contract = openContract(spec);
  const throws: string[] = [];
  const unrouted: string[] = [];
  const request = new Set<SchemaHandle>();
  const response = new Set<SchemaHandle>();
  for (const key of contract.keys()) {
    let operation: ContractOperation | undefined;
    try {
      operation = contract.operation(key);
      if (!operation) throw new Error("operation() returned nothing for a key of keys()");
      if (contract.operation(key) !== operation) throw new Error("operation() is not memoized");
    } catch (error) {
      throws.push(`${key}: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    for (const param of operation.params) request.add(param.schema);
    for (const media of operation.body?.media ?? []) if (media.schema) request.add(media.schema);
    for (const answer of operation.responses) {
      for (const media of answer.media) if (media.schema) response.add(media.schema);
      for (const header of answer.headers) if (header.schema) response.add(header.schema);
    }
    const route = contract.route(operation.node.route.method, operation.node.route.path.replace(/\{[^}]*\}/g, "x"));
    if (route.kind !== "match") unrouted.push(key);
  }
  const refused: string[] = [];
  for (const [handles, direction] of [[request, "request"], [response, "response"]] as const) {
    for (const handle of handles) {
      try {
        handle.validate(null, direction);
        for (const note of handle.notJudged(direction)) if (note.keyword === "compile") refused.push(`${note.pointer}: ${note.detail ?? ""}`);
      } catch (error) {
        throws.push(`${handle.pointer} (${direction}): ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
  return { operations: contract.keys().length, throws, schemas: request.size + response.size, refused, unrouted };
}

describe("the contract on real documents", () => {
  // The two trap specs belong to the bench; they are read when they are in the tree.
  it.each(LOCAL.filter(([, path]) => existsSync(path)))("%s: every operation builds, routes and compiles", (_name, path) => {
    const result = exercise(path);
    expect(result.operations).toBeGreaterThan(0);
    expect(result).toMatchObject({ throws: [], refused: [], unrouted: [] });
  });

  it.each(PINS.map((pin) => [pin.name, pin] as const))("%s: every operation builds, routes and compiles", async (_name, pin) => {
    const result = exercise(await pinned(pin));
    expect(result.operations).toBeGreaterThan(0);
    expect(result).toMatchObject({ throws: [], refused: [], unrouted: [] });
  }, 120_000);

  it("Stripe: every operation builds under 1 GB resident and 60 s, measured in a process that holds only the contract", async () => {
    const spec = await pinned(STRIPE);
    // The child runs the built contract (pnpm build), like every test that starts dist/src/cli.js.
    // LOCKSTEP_TEST_DIST points at another tsc output folder for a builder who may not write dist.
    const built = join(resolve(process.env.LOCKSTEP_TEST_DIST ?? "dist"), "src/contract/doc.js");
    expect(existsSync(built), `${built} is missing: run pnpm build`).toBe(true);
    const run = (mode: "build" | "used") => {
      const child = spawnSync(process.execPath, [resolve("test/fixtures/contract/build-all.mjs"), built, spec, mode], { encoding: "utf8", timeout: 120_000 });
      expect(child.status, child.stderr).toBe(0);
      return JSON.parse(child.stdout) as { operations: number; throws: number; firstThrow: string; schemas: number; compileRefused: number; wallMs: number; peakRssMb: number };
    };
    const build = run("build");
    expect(build).toMatchObject({ operations: 612, throws: 0, firstThrow: "" });
    expect(build.peakRssMb).toBeLessThan(1024);
    expect(build.wallMs).toBeLessThan(60_000);
    // Stronger than the gate asks: every schema compiled in the direction it is used, same limits.
    const used = run("used");
    expect(used).toMatchObject({ operations: 612, throws: 0, compileRefused: 0 });
    expect(used.schemas).toBeGreaterThan(3000);
    expect(used.peakRssMb).toBeLessThan(1024);
    expect(used.wallMs).toBeLessThan(60_000);
  }, 180_000);
});
