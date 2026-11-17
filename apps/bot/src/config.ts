// Per-installation routing config. The operator (the Lockstep founder today)
// writes it when onboarding a customer and deploys it as the
// LOCKSTEP_INSTALLATIONS environment binding. An installation that is not in
// this file is denied. The App never reads config out of a customer
// repository, so a write to the customer's repo cannot reroute dispatches.
//
// Parse, don't validate: `parseInstallationsConfig` turns unknown JSON into
// `InstallationConfig` values or returns every problem it found.

export type RepoRole = "spec" | "sdk" | "docs";

export type WorkflowTarget = {
  repo: string; // "owner/name", as written in the config
  workflow: string; // workflow file name in .github/workflows, e.g. "lockstep.yml"
  ref: string | null; // branch to run the workflow from; null means the repo default branch
};

export type InstallationConfig = {
  installationId: number;
  account: string;
  spec: {
    repo: string;
    branch: string | null; // null means the default branch reported in the webhook
    paths: string[]; // empty means any push to the branch counts as a spec change
  };
  workflows: {
    pullRequest: string | null; // spec repo workflow for spec pull requests (impact report)
    fleet: string | null; // spec repo workflow for SDK releases and the schedule (fleet freshness)
  };
  sdks: WorkflowTarget[];
  docs: WorkflowTarget[];
  forkPullRequests: "deny" | "allow";
  schedule: boolean;
};

export type InstallationsConfig = { installations: InstallationConfig[] };

export type ConfigResult = { ok: true; config: InstallationsConfig } | { ok: false; errors: string[] };

const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO_NAME = /^[A-Za-z0-9._-]{1,100}$/;
const WORKFLOW_FILE = /^[A-Za-z0-9._-]{1,100}\.ya?ml$/;
const BRANCH = /^[A-Za-z0-9._/-]{1,200}$/;
const SPEC_PATH = /^[A-Za-z0-9._/-]{1,300}$/;
export const MAX_TARGETS = 25;

export function isRepoFullName(value: string): boolean {
  const parts = value.split("/");
  if (parts.length !== 2) return false;
  const [owner, name] = parts as [string, string];
  return OWNER.test(owner) && REPO_NAME.test(name) && name !== "." && name !== "..";
}

export function isSafeBranch(value: string): boolean {
  return BRANCH.test(value) && !value.includes("..") && !value.startsWith("/") && !value.endsWith("/");
}

export function sameRepo(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

export function repoOwner(fullName: string): string {
  return fullName.split("/")[0] ?? "";
}

export function repoName(fullName: string): string {
  return fullName.split("/")[1] ?? "";
}

type Obj = Record<string, unknown>;

function isObj(value: unknown): value is Obj {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function unknownKeys(value: Obj, allowed: readonly string[], where: string, errors: string[]): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) errors.push(`${where}: unknown key "${key}"`);
  }
}

function optionalString(value: Obj, key: string, where: string, errors: string[]): string | null {
  const raw = value[key];
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string" || raw.length === 0) {
    errors.push(`${where}.${key}: must be a non-empty string`);
    return null;
  }
  return raw;
}

function parseTarget(raw: unknown, where: string, account: string, errors: string[]): WorkflowTarget | null {
  if (!isObj(raw)) {
    errors.push(`${where}: must be an object`);
    return null;
  }
  unknownKeys(raw, ["repo", "workflow", "ref"], where, errors);
  const repo = raw.repo;
  const workflow = raw.workflow;
  let ok = true;
  if (typeof repo !== "string" || !isRepoFullName(repo)) {
    errors.push(`${where}.repo: must be "owner/name"`);
    ok = false;
  } else if (!sameRepo(repoOwner(repo), account)) {
    errors.push(`${where}.repo: ${repo} is not owned by account ${account}; an installation only reaches its own account`);
    ok = false;
  }
  if (typeof workflow !== "string" || !WORKFLOW_FILE.test(workflow)) {
    errors.push(`${where}.workflow: must be a workflow file name such as "lockstep.yml"`);
    ok = false;
  }
  const ref = optionalString(raw, "ref", where, errors);
  if (ref !== null && !isSafeBranch(ref)) {
    errors.push(`${where}.ref: not a safe branch name`);
    ok = false;
  }
  return ok ? { repo: repo as string, workflow: workflow as string, ref } : null;
}

function parseInstallation(raw: unknown, where: string, errors: string[]): InstallationConfig | null {
  if (!isObj(raw)) {
    errors.push(`${where}: must be an object`);
    return null;
  }
  const before = errors.length;
  unknownKeys(raw, ["installationId", "account", "spec", "workflows", "sdks", "docs", "forkPullRequests", "schedule"], where, errors);

  const installationId = raw.installationId;
  if (typeof installationId !== "number" || !Number.isSafeInteger(installationId) || installationId <= 0) {
    errors.push(`${where}.installationId: must be a positive integer`);
  }
  const account = raw.account;
  if (typeof account !== "string" || !OWNER.test(account)) {
    errors.push(`${where}.account: must be a GitHub user or organization login`);
  }
  const owner = typeof account === "string" ? account : "";

  let spec: InstallationConfig["spec"] | null = null;
  if (!isObj(raw.spec)) {
    errors.push(`${where}.spec: must be an object`);
  } else {
    unknownKeys(raw.spec, ["repo", "branch", "paths"], `${where}.spec`, errors);
    const repo = raw.spec.repo;
    if (typeof repo !== "string" || !isRepoFullName(repo)) {
      errors.push(`${where}.spec.repo: must be "owner/name"`);
    } else if (!sameRepo(repoOwner(repo), owner)) {
      errors.push(`${where}.spec.repo: ${repo} is not owned by account ${owner}`);
    }
    const branch = optionalString(raw.spec, "branch", `${where}.spec`, errors);
    if (branch !== null && !isSafeBranch(branch)) errors.push(`${where}.spec.branch: not a safe branch name`);
    const rawPaths = raw.spec.paths ?? [];
    const paths: string[] = [];
    if (!Array.isArray(rawPaths)) {
      errors.push(`${where}.spec.paths: must be a list of repository paths`);
    } else {
      rawPaths.forEach((path, index) => {
        if (typeof path !== "string" || !SPEC_PATH.test(path) || path.startsWith("/") || path.split("/").includes("..")) {
          errors.push(`${where}.spec.paths[${index}]: must be a relative path inside the repository`);
        } else {
          paths.push(path);
        }
      });
    }
    if (typeof repo === "string") spec = { repo, branch, paths };
  }

  const workflows: InstallationConfig["workflows"] = { pullRequest: null, fleet: null };
  if (raw.workflows !== undefined) {
    if (!isObj(raw.workflows)) {
      errors.push(`${where}.workflows: must be an object`);
    } else {
      unknownKeys(raw.workflows, ["pullRequest", "fleet"], `${where}.workflows`, errors);
      for (const key of ["pullRequest", "fleet"] as const) {
        const value = optionalString(raw.workflows, key, `${where}.workflows`, errors);
        if (value !== null && !WORKFLOW_FILE.test(value)) {
          errors.push(`${where}.workflows.${key}: must be a workflow file name such as "lockstep-pr.yml"`);
        } else {
          workflows[key] = value;
        }
      }
    }
  }

  const lists: { sdks: WorkflowTarget[]; docs: WorkflowTarget[] } = { sdks: [], docs: [] };
  for (const key of ["sdks", "docs"] as const) {
    const value = raw[key] ?? [];
    if (!Array.isArray(value)) {
      errors.push(`${where}.${key}: must be a list`);
      continue;
    }
    value.forEach((item, index) => {
      const target = parseTarget(item, `${where}.${key}[${index}]`, owner, errors);
      if (target !== null) lists[key].push(target);
    });
  }

  const seen = new Set<string>();
  if (spec !== null) seen.add(spec.repo.toLowerCase());
  for (const target of [...lists.sdks, ...lists.docs]) {
    const key = target.repo.toLowerCase();
    if (seen.has(key)) errors.push(`${where}: ${target.repo} is listed more than once (spec, sdks, and docs must not overlap)`);
    seen.add(key);
  }
  if (lists.sdks.length + lists.docs.length > MAX_TARGETS) {
    errors.push(`${where}: at most ${MAX_TARGETS} sdk and docs repositories per installation`);
  }

  const fork = raw.forkPullRequests ?? "deny";
  if (fork !== "deny" && fork !== "allow") errors.push(`${where}.forkPullRequests: must be "deny" or "allow"`);
  const schedule = raw.schedule ?? false;
  if (typeof schedule !== "boolean") errors.push(`${where}.schedule: must be true or false`);
  if (schedule === true && workflows.fleet === null) errors.push(`${where}.schedule: needs workflows.fleet`);

  if (errors.length > before || spec === null) return null;
  return {
    installationId: installationId as number,
    account: owner,
    spec,
    workflows,
    sdks: lists.sdks,
    docs: lists.docs,
    forkPullRequests: fork as "deny" | "allow",
    schedule: schedule as boolean,
  };
}

export function parseInstallationsConfig(raw: unknown): ConfigResult {
  const errors: string[] = [];
  if (!isObj(raw)) return { ok: false, errors: ["config: must be a JSON object"] };
  unknownKeys(raw, ["version", "installations"], "config", errors);
  if (raw.version !== 1) errors.push('config.version: must be 1');
  if (!Array.isArray(raw.installations)) {
    errors.push("config.installations: must be a list");
    return { ok: false, errors };
  }
  const installations: InstallationConfig[] = [];
  const ids = new Set<number>();
  raw.installations.forEach((item, index) => {
    const parsed = parseInstallation(item, `config.installations[${index}]`, errors);
    if (parsed === null) return;
    if (ids.has(parsed.installationId)) {
      errors.push(`config.installations[${index}].installationId: ${parsed.installationId} appears twice`);
      return;
    }
    ids.add(parsed.installationId);
    installations.push(parsed);
  });
  return errors.length > 0 ? { ok: false, errors } : { ok: true, config: { installations } };
}

export function parseInstallationsJson(text: string): ConfigResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, errors: ["config: not valid JSON"] };
  }
  return parseInstallationsConfig(raw);
}

export function findInstallation(config: InstallationsConfig, installationId: number): InstallationConfig | null {
  return config.installations.find((item) => item.installationId === installationId) ?? null;
}

// Which configured role a repository has in an installation, or null when the
// installation does not know the repository. Unknown repositories are denied.
export function roleOf(config: InstallationConfig, repo: string): { role: RepoRole; target: WorkflowTarget | null } | null {
  if (sameRepo(config.spec.repo, repo)) return { role: "spec", target: null };
  const sdk = config.sdks.find((target) => sameRepo(target.repo, repo));
  if (sdk !== undefined) return { role: "sdk", target: sdk };
  const doc = config.docs.find((target) => sameRepo(target.repo, repo));
  if (doc !== undefined) return { role: "docs", target: doc };
  return null;
}
