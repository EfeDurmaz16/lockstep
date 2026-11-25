// The legacy release lookup of `lockstep fleet`, kept as a shim over src/org/registry.ts (PR 10 deletes it with
// fleet). Names and signatures are unchanged. fetchRelease asks deps.dev first and the native registry second,
// through the same client `lockstep org` uses; an injected FetchLike becomes that client's transport.
import { lockstepVersion } from "../generator-identity.js";
import { createRegistryClient, escapeGoModule, nativeRegistryUrl, policyTransport, registryClientOver, type RegistryClient, type RegistryTransport } from "../org/registry.js";
import { memoryFactStore } from "../org/store.js";
import { createCredentialStore, createPolicyFetch, DEFAULT_ENDPOINTS, type Endpoints, type RuntimeContext } from "../runtime/index.js";
import type { PackageIdentity } from "./types.js";

export { escapeGoModule };

export type FetchLike = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  arrayBuffer(): Promise<ArrayBuffer>;
  /** Present on a real fetch Response; used to refuse an oversized archive before reading it. */
  headers?: { get(name: string): string | null };
  body?: ReadableStream<Uint8Array> | null;
}>;

export interface ReleaseInfo {
  registry: PackageIdentity["registry"];
  name: string;
  status: "ok" | "not-found" | "error";
  latestVersion?: string;
  /** ISO timestamp of the latest release. */
  releasedAt?: string;
  /** The URL that was read. */
  url: string;
  detail?: string;
}

/** The native registry document; Maven is repo1's maven-metadata.xml (search.maven.org answered 0 for published packages).
 *  `endpoints` defaults to the production registries; a runtime's endpoints point a test at loopback. */
export function registryUrl(pkg: Pick<PackageIdentity, "registry" | "name">, endpoints: Endpoints = DEFAULT_ENDPOINTS): string {
  return nativeRegistryUrl(endpoints, { system: pkg.registry, name: pkg.name });
}

/** A FetchLike as a registry transport. Text comes from the body bytes, or from json() when the FetchLike gives only that. */
function fetchLikeTransport(fetchImpl: FetchLike): RegistryTransport {
  return async (url) => {
    const response = await fetchImpl(url, { headers: { accept: "application/json, application/xml;q=0.9, */*;q=0.5", "user-agent": "lockstep-fleet (read-only registry lookup)" }, signal: AbortSignal.timeout(20_000) });
    return {
      url,
      status: response.status,
      json: () => response.json(),
      text: async () => {
        const bytes = await response.arrayBuffer();
        if (bytes.byteLength) return Buffer.from(bytes).toString("utf8");
        const value = await response.json();
        return typeof value === "string" ? value : JSON.stringify(value);
      },
    };
  };
}

/** Look up the latest release. Never throws: a failure is a status the report can show. */
/**
 * The registry client of one fleet run: over the run's RuntimeContext (its endpoints, its address rules, its
 * clock), with one in-memory store, so SDKs that name the same package share one answer. A run with no context
 * gets undefined, and fetchRelease builds its own as before.
 */
export function fleetRegistryClient(runtime: RuntimeContext | undefined): RegistryClient | undefined {
  return runtime ? createRegistryClient(runtime, memoryFactStore(() => runtime.now())) : undefined;
}

export async function fetchRelease(pkg: Pick<PackageIdentity, "registry" | "name">, fetchImpl?: FetchLike, shared?: RegistryClient): Promise<ReleaseInfo> {
  const clock = () => new Date();
  const transport = fetchImpl ? fetchLikeTransport(fetchImpl) : policyTransport(createPolicyFetch({ credentials: createCredentialStore(), userAgent: `lockstep/${lockstepVersion()}` }));
  const client = fetchImpl || !shared ? registryClientOver(transport, { endpoints: DEFAULT_ENDPOINTS, store: memoryFactStore(clock), now: clock }) : shared;
  const url = registryUrl(pkg);
  const base = { registry: pkg.registry, name: pkg.name, url };
  try {
    const fact = await client.lookupPackage({ system: pkg.registry, name: pkg.name });
    if (fact.status === "published") {
      const answered = [...fact.sources].reverse().find((source) => source.status === 200)?.url ?? url;
      return { ...base, url: answered, status: "ok", ...(fact.defaultVersion ? { latestVersion: fact.defaultVersion } : {}), ...(fact.defaultPublishedAt ? { releasedAt: fact.defaultPublishedAt } : {}), ...(fact.detail ? { detail: fact.detail } : {}) };
    }
    if (fact.status === "not-found") return { ...base, status: "not-found", detail: fact.detail ?? "not found" };
    return { ...base, status: "error", detail: fact.detail ?? "no answer" };
  } catch (error) {
    return { ...base, status: "error", detail: error instanceof Error ? error.message : String(error) };
  }
}
