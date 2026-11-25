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
  /** The kit's one credential env name and base URL env name (KitIdentity), and its env prefix for `<PREFIX>_LOG`. */
  tokenEnv: string;
  baseUrlEnv: string;
  envPrefix: string;
}

export function pythonBrand(input: PyBrandInput): PyBrand {
  if (input.tokenEnv === HARNESS_TOKEN_ENV || input.tokenEnv.startsWith("LOCKSTEP_")) throw new Error(`a shipped SDK may not read ${input.tokenEnv}`);
  const name = input.clientClassName.replace(/^Async/, "").replace(/Client$/, "") || "Api";
  return {
    importName: input.importName,
    distribution: input.distribution,
    version: input.version,
    tokenEnv: input.tokenEnv,
    baseUrlEnv: input.baseUrlEnv,
    logEnv: `${input.envPrefix}_LOG`,
    defaultBaseUrl: input.defaultBaseUrl,
    userAgentName: /^[A-Za-z][A-Za-z0-9_.-]*$/.test(name) ? name : "Api",
  };
}
