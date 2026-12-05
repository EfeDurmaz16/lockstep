import { lockstepVersion } from "./generator-identity.js";
import { userAgent } from "./product.js";

export interface PackageVersion {
  ecosystem: "npm" | "pypi";
  name: string;
  version?: string;
  released?: string;
  error?: string;
}

const UA = userAgent(lockstepVersion());

export async function lookupNpm(name: string): Promise<PackageVersion> {
  try {
    const response = await fetch(`https://registry.npmjs.org/${encodeURIComponent(name).replace("%40", "@")}`, {
      headers: { "user-agent": UA, accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) return { ecosystem: "npm", name, error: `HTTP ${response.status}` };
    const json = (await response.json()) as {
      "dist-tags"?: { latest?: string };
      time?: Record<string, string>;
    };
    const version = json["dist-tags"]?.latest;
    return {
      ecosystem: "npm",
      name,
      version,
      released: version ? json.time?.[version] : undefined,
    };
  } catch (error) {
    return { ecosystem: "npm", name, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function lookupPypi(name: string): Promise<PackageVersion> {
  try {
    const response = await fetch(`https://pypi.org/pypi/${encodeURIComponent(name)}/json`, {
      headers: { "user-agent": UA, accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) return { ecosystem: "pypi", name, error: `HTTP ${response.status}` };
    const json = (await response.json()) as {
      info?: { version?: string };
      releases?: Record<string, Array<{ upload_time_iso_8601?: string }>>;
    };
    const version = json.info?.version;
    return {
      ecosystem: "pypi",
      name,
      version,
      released: version ? json.releases?.[version]?.[0]?.upload_time_iso_8601 : undefined,
    };
  } catch (error) {
    return { ecosystem: "pypi", name, error: error instanceof Error ? error.message : String(error) };
  }
}
