// Subjects started on session doubles, for a test that asks one subject for one call and reads
// the outcome and the exchanges it caused. Each subject gets its own real recording server
// (sessionDouble), so nothing about HTTP is mocked. Test only: nothing under src imports this file.
import { join } from "node:path";
import type { Contract } from "../../src/contract/types.js";
import type { RuntimeContext } from "../../src/runtime/context.js";
import type { KitSubject, SubjectCall, SubjectDeps, SubjectId } from "../../src/subjects/types.js";
import type { Script } from "../../src/wirekit/script.js";
import { sessionDouble, type SessionDouble } from "./session-double.js";

export interface SubjectsOnSessions {
  subject(id: SubjectId): KitSubject;
  session(id: SubjectId): SessionDouble;
  close(): Promise<void>;
}

export interface SessionBase {
  contract: Contract;
  runtime: RuntimeContext;
  scratch: string;
  /** Default: the Go cache of the scratch folder. */
  goCacheDir?: string;
  /** The token each subject is configured with. */
  credential?: string;
  /** Appended to each session's URL (an API served under /api/v1). */
  basePath?: string;
}

/**
 * Opens one session per id, then starts the subjects through `start` (kitSubjects, or the start
 * of an audit's clientSubjects) with deps that hand each id its own session.
 */
export async function subjectsOnSessions(ids: readonly SubjectId[], start: (deps: (id: SubjectId) => SubjectDeps) => Promise<KitSubject[]>, base: SessionBase): Promise<SubjectsOnSessions> {
  const sessions = new Map<SubjectId, SessionDouble>();
  for (const id of ids) sessions.set(id, await sessionDouble(id, base.basePath !== undefined ? { basePath: base.basePath } : {}));
  const deps = (id: SubjectId): SubjectDeps => {
    const session = sessions.get(id);
    if (!session) throw new Error(`no session was opened for subject ${id}`);
    return {
      contract: base.contract,
      session,
      runtime: base.runtime,
      scratch: join(base.scratch, id),
      goCacheDir: base.goCacheDir ?? join(base.scratch, "go-cache"),
      ...(base.credential !== undefined ? { credential: base.credential } : {}),
    };
  };
  const started = await start(deps);
  const byId = new Map(started.map((subject) => [subject.spec.id, subject]));
  return {
    subject(id) {
      const found = byId.get(id);
      if (!found) throw new Error(`subject ${id} was not started`);
      return found;
    },
    session(id) {
      return sessions.get(id)!;
    },
    async close() {
      for (const subject of started) await subject.close().catch(() => undefined);
      for (const session of sessions.values()) await session.close().catch(() => undefined);
    },
  };
}

/** One call in call mode, with empty groups for whatever `input` leaves out. */
export function callOf(callId: string, operationKey: string, script: Script, input: Partial<SubjectCall["input"]> = {}): SubjectCall {
  return { callId, operationKey, input: { path: {}, query: {}, headers: {}, cookies: {}, ...input }, mode: "call", script };
}
