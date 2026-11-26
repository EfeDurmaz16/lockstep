/**
 * The pinned regrade specs, for every test that reads a real document. Test only.
 *
 * The pins are the sha256 values of corpus/gate/manifest.json and bench/data/corpus/specs53.lock.json.
 * A pinned file is read from the bench cache (BENCH_CACHE, default .bench-cache) and fetched from
 * its public URL when it is not there. A spec that can be neither read nor fetched throws by name;
 * it is never skipped.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const CACHE = resolve(process.env.BENCH_CACHE ?? ".bench-cache");

export interface Pin { name: string; sha256: string; format: "json" | "yaml"; url: string }

/** The five pinned regrade specs (Harbor, the sixth, is in the repo at examples/harbor/openapi.yaml). */
export const PINS: readonly Pin[] = [
  { name: "Clerk Backend", sha256: "bbeddd1ad3a458d066162ddd56cfcd804e9b4eba40963f2fe2346a3fefcd557f", format: "yaml", url: "https://raw.githubusercontent.com/clerk/openapi-specs/94753d1d8a648806e4dc529beec8bb76daa13859/bapi/2021-02-05.yml" },
  { name: "Intercom 2.16", sha256: "b0f818d5a9e5c1c1ce750cca009f2b52477f9adf171b80b1a134d15d92b926f0", format: "yaml", url: "https://raw.githubusercontent.com/intercom/Intercom-OpenAPI/f569ff6432ccbe4f029275e78a849f077c460922/descriptions/2.16/api.intercom.io.yaml" },
  { name: "Whop", sha256: "b681d9c343657a936119cc99f12ed97a9a14ef620eb97e57704e77415ef4c2c1", format: "json", url: "https://raw.githubusercontent.com/whopio/whop-mcp-server/f4e42f90cf149b2a319807e509c07c7610d9bdc4/packages/server/inputs/openapi.json" },
  { name: "Adyen Checkout v71", sha256: "cc68947b5ef67aea4fd87abb9b7b3a2070e7659e81e0f997bb52b85849877f4c", format: "json", url: "https://raw.githubusercontent.com/Adyen/adyen-openapi/ee0cdd3511442c12c49394636e75be31e46cd915/json/CheckoutService-v71.json" },
  { name: "PayPal Orders v2", sha256: "14db0b9e0d7440e38595b823724599edc7ab8b7a2b41ac442463e81b7d477fd6", format: "json", url: "https://raw.githubusercontent.com/paypal/paypal-rest-api-specifications/90e8041ffe02d80c452d2b476bedd59a8d219bdc/openapi/checkout_orders_v2.json" },
];
/** The regrade Stripe document (612 operations). */
export const STRIPE: Pin = { name: "Stripe", sha256: "7cff4cc46d0654101a36a3302f7544640f5f73e4f3cad6f264f0e23c19fa1776", format: "json", url: "https://raw.githubusercontent.com/stripe/openapi/bcfd59f49dcac84a84d63d304c62793dff6e5916/openapi/spec3.json" };


const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

/** Where a pinned file sits in the cache, whether or not it is there. */
export function pinnedPath(pin: Pin): string {
  return join(CACHE, "specs", `${pin.sha256}.${pin.format}`);
}

export function pinNamed(name: string): Pin {
  const pin = [...PINS, STRIPE].find((entry) => entry.name === name);
  if (!pin) throw new Error(`no pinned spec named ${name}`);
  return pin;
}

/** The pinned file on disk: from the cache, or fetched and checked. Throws with the reason when it cannot be had. */
export async function pinned(pin: Pin): Promise<string> {
  const path = pinnedPath(pin);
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

