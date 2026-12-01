/**
 * The allowlisted environments wirekit hands to child processes: a host when the caller gives
 * none, and the Go toolchain that builds the Go host. Kept apart from worker.ts so hosts can use
 * it without an import cycle.
 */
const SAFE_ENV = ["PATH", "HOME", "TMPDIR", "TMP", "TEMP", "LANG", "LC_ALL", "TZ", "SYSTEMROOT", "SystemRoot", "WINDIR", "COMSPEC", "PATHEXT"];

/** Where an installed Go toolchain keeps its own state; a build without them redownloads or misses its cache. */
const GO_ENV = ["GOPATH", "GOROOT", "GOCACHE", "GOMODCACHE", "GOENV", "GOTMPDIR", "XDG_CACHE_HOME", "GOMEMLIMIT"];

/** The allowlisted environment a host starts with when the caller gives none. */
export function safeHostEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const name of SAFE_ENV) if (process.env[name] !== undefined) env[name] = process.env[name];
  return env;
}

/** safeHostEnv plus the Go toolchain's own state dirs, then the fixed build settings. */
export function goToolEnv(fixed: Record<string, string>): NodeJS.ProcessEnv {
  const env = safeHostEnv();
  for (const name of GO_ENV) if (process.env[name] !== undefined) env[name] = process.env[name];
  return { ...env, ...fixed };
}
