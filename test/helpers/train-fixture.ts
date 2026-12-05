// Shared setup of the release train tests: the Acme base kit at 1.4.0 as a target repository holds it, the
// ChangeSet of a single change from the labeled singles (pinned oasdiff 1.38.0 replayed by oasdiff-stub.mjs
// through runtime.spawn), and one train run against a GitHub fake on a real loopback socket.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildChangeSet, loadedSpec } from "../../src/change/changeset.js";
import { DEFAULT_POLICY, type ChangeSet } from "../../src/change/model.js";
import { GitHubClient } from "../../src/github/client.js";
import { graphOfView, legacyApi } from "../../src/graph/legacy.js";
import { generateKit, kitFiles } from "../../src/kit/generate.js";
import { inputsOf } from "../../src/kit/inputs.js";
import { sha256Hex } from "../../src/kit/manifest.js";
import { CUSTOM_FILE, emptySeal, formatSeal, PRISTINE_DIR } from "../../src/kit/ownership.js";
import { formatRelease, RELEASE_FILE, RELEASE_SCHEMA } from "../../src/kit/release.js";
import { createRuntimeContext, type RuntimeContext } from "../../src/runtime/context.js";
import type { TrainManifest } from "../../src/train/manifest.js";
import { runTrain, type TargetPlan, type TrainContext } from "../../src/train/plan.js";
import type { FakeGitHub } from "./github-fake.js";

export const SPECS = resolve("test/fixtures/change/oasdiff/specs");
export const BASE = join(SPECS, "acme-v1.yaml");
export const TOKEN = "lockstep-test-token-0123456789";
const STUB = resolve("test/helpers/oasdiff-stub.mjs");

const roots: string[] = [];
export function cleanup(): void {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
}

export function tempDir(prefix = "lockstep-train-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

function runtimeOf(): RuntimeContext {
  const root = tempDir();
  return createRuntimeContext({ cwd: root, processEnv: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", LOCKSTEP_OASDIFF: STUB }, cacheDir: join(root, "cache"), now: () => new Date("2026-12-01T00:00:00Z") });
}

let shared: RuntimeContext | undefined;
export function runtime(): RuntimeContext {
  shared ??= runtimeOf();
  return shared;
}

export const RELEASE_140 = formatRelease({ schema: RELEASE_SCHEMA, version: "1.4.0", entries: [] });

export function sideOf(file: string, release: string = RELEASE_140): ReturnType<typeof inputsOf> {
  return inputsOf({ release }, { cwd: SPECS, project: null, specOverride: file, specText: readFileSync(file, "utf8") });
}

export function specOf(change: string): string {
  return join(SPECS, `${change}.yaml`);
}

/** The kit a spec generates at 1.4.0, with its release.json, as a target repository holds it. */
export function kitOf(file: string = BASE): Record<string, string> {
  const inputs = sideOf(file);
  const view = legacyApi(file, { text: inputs.spec.text });
  return { ...kitFiles(generateKit(graphOfView(view), inputs, { view })), [RELEASE_FILE]: RELEASE_140 };
}

/** The kit with one sealed hand edit: `path` gets `edit(text)`, the seal and the saved pristine copy. */
export function withSealedEdit(kit: Record<string, string>, path: string, edit: (text: string) => string): Record<string, string> {
  const pristine = kit[path]!;
  const mine = edit(pristine);
  const seal = formatSeal({ ...emptySeal(), files: { [path]: { kind: "edit", base: sha256Hex(pristine), mine: sha256Hex(mine) } } });
  return { ...kit, [path]: mine, [CUSTOM_FILE]: seal, [`${PRISTINE_DIR}/${path}`]: pristine };
}

const sets = new Map<string, Promise<ChangeSet>>();
/** The ChangeSet from Acme v1 to one of the labeled single changes, built once per change. */
export function setOf(change: string): Promise<ChangeSet> {
  let set = sets.get(change);
  if (!set) {
    set = buildChangeSet({ base: sideOf(BASE), head: sideOf(specOf(change)), policy: DEFAULT_POLICY, labels: { base: "acme-v1", head: change } }, runtime());
    sets.set(change, set);
  }
  return set;
}

const kits: NonNullable<TrainContext["kits"]> = new Map();

export function clientOf(fake: FakeGitHub, write: boolean, token: string | null = TOKEN): GitHubClient {
  return new GitHubClient({ apiUrl: fake.url, write, sleep: async () => {}, ...(token ? { token } : {}) });
}

/** One train run of `change` over `manifest` against the fake. */
export async function trainRun(fake: FakeGitHub, manifest: TrainManifest, change: string, options: { write?: boolean; token?: string | null; extra?: Partial<TrainContext> } = {}): Promise<TargetPlan[]> {
  const head = specOf(change);
  const write = options.write ?? true;
  return runTrain({
    runtime: runtime(),
    client: clientOf(fake, write, options.token),
    set: await setOf(change),
    policy: DEFAULT_POLICY,
    spec: { input: head, text: readFileSync(head, "utf8") },
    cwd: SPECS,
    manifest,
    write,
    today: "2026-12-01",
    kits,
    headGraph: loadedSpec(sideOf(head)).graph,
    ...options.extra,
  });
}
