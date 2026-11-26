// A generated kit's own pagers, driven one iterate call at a time and judged by the engine.
//
// The kit of a spec is generated once (generateTempKit), its SDK surfaces are loaded as engine
// subjects (kitSubjects), each on its own recording server (sessionDouble: a real socket, answering
// a wirekit Script). `iterate` asks one subject to walk an operation with its own pager over the
// script and hands the recorded exchanges and the returned items to judgeCall, the judge `check`
// uses. Nothing is mocked: every page is a real request to a real server.
//
// For tests of pager behavior that a planted stand-in run cannot reach (a base path, a cursor with
// a slash, a page the spec shapes oddly); a whole check of a spec is engineCheck.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openContract } from "../../src/contract/doc.js";
import type { Contract } from "../../src/contract/types.js";
import { judgeCall } from "../../src/judge/index.js";
import type { JudgeContext, JudgedCall } from "../../src/judge/types.js";
import { createRuntimeContext, type RuntimeContext } from "../../src/runtime/context.js";
import { generateTempKit, kitSubjects } from "../../src/subjects/kit.js";
import type { KitSubject, KitSubjectId, SubjectCall, SubjectDeps, SubjectResult } from "../../src/subjects/types.js";
import type { EvidenceRecord } from "../../src/targets/types.js";
import type { Script } from "../../src/wirekit/script.js";
import { sessionDouble, type SessionDouble } from "../support/session-double.js";

export interface PagerWalk {
  result: SubjectResult;
  /** The engine's judgement of the call; absent when the subject could not run it. */
  judged?: JudgedCall;
  /** The recorded requests of the call, `path?query`, in arrival order. */
  requests: string[];
  /** The rows the pager returned, when it returned them. */
  items?: unknown[];
  /** `code subject` of every finding blamed on the subject's own code (blame sdk, cli or mcp). */
  subjectFindings: string[];
}

export interface PagerKit {
  contract: Contract;
  kitDir: string;
  subjects: readonly KitSubject[];
  /** Walks `operationKey` with the subject's pager over `script`; `limit` caps the rows (default 50). */
  iterate(id: KitSubjectId, operationKey: string, query: Record<string, unknown>, script: Script, limit?: number): Promise<PagerWalk>;
  close(): Promise<void>;
}

const NO_BUILT = { invented: [], fromExample: [], fromPool: [] };
const SUBJECT_BLAME: ReadonlySet<string> = new Set(["sdk", "cli", "mcp"]);

export interface PagerKitOptions {
  /** Put in front of the recording server's URL the subjects are given ("/v1"). */
  basePath?: string;
  /** Edits the generated kit before its subjects load (a planted defect; see editKit in engine-check.ts). */
  edit?: (kitDir: string) => void;
}

/** `spec` is the text of an OpenAPI document (JSON or YAML). */
export async function startPagerKit(spec: string, ids: readonly KitSubjectId[], options: PagerKitOptions = {}): Promise<PagerKit> {
  const scratch = mkdtempSync(join(tmpdir(), "lockstep-kit-pager-"));
  const path = join(scratch, spec.trimStart().startsWith("{") ? "openapi.json" : "openapi.yaml");
  writeFileSync(path, spec);
  const contract = openContract(path);
  const runtime: RuntimeContext = createRuntimeContext({ cwd: scratch, processEnv: process.env, cacheDir: join(scratch, "cache") });
  const sessions = new Map<string, SessionDouble>();
  let subjects: KitSubject[] = [];
  const close = async (): Promise<void> => {
    for (const subject of subjects) await subject.close().catch(() => undefined);
    for (const session of sessions.values()) await session.close().catch(() => undefined);
    await runtime.workspace.dispose().catch(() => undefined);
    rmSync(scratch, { recursive: true, force: true });
  };
  try {
    const kit = await generateTempKit(contract, join(scratch, "project"), { maxOmitted: "100%" }, runtime);
    if (!("kitDir" in kit)) throw new Error(`the kit was refused: ${kit.refused}`);
    options.edit?.(kit.kitDir);
    const deps = new Map<string, SubjectDeps>();
    for (const id of ids) {
      const session = await sessionDouble(id, options.basePath !== undefined ? { basePath: options.basePath } : {});
      sessions.set(id, session);
      deps.set(id, { contract, session, runtime, scratch: join(scratch, "subjects", id), goCacheDir: join(scratch, "go-cache"), credential: `canary-${id}` });
    }
    subjects = await kitSubjects(kit.kitDir, "generated", ids, (id) => deps.get(id)!);
    for (const subject of subjects) {
      const failed = subject.loadFailure();
      if (failed) throw new Error(`subject ${subject.spec.id} did not load: ${failed.reason} ${failed.detail}`);
    }
    let calls = 0;
    return {
      contract,
      kitDir: kit.kitDir,
      subjects,
      close,
      async iterate(id, operationKey, query, script, limit = 50) {
        const subject = subjects.find((one) => one.spec.id === id);
        if (!subject) throw new Error(`no subject ${id}`);
        calls += 1;
        const call: SubjectCall = { callId: `walk-${id}-${calls}`, operationKey, input: { path: {}, query, headers: {}, cookies: {} }, mode: "iterate", limit, script };
        const result = await subject.invoke(call);
        if (result.kind !== "ran") return { result, requests: [], subjectFindings: [] };
        const ctx: JudgeContext = {
          contract, tool: "check", subject: subject.spec, call, built: NO_BUILT,
          target: { kind: "stand-in", deterministic: true, responseBlame: "standin" },
          redact: (text) => text,
        };
        const judged = judgeCall(result.records, result.outcome, ctx);
        const ordered = [...result.records].sort((a: EvidenceRecord, b: EvidenceRecord) => a.exchange.seq - b.exchange.seq);
        const requests = ordered.map(({ exchange }) => `${exchange.request.path}${exchange.request.query ? `?${exchange.request.query}` : ""}`);
        const items = result.outcome.kind === "value" ? (result.outcome.items ?? (Array.isArray(result.outcome.value) ? result.outcome.value : undefined)) : undefined;
        const subjectFindings = judged.findings.filter((finding) => SUBJECT_BLAME.has(finding.blame)).map((finding) => `${finding.code} ${finding.subject}`);
        return { result, judged, requests, ...(items ? { items } : {}), subjectFindings };
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
