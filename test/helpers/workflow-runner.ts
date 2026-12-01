import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parse } from "yaml";

/**
 * A small, honest stand-in for a GitHub runner. It executes the `run:` steps
 * of a rendered workflow job, and of the Lockstep composite action it uses, in
 * a clean environment (`env -i`): PATH holds only the system directories plus
 * whatever earlier steps appended to $GITHUB_PATH, exactly like a runner. So a
 * step that calls a tool nothing installed exits 127 here too.
 *
 * Only four third-party actions are simulated, each by its documented effect:
 * actions/checkout (the workspace is already the checkout), actions/setup-node
 * (puts this machine's node directory on PATH), astral-sh/setup-uv (puts uv,
 * and only uv, on PATH), and actions/upload-artifact (records the path, which
 * must exist unless if-no-files-found is ignore).
 */

export interface StepResult {
  name: string;
  kind: "run" | "uses";
  status: "success" | "failure" | "skipped";
  exitCode?: number;
  output: string;
}

export interface JobResult {
  ok: boolean;
  steps: StepResult[];
  summary: string;
  uploads: Array<{ name: string; path: string }>;
  path: string[];
}

export interface RunOptions {
  workflow: string;
  job: string;
  workspace: string;
  /** Local checkout that stands in for `uses: <owner>/lockstep@<sha>`. */
  actionPath: string;
  event?: string;
  secrets?: Record<string, string>;
  vars?: Record<string, string>;
  timeoutMs?: number;
}

type Step = {
  name?: string;
  id?: string;
  if?: string;
  uses?: string;
  with?: Record<string, unknown>;
  env?: Record<string, unknown>;
  run?: string;
  shell?: string;
  "working-directory"?: string;
};

const SYSTEM_PATH = ["/usr/bin", "/bin", "/usr/sbin", "/sbin"];

interface Context {
  inputs: Record<string, string>;
  steps: Record<string, { outcome: string; outputs: Record<string, string> }>;
  secrets: Record<string, string>;
  vars: Record<string, string>;
  github: Record<string, string>;
  runner: Record<string, string>;
  failed: boolean;
}

function lookup(ctx: Context, path: string): string {
  const parts = path.trim().split(".");
  const [head, ...rest] = parts;
  if (head === "inputs") return ctx.inputs[rest.join(".")] ?? "";
  if (head === "secrets") return ctx.secrets[rest.join(".")] ?? "";
  if (head === "vars") return ctx.vars[rest.join(".")] ?? "";
  if (head === "github") return ctx.github[rest.join(".")] ?? "";
  if (head === "runner") return ctx.runner[rest.join(".")] ?? "";
  if (head === "steps") {
    const [id, field, key] = rest;
    const step = ctx.steps[id ?? ""];
    if (!step) return "";
    if (field === "outcome") return step.outcome;
    if (field === "outputs") return step.outputs[key ?? ""] ?? "";
  }
  throw new Error(`workflow runner does not know ${path}`);
}

/** Replace `${{ <context path> }}` in a value. Function calls are not allowed here. */
function interpolate(ctx: Context, value: unknown): string {
  return String(value ?? "").replace(/\$\{\{\s*([^}]+?)\s*\}\}/g, (_, expr: string) => {
    if (!/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(expr)) throw new Error(`unsupported expression in a value: ${expr}`);
    return lookup(ctx, expr);
  });
}

/** Evaluate an `if:` condition. Supports the operators and status functions rendered workflows use. */
function condition(ctx: Context, raw: string | undefined): boolean {
  if (raw === undefined) return !ctx.failed;
  let expr = raw.trim();
  const wrapped = /^\$\{\{([\s\S]*)\}\}$/.exec(expr);
  if (wrapped) expr = wrapped[1]!.trim();
  const usesStatus = /\b(?:success|failure|always|cancelled)\(\)/.test(expr);
  const js = expr
    .replace(/'([^']*)'/g, (_, text: string) => JSON.stringify(text))
    .replace(/\bsuccess\(\)/g, String(!ctx.failed))
    .replace(/\bfailure\(\)/g, String(ctx.failed))
    .replace(/\balways\(\)/g, "true")
    .replace(/\bcancelled\(\)/g, "false")
    .replace(/\b(inputs|steps|secrets|vars|github|runner)\.[A-Za-z0-9_.-]+/g, (path) => JSON.stringify(lookup(ctx, path)))
    .replace(/==/g, "===")
    .replace(/!===/g, "!==");
  if (/[A-Za-z_$][A-Za-z0-9_$]*\s*\(/.test(js.replace(/"[^"]*"/g, ""))) throw new Error(`unsupported condition: ${raw}`);
  // eslint-disable-next-line no-new-func
  const value = Boolean(new Function(`return (${js});`)());
  return usesStatus ? value : value && !ctx.failed;
}

function runShell(script: string, cwd: string, env: Record<string, string>, timeoutMs: number): Promise<{ code: number; output: string }> {
  // `env -i` empties the environment; only the variables listed here exist.
  const args = ["-i", ...Object.entries(env).map(([key, value]) => `${key}=${value}`), "bash", "--noprofile", "--norc", "-eo", "pipefail", "-c", script];
  return new Promise((resolvePromise) => {
    const child = spawn("/usr/bin/env", args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolvePromise({ code: code ?? 1, output });
    });
  });
}

function hostTool(name: string): string | undefined {
  for (const dir of (process.env.PATH ?? "").split(":")) {
    if (dir && existsSync(join(dir, name))) return join(dir, name);
  }
  return undefined;
}

function readLines(path: string): string[] {
  return existsSync(path) ? readFileSync(path, "utf8").split("\n").map((line) => line.trim()).filter(Boolean) : [];
}

function parseOutputs(path: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of readLines(path)) {
    const index = line.indexOf("=");
    if (index > 0) out[line.slice(0, index)] = line.slice(index + 1);
  }
  return out;
}

export async function runWorkflowJob(options: RunOptions): Promise<JobResult> {
  const parsed = parse(options.workflow) as { jobs: Record<string, { steps: Step[]; env?: Record<string, unknown> }> };
  const job = parsed.jobs[options.job];
  if (!job) throw new Error(`job ${options.job} not in workflow`);
  const runnerTemp = mkdtempSync(join(tmpdir(), "lockstep-runner-"));
  const home = join(runnerTemp, "home");
  mkdirSync(home);
  const files = {
    path: join(runnerTemp, "github_path"),
    env: join(runnerTemp, "github_env"),
    summary: join(runnerTemp, "step_summary.md"),
  };
  for (const file of Object.values(files)) writeFileSync(file, "");
  const state = { path: [] as string[], env: {} as Record<string, string> };
  const results: StepResult[] = [];
  const uploads: JobResult["uploads"] = [];
  const timeoutMs = options.timeoutMs ?? 120_000;
  const base: Context = {
    inputs: {},
    steps: {},
    secrets: options.secrets ?? {},
    vars: options.vars ?? {},
    github: { event_name: options.event ?? "pull_request", workspace: options.workspace, action_path: "" },
    runner: { temp: runnerTemp },
    failed: false,
  };

  const execute = async (steps: Step[], ctx: Context, scope: { actionPath?: string; jobEnv: Record<string, string> }): Promise<boolean> => {
    let ok = true;
    for (const [index, step] of steps.entries()) {
      const name = step.name ?? step.uses ?? step.run?.split("\n")[0] ?? `step ${index + 1}`;
      if (!condition(ctx, step.if)) {
        results.push({ name, kind: step.uses ? "uses" : "run", status: "skipped", output: "" });
        if (step.id) ctx.steps[step.id] = { outcome: "skipped", outputs: {} };
        continue;
      }
      const record = (status: StepResult["status"], output: string, exitCode?: number, outputs: Record<string, string> = {}) => {
        results.push({ name, kind: step.uses ? "uses" : "run", status, output, ...(exitCode !== undefined ? { exitCode } : {}) });
        if (step.id) ctx.steps[step.id] = { outcome: status, outputs };
        if (status === "failure") {
          ctx.failed = true;
          ok = false;
        }
      };
      if (step.uses) {
        const uses = step.uses;
        if (uses.startsWith("actions/checkout@")) {
          record("success", "workspace is the checkout");
        } else if (uses.startsWith("actions/setup-node@")) {
          // Link node, npm, and npx only, as a setup-node tool directory holds.
          const dir = mkdtempSync(join(runnerTemp, "node-"));
          for (const tool of ["node", "npm", "npx"]) {
            const source = join(dirname(process.execPath), tool);
            if (existsSync(source)) symlinkSync(realpathSync(source), join(dir, tool));
          }
          state.path.unshift(dir);
          record("success", `node ${process.version} on PATH`);
        } else if (uses.startsWith("astral-sh/setup-uv@")) {
          // Link only uv into a fresh directory so nothing else from this machine leaks onto PATH.
          const found = hostTool("uv");
          if (!found) {
            record("failure", "uv is not installed on this machine");
            continue;
          }
          const dir = mkdtempSync(join(runnerTemp, "uv-"));
          symlinkSync(found, join(dir, "uv"));
          state.path.unshift(dir);
          // setup-uv exports UV_CACHE_DIR. Pointing it, and the managed-Python
          // directory, at this machine's warm copies stands in for a runner's
          // download without changing what runs.
          for (const [key, args] of [["UV_CACHE_DIR", ["cache", "dir"]], ["UV_PYTHON_INSTALL_DIR", ["python", "dir"]]] as const) {
            const value = spawnSync(found, args, { encoding: "utf8" }).stdout.trim();
            if (value) state.env[key] = value;
          }
          record("success", `uv from ${found}`);
        } else if (uses.startsWith("actions/upload-artifact@")) {
          const path = interpolate(ctx, step.with?.path);
          const ignore = interpolate(ctx, step.with?.["if-no-files-found"]) === "ignore";
          uploads.push({ name: interpolate(ctx, step.with?.name), path });
          record(existsSync(path) || ignore ? "success" : "failure", path);
        } else if (/^[^/]+\/lockstep(?:-[^@]*)?@[0-9a-f]{40}$/.test(uses)) {
          const action = parse(readFileSync(join(options.actionPath, "action.yml"), "utf8")) as {
            inputs: Record<string, { default?: string }>;
            runs: { using: string; steps: Step[] };
          };
          if (action.runs.using !== "composite") throw new Error("Lockstep action must be composite");
          const inputs: Record<string, string> = {};
          for (const [key, spec] of Object.entries(action.inputs)) inputs[key] = String(spec.default ?? "");
          for (const [key, value] of Object.entries(step.with ?? {})) {
            if (!(key in action.inputs)) throw new Error(`unknown Lockstep action input ${key}`);
            inputs[key] = interpolate(ctx, value);
          }
          const inner: Context = {
            ...ctx,
            inputs,
            steps: {},
            github: { ...ctx.github, action_path: options.actionPath },
          };
          const innerOk = await execute(action.runs.steps, inner, { actionPath: options.actionPath, jobEnv: scope.jobEnv });
          record(innerOk ? "success" : "failure", "composite");
        } else {
          throw new Error(`workflow runner cannot simulate ${uses}`);
        }
        continue;
      }
      if (!step.run) throw new Error(`step ${name} has neither run nor uses`);
      if (scope.actionPath && step.shell !== "bash") throw new Error(`composite run step ${name} must declare shell: bash`);
      const stepOutput = join(runnerTemp, `output-${results.length}`);
      writeFileSync(stepOutput, "");
      const env: Record<string, string> = {
        PATH: [...state.path, ...SYSTEM_PATH].join(":"),
        HOME: home,
        CI: "true",
        GITHUB_ACTIONS: "true",
        GITHUB_EVENT_NAME: ctx.github.event_name ?? "",
        GITHUB_WORKSPACE: options.workspace,
        RUNNER_TEMP: runnerTemp,
        GITHUB_PATH: files.path,
        GITHUB_ENV: files.env,
        GITHUB_OUTPUT: stepOutput,
        GITHUB_STEP_SUMMARY: files.summary,
        ...(scope.actionPath ? { GITHUB_ACTION_PATH: scope.actionPath } : {}),
        ...state.env,
        ...scope.jobEnv,
      };
      for (const [key, value] of Object.entries(step.env ?? {})) env[key] = interpolate(ctx, value);
      const cwd = resolve(options.workspace, interpolate(ctx, step["working-directory"] ?? "."));
      const result = await runShell(step.run, cwd, env, timeoutMs);
      // Like a runner: PATH and env additions apply to the steps that follow.
      for (const line of readLines(files.path)) if (!state.path.includes(line)) state.path.unshift(line);
      writeFileSync(files.path, "");
      for (const line of readLines(files.env)) {
        const at = line.indexOf("=");
        if (at > 0) state.env[line.slice(0, at)] = line.slice(at + 1);
      }
      record(result.code === 0 ? "success" : "failure", result.output, result.code, parseOutputs(stepOutput));
    }
    return ok;
  };

  const jobEnv: Record<string, string> = {};
  for (const [key, value] of Object.entries(job.env ?? {})) jobEnv[key] = interpolate(base, value);
  const ok = await execute(job.steps, base, { jobEnv });
  return { ok, steps: results, summary: readFileSync(files.summary, "utf8"), uploads, path: state.path };
}

/** Run one command in the same clean environment, with nothing installed. */
export function runClean(command: string, cwd: string): Promise<{ code: number; output: string }> {
  const home = mkdtempSync(join(tmpdir(), "lockstep-clean-"));
  // generate runs the Go gate (vet, build, test): a loaded CI runner took 30 s for it on Harbor.
  return runShell(command, cwd, { PATH: SYSTEM_PATH.join(":"), HOME: home }, 90_000);
}
