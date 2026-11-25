/**
 * One RuntimeContext per process: the environment view, the credentials, the network, child
 * processes and the workspace, built once and handed to code as an argument. Service roots are
 * fixed here and never read from the environment; a test passes loopback URLs instead.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { lockstepVersion } from "../generator-identity.js";
import { createCredentialStore, type CredentialStore } from "./credentials.js";
import { buildEnvView, parseEnvFile, type EnvView } from "./env.js";
import { createPolicyFetch, type PolicyFetch } from "./net.js";
import { createSpawner, type Spawner } from "./spawn.js";
import { createWorkspace, type Workspace, type WorkspaceBudget } from "./workspace.js";

export interface Endpoints {
  /** "https://api.github.com" */
  githubApi: string;
  /** "https://github.com" */
  githubWeb: string;
  /** "https://raw.githubusercontent.com" */
  githubRaw: string;
  /** "https://api.deps.dev" */
  depsDev: string;
  npm: string;
  pypi: string;
  goProxy: string;
  maven: string;
  rubygems: string;
  nuget: string;
  /** "https://repo.packagist.org", the metadata (p2) API */
  packagist: string;
  /** "https://packagist.org", the site whose packages/<name>.json is the second source for a Packagist "not found" */
  packagistWeb: string;
}

export const DEFAULT_ENDPOINTS: Endpoints = {
  githubApi: "https://api.github.com",
  githubWeb: "https://github.com",
  githubRaw: "https://raw.githubusercontent.com",
  depsDev: "https://api.deps.dev",
  npm: "https://registry.npmjs.org",
  pypi: "https://pypi.org",
  goProxy: "https://proxy.golang.org",
  maven: "https://repo1.maven.org/maven2",
  rubygems: "https://rubygems.org",
  nuget: "https://api.nuget.org",
  packagist: "https://repo.packagist.org",
  packagistWeb: "https://packagist.org",
};

export interface RuntimeContext {
  readonly cwd: string;
  readonly env: EnvView;
  readonly creds: CredentialStore;
  /** The one network entry point for new code. Named http rather than fetch, so the only network call text in src/runtime stays in net.ts. */
  readonly http: PolicyFetch;
  readonly spawn: Spawner;
  readonly workspace: Workspace;
  /** Service roots. Fixed in production; a test passes loopback URLs here. Never read from the environment. */
  readonly endpoints: Readonly<Endpoints>;
  /** The Lockstep version, for the user agent and reports. */
  readonly version: string;
  now(): Date;
}

export interface RuntimeOptions {
  cwd?: string;
  /** Default {} (not the process environment): a library caller passes it on purpose. */
  processEnv?: Readonly<Record<string, string | undefined>>;
  /** A KEY=value file, read only when named (--env-file). Relative to cwd. */
  envFile?: string;
  passEnv?: readonly string[];
  projectNames?: readonly string[];
  allowPrivateHosts?: boolean;
  cacheDir?: string;
  budget?: Partial<WorkspaceBudget>;
  endpoints?: Partial<Endpoints>;
  now?: () => Date;
  /** Test seam: the workspace accepts http://127.0.0.1 repositories. Never reachable from argv or env. */
  allowLoopbackRepos?: boolean;
}

export function createRuntimeContext(options: RuntimeOptions = {}): RuntimeContext {
  const cwd = resolve(options.cwd ?? process.cwd());
  let envFile: Record<string, string> | undefined;
  if (options.envFile !== undefined) {
    const path = resolve(cwd, options.envFile);
    let text: string;
    try {
      text = readFileSync(path, "utf8");
    } catch (error) {
      throw new Error(`--env-file ${options.envFile}: ${error instanceof Error ? error.message : String(error)}`);
    }
    envFile = parseEnvFile(text).values;
  }
  const env = buildEnvView({
    processEnv: options.processEnv ?? {},
    ...(envFile ? { envFile } : {}),
    ...(options.passEnv ? { passEnv: options.passEnv } : {}),
    ...(options.projectNames ? { projectNames: options.projectNames } : {}),
  });
  const version = lockstepVersion();
  const creds = createCredentialStore();
  const http = createPolicyFetch({ credentials: creds, base: { allowPrivate: options.allowPrivateHosts ?? false }, userAgent: `lockstep/${version}` });
  const spawn = createSpawner(env);
  const workspace = createWorkspace({
    spawn,
    http,
    env,
    ...(options.cacheDir !== undefined ? { root: resolve(cwd, options.cacheDir) } : {}),
    ...(options.budget ? { budget: options.budget } : {}),
    ...(options.allowLoopbackRepos ? { allowLoopbackRepos: true } : {}),
  });
  const endpoints: Endpoints = { ...DEFAULT_ENDPOINTS };
  for (const [name, value] of Object.entries(options.endpoints ?? {})) if (value !== undefined) endpoints[name as keyof Endpoints] = value;
  const now = options.now ?? (() => new Date());
  return { cwd, env, creds, http, spawn, workspace, endpoints: Object.freeze(endpoints), version, now };
}
