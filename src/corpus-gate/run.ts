import { spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  checkFailureClass,
  checkFailureDetail,
  checkFindings,
  crashClass,
  firstLine,
  generateFailureClass,
  parseFailureClass,
  readInspect,
  readTsc,
  topCodes,
} from "./classify.js";
import { materialize } from "./fetch.js";
import { STAGES, type GateSpec, type SizeBand, type SpecMetrics, type SpecResult, type StageName, type StageResult } from "./types.js";
import { LAYOUT } from "../surfaces/layout.js";

/** The executables a run drives. The CLI under test is the only one that changes between replays. */
export interface Toolchain {
  /** Absolute path to the `dist/src/cli.js` under test. */
  cli: string;
  /** Absolute path to `typescript/bin/tsc` used for the independent strict typecheck. */
  tsc: string;
  /** Directory holding `@types/node`, for the strict typecheck. */
  typeRoots: string;
  /** Python launcher prefix. The probe path and the SDK path are appended. */
  python: { command: string; args: string[] };
  /** V8 old-space limit handed to every Node child, in MiB. */
  heapMb: number;
}

export interface RunOptions {
  toolchain: Toolchain;
  cacheDir: string;
  workDir: string;
  jobs: number;
  /** Wall-clock budget for starting specs. A spec not started in time is recorded as unmeasured. */
  budgetSeconds: number;
  /** `check --limit`. */
  checkLimit: number;
  /** Multiplies every per-stage timeout. */
  timeoutScale: number;
  keep: boolean;
  log: (line: string) => void;
  /** Injected for tests; defaults to the wall clock. */
  now?: () => number;
}

/** Per-stage timeouts in seconds for a small or medium spec. Large doubles them, huge quadruples them. */
export const BASE_TIMEOUTS: Record<Exclude<StageName, "input">, number> = {
  parse: 120,
  generate: 300,
  typecheck: 300,
  python: 120,
  check: 300,
};

const BAND_SCALE: Record<SizeBand, number> = { small: 1, medium: 1, large: 2, huge: 4 };

export function stageTimeoutMs(stage: Exclude<StageName, "input">, band: SizeBand, scale: number): number {
  return Math.round(BASE_TIMEOUTS[stage] * BAND_SCALE[band] * scale * 1000);
}

/** Pool slots a spec occupies. A huge spec runs alone, because two of them can exhaust a CI runner's memory. */
export function slotsFor(band: SizeBand, jobs: number): number {
  if (band === "huge") return jobs;
  if (band === "large") return Math.max(1, Math.ceil(jobs / 2));
  return 1;
}

export interface ChildResult {
  code: number | null;
  timedOut: boolean;
  stdout: string;
  stderr: string;
  seconds: number;
}

const CAPTURE_LIMIT = 16 * 1024 * 1024;

function capture(): { push: (chunk: Buffer) => void; text: () => string } {
  const chunks: Buffer[] = [];
  let size = 0;
  let dropped = 0;
  return {
    push(chunk) {
      chunks.push(chunk);
      size += chunk.byteLength;
      while (size > CAPTURE_LIMIT && chunks.length > 1) {
        const first = chunks.shift() as Buffer;
        size -= first.byteLength;
        dropped += first.byteLength;
      }
    },
    text() {
      const body = Buffer.concat(chunks).toString("utf8");
      return dropped ? `[${dropped} earlier bytes dropped]\n${body}` : body;
    },
  };
}

/**
 * Run one child in its own process group and kill the whole group on timeout and on
 * exit, so a hung reference server or a Python child spawned by `check` never outlives
 * its stage.
 */
export function runChild(
  command: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number },
): Promise<ChildResult> {
  const started = Date.now();
  return new Promise((done) => {
    const child = spawn(command, args, { cwd: options.cwd, env: options.env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    const stdout = capture();
    const stderr = capture();
    let timedOut = false;
    const killGroup = () => {
      if (child.pid === undefined) return;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        // The group is already gone.
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup();
    }, options.timeoutMs);
    child.stdout.on("data", stdout.push);
    child.stderr.on("data", stderr.push);
    child.on("error", (error) => {
      clearTimeout(timer);
      done({ code: null, timedOut, stdout: stdout.text(), stderr: `${stderr.text()}\n${error.message}`, seconds: (Date.now() - started) / 1000 });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      killGroup();
      done({ code, timedOut, stdout: stdout.text(), stderr: stderr.text(), seconds: (Date.now() - started) / 1000 });
    });
  });
}

/**
 * Variables a child may inherit. Everything else is dropped: the children run code
 * generated from third-party specs, so a developer's AWS_ACCESS_KEY_ID, GH_PAT or
 * DATABASE_URL must never reach them. Locale, temp dirs and the uv and Python install
 * locations are all the toolchain needs.
 */
const INHERITED = /^(PATH|HOME|TMPDIR|TMP|TEMP|LANG|LANGUAGE|LC_[A-Z]+|TZ|XDG_[A-Z_]+|UV_[A-Z0-9_]+|SSL_CERT_FILE|SSL_CERT_DIR|NODE_EXTRA_CA_CERTS|SYSTEMROOT|SystemRoot|COMSPEC|PATHEXT)$/;

/** Environment for every child: an allowlist of the caller's toolchain variables plus the gate's own settings. */
export function childEnv(heapMb: number, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(base)) {
    if (value === undefined || !INHERITED.test(key)) continue;
    env[key] = value;
  }
  env.NODE_OPTIONS = `--max-old-space-size=${heapMb}`;
  env.NO_COLOR = "1";
  env.PYTHONDONTWRITEBYTECODE = "1";
  env.PYTHONNOUSERSITE = "1";
  env.PYTHONPATH = "";
  return env;
}

/**
 * Loads the generated `sdk.py` by path and resolves the type hints of every class it exposes that the kit defines:
 * a class of `sdk.py` itself (earlier kits) or of a module under the kit folder (a native kit's sdk.py re-exports
 * the package under src/, design-pr6 D4).
 */
export const PYTHON_PROBE = [
  "import importlib.util, os, sys, typing",
  "path = sys.argv[1]",
  "root = os.path.dirname(os.path.abspath(path)) + os.sep",
  "def defined_here(obj):",
  "    module = getattr(obj, '__module__', None)",
  "    if module == 'lockstep_gate_sdk':",
  "        return True",
  "    source = getattr(sys.modules.get(module), '__file__', None) or ''",
  "    return os.path.abspath(source).startswith(root)",
  "spec = importlib.util.spec_from_file_location('lockstep_gate_sdk', path)",
  "if spec is None or spec.loader is None:",
  "    print('error ImportError cannot load ' + path, file=sys.stderr)",
  "    sys.exit(3)",
  "mod = importlib.util.module_from_spec(spec)",
  "sys.modules['lockstep_gate_sdk'] = mod",
  "try:",
  "    spec.loader.exec_module(mod)",
  "    resolved = 0",
  "    classes = 0",
  "    for name in dir(mod):",
  "        obj = getattr(mod, name)",
  "        if isinstance(obj, type) and defined_here(obj):",
  "            classes += 1",
  "            if getattr(obj, '__annotations__', None):",
  "                typing.get_type_hints(obj)",
  "                resolved += 1",
  "    print('ok', resolved, classes)",
  "except BaseException as error:",
  "    message = str(error).splitlines()[0] if str(error) else ''",
  "    print('error', type(error).__name__, message[:300], file=sys.stderr)",
  "    sys.exit(3)",
].join("\n");

export const DEFAULT_PYTHON: Toolchain["python"] = {
  command: "uv",
  args: [
    "run",
    "--no-project",
    "--python",
    "3.9",
    "--with",
    "typing-extensions",
    "--with",
    "httpx",
    "--with",
    "pydantic>=2.11,<2.14",
    "python",
    "-B",
  ],
};

/** Fail before any spec runs when Python cannot import the generated SDK's runtime dependencies. */
export async function preflightPython(toolchain: Toolchain, workDir: string): Promise<void> {
  mkdirSync(workDir, { recursive: true });
  const result = await runChild(
    toolchain.python.command,
    [...toolchain.python.args, "-c", "import httpx, pydantic, typing_extensions; print(pydantic.VERSION)"],
    { cwd: workDir, env: childEnv(toolchain.heapMb), timeoutMs: 300_000 },
  );
  if (result.code !== 0) {
    throw new Error(`Python runtime is not usable (${firstLine(result.stderr || result.stdout) || `exit ${result.code}`}). Install uv or pass --python.`);
  }
}

function skipped(cls: string, detail?: string): StageResult {
  return { status: "skipped", class: cls, ...(detail ? { detail } : {}) };
}

function emptyStages(cls: string, detail?: string): Record<StageName, StageResult> {
  return Object.fromEntries(STAGES.map((stage) => [stage, skipped(cls, detail)])) as Record<StageName, StageResult>;
}

export function firstFailure(stages: Record<StageName, StageResult>): SpecResult["failure"] {
  for (const stage of STAGES) {
    const result = stages[stage];
    if (result.status !== "pass") return { stage, class: result.class ?? result.status };
  }
  return undefined;
}

/**
 * A spec that was never measured: the budget ran out before it started ("budget"), or
 * no shard reported it ("missing"). Every stage is skipped and the gate counts it as worse.
 */
export function unmeasured(spec: GateSpec, cls: "budget" | "missing" = "budget"): SpecResult {
  const detail = cls === "budget" ? "time budget exhausted before this spec started" : "no shard reported this spec";
  const stages = emptyStages(cls, detail);
  return { id: spec.id, sha256: spec.sha256, band: spec.band, stages, metrics: {}, failure: { stage: "input", class: cls }, seconds: 0 };
}

function timedOut(stage: string, result: ChildResult): StageResult {
  return { status: "timeout", seconds: result.seconds, class: `${stage}-timeout`, detail: `killed after ${Math.round(result.seconds)} s` };
}

/** Run every stage for one spec. Never throws: each outcome lands in the table. */
export async function runSpec(spec: GateSpec, options: RunOptions): Promise<SpecResult> {
  const started = Date.now();
  const dir = join(options.workDir, spec.id);
  const kit = join(dir, "kit");
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const { toolchain } = options;
  const env = childEnv(toolchain.heapMb);
  const node = process.execPath;
  const timeout = (stage: Exclude<StageName, "input">) => stageTimeoutMs(stage, spec.band, options.timeoutScale);
  const stages = emptyStages("blocked");
  const metrics: SpecMetrics = {};
  const finish = (): SpecResult => {
    if (!options.keep) rmSync(dir, { recursive: true, force: true });
    const failure = firstFailure(stages);
    return { id: spec.id, sha256: spec.sha256, band: spec.band, stages, metrics, ...(failure ? { failure } : {}), seconds: (Date.now() - started) / 1000 };
  };

  const input = await materialize(spec, options.cacheDir);
  if (!input.ok) {
    stages.input = { status: "fail", class: input.class, detail: input.detail };
    return finish();
  }
  stages.input = { status: "pass" };
  const specPath = input.path;

  const parse = await runChild(node, [toolchain.cli, "inspect", specPath], { cwd: dir, env, timeoutMs: timeout("parse") });
  const reading = parse.code === 0 ? readInspect(parse.stdout) : undefined;
  if (parse.timedOut) stages.parse = timedOut("parse", parse);
  else if (!reading) {
    const text = `${parse.stderr}\n${parse.stdout}`;
    stages.parse = { status: "fail", seconds: parse.seconds, class: parseFailureClass(text), detail: firstLine(text) || `exit ${parse.code}` };
  } else {
    stages.parse = { status: "pass", seconds: parse.seconds };
    metrics.operations = reading.operations;
    metrics.resources = reading.resources;
    metrics.omitted = reading.omitted;
    if (reading.omitted) metrics.omittedByClass = reading.omittedByClass;
  }
  if (stages.parse.status !== "pass") return finish();

  const generate = await runChild(node, [toolchain.cli, "generate", specPath, "--out", kit], { cwd: dir, env, timeoutMs: timeout("generate") });
  const generateText = `${generate.stderr}\n${generate.stdout}`;
  const wrote = existsSync(join(kit, "sdk.ts"));
  // Generate exits 1 after writing a kit that fails its own strict compile. The kit was
  // still generated; the independent typecheck stage below is where that failure counts.
  const onlyCompileFailed = generate.code !== 0 && /strict typecheck FAILED/.test(generateText) && !crashClass(generateText);
  if (generate.timedOut) stages.generate = timedOut("generate", generate);
  else if (!wrote || (generate.code !== 0 && !onlyCompileFailed)) {
    stages.generate = { status: "fail", seconds: generate.seconds, class: generateFailureClass(generateText), detail: firstLine(generateText) || `exit ${generate.code}` };
  } else stages.generate = { status: "pass", seconds: generate.seconds };

  if (stages.generate.status === "pass") {
    const missing = KIT_TS.filter((name) => !existsSync(join(kit, name)));
    if (missing.length) stages.typecheck = { status: "fail", class: "typecheck-missing", detail: `kit has no ${missing.join(", ")}` };
    else stages.typecheck = await typecheck(kit, toolchain, env, timeout("typecheck"), metrics);

    const sdkPy = join(kit, "sdk.py");
    if (!existsSync(sdkPy)) stages.python = { status: "fail", class: "python-missing", detail: "kit has no sdk.py" };
    else {
      const probe = join(dir, "probe.py");
      writeFileSync(probe, `${PYTHON_PROBE}\n`);
      const py = await runChild(toolchain.python.command, [...toolchain.python.args, probe, sdkPy], { cwd: dir, env, timeoutMs: timeout("python") });
      stages.python = pythonStage(py);
    }
  }
  // The kit can be hundreds of megabytes on a huge spec; check regenerates its own surfaces.
  if (!options.keep) rmSync(kit, { recursive: true, force: true });

  // `--gen`: the kit above is gone, so check judges a fresh one. The pass line is the evidence engine's;
  // "Result: PASS" was the line of the check before it, still read so a recorded older CLI can be replayed.
  const check = await runChild(node, [toolchain.cli, "check", specPath, "--gen", "--limit", String(options.checkLimit)], { cwd: dir, env, timeoutMs: timeout("check") });
  if (check.timedOut) stages.check = timedOut("check", check);
  else if (check.code === 0 && /^lockstep check: PASS$|Result: PASS/m.test(check.stdout)) stages.check = { status: "pass", seconds: check.seconds };
  else {
    const text = `${check.stdout}\n${check.stderr}`;
    const cls = checkFailureClass(text);
    const reason = checkFailureDetail(check.stdout);
    const findings = cls.startsWith("check-claim-") ? checkFindings(check.stdout) : undefined;
    if (findings !== undefined) metrics.checkFindings = findings;
    stages.check = { status: "fail", seconds: check.seconds, class: cls, detail: (reason ? reason.trim() : firstLine(text) || `exit ${check.code}`).slice(0, 220) };
  }
  return finish();
}

/** The TypeScript files every kit must hold. A generator that stops emitting one fails typecheck. */
export const KIT_TS = ["sdk.ts", LAYOUT.cli.entry, LAYOUT.mcp.entry] as const;

/** The gate's own strict tsc over the kit; it never trusts generate's report. */
async function typecheck(kit: string, toolchain: Toolchain, env: NodeJS.ProcessEnv, timeoutMs: number, metrics: SpecMetrics): Promise<StageResult> {
  const tsc = await runChild(
    process.execPath,
    [
      toolchain.tsc,
      "--noEmit",
      "--strict",
      "--skipLibCheck",
      "--target",
      "ES2022",
      "--module",
      "NodeNext",
      "--moduleResolution",
      "NodeNext",
      "--allowImportingTsExtensions",
      "--types",
      "node",
      "--typeRoots",
      toolchain.typeRoots,
      "--pretty",
      "false",
      ...KIT_TS,
    ],
    { cwd: kit, env, timeoutMs },
  );
  const typed = readTsc(tsc.stdout);
  if (tsc.timedOut) return timedOut("typecheck", tsc);
  if (tsc.code === 0) {
    metrics.typeErrors = 0;
    return { status: "pass", seconds: tsc.seconds };
  }
  if (typed.errors > 0) {
    metrics.typeErrors = typed.errors;
    metrics.typeErrorCodes = topCodes(typed.codes);
    return { status: "fail", seconds: tsc.seconds, class: "typecheck-errors", detail: `${typed.errors} errors; first: ${typed.first ?? ""}`.slice(0, 220) };
  }
  const text = `${tsc.stderr}\n${tsc.stdout}`;
  return { status: "fail", seconds: tsc.seconds, class: `typecheck-${crashClass(text) ?? "error"}`, detail: firstLine(text) || `exit ${tsc.code}` };
}

/**
 * Judge the Python probe. It must exit 0 and report at least one class defined by
 * `sdk.py`: an empty or class-less module is not an SDK, even though nothing in it fails
 * to resolve. A kit whose classes carry no annotations still passes, since a spec with no
 * schemas can legitimately produce a client class and nothing else.
 */
export function pythonStage(py: ChildResult): StageResult {
  if (py.timedOut) return timedOut("python", py);
  const ok = /^ok (\d+) (\d+)/m.exec(py.stdout);
  if (py.code === 0 && ok) {
    if (Number(ok[2]) > 0) return { status: "pass", seconds: py.seconds };
    return { status: "fail", seconds: py.seconds, class: "python-empty", detail: "sdk.py defines no classes" };
  }
  const error = /^error (\w+)/m.exec(py.stderr)?.[1];
  return {
    status: "fail",
    seconds: py.seconds,
    class: error ? `python-${error}` : "python-error",
    detail: firstLine(py.stderr || py.stdout) || `exit ${py.code}`,
  };
}

/** A FIFO counting semaphore: a heavy spec waits for its slots instead of being overtaken forever. */
export class Slots {
  private free: number;
  private readonly waiting: { need: number; go: () => void }[] = [];
  constructor(readonly total: number) {
    this.free = total;
  }
  async acquire(need: number): Promise<void> {
    const want = Math.min(need, this.total);
    if (this.waiting.length === 0 && this.free >= want) {
      this.free -= want;
      return;
    }
    await new Promise<void>((go) => this.waiting.push({ need: want, go }));
  }
  release(need: number): void {
    this.free += Math.min(need, this.total);
    while (this.waiting.length) {
      const head = this.waiting[0] as { need: number; go: () => void };
      if (this.free < head.need) break;
      this.free -= head.need;
      this.waiting.shift();
      head.go();
    }
  }
}

/**
 * Run the selected specs: largest first, bounded by pool slots, and never starting a
 * spec after the budget is spent. Results come back in manifest order.
 */
export async function runCorpus(
  specs: GateSpec[],
  options: RunOptions,
  runOne: (spec: GateSpec, options: RunOptions) => Promise<SpecResult> = runSpec,
): Promise<SpecResult[]> {
  const now = options.now ?? Date.now;
  const started = now();
  const deadline = started + options.budgetSeconds * 1000;
  const slots = new Slots(Math.max(1, options.jobs));
  const order = [...specs].sort((a, b) => b.bytes - a.bytes || a.id.localeCompare(b.id));
  const results = new Map<string, SpecResult>();
  let finished = 0;
  await Promise.all(
    order.map(async (spec) => {
      const need = slotsFor(spec.band, slots.total);
      await slots.acquire(need);
      try {
        if (now() > deadline) {
          results.set(spec.id, unmeasured(spec));
          return;
        }
        let result: SpecResult;
        try {
          result = await runOne(spec, options);
        } catch (error) {
          // A runner bug must cost one row, not the whole night's table.
          const detail = error instanceof Error ? error.message : String(error);
          const stages = emptyStages("blocked");
          stages.input = { status: "fail", class: "runner-error", detail: detail.slice(0, 220) };
          result = { id: spec.id, sha256: spec.sha256, band: spec.band, stages, metrics: {}, failure: { stage: "input", class: "runner-error" }, seconds: 0 };
        }
        results.set(spec.id, result);
        finished += 1;
        const failure = result.failure ? `${result.failure.stage}:${result.failure.class}` : "all stages pass";
        options.log(`[${finished}/${specs.length}] ${spec.id} (${spec.band}) ${failure} in ${Math.round(result.seconds)} s`);
      } finally {
        slots.release(need);
      }
    }),
  );
  return specs.map((spec) => results.get(spec.id) as SpecResult);
}
