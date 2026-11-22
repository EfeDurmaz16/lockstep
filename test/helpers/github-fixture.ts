import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runGithubCommand } from "../../src/github/commands.js";
import { GitHubClient } from "../../src/github/client.js";
import { FakeGitHub, type FakeGitHubOptions } from "../../src/github/fake.js";
import { generateRepoKit as generateKit, parseSpec } from "../../src/github/kit.js";
import type { ApiIR } from "../../src/ir.js";
import type { ProjectConfig } from "../../src/project.js";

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
  return { path, text, ir: parseSpec(path, text) };
}

let v1Kit: Record<string, string> | undefined;
/** The kit Harbor v1 generates. Cached: generation is the slow part of these tests. */
export function harborV1Kit(): Record<string, string> {
  v1Kit ??= generateKit(harbor(1).ir, { specText: harbor(1).text });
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

/** Run a GitHub command in-process against the fake, capturing everything it prints. */
export async function run(command: string, argv: string[], options: { cwd: string; fake?: FakeGitHub; env?: Record<string, string>; token?: string | null; project?: ProjectConfig }): Promise<RunResult> {
  let stdout = "";
  let stderr = "";
  const env: NodeJS.ProcessEnv = {
    ...(options.fake ? { GITHUB_API_URL: options.fake.url } : {}),
    ...(options.token === null ? {} : { LOCKSTEP_GITHUB_TOKEN: options.token ?? TOKEN }),
    ...options.env,
  };
  const code = await runGithubCommand(command, argv, {
    ...(options.project ? { project: options.project } : {}),
    cwd: options.cwd,
    env,
    stdout: (text) => { stdout += text; },
    stderr: (text) => { stderr += text; },
  });
  return { code, stdout, stderr };
}
