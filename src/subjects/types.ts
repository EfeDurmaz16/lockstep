/**
 * Subjects: one thing that sends requests and is being judged (a generated or committed SDK in
 * one language, the CLI, the MCP server, a published SDK, a docs fence), and the control that
 * sends the request the contract itself describes. Types only.
 */
import type { Blame } from "../findings/types.js";
import type { CallMode, CallOptions, ClientSpec, OpBinding, Outcome } from "../wirekit/protocol.js";
import type { Script } from "../wirekit/script.js";
import type { LoadSpec, WorkerTarget } from "../wirekit/worker.js";
import type { RuntimeContext } from "../runtime/context.js";
import type { JsonValue } from "../source/json.js";
import type { Contract } from "../contract/types.js";
import type { CaseInput } from "../cases/types.js";
import type { EvidenceRecord, ProxySession, SubjectId } from "../targets/types.js";

export type { SubjectId } from "../targets/types.js";

export type SubjectSource = "generated" | "committed" | "published" | "engine";

export type NotProvable =
  /** The subject has no method, command or tool for the operation. */
  | "no-binding"
  /** Go or Python is not installed. */
  | "toolchain-missing"
  /** The host could not import or build the subject (a finding is raised separately). */
  | "load-failed"
  /** The subject has no pager or stream form. */
  | "unsupported-mode"
  /** A request or response media type the engine cannot build or read. */
  | "unsupported-media"
  /** No contract-valid input could be generated. */
  | "no-input"
  /** The policy refused it. */
  | "write-blocked"
  /** A path id or foreign key was never observed on this target. */
  | "needs-value"
  /** The recording holds no answer for the request. */
  | "replay-miss"
  /** The request budget ended first. */
  | "budget"
  /** SSE on a live target (scope cut C5). */
  | "streaming-live"
  /** The subject refuses a plain http base URL. */
  | "requires-https";

export interface SubjectCapabilities {
  pager: "walks" | "first-page" | "unknown";
  /** How a returned value relates to the wire body. identity: same keys. key-normalized: keys differ only by case and separators. */
  responseMap: "identity" | "key-normalized" | "unknown";
  /** The subject sends every field it is given. */
  bodyComplete: boolean;
  modes: readonly CallMode[];
}

export interface SubjectSpec {
  id: SubjectId;
  target: WorkerTarget | "docs" | "control";
  source: SubjectSource;
  /** Kit dir, unpacked package dir, or "" for the control. */
  root: string;
  /** Finding.subject: "sdk:typescript", "sdk:python", "sdk:go", "kit:cli", "kit:mcp-server", "docs", "sdk:npm:resend", "control". */
  findingSubject: string;
  /** Finding.blame when this subject is at fault. */
  blame: Extract<Blame, "sdk" | "cli" | "mcp" | "docs" | "lockstep">;
  version?: string;
  latest?: { version: string; isLatest: boolean };
  capabilities: SubjectCapabilities;
  /** From OperationContract.idempotency.mint; published: "never" unless seen otherwise. */
  idempotency: "never" | "when-declared";
}

export interface SubjectCall {
  callId: string;
  operationKey: string;
  input: CaseInput;
  mode: CallMode;
  limit?: number;
  options?: CallOptions;
  script?: Script;
  /**
   * false: send the call without the credential, as an authored step with `auth: false` asks
   * (FlowStep.auth). The control honors it; a kit subject holds its credential in the loaded
   * client and answers not-provable.
   */
  auth?: false;
}

export type SubjectResult =
  | { kind: "ran"; outcome: Outcome; records: EvidenceRecord[]; ms: number }
  | { kind: "not-provable"; reason: NotProvable; detail: string };

export interface Unbound {
  reason: NotProvable;
  detail: string;
}

export interface Subject {
  readonly spec: SubjectSpec;
  /** Operations the subject can be asked for, and why the others cannot. */
  bound(): ReadonlySet<string>;
  unbound(): ReadonlyMap<string, Unbound>;
  invoke(call: SubjectCall): Promise<SubjectResult>;
  close(): Promise<void>;
}

export interface SubjectDeps {
  contract: Contract;
  session: ProxySession;
  runtime: RuntimeContext;
  scratch: string;
  goCacheDir: string;
  /**
   * The token the subject is configured with: the run's placeholder (DESIGN 4.7) or a fake token.
   * Never the real secret. Not in DESIGN 3.5, which names no way to hand the placeholder to a
   * subject. Default: FAKE_CREDENTIAL of src/subjects/kit.ts.
   */
  credential?: string;
}

/* ------------------------------------------------------------------- kit */

export type KitSubjectId = "ts" | "python" | "python-async" | "go" | "cli" | "mcp";

export interface TempKitOptions {
  maxOmitted: string;
  /**
   * The spec file and the options it was opened with. Given, a spec with LARGE_KIT_OPERATIONS or more
   * operations has its kit written by a child process (src/subjects/kit-child.ts), so the generator's
   * heap is gone before the run starts. JSON values only.
   */
  source?: { spec: string; load?: Record<string, unknown> };
}

export type TempKit = { kitDir: string } | { refused: string };

/**
 * Why a kit subject could not be started, for the load finding the engine raises (LS-KIT-COMPILE
 * for "load-failed"). A kit that has no package for the surface at all is not a load failure: its
 * operations are "no-binding" and `loadFailure()` is undefined.
 */
export interface KitLoadFailure {
  subject: SubjectId;
  reason: Extract<NotProvable, "toolchain-missing" | "load-failed">;
  /** The host's own words: the missing tool, the build output, the import error. */
  detail: string;
}

export interface KitSubject extends Subject {
  loadFailure(): KitLoadFailure | undefined;
}

/* --------------------------------------------------------------- mapping */

/**
 * TODO(PR 4): replace these three with `RequestFact`, `MethodNode` and `SdkModel` from
 * src/read/model.ts once feat/c2-04-one-reader is on main. They do not exist in this tree.
 * Each is a structural subset of the PR 4 type (read off design-pr4 and the unmerged branch), so
 * a real SdkModel is assignable to SdkModelLike and nothing here has to change shape when the
 * import is swapped. Only fields `bindingsFromModel` reads are named.
 */
export interface RequestFactLike {
  /** "rq_" plus 12 hex. */
  id: string;
  verb: string;
  /** Named holes, leading slash: "/v1/customers/{id}". */
  pathTemplate: string;
  /** "GET /v1/customers/{}": the join key. */
  shape: string;
  operationId?: string;
  query: readonly string[];
  body: readonly string[];
}

/** TODO(PR 4): see RequestFactLike. */
export interface MethodNodeLike {
  /** "v1.customers.create" */
  callPath: string;
  params: ReadonlyArray<{ name: string; optional: boolean; variadic: boolean; type?: string }>;
  isStatic?: boolean;
  isAsync?: boolean;
  /** RequestFact.id */
  requests: readonly string[];
  file?: string;
}

/** TODO(PR 4): see RequestFactLike. */
export interface SdkModelLike {
  schema: "lockstep.sdk-model/v1";
  source: string;
  label: string;
  kind: "sdk" | "cli" | "mcp";
  languages: readonly string[];
  requests: readonly RequestFactLike[];
  methods: readonly MethodNodeLike[];
}

export interface ModelBindings {
  bindings: Record<string, OpBinding>;
  unbound: Map<string, string>;
  capabilities: SubjectCapabilities;
  entry: Pick<LoadSpec, "entry" | "client" | "adapter">;
}

/**
 * A configured client loaded through a hand-written adapter module (`LoadSpec.adapter`): what
 * `audit` reads from its config today. Not in DESIGN; it lets audit name a published SDK as a
 * subject before PR 4 lands, without a model. `bindingsFromModel` takes over once the reader exists.
 */
export interface AdapterClientRef {
  /** Becomes the SubjectId ("npm:resend", or the config's own name). */
  id: string;
  target: WorkerTarget;
  /** The directory the package is installed or checked out in. */
  root: string;
  /** `LoadSpec.entry`: the module or package the host imports. */
  entry: string;
  /** `LoadSpec.adapter`: the hand-written adapter module, absolute or relative to `root`. */
  adapter: string;
  client?: ClientSpec;
  /** Bindings the adapter declares; an operation with none is unbound with "no-binding". */
  bindings: Record<string, OpBinding>;
  version?: string;
  capabilities?: Partial<SubjectCapabilities>;
}

/* ------------------------------------------------------------- published */

export interface PublishedRef {
  /** "path": a folder on disk (a checkout of the package); `name` is its absolute path. */
  system: "npm" | "pypi" | "path";
  name: string;
  version?: string;
}

/* ------------------------------------------------------------------ docs */

export interface DocsFence {
  file: string;
  line: number;
  lang: "sh" | "ts" | "python";
  code: string;
  documentedOutput?: JsonValue;
}

/**
 * The docs subject. Its "operations" are fences: `SubjectCall.operationKey` is `fenceKey(fence)`
 * ("README.md:70"), `SubjectCall.input` is not read, and the only mode is "call". Which API
 * operation a fence reached is read off the recorded request by the engine.
 */
export interface DocsSubject extends Subject {
  fences(): DocsFence[];
}
