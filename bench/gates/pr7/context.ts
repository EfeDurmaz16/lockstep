// What the PR 7 gate scorers share (design-pr7.md 9.3): the build under test, the bench cache, one
// scratch dir per check, the gate kits (generated once per check, cached by content hash), memoized
// measurements two rows read, and the labels. The stick never imports what it measures: nothing here
// or in a scorer imports src/surfaces, src/kit-runtime, src/parity or src/examples.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { buildKit, ensureSpec, SpecNotPinned } from "../../core/kits.js";
import { dataPath, git } from "../../core/paths.js";
import { cliToolRunner, type ToolRunner } from "../../core/tools.js";
import { CannotScore, type MeasureLine, type OrgMeasure } from "../../truth/tools/org.js";
import type { GateFile } from "../check.js";

export interface Pr7Inputs {
  /** The worktree whose src, bench data and labels the rows read. */
  repoRoot: string;
  /** dist/src/cli.js of the build under test. */
  lockstepCli: string;
  /** BENCH_CACHE: kits, fetched specs, the conformance suite. */
  cacheDir: string;
  /** --kit: measure only these gate kits (a probe of the scorers, never a gate result: the note says so). */
  kits?: readonly string[];
  /** --kit-dir id=dir: an existing kit tree for a spec id instead of generating one. */
  kitDirs?: Readonly<Record<string, string>>;
  /** --run: a bench run result file for the rubric rows (default <cacheDir>/last-run.json). */
  runFile?: string;
  /** A spec file per spec id instead of the pinned one (bench's own tests and probes). */
  specFiles?: Readonly<Record<string, string>>;
  log?: (line: string) => void;
}

/** The parts of bench/data/gates/pr7.json beside the rows. */
export interface Pr7GateFile extends GateFile {
  kits: string[];
  installKits: string[];
  conformance: { repo: string; commit: string; version: string; requirements: string[] };
  labels: { safety: string; injection: string; toolText: string; aliases: string; safetySets?: string[] };
}

export type Pr7Scorer = (ctx: Pr7Context) => Promise<OrgMeasure>;

/** A gate kit: its dir, or why it could not be generated (a failed generate is not met, never cannot-run). */
export interface KitHandle {
  specId: string;
  dir: string;
  ok: boolean;
  why?: string;
}

export class Pr7Context {
  private toolMemo?: ToolRunner;
  private scratchRoot?: string;
  private readonly kitMemo = new Map<string, Promise<KitHandle>>();
  private readonly memo = new Map<string, Promise<unknown>>();

  constructor(
    readonly inputs: Pr7Inputs,
    readonly gate: Pr7GateFile,
  ) {}

  log(line: string): void {
    this.inputs.log?.(line);
  }

  /** The build under test as a ToolRunner; cannot-run when it is not built. */
  tool(): ToolRunner {
    if (!existsSync(this.inputs.lockstepCli)) throw new CannotScore(`no build at ${this.inputs.lockstepCli} (pnpm build)`);
    this.toolMemo ??= cliToolRunner(this.inputs.lockstepCli, { cwd: this.scratch("cwd") });
    return this.toolMemo;
  }

  /** A fresh dir under this check's scratch root (inside the bench cache, removed by dispose). */
  scratch(name: string): string {
    if (!this.scratchRoot) {
      mkdirSync(join(this.inputs.cacheDir, "gates-pr7"), { recursive: true });
      this.scratchRoot = mkdtempSync(join(this.inputs.cacheDir, "gates-pr7", "run-"));
    }
    return mkdtempSync(join(this.scratchRoot, `${name.replace(/[^\w.-]/g, "_")}-`));
  }

  /** Environment for a child: its own TMPDIR inside the scratch, never the shared system temp dir. */
  childEnv(dir: string): Record<string, string> {
    const tmp = join(dir, ".tmp");
    mkdirSync(tmp, { recursive: true });
    return { TMPDIR: tmp };
  }

  /** One value per key for the whole check (a measurement two rows read). */
  once<T>(key: string, compute: () => Promise<T>): Promise<T> {
    let value = this.memo.get(key) as Promise<T> | undefined;
    if (!value) {
      value = compute();
      this.memo.set(key, value);
    }
    return value;
  }

  /** The gate kits this check measures, in the gate file's order. */
  gateKits(list: readonly string[] = this.gate.kits): string[] {
    if (!this.inputs.kits?.length) return [...list];
    const kits = list.filter((id) => this.inputs.kits!.includes(id));
    if (!kits.length) throw new CannotScore(`--kit ${this.inputs.kits.join(",")} names none of this row's kits (${list.join(", ")})`);
    return kits;
  }

  /** One kit of the row: cannot-run when --kit leaves it out. */
  oneKit(specId: string): string {
    if (this.inputs.kits?.length && !this.inputs.kits.includes(specId)) throw new CannotScore(`this row measures the ${specId} kit, which --kit leaves out`);
    return specId;
  }

  /** The note every row prints when --kit narrowed the kits. */
  subsetNotes(): string[] {
    return this.inputs.kits?.length ? [`SUBSET RUN on ${this.inputs.kits.join(", ")}: a probe of the scorer, not a gate result`] : [];
  }

  /** The kit of a spec: a --kit-dir tree, or generated by the build under test (cached by content hash). */
  kit(specId: string): Promise<KitHandle> {
    let kit = this.kitMemo.get(specId);
    if (!kit) {
      kit = (async (): Promise<KitHandle> => {
        const given = this.inputs.kitDirs?.[specId];
        if (given) {
          const dir = isAbsolute(given) ? given : resolve(this.inputs.repoRoot, given);
          if (!existsSync(dir)) throw new CannotScore(`--kit-dir ${specId}=${given}: no such dir`);
          return { specId, dir, ok: true };
        }
        this.tool();
        this.log(`kit ${specId}`);
        try {
          const built = await buildKit({ specId, lockstepCli: this.inputs.lockstepCli }, this.inputs.cacheDir, this.inputs.repoRoot);
          return built.exit === 0 ? { specId, dir: built.dir, ok: true } : { specId, dir: built.dir, ok: false, why: `generate exited ${built.exit}: ${built.stderrTail.split("\n").filter(Boolean).slice(-2).join(" ")}` };
        } catch (error) {
          if (error instanceof SpecNotPinned) throw new CannotScore(`spec ${specId}: ${error.message}`);
          throw error;
        }
      })();
      this.kitMemo.set(specId, kit);
    }
    return kit;
  }

  /** The pinned spec file of a gate kit (fetched into the bench cache once). */
  async spec(specId: string): Promise<string> {
    const given = this.inputs.specFiles?.[specId];
    if (given) return given;
    try {
      return await ensureSpec(specId, this.inputs.cacheDir, this.inputs.repoRoot);
    } catch (error) {
      if (error instanceof SpecNotPinned) throw new CannotScore(`spec ${specId}: ${error.message}`);
      throw new CannotScore(`spec ${specId} could not be fetched: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** A label file under bench/data; cannot-run when it is not committed yet or has another schema. */
  label<T>(relative: string, schema: string): T {
    const path = dataPath(relative, this.inputs.repoRoot);
    if (!existsSync(path)) throw new CannotScore(`not measured: no label file bench/data/${relative} yet`);
    const json = JSON.parse(readFileSync(path, "utf8")) as { schema?: string };
    if (json.schema !== schema) throw new CannotScore(`bench/data/${relative} is not a ${schema} file`);
    return json as T;
  }

  head(): string {
    return git(["rev-parse", "HEAD"], this.inputs.repoRoot).stdout.trim();
  }

  dispose(): void {
    if (this.scratchRoot) rmSync(this.scratchRoot, { recursive: true, force: true });
  }
}

/** A line for a kit whose generate failed: the row is NaN, never met. */
export function failedKitLine(kit: KitHandle): MeasureLine {
  return { key: kit.specId, n: 0, detail: `generate failed (${kit.why ?? "no reason"}): not met` };
}
