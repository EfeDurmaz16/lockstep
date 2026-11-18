// Scratch API repositories for the ci-github criteria: the Harbor example as a customer would hold it
// (spec, scenarios, hand-written clients, a fleet file, the kit generated into ./generated), with the
// v1 spec on main and the v2 spec on a pull-request branch. Built with the build under test.
import { cpSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { RunContext } from "../../core/criterion.js";
import type { ProcResult } from "../../core/proc.js";
import { gitIn, writeTree } from "../security/support.js";

export interface ApiRepo {
  dir: string;
  mainSha: string;
  headSha: string;
  generate?: { exit: number | null; stderr: string };
}

const PROJECT = `name: Harbor
api:
  spec: ./openapi.yaml
  tokenEnv: HARBOR_API_KEY
generate:
  out: ./generated
scenarios: ./scenarios/harbor.yaml
`;

async function head(dir: string): Promise<string> {
  return (await gitIn(dir, ["rev-parse", "HEAD"])).stdout.trim();
}

async function commitAll(dir: string, message: string): Promise<ProcResult> {
  await gitIn(dir, ["add", "-A"]);
  return gitIn(dir, ["commit", "-q", "--allow-empty", "-m", message]);
}

/** The Harbor example of the subject's tree, as an API repo. `kit`: also generate ./generated on main. */
export async function harborApiRepo(ctx: RunContext, dir: string, options: { kit?: boolean; fleet?: boolean } = {}): Promise<ApiRepo> {
  const harbor = join(ctx.subject.root, "examples", "harbor");
  const v1 = readFileSync(join(harbor, "openapi.yaml"), "utf8");
  const v2 = readFileSync(join(harbor, "openapi-v2.yaml"), "utf8");
  writeTree(dir, { "lockstep.yaml": PROJECT, "openapi.yaml": v1, ".gitignore": "node_modules/\n" });
  for (const sub of ["scenarios", "clients"]) if (existsSync(join(harbor, sub))) cpSync(join(harbor, sub), join(dir, sub), { recursive: true });
  if (options.fleet !== false && existsSync(join(harbor, "fleet.yml"))) writeTree(dir, { ".lockstep/fleet.yml": readFileSync(join(harbor, "fleet.yml"), "utf8") });
  await gitIn(dir, ["init", "-q"]);
  await commitAll(dir, "api: v1 spec");
  const repo: ApiRepo = { dir, mainSha: "", headSha: "" };
  if (options.kit) {
    const generated = await ctx.tool.run("generate", [], { cwd: dir, timeoutMs: 300_000 });
    repo.generate = { exit: generated.exit, stderr: generated.stderr };
    await commitAll(dir, "kit: generate v1");
  }
  repo.mainSha = await head(dir);
  await gitIn(dir, ["checkout", "-q", "-b", "spec-v2"]);
  writeFileSync(join(dir, "openapi.yaml"), v2);
  await commitAll(dir, "api: v2 spec");
  repo.headSha = await head(dir);
  return repo;
}

/** The environment GitHub Actions gives a step, for a pull_request or push event, against `apiUrl`. */
export function actionsEnv(options: { apiUrl: string; eventPath: string; eventName: "pull_request" | "push"; sha: string; summary: string; token: string; tokenEnv?: string }): Record<string, string> {
  return {
    GITHUB_ACTIONS: "true",
    CI: "true",
    GITHUB_EVENT_NAME: options.eventName,
    GITHUB_EVENT_PATH: options.eventPath,
    GITHUB_REPOSITORY: "acme/api",
    GITHUB_SHA: options.sha,
    GITHUB_STEP_SUMMARY: options.summary,
    GITHUB_API_URL: options.apiUrl,
    GITHUB_RUN_ID: "77",
    [options.tokenEnv ?? "GITHUB_TOKEN"]: options.token,
    LOCKSTEP_DISABLE_ENV_FILE: "1",
  };
}
