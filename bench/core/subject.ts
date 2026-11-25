// Subjects: the thing a criterion judges. A criterion sees an opaque id, a root and a manifest; it
// never sees who produced the subject (the runner and the reports keep that, through producerOf).
import { cpSync, existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { join, resolve } from "node:path";
import { readSurfaceManifest } from "../../src/surface/manifest.js";
import { buildKit, ensureSpec, isRealSpec, SpecNotPinned } from "./kits.js";
import { loadExemplarFiles } from "./exemplars.js";
import { sha256 } from "./paths.js";
import type { BenchEnv, Producer, Subject, SubjectSpec } from "./types.js";

const producers = new Map<string, Producer>();
const labels = new Map<string, string>();

function subjectId(seed: string): string {
  return `s-${sha256(seed).slice(0, 8)}`;
}

function register(subject: Subject, producer: Producer, label: string): Subject {
  producers.set(subject.id, producer);
  labels.set(subject.id, label);
  return subject;
}

/** Runner and reports only. Criteria never call this. */
export function producerOf(subject: Subject | string): Producer | undefined {
  return producers.get(typeof subject === "string" ? subject : subject.id);
}
/** A readable name for reports ("kit harbor", "exemplar openai-node"). Runner and reports only. */
export function subjectLabel(subject: Subject | string): string {
  const id = typeof subject === "string" ? subject : subject.id;
  return labels.get(id) ?? id;
}

/** The subject without anything that names its producer (it never holds one; this is the explicit strip). */
export function blind(subject: Subject): Subject {
  const { id, kind, root, specId, specFile, real, manifest, lockstepCli, hosts } = subject;
  return { id, kind, root, ...(specId ? { specId } : {}), ...(specFile ? { specFile } : {}), real, ...(manifest ? { manifest } : {}), ...(lockstepCli ? { lockstepCli } : {}), ...(hosts ? { hosts } : {}) };
}

export class SubjectUnavailable extends Error {}
/** generate exited non-zero for a kit. `subject` is the failed kit (its dir holds whatever was written), for the runner. */
export class GenerateFailed extends SubjectUnavailable {
  constructor(
    message: string,
    readonly subject: Subject,
  ) {
    super(message);
  }
}

export async function loadExemplar(id: string, cacheDir: string): Promise<Subject> {
  const loaded = await loadExemplarFiles(id, cacheDir);
  // The API's own spec, when the lock names it: ctx.spec() and the roles read it as for a kit. A spec
  // that cannot be fetched leaves the exemplar without one (those rows say unknown), never a guess.
  let specFile: string | undefined;
  if (loaded.entry.spec) {
    try {
      specFile = await ensureSpec(loaded.entry.spec, cacheDir);
    } catch (error) {
      if (!(error instanceof SpecNotPinned)) throw error;
    }
  }
  const subject: Subject = {
    id: subjectId(`exemplar\0${id}\0${loaded.entry.source.version}`),
    kind: "exemplar",
    root: loaded.dir,
    ...(specFile ? { specFile } : {}),
    real: true,
    ...(loaded.manifest ? { manifest: loaded.manifest } : {}),
    hosts: loaded.hosts,
  };
  return register(subject, { kind: "exemplar", exemplar: id, version: loaded.entry.source.version }, `exemplar ${id}@${loaded.entry.source.version}`);
}

/** Read a kit dir into a subject (a cached kit, or a copy a red fixture mutated). */
export function kitSubject(dir: string, options: { specId?: string; specFile?: string; real: boolean; lockstepCli?: string; producer: Producer; label: string; seed?: string; generateFailed?: string }): Subject {
  // A failed generate leaves whatever it wrote before it stopped (a v1 manifest without ir.json, for
  // one): that is not a kit to read, and nothing of its area runs on it.
  const manifest = !options.generateFailed && (existsSync(join(dir, "surface-manifest.v2.json")) || existsSync(join(dir, "surface-manifest.json"))) ? readSurfaceManifest(dir).manifest : undefined;
  const subject: Subject = {
    id: subjectId(options.seed ?? `kit\0${dir}`),
    kind: "kit",
    root: dir,
    ...(options.specId ? { specId: options.specId } : {}),
    ...(options.specFile ? { specFile: options.specFile } : {}),
    ...(options.generateFailed ? { generateFailed: options.generateFailed } : {}),
    real: options.real,
    ...(manifest ? { manifest } : {}),
    ...(options.lockstepCli ? { lockstepCli: options.lockstepCli } : {}),
  };
  return register(subject, options.producer, options.label);
}

export async function resolveSubject(spec: SubjectSpec, env: BenchEnv): Promise<Subject> {
  switch (spec.kind) {
    case "kit": {
      const cli = resolve(spec.lockstepCli ?? env.lockstepCli);
      let built;
      try {
        built = await buildKit({ specId: spec.specId, lockstepCli: cli, flags: spec.flags }, env.cacheDir, env.repoRoot);
      } catch (error) {
        if (error instanceof SpecNotPinned) throw new SubjectUnavailable(error.message);
        throw error;
      }
      // A kit whose generate failed is still a subject to the runner: the build under test shipped
      // nothing for this spec, so every criterion of its area fails on it (unrun). Other callers see
      // the throw, as before.
      const tailLines = built.stderrTail.split("\n").filter((line) => line.trim());
      // The line that says why (a FAILED or error line), not whatever warnings happened to come last.
      const why = tailLines.filter((line) => /FAILED|\berror\b/i.test(line)).slice(0, 2);
      const generateFailed = built.exit !== 0 ? `generate failed for ${spec.specId} (exit ${built.exit}): ${(why.length ? why : tailLines.slice(-3)).join(" ")}` : undefined;
      const subject = kitSubject(built.dir, {
        specId: spec.specId,
        specFile: built.specFile,
        ...(generateFailed ? { generateFailed } : {}),
        real: isRealSpec(spec.specId, env.repoRoot),
        lockstepCli: cli,
        producer: { kind: "lockstep", cli, commit: env.commit, dirty: env.dirty },
        label: `kit ${spec.specId}${spec.flags?.length ? ` ${spec.flags.join(" ")}` : ""}`,
        seed: `kit\0${built.key}`,
      });
      if (generateFailed) throw new GenerateFailed(generateFailed, subject);
      return subject;
    }
    case "exemplar":
      return loadExemplar(spec.exemplar, env.cacheDir);
    case "tool": {
      const cli = resolve(spec.lockstepCli ?? env.lockstepCli);
      const root = resolve(spec.repoRoot ?? env.repoRoot);
      const subject: Subject = { id: subjectId(`tool\0${cli}\0${root}`), kind: "tool", root, real: true, lockstepCli: cli };
      return register(subject, { kind: "lockstep", cli, commit: env.commit, dirty: env.dirty }, `tool ${root}`);
    }
    case "fixture": {
      const dir = resolve(spec.dir);
      const subject: Subject = { id: subjectId(`fixture\0${dir}`), kind: "fixture", root: dir, real: false };
      return register(subject, { kind: "fixture", fixture: dir }, `fixture ${dir}`);
    }
  }
}

/** A private copy of a subject's root under scratch, re-read as a new subject with the same producer. */
export function copySubject(subject: Subject, scratch: string): Subject {
  mkdirSync(scratch, { recursive: true });
  const dir = mkdtempSync(join(scratch, "copy-"));
  cpSync(subject.root, dir, { recursive: true, dereference: false, verbatimSymlinks: true, filter: (source) => !source.includes(`${"/"}node_modules${"/"}.cache`) });
  const producer = producerOf(subject) ?? { kind: "fixture", fixture: subject.root };
  const label = `${subjectLabel(subject)} (copy)`;
  if (subject.kind === "kit") {
    return kitSubject(dir, { ...(subject.specId ? { specId: subject.specId } : {}), ...(subject.specFile ? { specFile: subject.specFile } : {}), real: false, ...(subject.lockstepCli ? { lockstepCli: subject.lockstepCli } : {}), producer, label, seed: `copy\0${dir}` });
  }
  const copy: Subject = { ...blind(subject), id: subjectId(`copy\0${dir}`), root: dir, real: false };
  return register(copy, producer, label);
}

/** Re-read a kit subject's manifest after its files changed (a red fixture may edit the manifest). */
export function refreshManifest(subject: Subject): Subject {
  if (subject.kind !== "kit") return subject;
  const fresh = existsSync(join(subject.root, "surface-manifest.v2.json")) || existsSync(join(subject.root, "surface-manifest.json")) ? readSurfaceManifest(subject.root).manifest : undefined;
  if (fresh) subject.manifest = fresh;
  else delete subject.manifest;
  return subject;
}
