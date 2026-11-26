// A generated kit of one spec and the engine's subjects on it, each on its own session double (a
// real recording server, test/support/session-double.ts). For tests that make single calls through
// a kit surface or the control and judge them (test/helpers/judged-call.ts), instead of a whole
// check run (test/helpers/engine-check.ts).
//
// The Node subjects run from dist, so a test that calls this needs `pnpm build` first. The Python
// subjects need uv and the Go subject needs go.
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openContract } from "../../src/contract/doc.js";
import type { Contract } from "../../src/contract/types.js";
import { createRuntimeContext, type RuntimeContext } from "../../src/runtime/context.js";
import { CONTROL_ID, controlSubject } from "../../src/subjects/control.js";
import { generateTempKit, kitSubjects } from "../../src/subjects/kit.js";
import type { KitSubject, KitSubjectId, Subject, SubjectDeps } from "../../src/subjects/types.js";
import { sessionDouble, type SessionDouble } from "../support/session-double.js";

export interface KitRig {
  contract: Contract;
  kitDir: string;
  runtime: RuntimeContext;
  /** Loads kit subjects, each on a fresh session. Closed by close(). */
  load(ids: readonly KitSubjectId[]): Promise<KitSubject[]>;
  /** The control subject on a fresh session. */
  control(): Promise<Subject>;
  /** The session a subject of this rig was given. */
  session(subject: Subject): SessionDouble;
  close(): Promise<void>;
}

/** `spec` is a path, or the text of a document (JSON or YAML). `edit` changes the kit before any subject loads it. */
export async function kitRig(spec: string, options: { edit?: (kitDir: string) => void; name?: string } = {}): Promise<KitRig> {
  const scratch = mkdtempSync(join(tmpdir(), `lockstep-kit-rig-${options.name ?? "kit"}-`));
  let path = spec;
  if (spec.includes("\n") || spec.trimStart().startsWith("{") || !existsSync(spec)) {
    path = join(scratch, spec.trimStart().startsWith("{") ? "openapi.json" : "openapi.yaml");
    writeFileSync(path, spec);
  }
  const contract = openContract(path);
  const runtime = createRuntimeContext({ cwd: scratch, processEnv: process.env, cacheDir: join(scratch, "cache") });
  const made = await generateTempKit(contract, join(scratch, "project"), { maxOmitted: "100%" }, runtime);
  if ("refused" in made) throw new Error(`the kit was refused: ${made.refused}`);
  options.edit?.(made.kitDir);
  const sessions = new Map<Subject, SessionDouble>();
  const opened: SessionDouble[] = [];
  const subjects: Subject[] = [];
  const depsOf = async (id: string): Promise<SubjectDeps> => {
    const session = await sessionDouble(id);
    opened.push(session);
    return { contract, session, runtime, scratch: join(scratch, "subjects", id), goCacheDir: join(scratch, "go-cache"), credential: `canary-${id}` };
  };
  return {
    contract,
    kitDir: made.kitDir,
    runtime,
    async load(ids) {
      const deps = new Map<string, SubjectDeps>();
      for (const id of ids) deps.set(id, await depsOf(id));
      const loaded = await kitSubjects(made.kitDir, "generated", ids, (id) => deps.get(id)!);
      for (const subject of loaded) {
        sessions.set(subject, deps.get(subject.spec.id)!.session as SessionDouble);
        subjects.push(subject);
      }
      return loaded;
    },
    async control() {
      const deps = await depsOf(CONTROL_ID);
      const control = controlSubject(deps);
      sessions.set(control, deps.session as SessionDouble);
      subjects.push(control);
      return control;
    },
    session(subject) {
      const found = sessions.get(subject);
      if (!found) throw new Error(`${subject.spec.id} is not a subject of this rig`);
      return found;
    },
    async close() {
      for (const subject of subjects) await subject.close().catch(() => undefined);
      for (const session of opened) await session.close().catch(() => undefined);
      await runtime.workspace.dispose().catch(() => undefined);
      rmSync(scratch, { recursive: true, force: true });
    },
  };
}
