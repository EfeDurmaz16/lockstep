import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runSync } from "../../src/commands/sync.js";
import { GitHubClient } from "../../src/github/client.js";
import { graphOfView, legacyApi } from "../../src/graph/legacy.js";
import type { ApiIR } from "../../src/ir.js";
import { generateKit, kitFiles } from "../../src/kit/generate.js";
import { inputsOf } from "../../src/kit/inputs.js";
import type { ProjectConfig } from "../../src/project.js";
import { createRuntimeContext } from "../../src/runtime/context.js";
import { FakeGitHub, type FakeGitHubOptions } from "./github-fake.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/** Harbor v1 and v2: the spec change the CI audit used (email nullable, cancelled removed, country required, listShipments added). */
export const HARBOR_V1 = join(ROOT, "examples/harbor/openapi.yaml");
export const HARBOR_V2 = join(ROOT, "examples/harbor/openapi-v2.yaml");
export const HARBOR_CLIENTS = join(ROOT, "examples/harbor/clients");

/** Not shaped like a real GitHub token on purpose, so secret scanners ignore it. */
export const TOKEN = "lockstep-test-token-0123456789";

export function harbor(version: 1 | 2): { path: string; text: string; ir: ApiIR } {
  const path = version === 1 ? HARBOR_V1 : HARBOR_V2;
  const text = readFileSync(path, "utf8");
  return { path, text, ir: legacyApi(path, { text }) };
}

let v1Kit: Record<string, string> | undefined;
/** The kit Harbor v1 generates with no project file, as a target repository holds it. Cached: generation is the slow part. */
export function harborV1Kit(): Record<string, string> {
  if (!v1Kit) {
    const { path, text } = harbor(1);
    const inputs = inputsOf({}, { cwd: dirname(path), project: null, specOverride: path, specText: text });
    const view = legacyApi(path, { text });
    v1Kit = kitFiles(generateKit(graphOfView(view), inputs, { view }));
  }
  return v1Kit;
}

export async function startFake(options: FakeGitHubOptions = {}): Promise<FakeGitHub> {
  const fake = new FakeGitHub(options);
  await fake.start();
  return fake;
}

export function clientFor(fake: FakeGitHub, write: boolean, token: string | null = TOKEN): GitHubClient {
  return new GitHubClient({ apiUrl: fake.url, write, sleep: async () => {}, ...(token ? { token } : {}) });
}

export function tempDir(prefix = "lockstep-github-"): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

/** A legacy fleet file: one generated SDK repository and one hand-written Python SDK with a checkout. */
export const FLEET = `sdks:
  - id: kit
    repo: acme/harbor-sdk
    kind: generated
  - id: python
    repo: acme/harbor-python
    kind: handwritten
    language: python
    checkout: ${join(HARBOR_CLIENTS, "python")}
`;

export function writeFleet(dir: string, text = FLEET): string {
  const path = join(dir, "fleet.yml");
  writeFileSync(path, text);
  return path;
}

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

/**
 * Run `lockstep sync` in-process against the fake, capturing everything it prints. The wire engine is the
 * native differ: no oasdiff binary is downloaded in a unit test.
 */
export async function run(command: "sync", argv: string[], options: { cwd: string; fake?: FakeGitHub; env?: Record<string, string>; token?: string | null; project?: ProjectConfig }): Promise<RunResult> {
  let stdout = "";
  let stderr = "";
  const env: Record<string, string> = {
    ...(options.fake ? { GITHUB_API_URL: options.fake.url } : {}),
    ...(options.token === null ? {} : { LOCKSTEP_GITHUB_TOKEN: options.token ?? TOKEN }),
    ...options.env,
  };
  const runtime = createRuntimeContext({ cwd: options.cwd, processEnv: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", ...env }, cacheDir: join(options.cwd, ".cache"), now: () => new Date("2026-12-01T00:00:00Z") });
  const io = { out: async (text: string) => { stdout += text; }, err: (text: string) => { stderr += text; } };
  const code = command === "sync" ? await runSync(argv, io, runtime, { cwd: options.cwd, env, ...(options.project ? { project: options.project } : {}) }, { engine: { engine: "native" } }) : 2;
  return { code, stdout, stderr };
}
