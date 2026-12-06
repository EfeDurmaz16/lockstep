/**
 * Proxies for the kit CLI (design-pr7 5.6 Network): HTTPS_PROXY, HTTP_PROXY and NO_PROXY, either case, through
 * Node's own proxy support for fetch(), the one transport the SDK bridge uses. Node 24.14 and 25.4 apply it at run
 * time (http.setGlobalProxyFromEnv); Node 22.21 and later apply it at start when NODE_USE_ENV_PROXY=1 is set. On an
 * older Node a set proxy variable cannot be honored, and the CLI says so on stderr instead of going around the proxy
 * in silence.
 *
 * Runs inside the customer's process: no import from the rest of src.
 */
import * as http from "node:http";

const PROXY_VARIABLES = ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"] as const;

export type ProxyOutcome = "none" | "applied" | "at-start" | "unsupported";

type SetGlobalProxy = (env: Readonly<Record<string, string | undefined>>) => unknown;

/**
 * Applies the environment's proxy variables to fetch() for this process, once, before any request. `set` is Node's
 * http.setGlobalProxyFromEnv where it exists (a test passes its own).
 */
export function useEnvProxy(
  env: Readonly<Record<string, string | undefined>>,
  set: SetGlobalProxy | undefined = (http as unknown as { setGlobalProxyFromEnv?: SetGlobalProxy }).setGlobalProxyFromEnv,
): ProxyOutcome {
  if (!PROXY_VARIABLES.some((name) => Boolean(env[name]))) return "none";
  if (set) {
    set(env);
    return "applied";
  }
  return env.NODE_USE_ENV_PROXY === "1" ? "at-start" : "unsupported";
}

/** The stderr line for a proxy this Node cannot apply. */
export function proxyNotice(outcome: ProxyOutcome, nodeVersion: string = process.version): string | undefined {
  if (outcome !== "unsupported") return undefined;
  return `warning: a proxy variable is set, but Node ${nodeVersion} cannot apply it at run time; requests go direct. Set NODE_USE_ENV_PROXY=1 (Node 22.21 or later) or use Node 24.14 or later.\n`;
}
