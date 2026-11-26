// Test helper: the subjects of one generated kit, each on its own recording session, and the
// engine's judge over every call. Test only: nothing under src imports this file.
//
// openKitCalls(spec) writes the spec (and, when given, the project file lockstep.yaml) into a
// fresh folder, generates the kit there with generateTempKit, lets the test plant a defect in the
// kit's built files, loads the named subjects with kitSubjects, and gives each a sessionDouble: a
// real recording server on a real socket that answers the call's Script. call() invokes one
// subject and runs judgeCall over the exchanges it recorded, as a check run does on the stand-in.
//
// The TypeScript, CLI and MCP subjects run from the kit's dist, which the generator builds with the
// repository's own toolchain: a test that uses this needs `pnpm build` first.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openContract } from "../../src/contract/doc.js";
import type { Contract } from "../../src/contract/types.js";
import { judgeCall } from "../../src/judge/index.js";
import type { JudgeContext, JudgedCall } from "../../src/judge/types.js";
import { createRuntimeContext, type RuntimeContext } from "../../src/runtime/context.js";
import { generateTempKit, kitSubjects } from "../../src/subjects/kit.js";
import type { KitSubject, KitSubjectId, SubjectCall, SubjectResult } from "../../src/subjects/types.js";
import type { EvidenceRecord } from "../../src/targets/types.js";
import type { Outcome } from "../../src/wirekit/protocol.js";
import { sessionDouble, type SessionDouble } from "./session-double.js";

export const STAND_IN_TARGET: JudgeContext["target"] = { kind: "stand-in", deterministic: true, responseBlame: "standin" };

export interface JudgedRun {
  result: SubjectResult;
  /** Empty when the subject did not run. */
  records: EvidenceRecord[];
  /** Undefined when the subject did not run. */
  outcome?: Outcome;
  /** judgeCall over the call's records; undefined when the subject did not run. */
  judged?: JudgedCall;
  /** `code subject` of every finding of the call, sorted. */
  findings: string[];
}

export interface KitCalls {
  contract: Contract;
  kitDir: string;
  subject(id: KitSubjectId): KitSubject;
  session(id: KitSubjectId): SessionDouble;
  /** Invokes one subject with `call` (callId and mode filled in) and judges what it sent and returned. */
  call(id: KitSubjectId, call: Omit<SubjectCall, "callId" | "mode"> & Partial<Pick<SubjectCall, "callId" | "mode">>): Promise<JudgedRun>;
  close(): Promise<void>;
}

export interface KitCallsOptions {
  ids: readonly KitSubjectId[];
  /** The text of the project file written next to the spec before the kit is generated. */
  project?: string;
  /** Plants a defect in the generated kit before any subject loads it. */
  edit?: (kitDir: string) => void;
  /** The file name the spec is written under; JSON text is read as JSON whatever the name. */
  specName?: string;
}

/** judgeCall over one subject's call, on a target that answers the same every time (the stand-in's context). */
export function judgeRun(contract: Contract, subject: KitSubject, call: SubjectCall, result: SubjectResult): JudgedRun {
  if (result.kind !== "ran") return { result, records: [], findings: [] };
  const ctx: JudgeContext = {
    contract,
    tool: "check",
    subject: subject.spec,
    call,
    built: { invented: [], fromExample: [], fromPool: [] },
    target: STAND_IN_TARGET,
    redact: (text) => text,
  };
  const judged = judgeCall(result.records, result.outcome, ctx);
  return {
    result,
    records: result.records,
    outcome: result.outcome,
    judged,
    findings: judged.findings.map((finding) => `${finding.code} ${finding.subject}`).sort(),
  };
}

export async function openKitCalls(spec: string, options: KitCallsOptions): Promise<KitCalls> {
  const root = mkdtempSync(join(tmpdir(), "lockstep-kit-calls-"));
  const project = join(root, "project");
  mkdirSync(project);
  const specName = options.specName ?? (spec.trimStart().startsWith("{") ? "openapi.json" : "openapi.yaml");
  const specPath = join(project, specName);
  writeFileSync(specPath, spec);
  if (options.project !== undefined) writeFileSync(join(project, "lockstep.yaml"), options.project);
  const runtime: RuntimeContext = createRuntimeContext({ cwd: root, processEnv: process.env, cacheDir: join(root, "cache") });
  const sessions = new Map<KitSubjectId, SessionDouble>();
  let subjects: KitSubject[] = [];
  const close = async (): Promise<void> => {
    for (const subject of subjects) await subject.close().catch(() => undefined);
    for (const session of sessions.values()) await session.close().catch(() => undefined);
    await runtime.workspace.dispose().catch(() => undefined);
    rmSync(root, { recursive: true, force: true });
  };
  try {
    const contract = openContract(specPath);
    const made = await generateTempKit(contract, project, { maxOmitted: "100%" }, runtime);
    if (!("kitDir" in made)) throw new Error(`the kit was refused: ${made.refused}`);
    const kitDir = made.kitDir;
    options.edit?.(kitDir);
    for (const id of options.ids) sessions.set(id, await sessionDouble(id));
    subjects = await kitSubjects(kitDir, "generated", options.ids, (id) => ({
      contract,
      session: sessions.get(id as KitSubjectId)!,
      runtime,
      scratch: join(root, "scratch", id),
      goCacheDir: process.env.GOCACHE ?? join(root, "go-cache"),
      credential: `canary-${id}`,
    }));
    for (const subject of subjects) {
      const failure = subject.loadFailure();
      if (failure) throw new Error(`subject ${subject.spec.id} did not load: ${JSON.stringify(failure)}`);
    }
    let n = 0;
    const subject = (id: KitSubjectId): KitSubject => {
      const found = subjects.find((row) => row.spec.id === id);
      if (!found) throw new Error(`no subject ${id}`);
      return found;
    };
    return {
      contract,
      kitDir,
      subject,
      session: (id) => sessions.get(id)!,
      async call(id, partial) {
        const call: SubjectCall = { callId: `call-${id}-${n++}`, mode: "call", ...partial };
        const chosen = subject(id);
        return judgeRun(contract, chosen, call, await chosen.invoke(call));
      },
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
