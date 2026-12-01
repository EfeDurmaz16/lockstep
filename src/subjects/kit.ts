/**
 * Generated and committed kits as subjects: one long-lived wirekit worker per surface, loaded from
 * surface-manifest.v2.json. Nothing here names a kit file: where the client lives, which class it
 * exports and how each operation is called all come from the manifest (readSurfaceManifest,
 * loadSpecFor, bindingsFor), so a kit may lay its files out any way its manifest says.
 *
 * Python sync and async are two subjects on one host process (the protocol's `variant`). The Go
 * host is built once per module content and kept in `deps.goCacheDir`.
 *
 * A subject that cannot be started (no toolchain, a kit that does not build or import) is still a
 * Subject: every operation is not-provable with the reason, and `loadFailure()` holds what the
 * engine needs for the load finding. Starting subjects never throws for one subject's sake.
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseOmissionThreshold, withinOmissionThreshold } from "./omitted.js";
import { toLegacyIr } from "../graph/legacy.js";
import { generateKit, writeKit } from "../kit/generate.js";
import { PROJECT_FILE, inputsOf } from "../kit/inputs.js";
import { loadProjectFile } from "../project.js";
import type { RuntimeContext } from "../runtime/context.js";
import { loadSpecFor, readSurfaceManifest, type SurfaceManifestV2, type SurfaceName, type SurfaceOperationV2 } from "../surface/manifest.js";
import { kitBindings, renamedKeys } from "./bindings.js";
import type { CallMode, OpBinding, Outcome } from "../wirekit/protocol.js";
import { WirekitError } from "../wirekit/protocol.js";
import type { RecordingServer } from "../wirekit/server.js";
import { startWorker, type LoadSpec, type WorkerClient, type WorkerTarget } from "../wirekit/worker.js";
import type { Contract, ContractOperation } from "../contract/types.js";
import type { OperationKey } from "../match/key.js";
import type {
  KitLoadFailure,
  KitSubject,
  KitSubjectId,
  NotProvable,
  SubjectCall,
  SubjectCapabilities,
  SubjectDeps,
  SubjectId,
  SubjectResult,
  SubjectSpec,
  TempKit,
  TempKitOptions,
  Unbound,
} from "./types.js";
import { FAKE_CREDENTIAL, clip, words } from "./text.js";

export { FAKE_CREDENTIAL, clip, words };

const SURFACE: Record<KitSubjectId, SurfaceName> = { ts: "ts", python: "python", "python-async": "python", go: "go", cli: "cli", mcp: "mcp" };
/** Sync and async Python are one package, so they share the finding subject; SubjectSpec.id tells them apart. */
const FINDING_SUBJECT: Record<KitSubjectId, string> = { ts: "sdk:typescript", python: "sdk:python", "python-async": "sdk:python", go: "sdk:go", cli: "kit:cli", mcp: "kit:mcp-server" };
const BLAME: Record<KitSubjectId, SubjectSpec["blame"]> = { ts: "sdk", python: "sdk", "python-async": "sdk", go: "sdk", cli: "cli", mcp: "mcp" };
/** The program a surface cannot run without. The Node hosts run on the Node that runs Lockstep. */
const TOOLCHAIN: Partial<Record<SurfaceName, string>> = { python: "uv", go: "go" };
/**
 * The call's input without the constants that select the operation (an Action query key, an
 * X-Amz-Target header). The kit writes those itself and gives the caller no argument for them,
 * so a host handed one cannot make the call at all; the judge still expects them on the wire.
 */
function withoutDispatch(operation: ContractOperation | undefined, input: SubjectCall["input"]): SubjectCall["input"] {
  const dispatch = operation?.node.dispatch;
  if (!dispatch) return input;
  const drop = (group: Record<string, unknown>, names: readonly string[]): Record<string, unknown> => {
    const lower = new Set(names.map((name) => name.toLowerCase()));
    return Object.fromEntries(Object.entries(group).filter(([name]) => !lower.has(name.toLowerCase())));
  };
  return { ...input, query: drop(input.query, Object.keys(dispatch.query ?? {})), headers: drop(input.headers, Object.keys(dispatch.headers ?? {})) as Record<string, string> };
}

/**
 * The call's input with each multipart file field as a file. A case writes a `format: binary` field as the text of
 * its bytes, which the contract sends as a file part named after the field (encodeBody); a native SDK types the
 * field as a file and refuses text, so the host is handed the same bytes as a file (the wirekit `$file` input)
 * under the same name and part type. The wire carries the same part either way.
 */
function withFileParts(operation: ContractOperation | undefined, input: SubjectCall["input"]): SubjectCall["input"] {
  const media = operation?.body?.media.find((entry) => entry.kind === "multipart");
  const body = input.body;
  if (!media?.schema || body === null || typeof body !== "object" || Array.isArray(body)) return input;
  const schema = media.schema;
  const properties: Record<string, Record<string, unknown>> = {};
  const collect = (node: Record<string, unknown>, depth: number): void => {
    if (node.properties !== null && typeof node.properties === "object") {
      for (const [name, value] of Object.entries(node.properties as Record<string, unknown>)) properties[name] ??= schema.deref(value) as Record<string, unknown>;
    }
    if (depth < 6 && Array.isArray(node.allOf)) for (const branch of node.allOf) collect(schema.deref(branch) as Record<string, unknown>, depth + 1);
  };
  collect(schema.node() as Record<string, unknown>, 0);
  const file = (name: string, text: string): unknown => ({
    $file: { base64: Buffer.from(text, "latin1").toString("base64"), filename: name, contentType: media.encoding?.[name]?.contentType ?? "application/octet-stream", as: "file" },
  });
  let changed = false;
  const out: Record<string, unknown> = { ...(body as Record<string, unknown>) };
  for (const [name, value] of Object.entries(out)) {
    const property = properties[name];
    if (!property) continue;
    if (property.format === "binary" && typeof value === "string") {
      out[name] = file(name, value);
      changed = true;
    } else if (Array.isArray(value) && (schema.deref(property.items) as Record<string, unknown> | undefined)?.format === "binary") {
      out[name] = value.map((item) => (typeof item === "string" ? file(name, item) : item));
      changed = true;
    }
  }
  return changed ? { ...input, body: out } : input;
}

/** The hosts that read the wirekit `$file` input: the SDKs. The CLI and the MCP server take a file field as its text. */
const FILE_HOSTS: ReadonlySet<SurfaceName> = new Set(["ts", "python", "go"]);

/** The result budget of a kit's MCP server while it is a subject: large enough that nothing is cut. */
export const MCP_RESULT_TOKENS_UNDER_TEST = 50_000_000;

/** The client option a kit takes its credential in, for a manifest that names no credential env. */
const CREDENTIAL_OPTION: Record<SurfaceName, string> = { ts: "apiKey", python: "api_key", go: "apiKey", cli: "apiKey", mcp: "apiKey" };

/** The kit subject ids, in the order reports name them. */
export const KIT_SUBJECT_IDS: readonly KitSubjectId[] = ["ts", "python", "python-async", "go", "cli", "mcp"];

/** Subjects that share one host process run one after the other; hosts run side by side. */
export function hostOf(id: KitSubjectId): SurfaceName {
  return SURFACE[id];
}

/** What is known about a kit subject before its host is started: who it is and who is blamed. The modes come with the host. */
export function plannedKitSpec(id: KitSubjectId, kitDir: string, source: "generated" | "committed"): SubjectSpec {
  return { id, target: id, source, root: kitDir, findingSubject: FINDING_SUBJECT[id], blame: BLAME[id], capabilities: capabilitiesOf(["call"]), idempotency: "never" };
}

type HostFailure = { reason: Extract<NotProvable, "toolchain-missing" | "load-failed" | "no-binding">; detail: string };

/** One host process and what it has loaded. Python sync and async hold the same Host. */
interface Host {
  surface: SurfaceName;
  worker?: WorkerClient;
  failure?: HostFailure;
  /** Operation keys whose binding did not resolve on the loaded client. */
  missing: Set<string>;
  modes: readonly CallMode[];
  /** What the worker reads as the recording server's URL: the session of the subject that loaded last. */
  address: { url: string };
  /** The load the host holds now, as text, so a call from the other Python subject reloads only when it differs. */
  loaded: string;
  queue: Promise<unknown>;
  users: number;
}

/**
 * The RecordingServer a worker is started on. The worker opens and closes its own windows on the
 * server it is given, but here the ProxySession owns the windows (begin and end), so this one
 * only tells the worker where to point the client. The wire comes from session.end().
 */
function addressOnly(address: { url: string }): RecordingServer {
  return {
    get url() {
      return address.url;
    },
    get port() {
      return Number(new URL(address.url).port);
    },
    load() {},
    openWindow() {},
    closeWindow: async () => [],
    exchanges: () => [],
    unmatched: () => [],
    reset() {},
    close: async () => {},
  };
}

/** Where the kit is and how its client is built, with the credential and base URL the subject gets. */
function loadSpecOf(manifest: SurfaceManifestV2, surface: SurfaceName, kitDir: string, deps: SubjectDeps): LoadSpec {
  const target: WorkerTarget = surface;
  const token = deps.credential ?? FAKE_CREDENTIAL;
  const credentialEnv = manifest.env[surface]?.credential;
  const base = loadSpecFor(manifest, target, kitDir);
  // The MCP server cuts a result above its token budget on purpose and marks it `truncated`; the
  // host hands over the result without that mark. The check is of what the server maps, not of
  // the budget, so the server under test gets a budget no answer of a run reaches. It also has its
  // destructive tools enabled: the proxy's admission policy is what keeps a delete off a live API,
  // and a tool the server refuses to run would read as a call the subject cannot make.
  const options = base.client?.options ?? {};
  const client = surface === "mcp" ? { ...base.client, options: { ...options, args: [...(Array.isArray(options.args) ? options.args : []), "--max-result-tokens", String(MCP_RESULT_TOKENS_UNDER_TEST), "--allow-destructive", "*"] } } : base.client;
  return {
    ...base,
    ...(client ? { client } : {}),
    // The kit's own env name when the manifest has one: every surface reads it, and no option name is guessed.
    ...(credentialEnv ? { credentials: {}, env: { [credentialEnv]: token } } : { credentials: { [CREDENTIAL_OPTION[surface]]: token } }),
    bindings: kitBindings(manifest, target, deps.contract),
  };
}

async function startHost(surface: SurfaceName, id: KitSubjectId, manifest: SurfaceManifestV2, kitDir: string, deps: SubjectDeps): Promise<Host> {
  const host: Host = { surface, missing: new Set(), modes: [], address: { url: deps.session.baseUrl }, loaded: "", queue: Promise.resolve(), users: 0 };
  const fail = (reason: HostFailure["reason"], detail: string): Host => ({ ...host, failure: { reason, detail } });
  if (!manifest.packages[surface]) return fail("no-binding", `the kit's surface manifest names no ${surface} package`);
  const tool = TOOLCHAIN[surface];
  if (tool && !deps.runtime.spawn.which(tool)) return fail("toolchain-missing", `${tool} is not on the PATH Lockstep gives child processes`);
  let spec: LoadSpec;
  try {
    spec = loadSpecOf(manifest, surface, kitDir, deps);
  } catch (error) {
    return fail("load-failed", words(error));
  }
  const scratch = join(deps.scratch, `host-${id}`);
  try {
    mkdirSync(scratch, { recursive: true });
    host.worker = await startWorker(addressOnly(host.address), spec, { scratch, cacheDir: deps.goCacheDir });
    // startWorker keeps the first load's answer to itself; a second load of the same spec returns it.
    const loaded = await host.worker.load(spec);
    host.missing = new Set(loaded.missing);
    host.modes = host.worker.ready.modes;
    host.loaded = loadKey(host.address.url, spec);
    return host;
  } catch (error) {
    await host.worker?.close().catch(() => undefined);
    host.worker = undefined;
    const missingTool = error instanceof WirekitError && error.code === "toolchain-missing";
    return fail(missingTool ? "toolchain-missing" : "load-failed", words(error));
  }
}

function loadKey(url: string, spec: LoadSpec): string {
  return JSON.stringify([url, spec.credentials ?? {}, spec.env ?? {}]);
}

function serialized<T>(host: Host, work: () => Promise<T>): Promise<T> {
  const run = host.queue.then(work, work);
  host.queue = run.catch(() => undefined);
  return run;
}

function capabilitiesOf(modes: readonly CallMode[]): SubjectCapabilities {
  return {
    pager: "walks",
    // Every surface of a Lockstep kit hands back the body it received. For MCP that is the tool's
    // structured result in classic mode, and in code mode the value of the one SDK call the host's
    // own program makes (src/wirekit/hosts/mcp.ts), so the mapping is the identity there too.
    responseMap: "identity",
    bodyComplete: true,
    modes,
  };
}

/** `idempotency.mint` of the kit's own lockstep.yaml: the setting its client model was planned with. Default "never". */
function mintOf(kitDir: string): SubjectSpec["idempotency"] {
  const file = join(kitDir, PROJECT_FILE);
  if (!existsSync(file)) return "never";
  try {
    return loadProjectFile(file).idempotency?.mint ?? "never";
  } catch {
    return "never";
  }
}

interface KitFacts {
  kitDir: string;
  source: "generated" | "committed";
  manifest?: SurfaceManifestV2;
  idempotency: SubjectSpec["idempotency"];
}

function kitSubject(id: KitSubjectId, host: Host, facts: KitFacts, deps: SubjectDeps): KitSubject {
  const surface = SURFACE[id];
  const renamed = facts.manifest ? renamedKeys(facts.manifest, deps.contract) : new Map<string, string>();
  const rows = new Map<string, SurfaceOperationV2>((facts.manifest?.operations ?? []).map((row) => [renamed.get(row.key) ?? row.key, row]));
  const bindings: Record<string, OpBinding> = facts.manifest ? kitBindings(facts.manifest, surface, deps.contract) : {};
  const spec: SubjectSpec = {
    id,
    target: id,
    source: facts.source,
    root: facts.kitDir,
    findingSubject: FINDING_SUBJECT[id],
    blame: BLAME[id],
    capabilities: capabilitiesOf(host.modes),
    idempotency: facts.idempotency,
  };
  const whyNot = (key: string): Unbound | undefined => {
    if (host.failure) return host.failure;
    if (!bindings[key]) return { reason: "no-binding", detail: `the surface manifest has no ${surface} binding for ${key}` };
    if (host.missing.has(key)) return { reason: "no-binding", detail: `the surface manifest names a ${surface} binding for ${key}, but the loaded client has nothing there` };
    return undefined;
  };
  const universe = (): string[] => [...new Set<string>([...deps.contract.keys(), ...rows.keys()])];
  const notProvable = (reason: NotProvable, detail: string): SubjectResult => ({ kind: "not-provable", reason, detail });
  let closed = false;
  let load: LoadSpec | undefined;

  return {
    spec,
    bound() {
      return new Set(Object.keys(bindings).filter((key) => !whyNot(key)));
    },
    unbound() {
      const out = new Map<string, Unbound>();
      for (const key of universe()) {
        const why = whyNot(key);
        if (why) out.set(key, why);
      }
      return out;
    },
    loadFailure(): KitLoadFailure | undefined {
      const failure = host.failure;
      return failure && failure.reason !== "no-binding" ? { subject: id, reason: failure.reason, detail: failure.detail } : undefined;
    },
    invoke(call: SubjectCall): Promise<SubjectResult> {
      const why = whyNot(call.operationKey);
      if (why) return Promise.resolve(notProvable(why.reason, why.detail));
      const worker = host.worker;
      if (!worker || closed) return Promise.resolve(notProvable("load-failed", `the ${id} subject is closed`));
      if (!host.modes.includes(call.mode)) return Promise.resolve(notProvable("unsupported-mode", `the ${surface} host has no ${call.mode} mode`));
      const row = rows.get(call.operationKey);
      if (call.auth === false) return Promise.resolve(notProvable("unsupported-mode", `the ${id} subject cannot send a call without its credential`));
      if (call.mode === "iterate" && !row?.pageable) return Promise.resolve(notProvable("unsupported-mode", `${call.operationKey} has no pager on this kit`));
      if (call.mode === "stream" && !row?.streaming) return Promise.resolve(notProvable("unsupported-mode", `${call.operationKey} is not a stream on this kit`));
      return serialized(host, async () => {
        // The other Python subject may have pointed the shared host at its own session since.
        const mine = (load ??= loadSpecOf(facts.manifest!, surface, facts.kitDir, deps));
        const key = loadKey(deps.session.baseUrl, mine);
        if (host.loaded !== key) {
          host.address.url = deps.session.baseUrl;
          try {
            host.missing = new Set((await worker.load(mine)).missing);
            host.loaded = key;
          } catch (error) {
            host.loaded = "";
            return notProvable("load-failed", words(error));
          }
        }
        deps.session.begin(call.callId, call.script);
        const started = Date.now();
        let outcome: Outcome | undefined;
        let refused: SubjectResult | undefined;
        let ms = 0;
        try {
          const operation = deps.contract.operation(call.operationKey as OperationKey);
          const result = await worker.call(call.operationKey, (FILE_HOSTS.has(surface) ? withFileParts(operation, withoutDispatch(operation, call.input)) : withoutDispatch(operation, call.input)), call.mode, {
            ...(call.limit !== undefined ? { limit: call.limit } : {}),
            ...(call.options !== undefined ? { options: call.options } : {}),
            ...(surface === "python" ? { variant: id === "python-async" ? ("async" as const) : ("sync" as const) } : {}),
          });
          outcome = result.outcome;
          ms = result.ms;
        } catch (error) {
          ms = Date.now() - started;
          if (error instanceof WirekitError && error.code === "unknown-op") refused = notProvable("no-binding", words(error));
          else if (error instanceof WirekitError && error.code === "unsupported-mode") refused = notProvable("unsupported-mode", words(error));
          // The host died or broke the protocol in the middle of the call. What it sent before that is still evidence.
          else outcome = { kind: "error", error: { className: error instanceof WirekitError ? `Host:${error.code}` : "HostError", isSdkError: false, message: words(error) } };
        }
        const records = await deps.session.end();
        if (refused) return refused;
        return { kind: "ran", outcome: outcome!, records, ms };
      });
    },
    async close() {
      if (closed) return;
      closed = true;
      host.users -= 1;
      if (host.users > 0) return;
      await serialized(host, async () => {
        await host.worker?.close().catch(() => undefined);
        host.worker = undefined;
      });
    },
  };
}

/**
 * Reads surface-manifest.v2.json, builds a LoadSpec per target with loadSpecFor and bindingsFor, starts one worker each.
 * A missing toolchain or a failed build gives a Subject whose every operation is not-provable, plus the data for a load finding.
 */
export async function kitSubjects(kitDir: string, source: "generated" | "committed", which: readonly KitSubjectId[], deps: (id: SubjectId) => SubjectDeps): Promise<KitSubject[]> {
  const ids = [...new Set(which)];
  const facts: KitFacts = { kitDir, source, idempotency: mintOf(kitDir) };
  let unreadable: string | undefined;
  try {
    facts.manifest = readSurfaceManifest(kitDir).manifest;
  } catch (error) {
    unreadable = words(error);
  }
  const depsOf = new Map(ids.map((id) => [id, deps(id)]));
  // One host per surface: the first Python subject named starts it, the second joins it.
  const starting = new Map<SurfaceName, Promise<Host>>();
  for (const id of ids) {
    const surface = SURFACE[id];
    if (starting.has(surface)) continue;
    const mine = depsOf.get(id)!;
    starting.set(
      surface,
      facts.manifest
        ? startHost(surface, id, facts.manifest, kitDir, mine)
        : Promise.resolve<Host>({ surface, failure: { reason: "load-failed", detail: `the kit has no readable surface manifest: ${unreadable}` }, missing: new Set(), modes: [], address: { url: mine.session.baseUrl }, loaded: "", queue: Promise.resolve(), users: 0 }),
    );
  }
  const subjects: KitSubject[] = [];
  for (const id of ids) {
    const host = await starting.get(SURFACE[id])!;
    host.users += 1;
    subjects.push(kitSubject(id, host, facts, depsOf.get(id)!));
  }
  return subjects;
}

/**
 * Generates into runtime.workspace.scratch("check-kit"), which dispose() removes. Refuses before generating when
 * the operations the compiler omits exceed maxOmitted: nothing is planned, rendered or written then.
 * Reads contract.doc and contract.graph only; the project file in `cwd`, when there is one, sets what
 * `lockstep generate` would take from it (MCP mode, names, idempotency).
 */
export async function generateTempKit(contract: Contract, cwd: string, options: TempKitOptions, runtime: RuntimeContext): Promise<TempKit> {
  const threshold = parseOmissionThreshold(options.maxOmitted);
  const omitted = contract.graph.diagnostics.filter((row) => row.severity === "operation").length;
  const declared = contract.graph.operations.size + omitted;
  if (!withinOmissionThreshold(threshold, omitted, declared)) {
    return { refused: `${omitted} of ${declared} declared operations are omitted, above --max-omitted ${threshold.text}; no kit was generated` };
  }
  const kitDir = runtime.workspace.scratch("check-kit");
  if (options.source && contract.graph.operations.size >= LARGE_KIT_OPERATIONS) {
    // The generator's legacy view of a large spec is most of a gigabyte (Stripe: 0.8 GB of heap for
    // the view, 1.9 GB resident at the generator's peak), and V8 keeps the pages after it is freed:
    // a check that generated in process peaked at 2.5 GB. In a child the memory goes with the child.
    const request = join(runtime.workspace.scratch("check-kit-request"), "request.json");
    writeFileSync(request, JSON.stringify({ spec: /^[a-z][a-z0-9+.-]*:\/\//i.test(options.source.spec) ? options.source.spec : resolve(options.source.spec), load: options.source.load ?? {}, cwd, kitDir }));
    // Built code runs dist/src/subjects/kit-child.js beside this file; source run by a test runner uses the build.
    const here = fileURLToPath(import.meta.url);
    const child = here.endsWith(".js") ? join(dirname(here), "kit-child.js") : resolve(dirname(here), "../../dist/src/subjects/kit-child.js");
    // A heap ceiling makes V8 collect sooner instead of growing: Stripe's child peaked at 1.8 GB
    // resident, 1.7 GB with it, at the same speed. A spec whose kit needs more heap than the
    // ceiling runs out of memory in the child, and is generated again without one.
    let run = await runtime.spawn.run(process.execPath, [`--max-old-space-size=${KIT_CHILD_HEAP_MB}`, child, request], { cwd, timeoutMs: KIT_CHILD_TIMEOUT_MS });
    if (run.exit !== 0 && /heap out of memory|Allocation failed/i.test(run.stderr)) run = await runtime.spawn.run(process.execPath, [child, request], { cwd, timeoutMs: KIT_CHILD_TIMEOUT_MS });
    if (run.exit !== 0) throw new Error(`the kit generator stopped${run.timedOut ? " (timed out)" : ""}: ${clip(run.stderr.trim() || run.stdout.trim() || `exit ${run.exit ?? run.signal}`, 600)}`);
    return { kitDir };
  }
  writeTempKit(contract, cwd, kitDir);
  return { kitDir };
}

/** A spec with this many operations or more gets its kit from a child process (see generateTempKit). */
export const LARGE_KIT_OPERATIONS = 500;
const KIT_CHILD_TIMEOUT_MS = 10 * 60_000;
/** The child's V8 old-space ceiling, in MB; see generateTempKit. */
export const KIT_CHILD_HEAP_MB = 1536;

/** The kit of a contract, written into `kitDir`: what generateTempKit does in process and what kit-child.ts does in a child. */
export function writeTempKit(contract: Pick<Contract, "graph" | "doc">, cwd: string, kitDir: string): void {
  const inputs = inputsOf({}, { cwd, specOverride: contract.doc.input, specText: contract.doc.text });
  const kit = generateKit(contract.graph, inputs, { view: toLegacyIr(contract.graph, { doc: contract.doc }) });
  writeKit(kit, kitDir);
}
