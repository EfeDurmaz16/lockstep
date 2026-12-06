import { existsSync, lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { PublishConfig } from "./project.js";
import { ARTIFACT_NODE_VERSION, ARTIFACT_NPM_VERSION, ARTIFACT_PYTHON_BUILD_VERSION } from "./artifact-toolchain.js";
import type { KitIdentity } from "./client/model.js";
import { cliTestJob, KIT_CI_PINS, mcpJob, type KitCiPins } from "./surfaces/kit-ci.js";
import type { InstallPlan } from "./surfaces/mcp/install.js";

/**
 * The one workflow renderer. Every GitHub Actions file Lockstep writes comes
 * from here: the generated kit's `ci/lockstep.yml`, the API-repository
 * workflow in `examples/github`, the `ci-proof` leftover, and the workflow an
 * audit folder carries. They share one pin table, one way to install Lockstep
 * (the composite action at the repository root), and one YAML emitter, so they
 * cannot drift apart again.
 */

/** Third-party actions, pinned to full commit SHAs. The comment names the tag
 * the SHA was read from with `git ls-remote`. */
export const ACTION_PINS = {
  checkout: "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1",
  setupNode: "actions/setup-node@820762786026740c76f36085b0efc47a31fe5020 # v7.0.0",
  setupPython: "actions/setup-python@5fda3b95a4ea91299a34e894583c3862153e4b97 # v7.0.0",
  setupUv: "astral-sh/setup-uv@68559e99cc807c1eb7e9238fd43a15bba460eec2 # v10.3.3",
  uploadArtifact: "actions/upload-artifact@043fb46d1a93c77aae656e7c1c64a875d1fc6a0a # v7.0.1",
  downloadArtifact: "actions/download-artifact@3e5f45b2cfb9172054b4087a40e8e0b5a5461e7c # v8.0.1",
  publishPypi: "pypa/gh-action-pypi-publish@dc37677b2e1c63e2034f94d8a5b11f265b73ba33 # v1.14.2",
} as const;

const ACTION = ACTION_PINS;

/** The Lockstep composite action (`action.yml` at the root of this repository).
 * The pinned commit holds only the thin action (action/resolve.mjs, action/run.mjs):
 * it installs the generator build the kit's artifact-manifest.json records. */
export const LOCKSTEP_ACTION_REPOSITORY = "EfeDurmaz16/lockstep";
/** Default pin for a kit generated without a committed workflow: a commit whose
 * action files equal this tree's (scripts/action-pin-parity.mjs checks it; see docs/ci.md). */
export const LOCKSTEP_ACTION_SHA = "c1d230ca85130e8221fc8d9ad918317a782bf23b";
/** Marker comment that identifies the Lockstep action line in a workflow. */
export const LOCKSTEP_ACTION_MARKER = "lockstep-action";

const PIN = /^([A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100})@([0-9a-f]{40})$/;

/** `owner/repo@<40 hex>`, nothing else: a tag or branch is not a pin. */
export function isLockstepActionPin(value: string): boolean {
  return PIN.test(value);
}

export function defaultLockstepActionPin(): string {
  return `${LOCKSTEP_ACTION_REPOSITORY}@${LOCKSTEP_ACTION_SHA}`;
}

/** Read the Lockstep action pin from a rendered workflow. Like lockstep.lock,
 * the pin is customer-owned once committed: regeneration keeps it, so a kit
 * never drifts because the generator's default pin moved. */
export function parseLockstepActionPin(workflow: string): string | undefined {
  const pattern = new RegExp(String.raw`^\s*(?:-\s+)?uses:\s+(\S+)\s+#\s*${LOCKSTEP_ACTION_MARKER}\s*$`, "m");
  const value = pattern.exec(workflow)?.[1];
  return value && isLockstepActionPin(value) ? value : undefined;
}

/** The repository half of a pin. */
export function actionPinRepository(pin: string): string {
  return pin.slice(0, pin.indexOf("@"));
}

/** Only the Lockstep action repository may run Lockstep in a kit's CI. The
 * nightly job holds the API token, so a pin moved to another repository is an
 * attack shape, not a customer preference to keep. */
export function isTrustedLockstepActionPin(pin: string): boolean {
  return isLockstepActionPin(pin) && actionPinRepository(pin) === LOCKSTEP_ACTION_REPOSITORY;
}

/** The pin text committed in `<kit>/ci/lockstep.yml`, trusted or not. */
export function readCommittedLockstepActionPin(kitDir: string): string | undefined {
  const path = join(kitDir, "ci", "lockstep.yml");
  if (!existsSync(path)) return undefined;
  try {
    if (!lstatSync(path).isFile()) return undefined;
    return parseLockstepActionPin(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
}

/** The pin regeneration keeps: the committed one when it names the Lockstep
 * action repository. A pin to any other repository is not sticky, so
 * regeneration writes the default pin back over it. */
export function readLockstepActionPin(kitDir: string): string | undefined {
  const pin = readCommittedLockstepActionPin(kitDir);
  return pin && isTrustedLockstepActionPin(pin) ? pin : undefined;
}

function lockstepUses(pin: string | undefined): string {
  const value = pin ?? defaultLockstepActionPin();
  if (!isLockstepActionPin(value)) throw new Error(`Lockstep action pin must be owner/repo@<40-hex commit>: ${value}`);
  return `${value} # ${LOCKSTEP_ACTION_MARKER}`;
}

/* ----------------------------------------------------------------------------
 * Workflow model and the YAML emitter.
 * ------------------------------------------------------------------------- */

export interface StepSpec {
  name?: string;
  id?: string;
  if?: string;
  uses?: string;
  with?: Record<string, string>;
  env?: Record<string, string>;
  workingDirectory?: string;
  run?: string;
}

export interface JobSpec {
  id: string;
  name?: string;
  if?: string;
  needs?: string[];
  environment?: string;
  /** Required: a job without it runs up to GitHub's 360 minute default when a step hangs (CG-06). */
  timeoutMinutes: number;
  permissions: Record<string, "read" | "write">;
  env?: Record<string, string>;
  steps: StepSpec[];
}

/** A job rendered elsewhere as raw lines (the release jobs). */
export interface RawJob {
  raw: string[];
}

export interface WorkflowTriggers {
  pullRequest?: boolean;
  push?: { branches: string[]; tags?: string[] };
  /** Cron in UTC. */
  schedule?: string;
  dispatch?: boolean;
}

export interface WorkflowSpec {
  /** Comment lines written above the workflow, without the leading "# ". */
  header?: string[];
  name: string;
  on: WorkflowTriggers;
  permissions: Record<string, "read" | "write">;
  jobs: Array<JobSpec | RawJob>;
}

const SAFE_ID = /^[A-Za-z_][A-Za-z0-9_-]*$/;
const EXPRESSION = /^\$\{\{ [^{}]+ \}\}$/;

function scalar(value: string): string {
  // A lone expression stays bare so the file reads like a hand-written one.
  // Everything else is a JSON string, which YAML reads as a double-quoted scalar.
  return EXPRESSION.test(value) ? value : JSON.stringify(value);
}

function mapping(indent: string, values: Record<string, string>): string[] {
  return Object.entries(values).map(([key, value]) => {
    if (!SAFE_ID.test(key)) throw new Error(`workflow key ${key} is not a plain identifier`);
    return `${indent}${key}: ${scalar(value)}`;
  });
}

/** A condition stays a plain scalar when YAML reads it unambiguously. */
function condition(value: string): string {
  return /^[A-Za-z$][^#]*$/.test(value) && !value.includes(": ") ? value : JSON.stringify(value);
}

function renderStep(step: StepSpec): string[] {
  if (Boolean(step.uses) === Boolean(step.run)) throw new Error("a workflow step needs exactly one of uses or run");
  const lines: string[] = [];
  const fields: string[] = [];
  if (step.name) fields.push(`name: ${JSON.stringify(step.name)}`);
  if (step.id) fields.push(`id: ${step.id}`);
  if (step.if) fields.push(`if: ${condition(step.if)}`);
  if (step.uses) fields.push(`uses: ${step.uses}`);
  fields.forEach((field, index) => lines.push(`${index === 0 ? "      - " : "        "}${field}`));
  if (step.with && Object.keys(step.with).length) lines.push("        with:", ...mapping("          ", step.with));
  if (step.env && Object.keys(step.env).length) lines.push("        env:", ...mapping("          ", step.env));
  if (step.workingDirectory) lines.push(`        working-directory: ${JSON.stringify(step.workingDirectory)}`);
  if (step.run) {
    if (step.run.includes("${{")) throw new Error("expressions belong in env, never inside run");
    const body = step.run.replace(/\n+$/, "").split("\n").map((line) => (line ? `          ${line}` : ""));
    lines.push(`${lines.length ? "        " : "      - "}run: |`, ...body);
  }
  return lines;
}

function renderJob(job: JobSpec): string[] {
  if (!SAFE_ID.test(job.id)) throw new Error(`workflow job id ${job.id} is not a plain identifier`);
  const lines = [`  ${job.id}:`];
  if (job.name) lines.push(`    name: ${JSON.stringify(job.name)}`);
  if (job.if) lines.push(`    if: ${condition(job.if)}`);
  if (job.needs?.length) lines.push(`    needs: [${job.needs.join(", ")}]`);
  lines.push("    runs-on: ubuntu-latest");
  if (job.environment) lines.push(`    environment: ${JSON.stringify(job.environment)}`);
  if (!Number.isInteger(job.timeoutMinutes) || job.timeoutMinutes <= 0) throw new Error(`workflow job ${job.id} needs a positive timeout-minutes`);
  lines.push(`    timeout-minutes: ${job.timeoutMinutes}`);
  lines.push("    permissions:", ...Object.entries(job.permissions).map(([key, value]) => `      ${key}: ${value}`));
  if (job.env && Object.keys(job.env).length) lines.push("    env:", ...mapping("      ", job.env));
  lines.push("    steps:");
  for (const step of job.steps) lines.push(...renderStep(step));
  return lines;
}

/** Serialize a workflow. Deterministic: same spec, same bytes. */
export function renderWorkflow(spec: WorkflowSpec): string {
  const lines = [...(spec.header ?? []).map((line) => (line ? `# ${line}` : "#")), ...(spec.header?.length ? [""] : []), `name: ${spec.name}`, "", "on:"];
  if (spec.on.pullRequest) lines.push("  pull_request:");
  if (spec.on.push) {
    lines.push("  push:", `    branches: [${spec.on.push.branches.join(", ")}]`);
    if (spec.on.push.tags?.length) lines.push(`    tags: [${spec.on.push.tags.map((tag) => `'${tag}'`).join(", ")}]`);
  }
  if (spec.on.schedule) lines.push("  schedule:", `    - cron: ${JSON.stringify(spec.on.schedule)}`);
  if (spec.on.dispatch) lines.push("  workflow_dispatch:");
  lines.push("", "permissions:", ...Object.entries(spec.permissions).map(([key, value]) => `  ${key}: ${value}`), "", "jobs:");
  spec.jobs.forEach((job, index) => {
    if (index > 0 && lines.at(-1) !== "") lines.push("");
    lines.push(...("raw" in job ? job.raw : renderJob(job)));
  });
  while (lines.at(-1) === "") lines.pop();
  return `${lines.join("\n")}\n`;
}

/* ----------------------------------------------------------------------------
 * Shared steps.
 * ------------------------------------------------------------------------- */

export const NIGHTLY_CRON = "23 4 * * *";
const NOT_SCHEDULED = "github.event_name != 'schedule'";
const SCHEDULED = "github.event_name == 'schedule' || github.event_name == 'workflow_dispatch'";

function checkoutStep(): StepSpec {
  return { uses: ACTION.checkout, with: { "persist-credentials": "false" } };
}

export interface LockstepStepOptions {
  pin?: string;
  verify: boolean;
  check: boolean;
  workingDirectory?: string;
  /** Project file relative to the working directory, when not lockstep.yaml. */
  config?: string;
  nodeVersion?: string;
}

/** Install Lockstep through the pinned action, and optionally run the drift
 * gate and the sampled checks with it. */
function lockstepStep(options: LockstepStepOptions): StepSpec {
  const name = options.verify || options.check
    ? `Install Lockstep, then ${[options.verify ? "lockstep verify" : "", options.check ? "lockstep check" : ""].filter(Boolean).join(" and ")}`
    : "Install Lockstep";
  return {
    name,
    uses: lockstepUses(options.pin),
    with: {
      ...(options.workingDirectory && options.workingDirectory !== "." ? { "working-directory": options.workingDirectory } : {}),
      ...(options.config && (options.verify || options.check) ? { config: options.config } : {}),
      ...(options.nodeVersion ? { "node-version": options.nodeVersion } : {}),
      verify: String(options.verify),
      check: String(options.check),
    },
  };
}

/** An argv word that needs no quoting stays bare; anything else is single quoted. */
export function shellWord(value: string): string {
  if (/^[A-Za-z0-9._/@:+=-]+$/.test(value)) return value;
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function requireSecretsStep(secrets: Array<{ env: string; secret: string }>): StepSpec {
  return {
    name: "Require the API secrets",
    env: Object.fromEntries(secrets.map(({ env, secret }) => [env, `\${{ secrets.${secret} }}`])),
    run: secrets.map(({ env, secret }) => `: "\${${env}:?set GitHub secret ${secret}}"`).join("\n"),
  };
}

export interface NightlyOptions {
  /** Run `lockstep trust` (spec vs live GET). */
  trust: boolean;
  /** Run `lockstep audit` (published clients vs live HTTP). */
  audit: boolean;
  /** The API declares auth, so the token secret is required. */
  auth: boolean;
  /** Environment variable the audit reads the token from. */
  tokenEnv: string;
  /**
   * A generated kit's own base URL variable. With it the job reads the kit's variables only (tokenEnv and this,
   * from secrets of the same names), so the kit carries no Lockstep-named variable; `lockstep trust` reads the
   * token from the project's api.tokenEnv.
   */
  baseUrlEnv?: string;
  /** Project file, relative to the working directory, when not lockstep.yaml. */
  config?: string;
  workingDirectory?: string;
}

function nightlySteps(options: NightlyOptions & { pin?: string; command?: string }): StepSpec[] {
  const command = options.command ?? "lockstep";
  const own = options.baseUrlEnv;
  const secretOf = (name: string): string => "${{ secrets." + name + " }}";
  const env: Record<string, string> = own
    ? { [own]: secretOf(own), [options.tokenEnv]: secretOf(options.tokenEnv) }
    : {
        LOCKSTEP_BASE_URL: "${{ secrets.LOCKSTEP_BASE_URL }}",
        LOCKSTEP_TOKEN: "${{ secrets.LOCKSTEP_TOKEN }}",
        ...(options.tokenEnv !== "LOCKSTEP_TOKEN" ? { [options.tokenEnv]: "${{ secrets.LOCKSTEP_TOKEN }}" } : {}),
      };
  const configArgs = options.config ? ` --config ${shellWord(options.config)}` : "";
  const steps: StepSpec[] = [];
  const tokenSecret = own ? options.tokenEnv : "LOCKSTEP_TOKEN";
  if (options.auth) steps.push(requireSecretsStep([{ env: tokenSecret, secret: tokenSecret }]));
  const urlEnv = own ?? "LOCKSTEP_BASE_URL";
  const baseUrl = 'if [ -n "${' + urlEnv + ':-}" ]; then set -- "$@" --base-url "$' + urlEnv + '"; fi';
  if (options.trust) {
    steps.push({
      name: "Compare the spec with the live API (GET only)",
      env,
      ...(options.workingDirectory && options.workingDirectory !== "." ? { workingDirectory: options.workingDirectory } : {}),
      // --fail-on-auth: a rejected token must fail the night, not skip the paths it guards.
      run: [`set -- --out "$RUNNER_TEMP/lockstep-trust" --fail-on-auth${configArgs}`, baseUrl, `${command} trust "$@"`].join("\n"),
    });
  }
  if (options.audit) {
    steps.push({
      name: "Compare published SDKs with the live API",
      ...(options.trust ? { if: "${{ !cancelled() }}" } : {}),
      env,
      ...(options.workingDirectory && options.workingDirectory !== "." ? { workingDirectory: options.workingDirectory } : {}),
      // --require-live: an audit that ran no scenario checked nothing and must not pass.
      run: [`set -- --out "$RUNNER_TEMP/lockstep-audit" --require-live${configArgs}`, baseUrl, `${command} audit "$@"`].join("\n"),
    });
  }
  return steps;
}

function verifyJob(options: LockstepStepOptions): JobSpec {
  return {
    id: "verify",
    name: options.verify && options.check ? "Drift gate and sampled conformance" : options.verify ? "Drift gate" : "Sampled conformance",
    if: NOT_SCHEDULED,
    timeoutMinutes: 30,
    permissions: { contents: "read" },
    steps: [checkoutStep(), lockstepStep(options)],
  };
}

/** `lockstep audit` runs Python clients (published and generated) through uv,
 * and the action only sets uv up for `lockstep check`. Any job that audits
 * sets it up itself. */
function setupUvStep(pythonVersion?: string): StepSpec {
  return {
    name: "Set up uv for the Python clients",
    uses: ACTION.setupUv,
    with: { ...(pythonVersion ? { "python-version": pythonVersion } : {}), "enable-cache": "false" },
  };
}

function nightlyJob(options: NightlyOptions & { pin?: string; nodeVersion?: string }): JobSpec {
  return {
    id: "nightly",
    name: options.audit ? "Nightly live API and published SDKs" : "Nightly spec vs live API",
    if: SCHEDULED,
    timeoutMinutes: 30,
    permissions: { contents: "read" },
    steps: [
      checkoutStep(),
      lockstepStep({ pin: options.pin, verify: false, check: false, workingDirectory: options.workingDirectory, nodeVersion: options.nodeVersion }),
      ...(options.audit ? [setupUvStep()] : []),
      ...nightlySteps(options),
    ],
  };
}

/* ----------------------------------------------------------------------------
 * API repository workflow: lockstep.yaml at (or below) the repository root.
 * ------------------------------------------------------------------------- */

export interface ProjectWorkflowOptions {
  header?: string[];
  name?: string;
  pin?: string;
  /** Directory holding lockstep.yaml, relative to the repository root. */
  workingDirectory?: string;
  /** Project file relative to the working directory, when it is not lockstep.yaml. */
  config?: string;
  /** Committed kit to gate with `lockstep verify`. */
  verify: boolean;
  check: boolean;
  nightly?: Omit<NightlyOptions, "config" | "workingDirectory">;
  defaultBranch?: string;
}

/** The workflow an API repository copies into `.github/workflows/`. */
export function renderProjectWorkflow(options: ProjectWorkflowOptions): string {
  const jobs: JobSpec[] = [];
  if (options.verify || options.check) {
    jobs.push(verifyJob({
      pin: options.pin,
      verify: options.verify,
      check: options.check,
      workingDirectory: options.workingDirectory,
      config: options.config,
    }));
  }
  if (options.nightly && (options.nightly.trust || options.nightly.audit)) {
    jobs.push(nightlyJob({ ...options.nightly, pin: options.pin, config: options.config, workingDirectory: options.workingDirectory }));
  }
  if (!jobs.length) throw new Error("project workflow needs at least one job");
  return renderWorkflow({
    header: options.header,
    name: options.name ?? "lockstep",
    on: {
      pullRequest: Boolean(options.verify || options.check),
      push: options.verify || options.check ? { branches: [options.defaultBranch ?? "main"] } : undefined,
      schedule: options.nightly ? NIGHTLY_CRON : undefined,
      dispatch: true,
    },
    permissions: { contents: "read" },
    jobs,
  });
}

/** `examples/github/lockstep.yml`: the workflow for an API repository with
 * lockstep.yaml at its root and the generated kit committed under generate.out. */
export function renderRepositoryWorkflowExample(): string {
  return renderProjectWorkflow({
    header: [
      "Copy to .github/workflows/lockstep.yml in the API repository.",
      "Needs lockstep.yaml at the repository root and the generated kit committed under generate.out.",
      "Pull requests: lockstep verify fails when the committed kit is stale against the spec; lockstep check runs the sampled checks.",
      "Nightly: lockstep trust against the live API; it fails when the API refuses the token. Set the LOCKSTEP_TOKEN",
      "secret, and LOCKSTEP_BASE_URL when the API is not at the spec's server URL. Do not commit either value.",
      "When lockstep.yaml declares mode: live, scenarios, and published clients, add a step that runs",
      "lockstep audit --require-live after trust (see docs/ci.md).",
    ],
    verify: true,
    check: true,
    nightly: { trust: true, audit: false, auth: true, tokenEnv: "LOCKSTEP_TOKEN" },
  });
}

/* ----------------------------------------------------------------------------
 * Published-SDK audit workflow (written into an audit folder).
 * ------------------------------------------------------------------------- */

export type AuditInstall =
  /** Lockstep from the pinned action. The default when lockstep.yaml names no regressionCi. */
  | { kind: "action"; pin?: string }
  /** The customer's own repository already depends on Lockstep (regressionCi). */
  | { kind: "repository"; installCommand: string; buildCommand?: string; command: string };

export interface AuditWorkflowPlan {
  install: AuditInstall;
  nodeVersion: string;
  pythonVersion?: string;
  pythonInstalls: Array<{ id: string; artifact: string; lockfile: string }>;
  configPath: string;
  tokenEnv: string;
  baseUrlEnv: string;
  baseUrlSecret: string;
  tokenSecret: string;
  environment?: string;
  /** Also run `lockstep trust` against the same base URL. */
  trust: boolean;
}

/** Nightly and on demand: published clients against independent live HTTP. */
export function renderAuditWorkflow(plan: AuditWorkflowPlan): string {
  const command = plan.install.kind === "action" ? "lockstep" : plan.install.command;
  const steps: StepSpec[] = [checkoutStep()];
  if (plan.install.kind === "action") {
    steps.push(lockstepStep({ pin: plan.install.pin, verify: false, check: false, nodeVersion: plan.nodeVersion }));
  } else {
    steps.push({ uses: ACTION.setupNode, with: { "node-version": plan.nodeVersion } });
  }
  // The harness runs every Python client, the generated one included, through
  // uv, so the runner always needs uv; a published Python client also pins the
  // exact interpreter.
  steps.push(setupUvStep(plan.pythonVersion));
  if (plan.install.kind === "repository") {
    const packageManager = plan.install.installCommand.split(" ")[0] ?? "npm";
    if (packageManager !== "npm") steps.push({ run: "corepack enable" });
    steps.push({ run: plan.install.installCommand });
    if (plan.install.buildCommand) steps.push({ run: plan.install.buildCommand });
  }
  for (const install of plan.pythonInstalls) {
    steps.push({
      name: `Install the locked Python environment for ${install.id}`,
      run: [
        `rm -rf ${JSON.stringify(install.artifact)}`,
        `uv pip install --python ${JSON.stringify(plan.pythonVersion)} --target ${JSON.stringify(install.artifact)} --require-hashes -r ${JSON.stringify(install.lockfile)}`,
      ].join("\n"),
    });
  }
  const secretEnv = {
    [plan.baseUrlEnv]: `\${{ secrets.${plan.baseUrlSecret} }}`,
    [plan.tokenEnv]: `\${{ secrets.${plan.tokenSecret} }}`,
  };
  steps.push(requireSecretsStep([
    { env: plan.baseUrlEnv, secret: plan.baseUrlSecret },
    { env: plan.tokenEnv, secret: plan.tokenSecret },
  ]));
  steps.push({
    name: "Compare published SDK with independent live HTTP",
    env: secretEnv,
    run: `${command} audit --config "$LOCKSTEP_CONFIG" --base-url "$${plan.baseUrlEnv}" --out "$RUNNER_TEMP/lockstep-audit" --require-live`,
  });
  if (plan.trust) {
    steps.push({
      name: "Compare the spec with the live API (GET only)",
      if: "${{ !cancelled() }}",
      env: { ...secretEnv, ...(plan.tokenEnv !== "LOCKSTEP_TOKEN" ? { LOCKSTEP_TOKEN: `\${{ secrets.${plan.tokenSecret} }}` } : {}) },
      run: `${command} trust --config "$LOCKSTEP_CONFIG" --base-url "$${plan.baseUrlEnv}" --out "$RUNNER_TEMP/lockstep-trust" --fail-on-auth`,
    });
  }
  steps.push(
    {
      name: "Prepare metadata-only failure evidence",
      if: "failure()",
      run: [
        'mkdir -p "$RUNNER_TEMP/lockstep-audit-metadata"',
        'if [ -f "$RUNNER_TEMP/lockstep-audit/regression-candidates.json" ]; then',
        '  cp "$RUNNER_TEMP/lockstep-audit/regression-candidates.json" "$RUNNER_TEMP/lockstep-audit-metadata/regression-candidates.json"',
        "else",
        '  echo "Audit failed before a metadata candidate artifact was written." > "$RUNNER_TEMP/lockstep-audit-metadata/status.txt"',
        "fi",
      ].join("\n"),
    },
    {
      name: "Upload metadata-only failure evidence",
      if: "failure()",
      uses: ACTION.uploadArtifact,
      with: {
        name: "lockstep-audit",
        path: "${{ runner.temp }}/lockstep-audit-metadata",
        "if-no-files-found": "error",
      },
    },
  );
  return renderWorkflow({
    name: "lockstep published SDK regression",
    on: { schedule: NIGHTLY_CRON, dispatch: true },
    permissions: { contents: "read" },
    jobs: [{
      id: "live-http",
      timeoutMinutes: 30,
      environment: plan.environment,
      permissions: { contents: "read" },
      env: { LOCKSTEP_CONFIG: plan.configPath },
      steps,
    }],
  });
}

/** An audit folder whose explicit regressionCi block is malformed gets a
 * workflow that states the error instead of guessing what was meant. */
export function renderAuditWorkflowBlocked(reason: string): string {
  return renderWorkflow({
    name: "lockstep published SDK regression",
    on: { dispatch: true },
    permissions: { contents: "read" },
    jobs: [{
      id: "configuration-required",
      timeoutMinutes: 5,
      permissions: { contents: "read" },
      steps: [{
        name: "Explain the regressionCi error",
        env: { REASON: `Regression CI is not configured for a live rerun: ${reason.replace(/[\r\n]+/g, " ")}` },
        run: 'echo "$REASON" >&2\nexit 1',
      }],
    }],
  });
}

/* ----------------------------------------------------------------------------
 * Generated kit workflow: verify, build, prove, and release.
 * ------------------------------------------------------------------------- */

export interface ReleaseWorkflowOptions {
  publish: PublishConfig;
  /** Resolved local kit names. Generator-derived names prove local artifacts,
   * but only explicit publish.* identities create registry jobs. */
  names?: { npm: string; npmBin: string; pythonDistribution: string; pythonImport: string };
  version?: string;
  nodeVersion?: string;
  nodeFloor?: string;
  pythonVersion?: string;
  pythonFloor?: string;
  defaultBranch?: string;
  /** Preserved kit source. The kit's lockstep.yaml names it; kept for callers. */
  source?: "openapi.yaml" | "schema.graphql";
  /** Lockstep action pin (`owner/repo@sha`). Defaults to the generator's pin. */
  lockstepAction?: string;
  /** The API declares auth, so the nightly job requires the token secret. */
  auth?: boolean;
  /** The kit's own credential and base URL variables: the nightly job reads these, not Lockstep-named ones. */
  credentialEnv?: string;
  baseUrlEnv?: string;
  /** The CLI and MCP renderers in effect. A contract renderer adds its surface's packed-kit job; legacy adds nothing. */
  agentSurfaces?: AgentSurfaceJobs;
}

export interface AgentSurfaceJobs {
  identity: Pick<KitIdentity, "bins" | "packages" | "credentialEnv" | "baseUrlEnv" | "extraCredentialEnv">;
  /** The MCP install plan the kit's documents print (src/surfaces/mcp/install.ts). */
  plan: InstallPlan;
  renderers: { cli: string; mcp: string };
  pins?: KitCiPins;
}

/** The packed-kit jobs (src/surfaces/kit-ci.ts) for the surfaces whose renderer is a contract renderer. */
function agentSurfaceJobs(options: AgentSurfaceJobs | undefined): JobSpec[] {
  if (!options) return [];
  const actions = { checkout: ACTION.checkout, setupNode: ACTION.setupNode, nodeVersion: ARTIFACT_NODE_VERSION };
  return [
    ...(options.renderers.cli === "contract" ? [cliTestJob(options.identity, actions)] : []),
    ...(options.renderers.mcp === "contract" ? [mcpJob(options.identity, options.plan, options.pins ?? KIT_CI_PINS, actions)] : []),
  ];
}

function lineIf(condition: unknown, lines: string[]): string[] {
  return condition ? lines : [];
}

/** Render the generated kit's complete verify and release workflow. The verify
 * job installs Lockstep and fails on a stale kit. The build job has no OIDC
 * permission or registry credentials. Registry jobs receive the immutable,
 * commit-addressed artifact and cannot rebuild it. */
export function renderReleaseWorkflow(options: ReleaseWorkflowOptions): string {
  const { publish } = options;
  const version = options.version ?? publish.version;
  if (!version) throw new Error("release workflow requires an SDK version");
  const releaseAuthority = Boolean(publish.version && publish.repository);
  const publishNpm = Boolean(releaseAuthority && publish.npm?.name);
  const publishPypi = Boolean(releaseAuthority && publish.pypi?.distribution && publish.pypi.import);

  const node = options.nodeVersion ?? "26";
  const nodeFloor = options.nodeFloor ?? "22";
  const python = options.pythonVersion ?? "3.14";
  const pythonFloor = options.pythonFloor ?? "3.9";
  const nodeRuntimes = [...new Set([nodeFloor, node])];
  const pythonRuntimes = [...new Set([pythonFloor, python])];
  const branch = options.defaultBranch ?? "main";
  const artifact = "release-dists-${{ github.sha }}";
  const npmAccess = publish.npm?.access ?? (publish.npm?.name?.startsWith("@") ? "public" : undefined);
  const npmName = options.names?.npm ?? publish.npm?.name ?? "";
  const npmBin = options.names?.npmBin ?? publish.npm?.bin ?? npmName.split("/").at(-1) ?? "";
  const npmPackageDir = `.artifact-proof/npm/node_modules/${npmName}`;
  const pythonImport = options.names?.pythonImport ?? publish.pypi?.import ?? "";
  if (!npmName || !npmBin || !pythonImport || !(options.names?.pythonDistribution ?? publish.pypi?.distribution)) {
    throw new Error("release workflow requires resolved npm and Python kit names");
  }

  const release: string[] = [
    "  build:",
    "    if: github.event_name == 'pull_request' || github.event_name == 'push'",
    "    needs: verify",
    "    runs-on: ubuntu-latest",
    "    timeout-minutes: 45",
    "    permissions:",
    "      contents: read",
    "    steps:",
    `      - uses: ${ACTION.checkout}`,
    "        with:",
    "          fetch-depth: 0",
    "          persist-credentials: false",
    `      - uses: ${ACTION.setupNode}`,
    "        with:",
    `          node-version: ${JSON.stringify(ARTIFACT_NODE_VERSION)}`,
    "          package-manager-cache: false",
    `      - uses: ${ACTION.setupPython}`,
    "        with:",
    `          python-version: ${JSON.stringify(python)}`,
    "      - name: Install credential-free proof tools",
    "        run: |",
    `          npm install --global --ignore-scripts --no-audit --no-fund npm@${ARTIFACT_NPM_VERSION}`,
    `          test "$(npm --version)" = "${ARTIFACT_NPM_VERSION}"`,
    // package-lock.json pins the dev toolchain (src/kit/hygiene.ts); a kit without one falls back to npm install.
    "          if [ -f package-lock.json ]; then npm ci --ignore-scripts --no-audit --no-fund; else npm install --ignore-scripts --no-audit --no-fund; fi",
    // The Python build toolchain, every file hashed; the build then runs without an isolated (unhashed) backend install.
    `          python -m pip install --disable-pip-version-check --require-hashes -r ci/requirements-build.txt # build==${ARTIFACT_PYTHON_BUILD_VERSION}, hatchling`,
    "      - name: Verify version, tag, changelog, and IR release authority",
    "        env:",
    "          PUSH_BEFORE: ${{ github.event.before }}",
    "        run: |",
    "          mkdir -p .artifact-proof",
    "          previous_ref=\"\"",
    "          if [ \"$GITHUB_EVENT_NAME\" = \"pull_request\" ]; then",
    "            previous_ref=\"origin/$GITHUB_BASE_REF:release-manifest.json\"",
    "          elif [ \"$GITHUB_REF_TYPE\" = \"branch\" ]; then",
    "            previous_ref=\"$PUSH_BEFORE:release-manifest.json\"",
    "          else",
    "            current_manifest=\"$(git rev-parse HEAD:release-manifest.json)\"",
    "            while IFS= read -r commit; do",
    "              candidate=\"$commit:release-manifest.json\"",
    "              if git cat-file -e \"$candidate\" 2>/dev/null; then",
    "                candidate_manifest=\"$(git rev-parse \"$candidate\")\"",
    "                if [ \"$candidate_manifest\" != \"$current_manifest\" ]; then previous_ref=\"$candidate\"; break; fi",
    "              fi",
    "            done < <(git rev-list --first-parent --skip=1 HEAD)",
    "          fi",
    "          if [ -n \"$previous_ref\" ] && git cat-file -e \"$previous_ref\" 2>/dev/null; then",
    "            git show \"$previous_ref\" > .artifact-proof/previous-release-manifest.json",
    "          elif [ -f .lockstep-initial-release.json ]; then",
    "            cp .lockstep-initial-release.json .artifact-proof/initial-release.json",
    "          else",
    "            echo 'No previous release manifest. Commit a reviewed .lockstep-initial-release.json attestation for the first release.' >&2",
    "            echo 'Schema: {\"format\":1,\"initialRelease\":true,\"version\":\"<release version>\",\"irSha256\":\"<release manifest IR hash>\",\"irFormat\":2}' >&2",
    "            exit 1",
    "          fi",
    "          node --input-type=module --eval 'import fs from \"node:fs\"; const p=JSON.parse(fs.readFileSync(\"package.json\",\"utf8\")); const m=JSON.parse(fs.readFileSync(\"release-manifest.json\",\"utf8\")); const py=fs.readFileSync(\"pyproject.toml\",\"utf8\"); if(p.version!==m.version || !py.includes(`version = \"${m.version}\"`)) throw new Error(\"release authority mismatch\"); if(process.env.GITHUB_REF_TYPE===\"tag\" && process.env.GITHUB_REF_NAME!==`v${m.version}`) throw new Error(\"tag and package version disagree\"); const c=fs.readFileSync(\"CHANGELOG.md\",\"utf8\"); if(!c.includes(`## [${m.version}]`) && !c.includes(`## ${m.version}`)) throw new Error(\"changelog version missing\"); const prevPath=\".artifact-proof/previous-release-manifest.json\"; const initialPath=\".artifact-proof/initial-release.json\"; const migrated=(old)=>old?.version===m.version && old?.irFormat===undefined && m.irFormat===2 && old?.irSha256!==m.irSha256; const notice=()=>console.log(`::notice::IR hash format migration: irSha256 is now the graph digest (irFormat 2), allowed once under ${m.version}. Add a CHANGELOG.md line under ${m.version} that says so.`); if(fs.existsSync(prevPath)){const prev=JSON.parse(fs.readFileSync(prevPath,\"utf8\")); if(migrated(prev)){notice();}else{if(prev.version===m.version && prev.irSha256!==m.irSha256) throw new Error(\"changed IR cannot reuse the same SDK version\"); if(prev.version===m.version && prev.generatedSha256!==m.generatedSha256) throw new Error(\"changed generated bytes cannot reuse the same SDK version\");}}else{const initial=JSON.parse(fs.readFileSync(initialPath,\"utf8\")); if(initial?.format!==1 || initial?.initialRelease!==true || initial?.version!==m.version || (initial?.irSha256!==m.irSha256 && !migrated(initial))) throw new Error(\"initial release attestation must bind this version and IR SHA-256\"); if(migrated(initial)) notice();}'",
    "      - name: Pack npm and prove exact contents",
    "        run: |",
    "          mkdir -p release/npm .artifact-proof/npm .artifact-proof/repro/npm",
    "          npm pack --dry-run --json --ignore-scripts > .artifact-proof/npm-pack.json",
    "          node --input-type=module --eval 'import fs from \"node:fs\"; const m=JSON.parse(fs.readFileSync(\"release-manifest.json\",\"utf8\")); const p=JSON.parse(fs.readFileSync(\".artifact-proof/npm-pack.json\",\"utf8\"))[0]; const a=p.files.map((x)=>x.path).sort(); const e=[...m.npm.files].sort(); if(JSON.stringify(a)!==JSON.stringify(e)) throw new Error(\"npm tarball contents differ from release manifest\")'",
    "          npm pack --ignore-scripts --pack-destination release/npm",
    "          npm pack --ignore-scripts --pack-destination .artifact-proof/repro/npm",
    "          node ci/canonicalize-npm.mjs release/npm/*.tgz",
    "          node ci/canonicalize-npm.mjs .artifact-proof/repro/npm/*.tgz",
    "          python -c 'import json,sys,tarfile; archive=tarfile.open(sys.argv[1],\"r:gz\"); members=archive.getmembers(); assert all(member.isfile() for member in members); names=[member.name for member in members]; assert all(name.startswith(\"package/\") for name in names); print(json.dumps([name[len(\"package/\"):] for name in names],separators=(\",\",\":\")))' release/npm/*.tgz > .artifact-proof/npm-final.json",
    "          node --input-type=module --eval 'import fs from \"node:fs\"; const m=JSON.parse(fs.readFileSync(\"release-manifest.json\",\"utf8\")); const a=JSON.parse(fs.readFileSync(\".artifact-proof/npm-final.json\",\"utf8\")).sort(); const e=[...m.npm.files].sort(); if(a.length!==e.length || JSON.stringify(a)!==JSON.stringify(e)) throw new Error(\"final npm tarball contents differ from release manifest\")'",
    "          cmp release/npm/*.tgz .artifact-proof/repro/npm/*.tgz",
    "      - name: Prove fresh ESM, CommonJS, types, CLI, MCP, and TypeScript quickstart",
    "        run: |",
    "          npm install --ignore-scripts --no-audit --no-fund --prefix .artifact-proof/npm ./release/npm/*.tgz",
    `          (cd .artifact-proof/npm && node --input-type=module --eval 'import * as sdk from ${JSON.stringify(npmName)}; if(!Object.keys(sdk).length) throw new Error(\"no ESM exports\")')`,
    `          (cd .artifact-proof/npm && node --eval 'const sdk=require(${JSON.stringify(npmName)}); if(!Object.keys(sdk).length) throw new Error(\"no CommonJS exports\")')`,
    `          printf 'import * as sdk from ${JSON.stringify(npmName)};\\nvoid sdk;\\n' > .artifact-proof/npm/consumer.mts`,
    `          printf 'import sdk = require(${JSON.stringify(npmName)});\\nvoid sdk;\\n' > .artifact-proof/npm/consumer.cts`,
    "          ./node_modules/.bin/tsc --noEmit --strict --module NodeNext --moduleResolution NodeNext --target ES2022 .artifact-proof/npm/consumer.mts .artifact-proof/npm/consumer.cts",
    `          .artifact-proof/npm/node_modules/.bin/${npmBin} --help`,
    // The MCP server is a bin over the kit runtime (campaign 2 PR 7); the package has no ./mcp export.
    `          .artifact-proof/npm/node_modules/.bin/${npmBin}-mcp --help`,
    `          node ${npmPackageDir}/quickstart.mjs --check`,
    "          node tests/smoke.mjs",
    "      - name: Build Python artifacts twice and prove exact contents",
    "        run: |",
    "          mkdir -p release/pypi .artifact-proof/repro/pypi",
    "          export SOURCE_DATE_EPOCH=315532800",
    "          # Hatchling adds the nearest .gitignore to the sdist; build from a copy of the listed files outside the work tree.",
    "          python -c 'import json,os,shutil; m=json.load(open(\"release-manifest.json\")); d=os.path.join(os.environ[\"RUNNER_TEMP\"],\"lockstep-python\"); [(os.makedirs(os.path.dirname(os.path.join(d,r)),exist_ok=True),shutil.copyfile(r,os.path.join(d,r))) for r in (p.split(\"/\",1)[1] for p in m[\"python\"][\"sdistFiles\"]) if r!=\"PKG-INFO\"]'",
    "          python -m build --wheel --sdist --no-isolation --outdir release/pypi \"$RUNNER_TEMP/lockstep-python\"",
    "          python -m build --wheel --sdist --no-isolation --outdir .artifact-proof/repro/pypi \"$RUNNER_TEMP/lockstep-python\"",
    "          python -c 'import glob,json,tarfile,zipfile; m=json.load(open(\"release-manifest.json\")); w=glob.glob(\"release/pypi/*.whl\"); s=glob.glob(\"release/pypi/*.tar.gz\"); assert len(w)==len(s)==1; assert sorted(zipfile.ZipFile(w[0]).namelist())==sorted(m[\"python\"][\"wheelFiles\"]); assert sorted(tarfile.open(s[0]).getnames())==sorted(m[\"python\"][\"sdistFiles\"])'",
    "          cmp release/pypi/*.whl .artifact-proof/repro/pypi/*.whl",
    "          cmp release/pypi/*.tar.gz .artifact-proof/repro/pypi/*.tar.gz",
    "      - name: Prove fresh wheel, py.typed, Pyright, Python quickstarts, and smoke tests",
    "        run: |",
    "          python -m venv .artifact-proof/python",
    "          .artifact-proof/python/bin/python -m pip install --disable-pip-version-check release/pypi/*.whl",
    `          .artifact-proof/python/bin/python -c 'import importlib,pathlib; m=importlib.import_module(${JSON.stringify(pythonImport)}); assert (pathlib.Path(m.__file__).parent/\"py.typed\").is_file()'`,
    "          pyright_status=0",
    `          VIRTUAL_ENV="$PWD/.artifact-proof/python" PATH="$PWD/.artifact-proof/python/bin:$PATH" npx --no-install pyright --pythonpath .artifact-proof/python/bin/python --verifytypes ${pythonImport} --ignoreexternal --outputjson > .artifact-proof/pyright.json || pyright_status=$?`,
    "          if [ \"$pyright_status\" -gt 1 ]; then exit \"$pyright_status\"; fi",
    "          node --input-type=module --eval 'import fs from \"node:fs\"; const p=JSON.parse(fs.readFileSync(\".artifact-proof/pyright.json\",\"utf8\")); const s=p.typeCompleteness?.completenessScore; if(p.summary?.errorCount!==0 || s!==1) throw new Error(`Pyright package-owned completeness gate failed: ${String(s)}`)'",
    "          VIRTUAL_ENV=\"$PWD/.artifact-proof/python\" PATH=\"$PWD/.artifact-proof/python/bin:$PATH\" npx --no-install pyright --pythonpath .artifact-proof/python/bin/python tests/typecheck.py --outputjson > .artifact-proof/pyright-consumer.json",
    "          node --input-type=module --eval 'import fs from \"node:fs\"; const p=JSON.parse(fs.readFileSync(\".artifact-proof/pyright-consumer.json\",\"utf8\")); const s=p.summary; if(!(s?.filesAnalyzed>=1) || s?.errorCount!==0 || s?.warningCount!==0 || s?.informationCount!==0) throw new Error(\"strict installed wheel consumer was not checked cleanly\")'",
    "          .artifact-proof/python/bin/python quickstart.py --check",
    "          .artifact-proof/python/bin/python quickstart_async.py --check",
    "          .artifact-proof/python/bin/python tests/smoke.py",
    "          python -m venv .artifact-proof/python-sdist",
    "          .artifact-proof/python-sdist/bin/python -m pip install --disable-pip-version-check release/pypi/*.tar.gz",
    `          .artifact-proof/python-sdist/bin/python -c 'import importlib,pathlib; m=importlib.import_module(${JSON.stringify(pythonImport)}); assert (pathlib.Path(m.__file__).parent/\"py.typed\").is_file()'`,
    "          pyright_sdist_status=0",
    `          VIRTUAL_ENV="$PWD/.artifact-proof/python-sdist" PATH="$PWD/.artifact-proof/python-sdist/bin:$PATH" npx --no-install pyright --pythonpath .artifact-proof/python-sdist/bin/python --verifytypes ${pythonImport} --ignoreexternal --outputjson > .artifact-proof/pyright-sdist.json || pyright_sdist_status=$?`,
    "          if [ \"$pyright_sdist_status\" -gt 1 ]; then exit \"$pyright_sdist_status\"; fi",
    "          node --input-type=module --eval 'import fs from \"node:fs\"; const p=JSON.parse(fs.readFileSync(\".artifact-proof/pyright-sdist.json\",\"utf8\")); const s=p.typeCompleteness?.completenessScore; if(p.summary?.errorCount!==0 || s!==1) throw new Error(`sdist Pyright package-owned completeness gate failed: ${String(s)}`)'",
    "          VIRTUAL_ENV=\"$PWD/.artifact-proof/python-sdist\" PATH=\"$PWD/.artifact-proof/python-sdist/bin:$PATH\" npx --no-install pyright --pythonpath .artifact-proof/python-sdist/bin/python tests/typecheck.py --outputjson > .artifact-proof/pyright-consumer-sdist.json",
    "          node --input-type=module --eval 'import fs from \"node:fs\"; const p=JSON.parse(fs.readFileSync(\".artifact-proof/pyright-consumer-sdist.json\",\"utf8\")); const s=p.summary; if(!(s?.filesAnalyzed>=1) || s?.errorCount!==0 || s?.warningCount!==0 || s?.informationCount!==0) throw new Error(\"strict installed sdist consumer was not checked cleanly\")'",
    "      - name: Attach the SBOM (sbom.cdx.json, CycloneDX 1.5) and record artifact digests",
    "        run: |",
    "          cp sbom.cdx.json release/sbom.cdx.json",
    "          cd release && find npm pypi sbom.cdx.json -type f -print0 | sort -z | xargs -0 sha256sum > SHA256SUMS",
    "      - name: Upload commit-addressed artifacts",
    `        uses: ${ACTION.uploadArtifact}`,
    "        with:",
    `          name: ${artifact}`,
    "          path: release/",
    "          if-no-files-found: error",
    "          retention-days: 7",
    "",
    "  node-runtime:",
    "    name: Node runtime ${{ matrix.node }}",
    "    needs: build",
    "    runs-on: ubuntu-latest",
    "    timeout-minutes: 20",
    "    permissions:",
    "      contents: read",
    "    strategy:",
    "      fail-fast: false",
    "      matrix:",
    `        node: ${JSON.stringify(nodeRuntimes)}`,
    "    steps:",
    `      - uses: ${ACTION.setupNode}`,
    "        with:",
    "          node-version: ${{ matrix.node }}",
    "          package-manager-cache: false",
    `      - uses: ${ACTION.downloadArtifact}`,
    "        with:",
    `          name: ${artifact}`,
    "          path: release",
    "      - name: Verify downloaded artifact digests",
    "        run: cd release && sha256sum --check SHA256SUMS",
    "      - name: Verify the exact npm artifact on this runtime",
    "        run: |",
    "          mkdir -p .runtime-proof/node",
    "          npm install --ignore-scripts --no-audit --no-fund --prefix .runtime-proof/node ./release/npm/*.tgz",
    `          (cd .runtime-proof/node && node --input-type=module --eval 'import * as sdk from ${JSON.stringify(npmName)}; if(!Object.keys(sdk).length) throw new Error("no ESM exports")')`,
    `          (cd .runtime-proof/node && node --eval 'const sdk=require(${JSON.stringify(npmName)}); if(!Object.keys(sdk).length) throw new Error("no CommonJS exports")')`,
    `          .runtime-proof/node/node_modules/.bin/${npmBin} --help`,
    `          .runtime-proof/node/node_modules/.bin/${npmBin}-mcp --help`,
    `          node .runtime-proof/node/node_modules/${npmName}/quickstart.mjs --check`,
    `          node .runtime-proof/node/node_modules/${npmName}/tests/smoke.mjs`,
    "",
    "  python-runtime:",
    "    name: Python runtime ${{ matrix.python }}",
    "    needs: build",
    "    runs-on: ubuntu-latest",
    "    timeout-minutes: 20",
    "    permissions:",
    "      contents: read",
    "    strategy:",
    "      fail-fast: false",
    "      matrix:",
    `        python: ${JSON.stringify(pythonRuntimes)}`,
    "    steps:",
    `      - uses: ${ACTION.setupPython}`,
    "        with:",
    "          python-version: ${{ matrix.python }}",
    `      - uses: ${ACTION.downloadArtifact}`,
    "        with:",
    `          name: ${artifact}`,
    "          path: release",
    "      - name: Verify downloaded artifact digests",
    "        run: cd release && sha256sum --check SHA256SUMS",
    "      - name: Verify the exact wheel and sdist on this runtime",
    "        run: |",
    "          mkdir -p .runtime-proof/source",
    "          tar -xzf release/pypi/*.tar.gz -C .runtime-proof/source",
    "          source_root=\"$(find .runtime-proof/source -mindepth 1 -maxdepth 1 -type d -print -quit)\"",
    "          test -n \"$source_root\"",
    "          python -m venv .runtime-proof/python-wheel",
    "          .runtime-proof/python-wheel/bin/python -m pip install --disable-pip-version-check release/pypi/*.whl",
    `          .runtime-proof/python-wheel/bin/python -c 'import importlib,pathlib; m=importlib.import_module(${JSON.stringify(pythonImport)}); assert (pathlib.Path(m.__file__).parent/"py.typed").is_file()'`,
    "          .runtime-proof/python-wheel/bin/python \"$source_root/quickstart.py\" --check",
    "          .runtime-proof/python-wheel/bin/python \"$source_root/quickstart_async.py\" --check",
    "          .runtime-proof/python-wheel/bin/python \"$source_root/tests/smoke.py\"",
    "          python -m venv .runtime-proof/python-sdist",
    "          .runtime-proof/python-sdist/bin/python -m pip install --disable-pip-version-check release/pypi/*.tar.gz",
    `          .runtime-proof/python-sdist/bin/python -c 'import importlib,pathlib; m=importlib.import_module(${JSON.stringify(pythonImport)}); assert (pathlib.Path(m.__file__).parent/"py.typed").is_file()'`,
    "          .runtime-proof/python-sdist/bin/python \"$source_root/quickstart.py\" --check",
    "          .runtime-proof/python-sdist/bin/python \"$source_root/quickstart_async.py\" --check",
    "          .runtime-proof/python-sdist/bin/python \"$source_root/tests/smoke.py\"",
    "",
    ...lineIf(publishNpm, [
      "  npm-publish:",
      "    if: github.ref_type == 'tag'",
      "    needs: [build, node-runtime, python-runtime]",
      "    runs-on: ubuntu-latest",
      "    timeout-minutes: 15",
      "    environment: npm",
      "    permissions:",
      "      contents: read",
      "      id-token: write",
      "    steps:",
      `      - uses: ${ACTION.setupNode}`,
      "        with:",
      `          node-version: ${JSON.stringify(node)}`,
      "          registry-url: https://registry.npmjs.org",
      "          package-manager-cache: false",
      `      - uses: ${ACTION.downloadArtifact}`,
      "        with:",
      `          name: ${artifact}`,
      "          path: release",
      "      - name: Publish the proved npm tarball with trusted publishing",
      `        run: npm publish \"$(find release/npm -maxdepth 1 -name '*.tgz' -print -quit)\"${npmAccess ? ` --access ${npmAccess}` : ""}`,
      "",
    ]),
    ...lineIf(publishPypi, [
      "  pypi-publish:",
      "    if: github.ref_type == 'tag'",
      "    needs: [build, node-runtime, python-runtime]",
      "    runs-on: ubuntu-latest",
      "    timeout-minutes: 15",
      "    environment:",
      "      name: pypi",
      `      url: https://pypi.org/p/${publish.pypi?.distribution ?? ""}`,
      "    permissions:",
      "      contents: read",
      "      id-token: write",
      "    steps:",
      `      - uses: ${ACTION.downloadArtifact}`,
      "        with:",
      `          name: ${artifact}`,
      "          path: release",
      "      - name: Publish the proved Python distributions with trusted publishing",
      `        uses: ${ACTION.publishPypi}`,
      "        with:",
      "          packages-dir: release/pypi/",
      "",
    ]),
    ];
  while (release.at(-1) === "") release.pop();
  return renderWorkflow({
    name: "verify and release generated SDKs",
    on: { pullRequest: true, push: { branches: [branch], tags: ["v*"] }, schedule: NIGHTLY_CRON, dispatch: true },
    permissions: { contents: "read" },
    jobs: [
      verifyJob({ pin: options.lockstepAction, verify: true, check: true }),
      nightlyJob({
        pin: options.lockstepAction, trust: true, audit: false, auth: Boolean(options.auth),
        ...(options.credentialEnv && options.baseUrlEnv ? { tokenEnv: options.credentialEnv, baseUrlEnv: options.baseUrlEnv } : { tokenEnv: "LOCKSTEP_TOKEN" }),
      }),
      ...agentSurfaceJobs(options.agentSurfaces),
      { raw: release },
    ],
  });
}
