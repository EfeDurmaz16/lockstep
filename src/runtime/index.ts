/**
 * The capability-scoped runtime: the only place new code gets the environment, the network, child
 * processes and disk for untrusted content. Everything is handed in through a RuntimeContext.
 */
export { ADDRESS_CLASS_WORDS, AddressRefused, classifyAddress, describeAddress, embeddedIPv4, guardedLookup, type AddressClass, type GuardedLookupOptions } from "./address.js";
export { ArchiveRefused, untarGz, unzip, type ArchiveLimits, type ArchiveRefusedCode, type SkipReason, type UnpackResult } from "./archive.js";
export { createRuntimeContext, DEFAULT_ENDPOINTS, type Endpoints, type RuntimeContext, type RuntimeOptions } from "./context.js";
export { CredentialRefused, createCredentialStore, GITHUB_TOKEN_NAMES, isLoopbackHost, type Credential, type CredentialRefusedCode, type CredentialStore } from "./credentials.js";
export {
  buildEnvView,
  ENV_ALLOW,
  ENV_ALLOW_PREFIX,
  ENV_HARDENING,
  ENV_NEVER,
  isNeverEnvName,
  parseEnvFile,
  type EnvFileResult,
  type EnvSource,
  type EnvView,
} from "./env.js";
export { createPolicyFetch, DEFAULT_NET_POLICY, NetRefused, type FetchInit, type FetchResult, type NetPolicy, type NetRefusedCode, type PolicyFetch, type PolicyFetchDeps } from "./net.js";
export { createSpawner, DEFAULT_OUTPUT_CAP_BYTES, type SpawnOptions, type SpawnResult, type Spawner } from "./spawn.js";
export {
  createWorkspace,
  DEFAULT_WORKSPACE_BUDGET,
  QuotaExceeded,
  type Checkout,
  type PartialClone,
  type QuotaKind,
  type Workspace,
  type WorkspaceBudget,
  type WorkspaceDeps,
} from "./workspace.js";
export { bootstrapRuntime, defaultRuntime, extractRuntimeFlags, RuntimeFlagError, type Bootstrap, type RuntimeFlags } from "./bootstrap.js";
export { inlineTokenMessage, scanProject, scanProjectForInlineTokens, type InlineToken, type ProjectScan, type ProjectScanOptions } from "./config-scan.js";
export { createGuardedFetch, installLegacyGuards, type LegacyGuardOptions } from "./legacy.js";
// ambient.ts (the lint) is not exported here: it loads the TypeScript compiler, which no command needs.
