// The RunContext the runner hands a criterion for one (criterion, subject): a scratch dir, a
// recording server, hosts for the subject's surfaces, the ToolRunner, facts and labels.
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { bindingsFor, loadSpecFor } from "../../src/surface/manifest.js";
import { startRecordingServer, startWorker, type LoadSpec, type RecordingServer, type WorkerClient, type WorkerTarget } from "../../src/wirekit/index.js";
import type { ApplyContext, RunContext, VerdictDraft } from "./criterion.js";
import type { Fact, FactResult } from "./fact.js";
import { runFact } from "./fact.js";
import { dataPath } from "./paths.js";
import { rolesFor, type RoleBinding, type RoleName } from "./roles.js";
import { resolveSubject } from "./subject.js";
import { cannedToolRunner, cliToolRunner, NO_TOOL } from "./tools.js";
import type { BenchEnv, EvidenceRef, Subject } from "./types.js";

/** Default credential option names of a Lockstep kit, per host target. */
export const KIT_CREDENTIALS: Record<WorkerTarget, (value: string) => Record<string, string>> = {
  ts: (value) => ({ apiKey: value }),
  python: (value) => ({ api_key: value }),
  "python-async": (value) => ({ api_key: value }),
  go: (value) => ({ apiKey: value }),
  cli: (value) => ({ apiKey: value }),
  mcp: (value) => ({ apiKey: value }),
};
export const DEFAULT_CANARY = "bench-canary-0";

function surfaceOf(target: WorkerTarget): "ts" | "python" | "go" | "cli" | "mcp" {
  return target === "python-async" ? "python" : target;
}

export function applyContext(subject: Subject, exemplarId?: string): ApplyContext {
  let roles: Partial<Record<RoleName, RoleBinding>> | undefined;
  return {
    subject,
    has(target) {
      if (subject.hosts?.[target]) return true;
      return Boolean(subject.manifest?.packages[surfaceOf(target)]);
    },
    role(name) {
      roles ??= rolesFor(subject, exemplarId);
      return roles[name];
    },
  };
}

/** The load spec a worker for this target gets by default. */
export function defaultLoadSpec(subject: Subject, target: WorkerTarget, overrides: Partial<LoadSpec> = {}): LoadSpec {
  const hints = subject.hosts?.[target];
  if (!subject.manifest) throw new Error(`subject ${subject.id} has no surface manifest`);
  const base = hints?.entry
    ? { target, entry: hints.entry, ...(hints.client ? { client: hints.client } : {}), ...(hints.adapter ? { adapter: hints.adapter } : {}), ...(hints.hostCommand ? { hostCommand: hints.hostCommand } : {}) }
    : loadSpecFor(subject.manifest, target, subject.root);
  const credentials = hints?.credentials ?? KIT_CREDENTIALS[target](DEFAULT_CANARY);
  return { ...base, credentials, bindings: bindingsFor(subject.manifest, target), ...overrides };
}

/**
 * The selftest or run dir a subject lives in, when the bench deletes that dir after the run
 * (`<cache>/selftest/<id>` or `<cache>/runs/<id>`); undefined for stable cache entries and paths
 * outside the cache.
 */
export function ephemeralRoot(env: BenchEnv, root: string): string | undefined {
  const cache = resolve(env.cacheDir);
  const rel = relative(cache, resolve(root));
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return undefined;
  const [top, id] = rel.split(sep);
  return (top === "selftest" || top === "runs") && id ? join(cache, top, id) : undefined;
}

export interface ContextOptions {
  env: BenchEnv;
  subject: Subject;
  scratch: string;
  deadline: number;
  facts: readonly Fact[];
  /** Shared across one run so a fact is read once per subject. */
  factCache: Map<string, Promise<FactResult | undefined>>;
  exemplarId?: string;
  callTimeoutMs?: number;
}

export interface OwnedRunContext extends RunContext {
  /** The load spec worker() would use, for criteria that reload one host many times. */
  loadSpec(target: WorkerTarget, overrides?: Partial<LoadSpec>): LoadSpec;
  dispose(): Promise<void>;
}

export function createRunContext(options: ContextOptions): OwnedRunContext {
  const { env, subject, scratch } = options;
  mkdirSync(scratch, { recursive: true });
  const apply = applyContext(subject, options.exemplarId);
  const servers: RecordingServer[] = [];
  const workers: WorkerClient[] = [];
  let server: Promise<RecordingServer> | undefined;
  let serverUrl: string | undefined;
  /** An SDK that reads its base URL from an env name (subject.hosts[target].baseUrlEnv) gets the recording server there on every load. */
  const withBaseUrlEnv = (target: WorkerTarget, spec: LoadSpec, url: string | undefined): LoadSpec => {
    const name = subject.hosts?.[target]?.baseUrlEnv;
    return name && url ? { ...spec, env: { [name]: url, ...(spec.env ?? {}) } } : spec;
  };
  const draft = (status: VerdictDraft["status"]) => (note: string, evidence: EvidenceRef[] = []): VerdictDraft => ({ status, note, evidence });
  const tool = subject.kind === "fixture" ? cannedToolRunner(subject.root) : subject.lockstepCli ? cliToolRunner(subject.lockstepCli, { cwd: scratch }) : NO_TOOL;
  const ctx: OwnedRunContext = {
    ...apply,
    scratch,
    deadline: options.deadline,
    server() {
      server ??= startRecordingServer().then((started) => {
        servers.push(started);
        serverUrl = started.url;
        return started;
      });
      return server;
    },
    loadSpec(target, overrides = {}) {
      return withBaseUrlEnv(target, defaultLoadSpec(subject, target, overrides), serverUrl);
    },
    async worker(target, overrides = {}) {
      const recording = await ctx.server();
      const remaining = Math.max(5_000, options.deadline - Date.now());
      const hostScratch = join(scratch, `host-${target}-${workers.length}-${Math.random().toString(16).slice(2, 6)}`);
      mkdirSync(hostScratch, { recursive: true });
      const worker = await startWorker(recording, withBaseUrlEnv(target, defaultLoadSpec(subject, target, overrides), recording.url), {
        callTimeoutMs: Math.min(options.callTimeoutMs ?? 60_000, remaining),
        startTimeoutMs: Math.min(120_000, remaining),
        scratch: hostScratch,
        // A compiled host is keyed by its module dir, so caching one for a throwaway copy (a red
        // fixture, a per-run copy) in the shared cache only fills the disk. Those cache inside the
        // selftest or run dir, which the bench deletes when it ends.
        cacheDir: join(ephemeralRoot(env, subject.root) ?? env.cacheDir, "hosts"),
      });
      workers.push(worker);
      return worker;
    },
    tool,
    async kit(specId, flags) {
      if (!subject.lockstepCli) throw new Error("this subject has no Lockstep build to generate another kit with");
      return resolveSubject({ kind: "kit", specId, lockstepCli: subject.lockstepCli, ...(flags ? { flags } : {}) }, env);
    },
    fact(id) {
      const key = `${subject.id}\0${id}`;
      const hit = options.factCache.get(key);
      if (hit) return hit;
      const fact = options.facts.find((candidate) => candidate.id === id);
      const result = fact ? runFact(fact, ctx) : Promise.resolve(undefined);
      options.factCache.set(key, result);
      return result;
    },
    labels<T>(datasetId: string): T | undefined {
      const path = dataPath(`labels/${datasetId}.json`, env.repoRoot);
      return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as T) : undefined;
    },
    dataPath(relative) {
      return dataPath(relative, env.repoRoot);
    },
    cacheDir: env.cacheDir,
    pass: draft("pass"),
    partial: draft("partial"),
    fail: draft("fail"),
    unknown: draft("unknown"),
    async dispose() {
      await Promise.allSettled(workers.map((worker) => worker.close()));
      await Promise.allSettled(servers.map((recording) => recording.close()));
    },
  };
  return ctx;
}
