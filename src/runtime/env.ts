/**
 * The environment Lockstep may read and hand to a child. One allowlist, one deny list, one view.
 *
 * Nothing in src/runtime reads the process environment itself: bootstrap (the CLI entry) passes it
 * in once, and every other module asks the EnvView. A name in ENV_NEVER is never read,
 * never inherited by a child, and refused in an env file and in --pass-env, because each of them
 * can make a child load code or config the user did not name (NODE_OPTIONS, PYTHONPATH, GIT_SSH).
 */

/** Exact names any command may read and any child may inherit. */
export const ENV_ALLOW: readonly string[] = [
  "PATH", "HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "TEMP", "TMP", "LANG", "LANGUAGE", "TZ", "TERM", "COLORTERM", "NO_COLOR", "FORCE_COLOR", "CI",
  "XDG_CACHE_HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME",
  "SSL_CERT_FILE", "SSL_CERT_DIR", "NODE_EXTRA_CA_CERTS", "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy",
  "GOPATH", "GOROOT", "GOCACHE", "GOMODCACHE", "GOPROXY", "GOTOOLCHAIN", "UV_CACHE_DIR", "UV_PYTHON", "VIRTUAL_ENV", "PYENV_ROOT", "NVM_DIR", "JAVA_HOME",
  "GITHUB_ACTIONS", "GITHUB_API_URL", "GITHUB_REPOSITORY", "GITHUB_SHA", "GITHUB_REF", "GITHUB_REF_NAME", "GITHUB_HEAD_REF", "GITHUB_BASE_REF",
  "GITHUB_EVENT_NAME", "GITHUB_EVENT_PATH", "GITHUB_WORKSPACE", "GITHUB_OUTPUT", "GITHUB_STEP_SUMMARY", "GITHUB_RUN_ID", "GITHUB_SERVER_URL",
  "GITHUB_TOKEN", "GH_TOKEN",
  // The folder `pnpm lockstep` was typed in (package managers set it; paths resolve against it).
  "INIT_CWD",
  // Windows system names a child process needs to start at all.
  "SYSTEMROOT", "SystemRoot", "WINDIR", "COMSPEC", "PATHEXT",
];

/** Prefixes allowed as a whole. */
export const ENV_ALLOW_PREFIX: readonly string[] = ["LC_", "LOCKSTEP_"];

/** Never read, never passed to a child, refused in an env file and in --pass-env. An entry ending in `*` is a prefix. */
export const ENV_NEVER: readonly string[] = [
  "NODE_OPTIONS", "NODE_PATH", "PYTHONPATH", "PYTHONSTARTUP", "PYTHONHOME", "PYTHONINSPECT", "GOFLAGS", "LD_PRELOAD", "LD_LIBRARY_PATH",
  "DYLD_*", "BASH_ENV", "ENV", "PERL5OPT", "RUBYOPT", "RUBYLIB", "JAVA_TOOL_OPTIONS", "_JAVA_OPTIONS", "GIT_SSH", "GIT_SSH_COMMAND", "GIT_CONFIG_*",
  "GIT_EXEC_PATH", "GIT_ASKPASS", "SSH_ASKPASS", "npm_config_*", "NPM_CONFIG_*", "PIP_*", "UV_INDEX*", "UV_EXTRA_INDEX_URL",
];

/**
 * Fixed values Lockstep itself sets for a child to switch a tool's ambient config off. Each name is in
 * ENV_NEVER, so it is never inherited from the user; `forChild` accepts it in `extra` with exactly
 * this value and refuses any other value.
 */
export const ENV_HARDENING: Readonly<Record<string, string>> = {
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
};

/** The names every child gets when they are set, before the caller's own `allow` list. LC_* is added by prefix. */
const CHILD_BASE: readonly string[] = ["PATH", "HOME", "TMPDIR", "LANG"];

export type EnvSource = "process" | "env-file" | "pass-env" | "project";

export interface EnvView {
  /** undefined when the name is unset or not allowed. Never throws. */
  get(name: string): string | undefined;
  has(name: string): boolean;
  /** Allowed names that are set, sorted. */
  names(): string[];
  source(name: string): EnvSource | undefined;
  /** Names that were set in the process or the env file and dropped, sorted. For `--explain-env` and for tests. */
  dropped(): string[];
  /** A plain object for a child process: the listed names (when set) plus PATH, HOME, TMPDIR, LANG, LC_*; then `extra`
   *  (null removes a name). A name in ENV_NEVER in `allow` or `extra` throws (ENV_HARDENING pairs excepted). */
  forChild(allow: readonly string[], extra?: Record<string, string | null>): Record<string, string>;
}

export interface EnvFileResult {
  values: Record<string, string>;
  refused: Array<{ name: string; why: "never" | "malformed" }>;
}

/** True when the name is in ENV_NEVER, by exact name or by a `*` prefix entry. */
export function isNeverEnvName(name: string): boolean {
  return ENV_NEVER.some((entry) => (entry.endsWith("*") ? name.startsWith(entry.slice(0, -1)) : name === entry));
}

/** True when the allowlist lets the name through on its own (exact name or prefix), before --pass-env and project names. */
function allowedByList(name: string): boolean {
  return ENV_ALLOW.includes(name) || ENV_ALLOW_PREFIX.some((prefix) => name.startsWith(prefix));
}

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** The value part of a KEY=value line: quotes stripped; an unquoted value ends at a ` #` comment. */
function envFileValue(raw: string): string {
  const text = raw.trim();
  const quote = text[0];
  if (quote === '"' || quote === "'") {
    const close = text.indexOf(quote, 1);
    if (close > 0) return text.slice(1, close);
  }
  const comment = /\s#/.exec(text);
  return (comment ? text.slice(0, comment.index) : text).trim();
}

/** KEY=value lines, optional `export `, quotes stripped, `#` comments. A line without `=` is malformed (no bare-token
 *  promotion). A malformed line is named by its line number, never by its text, because a bare line may be a secret. */
export function parseEnvFile(text: string): EnvFileResult {
  const values: Record<string, string> = {};
  const refused: EnvFileResult["refused"] = [];
  const lines = text.split(/\r?\n/);
  lines.forEach((line, index) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) return;
    const body = trimmed.startsWith("export ") ? trimmed.slice("export ".length).trimStart() : trimmed;
    const eq = body.indexOf("=");
    const name = eq > 0 ? body.slice(0, eq).trim() : "";
    if (eq <= 0 || !ENV_NAME.test(name)) {
      refused.push({ name: `line ${index + 1}`, why: "malformed" });
      return;
    }
    if (isNeverEnvName(name)) {
      refused.push({ name, why: "never" });
      return;
    }
    values[name] = envFileValue(body.slice(eq + 1));
  });
  return { values, refused };
}

export function buildEnvView(input: {
  processEnv: Readonly<Record<string, string | undefined>>;
  /** Already parsed; process values win over file values. */
  envFile?: Record<string, string>;
  /** Extra exact names from --pass-env. */
  passEnv?: readonly string[];
  /** Token env names the project file declares (api.tokenEnv and client tokenEnv). */
  projectNames?: readonly string[];
}): EnvView {
  const passEnv = new Set((input.passEnv ?? []).filter((name) => !isNeverEnvName(name)));
  const projectNames = new Set((input.projectNames ?? []).filter((name) => !isNeverEnvName(name)));
  const kept = new Map<string, { value: string; source: EnvSource }>();
  const dropped = new Set<string>();

  const sourceFor = (name: string, from: "process" | "env-file"): EnvSource | undefined => {
    if (isNeverEnvName(name)) return undefined;
    if (allowedByList(name)) return from;
    if (passEnv.has(name)) return "pass-env";
    if (projectNames.has(name)) return "project";
    return undefined;
  };

  for (const [name, value] of Object.entries(input.processEnv)) {
    if (value === undefined) continue;
    const source = sourceFor(name, "process");
    if (source) kept.set(name, { value, source });
    else dropped.add(name);
  }
  for (const [name, value] of Object.entries(input.envFile ?? {})) {
    if (kept.has(name)) continue;
    const source = sourceFor(name, "env-file");
    if (source) kept.set(name, { value, source: source === "process" ? "env-file" : source });
    else dropped.add(name);
  }
  for (const name of kept.keys()) dropped.delete(name);

  const valueFor = (name: string): string | undefined => kept.get(name)?.value;
  return {
    get: valueFor,
    has: (name) => kept.has(name),
    names: () => [...kept.keys()].sort(),
    source: (name) => kept.get(name)?.source,
    dropped: () => [...dropped].sort(),
    forChild(allow, extra = {}) {
      for (const name of allow) {
        if (isNeverEnvName(name)) throw new Error(`refused: ${name} is never passed to a child process`);
      }
      const out: Record<string, string> = {};
      for (const name of [...CHILD_BASE, ...allow]) {
        const value = valueFor(name);
        if (value !== undefined) out[name] = value;
      }
      for (const name of kept.keys()) if (name.startsWith("LC_")) out[name] = kept.get(name)!.value;
      for (const [name, value] of Object.entries(extra)) {
        if (value === null) {
          delete out[name];
          continue;
        }
        if (isNeverEnvName(name) && ENV_HARDENING[name] !== value) throw new Error(`refused: ${name} is never passed to a child process`);
        out[name] = value;
      }
      return out;
    },
  };
}
