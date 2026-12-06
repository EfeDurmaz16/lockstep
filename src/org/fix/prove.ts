// The proof of a failing test (design PR 10 section 4.9, decision D4): fetch the published version of the package
// from the one registry host the runtime names, install it without running any of its scripts, write the generated
// test beside it, run it, and classify the outcome. By default the run happens inside a local container image with
// no network (`docker run --network none`, never a pull). `where: "host"` runs on this machine and warns once; no
// command line reaches it (decision D4), only the tests that prove fixture packages built from this repository.
// Only failingTest plans are touched; one proof that cannot run never stops the others.
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { RuntimeContext } from "../../runtime/index.js";
import type { FixPlan, TestProof } from "./plan.js";
import { EXPECTED_MARKER, EXPECTED_OUTPUT } from "./templates/marker.js";

export interface ProveOptions {
  where: "container" | "host";
  /** The TypeScript image. Default node:22-alpine. It must already be present: a proof never pulls. */
  image?: string;
  timeoutMs: number;
  maxProofs: number;
  /** Told once, before the first host proof, that published code runs on this machine. */
  warn?: (message: string) => void;
}

export const DEFAULT_PROVE_IMAGE = "node:22-alpine";
/** Images for the Python and Go proofs. Unset: those proofs are "not-run" with reason no-image (Lockstep never pulls one). */
export const PROVE_IMAGE_ENV = { python: "LOCKSTEP_PROVE_IMAGE_PYTHON", go: "LOCKSTEP_PROVE_IMAGE_GO" } as const;
export const HOST_PROOF_WARNING =
  "lockstep: a host proof installs the published SDK packages and runs their code on this machine, with this machine's network. Use it only for packages you trust; the default runs them in a container with no network.";

// The package names each registry accepts, and a version with no path or line break in it. pkg comes from
// report.json: a name outside these is refused before any request, so it never reaches a URL, a folder or go.mod.
const PACKAGE_NAME: Record<FailingTest["language"], RegExp> = {
  ts: /^(?:@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*$/i,
  python: /^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/i,
  go: /^[a-z0-9~_-][a-z0-9._~-]*(?:\/[a-z0-9~_-][a-z0-9._~-]*)*$/i,
};
const PACKAGE_VERSION = /^v?[0-9A-Za-z][0-9A-Za-z.+_-]*$/;

/** Why the package of a plan cannot be fetched, or undefined when its name and version are ones the registry accepts. */
export function packageProblem(language: FailingTest["language"], name: string, version: string): string | undefined {
  if (!PACKAGE_NAME[language].test(name) || name.split("/").some((part) => part === "." || part === "..")) return `the package name ${JSON.stringify(name)} is not a ${language === "ts" ? "npm" : language === "python" ? "PyPI" : "Go module"} name`;
  if (!PACKAGE_VERSION.test(version) || version.includes("..")) return `the version ${JSON.stringify(version)} is not a package version`;
  return undefined;
}

type FailingTest = Extract<FixPlan, { kind: "failingTest" }>;
type Fetched = { dir: string; file: string };

const LOG_LINES = 20;
const LOG_CHARS = 2_000;

/**
 * Last 20 lines, at most 2,000 characters, with every credential value after an auth scheme or an authorization key
 * replaced, and every timing the test runners print (node --test, unittest, go test) written as <time>: the log is in
 * the report's digest, and two runs of the same proof must give the same digest.
 */
export function proofLog(text: string): string {
  const redacted = text
    .replace(/((?:Bearer|Basic|Token)\s+)[^\s"',;]+/gi, "$1[redacted]")
    .replace(/(authorization["']?\s*[:=]\s*["']?)(?!(?:Bearer|Basic|Token)\s)[^\s"',;]+/gi, "$1[redacted]")
    .replace(/(duration_ms:?\s*)\d+(?:\.\d+)?/g, "$1<time>")
    .replace(/\(\d+(?:\.\d+)?m?s\)/g, "(<time>)")
    .replace(/(Ran \d+ tests? in )\d+(?:\.\d+)?s/g, "$1<time>")
    .replace(/(\t)\d+(?:\.\d+)?s$/gm, "$1<time>");
  const lines = redacted.split(/\r?\n/).filter((line) => line.trim() !== "");
  const tail = lines.slice(-LOG_LINES).join("\n");
  return tail.length > LOG_CHARS ? tail.slice(tail.length - LOG_CHARS) : tail;
}

/** The first line that says why a run could not prove anything. */
function firstReason(output: string): string {
  const lines = output.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const marked = lines.find((line) => line.includes("LOCKSTEP-NOT-SENT"));
  const error = lines.find((line) => /error|exception|cannot|not found|failed/i.test(line));
  return (marked ?? error ?? lines[0] ?? "the test exited without output").slice(0, 300);
}

/** failed-as-expected only on the printed expectation line; exit 0 is a measured false positive; anything else errored. */
export function classifyProof(exit: number | null, timedOut: boolean, output: string): Pick<TestProof, "state" | "error"> {
  if (timedOut) return { state: "errored", error: "the test timed out" };
  if (exit === 0) return { state: "passed-unexpectedly" };
  if (EXPECTED_OUTPUT.test(output)) return { state: "failed-as-expected" };
  return { state: "errored", error: output.includes(EXPECTED_MARKER) ? `no ${EXPECTED_MARKER} failure line: ${firstReason(output)}` : firstReason(output) };
}

function hostOf(url: string): string {
  return new URL(url).host;
}

function sha512Integrity(bytes: Uint8Array): string {
  return `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
}

/** npm: the packument's tarball for name@version, on the registry host only, checked against its integrity. */
async function fetchNpm(runtime: RuntimeContext, name: string, version: string): Promise<string> {
  const registry = runtime.endpoints.npm.replace(/\/+$/, "");
  const host = hostOf(registry);
  const doc = await runtime.http(`${registry}/${name.replace("/", "%2f")}`, { headers: { accept: "application/json" }, policy: { allowHosts: [host], redirects: "same-origin" } });
  if (doc.status !== 200) throw new Error(`npm answered HTTP ${doc.status} for ${name}`);
  const dist = (doc.json() as { versions?: Record<string, { dist?: { tarball?: string; integrity?: string } }> }).versions?.[version]?.dist;
  if (!dist?.tarball) throw new Error(`npm has no tarball for ${name}@${version}`);
  if (hostOf(dist.tarball) !== host) throw new Error(`the tarball of ${name}@${version} is on ${hostOf(dist.tarball)}, not on the registry host ${host}`);
  const file = await runtime.workspace.download(dist.tarball, host);
  if (dist.integrity?.startsWith("sha512-") && sha512Integrity(readFileSync(file.path)) !== dist.integrity) throw new Error(`the tarball of ${name}@${version} does not match the registry's integrity`);
  return file.path;
}

/** PyPI: the pure-Python wheel of name==version (no sdist: building one runs its code), checked against its sha256. */
async function fetchPypi(runtime: RuntimeContext, name: string, version: string): Promise<{ path: string; filename: string }> {
  const registry = runtime.endpoints.pypi.replace(/\/+$/, "");
  const host = hostOf(registry);
  const doc = await runtime.http(`${registry}/pypi/${encodeURIComponent(name)}/${encodeURIComponent(version)}/json`, { headers: { accept: "application/json" }, policy: { allowHosts: [host], redirects: "same-origin" } });
  if (doc.status !== 200) throw new Error(`PyPI answered HTTP ${doc.status} for ${name}==${version}`);
  const urls = (doc.json() as { urls?: Array<{ packagetype?: string; filename?: string; url?: string; digests?: { sha256?: string } }> }).urls ?? [];
  const wheel = urls.find((row) => row.packagetype === "bdist_wheel" && /-(py3|py2\.py3)-none-any\.whl$/.test(row.filename ?? ""));
  if (!wheel?.url || !wheel.filename) throw new Error(`PyPI has no pure-Python wheel for ${name}==${version}`);
  // pypi.org serves its files from files.pythonhosted.org; any other registry must serve them itself.
  const fileHost = host === "pypi.org" && hostOf(wheel.url) === "files.pythonhosted.org" ? "files.pythonhosted.org" : host;
  if (hostOf(wheel.url) !== fileHost) throw new Error(`the wheel of ${name}==${version} is on ${hostOf(wheel.url)}, not on the registry host ${host}`);
  const file = await runtime.workspace.download(wheel.url, fileHost);
  if (wheel.digests?.sha256 && wheel.digests.sha256 !== file.sha256) throw new Error(`the wheel of ${name}==${version} does not match the registry's sha256`);
  return { path: file.path, filename: wheel.filename };
}

/** The module path as the Go module proxy writes it: an upper-case letter becomes "!" and the letter in lower case. */
function goEscape(path: string): string {
  return path.replace(/[A-Z]/g, (letter) => `!${letter.toLowerCase()}`);
}

async function fetchGo(runtime: RuntimeContext, module: string, version: string): Promise<string> {
  const proxy = runtime.endpoints.goProxy.replace(/\/+$/, "");
  const file = await runtime.workspace.download(`${proxy}/${goEscape(module)}/@v/${goEscape(version)}.zip`, hostOf(proxy));
  return file.path;
}

/** The one folder an unpacked archive holds ("package/" of an npm tarball, "<module>@<version>/" of a Go zip), else the root. */
function onlyFolder(dir: string, name?: string): string {
  if (name && existsSync(join(dir, name))) return join(dir, name);
  const entries = readdirSync(dir, { withFileTypes: true });
  return entries.length === 1 && entries[0]!.isDirectory() ? join(dir, entries[0]!.name) : dir;
}

function goModFile(module: string, version: string, replacement: string): string {
  const required = /^v\d+\.\d+\.\d+/.test(version) ? version : "v0.0.0-00010101000000-000000000000";
  return `module lockstep.test/proof\n\ngo 1.21\n\nrequire ${module} ${required}\n\nreplace ${module} => ${replacement}\n`;
}

interface Runner {
  docker?: { ok: boolean; why?: string };
  warned: boolean;
}

async function dockerReady(runtime: RuntimeContext, runner: Runner, cwd: string): Promise<{ ok: boolean; why?: string }> {
  if (runner.docker) return runner.docker;
  if (!runtime.spawn.which("docker")) return (runner.docker = { ok: false, why: "container runtime not found (docker is not on PATH); proofs run only in a container" });
  const info = await runtime.spawn.run("docker", ["info", "--format", "{{.ServerVersion}}"], { cwd, timeoutMs: 20_000 });
  runner.docker = info.exit === 0 ? { ok: true } : { ok: false, why: "container runtime not running (docker info failed); proofs run only in a container" };
  return runner.docker;
}

async function imagePresent(runtime: RuntimeContext, image: string, cwd: string): Promise<boolean> {
  const inspect = await runtime.spawn.run("docker", ["image", "inspect", "--format", "{{.Id}}", image], { cwd, timeoutMs: 20_000 });
  return inspect.exit === 0;
}

/** docker run with no network, no pull, no capabilities, the package read-only and the test folder as the only writable mount. */
function dockerArgs(image: string, mounts: Array<[host: string, inside: string, readOnly: boolean]>, script: string): string[] {
  const user = typeof process.getuid === "function" && typeof process.getgid === "function" ? ["--user", `${process.getuid()}:${process.getgid()}`] : [];
  return [
    "run",
    "--rm",
    "--pull",
    "never",
    "--network",
    "none",
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges",
    "--pids-limit",
    "256",
    "--memory",
    "1g",
    ...user,
    "-e",
    "HOME=/tmp",
    ...mounts.flatMap(([host, inside, readOnly]) => ["-v", `${host}:${inside}${readOnly ? ":ro" : ""}`]),
    "-w",
    "/w",
    image,
    "sh",
    "-c",
    script,
  ];
}

function shellWord(text: string): string {
  return `'${text.replace(/'/g, `'\\''`)}'`;
}

async function proveOne(plan: FailingTest, fingerprint: string, runtime: RuntimeContext, options: ProveOptions, runner: Runner): Promise<TestProof> {
  const pkg = plan.proof.package;
  const base: TestProof = { state: "not-run", ...(pkg ? { package: pkg } : {}), where: options.where };
  if (!pkg?.version) return { ...base, error: "no published version to prove against" };
  const refused = packageProblem(plan.language, pkg.name, pkg.version);
  if (refused) return { ...base, error: refused };
  // The file name only: plan.file comes from report.json, and a path in it must not write outside the work folder.
  const testFile = basename(plan.file);
  if (!/^[A-Za-z0-9_][A-Za-z0-9._-]*$/.test(testFile)) return { ...base, error: `the test file name ${JSON.stringify(plan.file)} is not a plain file name` };
  const scratch = runtime.workspace.scratch(`proof-${fingerprint.replace(/[^A-Za-z0-9_-]/g, "_")}`);
  const work = join(scratch, "w");
  mkdirSync(work, { recursive: true });

  let image: string | undefined;
  if (options.where === "container") {
    const ready = await dockerReady(runtime, runner, scratch);
    if (!ready.ok) return { ...base, error: ready.why ?? "container runtime not found" };
    image = plan.language === "ts" ? (options.image ?? DEFAULT_PROVE_IMAGE) : runtime.env.get(PROVE_IMAGE_ENV[plan.language]);
    if (!image) return { ...base, error: `no-image: set ${PROVE_IMAGE_ENV[plan.language as "python" | "go"]} to a ${plan.language} image already present on this machine` };
    if (!(await imagePresent(runtime, image, scratch))) return { ...base, error: `no-image: ${image} is not present on this machine, and a proof never pulls one` };
  } else if (!runner.warned) {
    runner.warned = true;
    options.warn?.(HOST_PROOF_WARNING);
  }

  // Fetch on this machine, from the registry host only. Unpacking an archive runs nothing.
  let fetched: Fetched;
  try {
    if (plan.language === "ts") {
      const tarball = await fetchNpm(runtime, pkg.name, pkg.version);
      const holder = join(scratch, "pkg");
      mkdirSync(holder, { recursive: true });
      cpSync(tarball, join(holder, "package.tgz"));
      fetched = { dir: holder, file: tarball };
    } else if (plan.language === "python") {
      const wheel = await fetchPypi(runtime, pkg.name, pkg.version);
      fetched = { dir: (await runtime.workspace.unpack(wheel.path)).dir, file: wheel.filename };
    } else {
      const zip = await fetchGo(runtime, pkg.name, pkg.version);
      fetched = { dir: onlyFolder((await runtime.workspace.unpack(zip)).dir, `${pkg.name}@${pkg.version}`), file: zip };
    }
  } catch (error) {
    return { ...base, state: "errored", ranAt: runtime.now().toISOString(), error: `could not fetch ${pkg.name}@${pkg.version}: ${error instanceof Error ? error.message : String(error)}` };
  }

  writeFileSync(join(work, testFile), plan.text);
  let command: string;
  let args: string[];
  let env: Record<string, string | null> = {};
  let envAllow: string[] = [];
  if (image) {
    if (plan.language === "ts") {
      const script = `npm install --ignore-scripts --no-audit --no-fund --offline --no-save --no-package-lock --loglevel=error /pkg/package.tgz && node --test ${shellWord(testFile)}`;
      args = dockerArgs(image, [[fetched.dir, "/pkg", true], [work, "/w", false]], script);
    } else if (plan.language === "python") {
      args = dockerArgs(image, [[fetched.dir, "/pkg", true], [work, "/w", false]], `PYTHONPATH=/pkg python -m unittest ${shellWord(testFile)}`);
    } else {
      writeFileSync(join(work, "go.mod"), goModFile(pkg.name, pkg.version, "/pkg"));
      args = dockerArgs(image, [[fetched.dir, "/pkg", true], [work, "/w", false]], "GOFLAGS=-mod=mod GOPROXY=off GOTOOLCHAIN=local GOCACHE=/tmp/gocache go test ./...");
    }
    command = "docker";
  } else if (plan.language === "ts") {
    // On this machine: no npm, no install scripts; the unpacked package is copied where `import` finds it.
    const unpacked = onlyFolder((await runtime.workspace.unpack(fetched.file)).dir, "package");
    cpSync(unpacked, join(work, "node_modules", ...pkg.name.split("/")), { recursive: true });
    command = "node";
    args = ["--test", testFile];
  } else if (plan.language === "python") {
    cpSync(fetched.dir, work, { recursive: true });
    command = "python3";
    args = ["-m", "unittest", testFile];
  } else {
    cpSync(fetched.dir, join(work, "sdk"), { recursive: true });
    writeFileSync(join(work, "go.mod"), goModFile(pkg.name, pkg.version, "./sdk"));
    command = "go";
    args = ["test", "-mod=mod", "./..."];
    env = { GOPROXY: "off", GOTOOLCHAIN: "local" };
    envAllow = ["GOCACHE", "GOPATH", "GOMODCACHE"];
  }

  const ranAt = runtime.now().toISOString();
  const result = await runtime.spawn.run(command, args, { cwd: work, timeoutMs: options.timeoutMs, env, envAllow });
  const output = `${result.stdout}\n${result.stderr}`;
  const outcome = classifyProof(result.exit, result.timedOut, output);
  // The work folder's name is random: a host run's log names it /w, as a container run does, so the digest holds.
  const shown = [realpathSync(work), work].reduce((text, path) => text.split(path).join("/w"), output);
  return { ...base, ...outcome, ranAt, log: proofLog(shown) };
}

/**
 * For each failingTest plan, at most maxProofs in fingerprint order: fetch the published package version, install it
 * without scripts, write the test, run it, classify the outcome. Returns the plans with `proof` filled ("errored" is the
 * frozen name of could-not-run). Never throws for one failed proof; the rest stay "not-run".
 */
export async function proveTests(plans: ReadonlyMap<string, FixPlan>, runtime: RuntimeContext, options: ProveOptions): Promise<Map<string, FixPlan>> {
  const out = new Map(plans);
  const runner: Runner = { warned: false };
  const order = [...plans.entries()].filter((entry): entry is [string, FailingTest] => entry[1].kind === "failingTest").sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  for (const [fingerprint, plan] of order.slice(0, Math.max(0, options.maxProofs))) {
    let proof: TestProof;
    try {
      proof = await proveOne(plan, fingerprint, runtime, options, runner);
    } catch (error) {
      proof = { ...plan.proof, state: "errored", where: options.where, ranAt: runtime.now().toISOString(), error: `the proof could not run: ${error instanceof Error ? error.message : String(error)}` };
    }
    out.set(fingerprint, { ...plan, proof });
  }
  return out;
}
