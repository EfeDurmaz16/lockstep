/**
 * The customer's identity inside the generated Python package: environment
 * variable names, the user agent, the version. Nothing here may name Lockstep:
 * a shipped SDK that reads `LOCKSTEP_TOKEN` sends one vendor's key to another
 * vendor's host when two kits share a process.
 */

/** Lockstep's own harness variable. Never read by a shipped SDK. */
const HARNESS_TOKEN_ENV = "LOCKSTEP_TOKEN";

export interface PyBrand {
  /** Python import name, `harbor`. */
  importName: string;
  /** PyPI distribution name, `harbor`. */
  distribution: string;
  /** Package version, also `__version__`. */
  version: string;
  /** Environment variable the client reads its credential from, `HARBOR_API_KEY`. */
  tokenEnv: string;
  /** Environment variable that overrides the base URL, `HARBOR_BASE_URL`. */
  baseUrlEnv: string;
  defaultBaseUrl: string;
  /** First token of the user agent, `Harbor` in `Harbor/Python 0.1.0`. */
  userAgentName: string;
  /** Environment switch that prints the package logger, `HARBOR_LOG=debug`. */
  logEnv: string;
}

export interface PyBrandInput {
  importName: string;
  distribution: string;
  version: string;
  defaultBaseUrl: string;
  clientClassName: string;
  /** `api.tokenEnv` from lockstep.yaml. The harness default `LOCKSTEP_TOKEN` is ignored. */
  tokenEnv?: string;
}

/** `harbor` -> `HARBOR`, `acme_payments` -> `ACME_PAYMENTS`, `3d` -> `API_3D`. */
export function pythonEnvPrefix(importName: string): string {
  const leaf = importName.split(".").at(-1) ?? importName;
  const upper = leaf.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  if (!upper) return "API";
  return /^[0-9]/.test(upper) ? `API_${upper}` : upper;
}

function validEnvName(name: string | undefined): name is string {
  return Boolean(name && /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && name !== HARNESS_TOKEN_ENV && !name.startsWith("LOCKSTEP_"));
}

export function pythonBrand(input: PyBrandInput): PyBrand {
  const prefix = pythonEnvPrefix(input.importName);
  const name = input.clientClassName.replace(/^Async/, "").replace(/Client$/, "") || "Api";
  return {
    importName: input.importName,
    distribution: input.distribution,
    version: input.version,
    tokenEnv: validEnvName(input.tokenEnv) ? input.tokenEnv : `${prefix}_API_KEY`,
    baseUrlEnv: `${prefix}_BASE_URL`,
    logEnv: `${prefix}_LOG`,
    defaultBaseUrl: input.defaultBaseUrl,
    userAgentName: /^[A-Za-z][A-Za-z0-9_.-]*$/.test(name) ? name : "Api",
  };
}
