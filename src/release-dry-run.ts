import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { parseNpmPackJson, type NpmPackResult } from "./npm-pack.js";
import { BIN_NAME, PACKAGE_NAME } from "./product.js";
import { checkLicenses, checkManifest, checkPackedFiles, readManifest, type ReleaseCheck } from "./release-package.js";
import { MINIMUM_NODE_MAJOR } from "./toolchain.js";

export interface ReleaseCommandResult {
  status: number;
  stdout: string;
  stderr: string;
}

/** Test seam for every subprocess the dry run starts. */
export type ReleaseRunner = (
  command: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv },
) => ReleaseCommandResult;

export interface ReleaseDryRunOptions {
  /** The Lockstep checkout to prove. */
  root: string;
  runner?: ReleaseRunner;
  /** Run init, generate and check from the tarball in a clean directory. Default true. */
  smoke?: boolean;
  /** OpenAPI file copied into the clean directory before init. Without it init writes its stub. */
  spec?: string;
  /** Look the package name up on the npm registry (read only). Default true. */
  registry?: boolean;
  /** dist-tag for npm publish --dry-run. */
  tag?: string;
  /** Keep the temp directory for inspection. */
  keep?: boolean;
  /** Copy the proved tarball here when every check passed, so a release
   * publishes exactly the bytes this run proved. */
  outDir?: string;
  /** Defaults to process.version. */
  nodeVersion?: string;
  /** Milliseconds clock, injectable for tests. */
  now?: () => number;
}

export interface ReleaseTiming {
  step: string;
  ms: number;
}

export interface ReleaseDryRunReport {
  ok: boolean;
  package: string;
  version: string;
  checks: ReleaseCheck[];
  timings: ReleaseTiming[];
  tarball?: NpmPackResult & { path: string };
  /** Where the proved tarball was copied, when outDir was set and the run passed. */
  proved?: string;
  /** Where the dry run worked, removed unless keep was set. */
  workDir: string;
}

const defaultRunner: ReleaseRunner = (command, args, options) => {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    env: options.env,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return {
    status: result.error ? 127 : (result.status ?? 1),
    stdout: result.stdout ?? "",
    stderr: result.error ? result.error.message : (result.stderr ?? ""),
  };
};

/** Tokens never reach a dry run. npm reads auth from these, and a dry run
 * must behave the same on a laptop that holds them and on one that does not. */
function credentialFreeEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...extra };
  for (const key of ["NODE_AUTH_TOKEN", "NPM_TOKEN", "NPM_CONFIG_TOKEN", "npm_config__authToken", "GITHUB_TOKEN", "GH_TOKEN", "ACTIONS_ID_TOKEN_REQUEST_TOKEN"]) {
    delete env[key];
  }
  return env;
}

function tail(result: ReleaseCommandResult, lines = 4): string {
  return `${result.stdout}\n${result.stderr}`.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).slice(-lines).join(" | ").slice(0, 600);
}

interface RegistryView {
  versions?: unknown;
  maintainers?: unknown;
  "time.modified"?: unknown;
  time?: { modified?: unknown };
  "dist-tags"?: { latest?: unknown };
}

/** What the registry says about the name, read only. A name someone else
 * owns is a warning in a dry run: the archive is still proved, and the live
 * publish would fail with a 403 that names the owner. */
export function registryCheck(name: string, version: string, view: ReleaseCommandResult): ReleaseCheck {
  const output = `${view.stdout}\n${view.stderr}`;
  if (view.status !== 0) {
    if (/E404|404 Not Found|is not in this registry/i.test(output)) {
      return { id: "registry.name", status: "ok", detail: `${name} is not on npm yet; the first publish claims it` };
    }
    return { id: "registry.name", status: "warn", detail: `registry not reachable, name not checked: ${tail(view, 2)}` };
  }
  let parsed: RegistryView;
  try {
    // npm 12 wraps the selected fields in a one-element array; npm 11 does not.
    const raw = JSON.parse(view.stdout) as unknown;
    parsed = (Array.isArray(raw) ? raw[0] : raw) as RegistryView;
    if (!parsed || typeof parsed !== "object") throw new Error("empty");
  } catch {
    return { id: "registry.name", status: "warn", detail: "registry answer was not JSON, name not checked" };
  }
  const versions = Array.isArray(parsed.versions) ? parsed.versions.map(String) : typeof parsed.versions === "string" ? [parsed.versions] : [];
  if (versions.includes(version)) {
    return { id: "registry.name", status: "failed", detail: `${name}@${version} is already on npm; bump the version` };
  }
  const maintainers = (Array.isArray(parsed.maintainers) ? parsed.maintainers : [parsed.maintainers])
    .map((entry) => (typeof entry === "string" ? entry : entry && typeof entry === "object" ? String((entry as { name?: unknown }).name ?? "") : ""))
    .map((entry) => entry.replace(/\s*<[^>]*>/, ""))
    .filter(Boolean);
  const latest = typeof parsed["dist-tags"]?.latest === "string" ? parsed["dist-tags"].latest : versions.at(-1) ?? "unknown";
  const modifiedRaw = parsed["time.modified"] ?? parsed.time?.modified;
  const modified = typeof modifiedRaw === "string" ? modifiedRaw.slice(0, 10) : "unknown date";
  return {
    id: "registry.name",
    status: "warn",
    detail: `${name} is already on npm (latest ${latest}, maintainers ${maintainers.join(", ") || "unknown"}, modified ${modified}). `
      + "If that account is not yours, a live publish fails; choose a free name in src/product.ts and run pnpm product:sync",
  };
}

/** Prove the Lockstep package as a stranger would receive it, short of
 * publishing: manifest and licenses, a tarball packed into a temp directory,
 * its file list, a zero-install start from that tarball in a clean directory,
 * the registry name, and `npm publish --dry-run`. Nothing is uploaded. */
export function runReleaseDryRun(options: ReleaseDryRunOptions): ReleaseDryRunReport {
  const runner = options.runner ?? defaultRunner;
  const now = options.now ?? Date.now;
  const root = options.root;
  const pkg = readManifest(root);
  const version = String(pkg.version);
  const checks: ReleaseCheck[] = [];
  const timings: ReleaseTiming[] = [];
  const workDir = mkdtempSync(join(tmpdir(), "lockstep-release-"));
  let tarball: ReleaseDryRunReport["tarball"];
  let proved: string | undefined;

  const timed = (step: string, command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv): ReleaseCommandResult => {
    const started = now();
    const result = runner(command, args, { cwd, env });
    timings.push({ step, ms: now() - started });
    return result;
  };
  const failed = () => checks.some((row) => row.status === "failed");
  const report = (): ReleaseDryRunReport => ({
    ok: !failed(),
    package: PACKAGE_NAME,
    version,
    checks,
    timings,
    ...(tarball ? { tarball } : {}),
    ...(proved ? { proved } : {}),
    workDir,
  });

  try {
    const node = (options.nodeVersion ?? process.version).replace(/^v/, "");
    const npm = runner("npm", ["--version"], { cwd: root, env: credentialFreeEnv() });
    const prerequisites: string[] = [];
    if (Number(node.split(".")[0]) < MINIMUM_NODE_MAJOR) prerequisites.push(`Node ${MINIMUM_NODE_MAJOR} or newer; found ${node}. Fix: nvm install ${MINIMUM_NODE_MAJOR}`);
    if (npm.status !== 0) prerequisites.push("npm on PATH; found nothing. Fix: install Node from nodejs.org, which ships npm");
    if (!existsSync(join(root, "dist/src/cli.js"))) prerequisites.push("a built checkout; dist/src/cli.js is missing. Fix: pnpm build");
    if (options.spec !== undefined && !existsSync(options.spec)) prerequisites.push(`--spec ${options.spec} does not exist. Fix: pass the path of an OpenAPI file, or drop --spec to use the stub`);
    checks.push(prerequisites.length
      ? { id: "prerequisites", status: "failed", detail: prerequisites.join("; ") }
      : { id: "prerequisites", status: "ok", detail: `Node ${node}, npm ${npm.stdout.trim()}` });
    if (failed()) return report();

    checks.push(...checkManifest(root, pkg));
    checks.push(checkLicenses(root, pkg));
    if (failed()) return report();

    const packDir = join(workDir, "pack");
    mkdirSync(packDir);
    const packed = timed("pack", "npm", ["pack", "--json", "--ignore-scripts", "--pack-destination", packDir], root, credentialFreeEnv());
    if (packed.status !== 0) {
      checks.push({ id: "tarball.pack", status: "failed", detail: `npm pack exited ${packed.status}: ${tail(packed)}` });
      return report();
    }
    let result: NpmPackResult;
    try {
      result = parseNpmPackJson(packed.stdout);
    } catch (error) {
      checks.push({ id: "tarball.pack", status: "failed", detail: error instanceof Error ? error.message : String(error) });
      return report();
    }
    tarball = { ...result, path: join(packDir, result.filename) };
    checks.push({
      id: "tarball.pack",
      status: "ok",
      detail: `${result.filename}, ${Math.round((result.size ?? 0) / 1000)} kB packed, ${Math.round((result.unpackedSize ?? 0) / 1000)} kB unpacked, into a temp dir`,
    });
    checks.push(checkPackedFiles(result.files, Array.isArray(pkg.files) ? pkg.files.filter((entry): entry is string => typeof entry === "string") : []));
    if (failed()) return report();

    if (options.smoke !== false) {
      const app = join(workDir, "app");
      mkdirSync(app);
      if (options.spec) copyFileSync(options.spec, join(app, /\.json$/i.test(options.spec) ? "openapi.json" : "openapi.yaml"));
      // An empty npm cache: the stranger has never installed anything we depend on.
      const env = credentialFreeEnv({ npm_config_cache: join(workDir, "npm-cache"), npm_config_update_notifier: "false" });
      // check refuses init's placeholder (exit 2). Without --spec the start runs on that
      // placeholder, so the dry run opts in with --allow-stub, the flag a stranger would pass.
      const steps: Array<[string, string[]]> = [
        ["init", ["init"]],
        ["generate", ["generate"]],
        ["check", options.spec ? ["check"] : ["check", "--allow-stub"]],
      ];
      const problems: string[] = [];
      for (const [step, args] of steps) {
        const run = timed(`npx ${step}`, "npx", ["--yes", "--package", tarball.path, BIN_NAME, ...args], app, env);
        if (run.status !== 0) {
          problems.push(`${BIN_NAME} ${step} exited ${run.status}: ${tail(run)}`);
          break;
        }
        if (step === "check" && !/^lockstep check: PASS$/m.test(run.stdout)) problems.push(`${BIN_NAME} check exited 0 without "lockstep check: PASS": ${tail(run)}`);
      }
      const total = timings.filter((row) => row.step.startsWith("npx ")).reduce((sum, row) => sum + row.ms, 0);
      checks.push(problems.length
        ? { id: "start.npx", status: "failed", detail: problems.join("; ") }
        : {
          id: "start.npx",
          status: "ok",
          detail: `clean dir${options.spec ? ` with ${basename(options.spec)}` : " with the init placeholder"}, empty npm cache: npx ${BIN_NAME} init, generate, check${options.spec ? "" : " --allow-stub"} in ${(total / 1000).toFixed(1)}s`,
        });
      if (failed()) return report();
    }

    if (options.registry !== false) {
      const view = runner("npm", ["view", PACKAGE_NAME, "versions", "maintainers", "time.modified", "dist-tags", "--json"], { cwd: workDir, env: credentialFreeEnv() });
      checks.push(registryCheck(PACKAGE_NAME, version, view));
    }

    const tag = options.tag ?? "next";
    const publish = timed("npm publish --dry-run", "npm", ["publish", tarball.path, "--dry-run", "--tag", tag, "--access", "public"], workDir, credentialFreeEnv());
    checks.push(publish.status === 0
      ? { id: "publish.dry-run", status: "ok", detail: `npm publish ${result.filename} --dry-run --tag ${tag} exited 0; nothing uploaded` }
      : { id: "publish.dry-run", status: "failed", detail: `npm publish --dry-run exited ${publish.status}: ${tail(publish)}` });
    if (options.outDir && !failed()) {
      mkdirSync(options.outDir, { recursive: true });
      proved = join(options.outDir, result.filename);
      copyFileSync(tarball.path, proved);
    }
    return report();
  } finally {
    if (!options.keep) rmSync(workDir, { recursive: true, force: true });
  }
}

export function formatReleaseDryRun(report: ReleaseDryRunReport): string {
  const width = Math.max(...report.checks.map((row) => row.id.length));
  const lines = [`release dry run: ${report.package}@${report.version} (bin ${BIN_NAME})`];
  for (const row of report.checks) {
    const mark = row.status === "ok" ? "ok    " : row.status === "warn" ? "warn  " : "FAILED";
    lines.push(`${mark}  ${row.id.padEnd(width)}  ${row.detail}`);
  }
  if (report.timings.length) {
    lines.push(`timings: ${report.timings.map((row) => `${row.step} ${(row.ms / 1000).toFixed(1)}s`).join(", ")}`);
  }
  lines.push(report.ok ? "PASS  dry run complete. Nothing was published." : "FAIL  fix the FAILED rows above. Nothing was published.");
  return `${lines.join("\n")}\n`;
}
