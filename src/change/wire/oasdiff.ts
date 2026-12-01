/**
 * Runs the pinned oasdiff binary on two documents. The child is started through runtime.spawn (no
 * shell, its own process group, a timeout and an output cap). Exit 0 with a JSON array is the only
 * success: an engine that crashed is never replaced by the native differ in silence.
 */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { RuntimeContext } from "../../runtime/context.js";
import type { ResolvedEngine } from "./engine.js";

export interface OasdiffSourcePos {
  file: string;
  line: number;
  column: number;
}

export interface OasdiffRow {
  id: string;
  text: string;
  level: 1 | 2 | 3;
  operation?: string;
  operationId?: string;
  path?: string;
  section?: string;
  comment?: string;
  fingerprint?: string;
  sharedSchema?: { name?: string; properties?: string[]; count?: number; cyclic?: boolean };
  baseSource?: OasdiffSourcePos;
  revisionSource?: OasdiffSourcePos;
}

export class EngineFailed extends Error {
  readonly exit: number | null;
  readonly stderrTail: string;
  constructor(message: string, exit: number | null, stderrTail: string) {
    super(message);
    this.name = "EngineFailed";
    this.exit = exit;
    this.stderrTail = stderrTail;
  }
}

export const OASDIFF_TIMEOUT_MS = 120_000;
export const OASDIFF_OUTPUT_CAP_BYTES = 128 * 1024 * 1024;

/** A file name oasdiff is given: the base name only, safe characters, never empty. */
function safeName(name: string, fallback: string): string {
  const base = name.split(/[\\/]/).pop() ?? "";
  const clean = base.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+/, "");
  return clean || fallback;
}

function tail(text: string): string {
  const lines = text.trimEnd().split("\n");
  return lines.slice(-12).join("\n").slice(-2000);
}

/** A row as oasdiff writes it, checked field by field. Throws on a row that is not one. */
export function parseOasdiffRows(stdout: string): OasdiffRow[] {
  const parsed: unknown = JSON.parse(stdout);
  if (!Array.isArray(parsed)) throw new Error("oasdiff output is not a JSON array");
  return parsed.map((value, index) => {
    if (!value || typeof value !== "object") throw new Error(`oasdiff row ${index} is not an object`);
    const row = value as Record<string, unknown>;
    if (typeof row.id !== "string" || typeof row.text !== "string") throw new Error(`oasdiff row ${index} has no id or text`);
    if (row.level !== 1 && row.level !== 2 && row.level !== 3) throw new Error(`oasdiff row ${index} has level ${String(row.level)}`);
    return row as unknown as OasdiffRow;
  });
}

export async function runOasdiff(
  engine: Extract<ResolvedEngine, { kind: "oasdiff" }>,
  base: { text: string; name: string },
  head: { text: string; name: string },
  runtime: RuntimeContext,
): Promise<OasdiffRow[]> {
  const dir = runtime.workspace.scratch("oasdiff");
  try {
    const baseFile = join("base", safeName(base.name, "base.yaml"));
    const headFile = join("head", safeName(head.name, "head.yaml"));
    mkdirSync(join(dir, "base"), { recursive: true });
    mkdirSync(join(dir, "head"), { recursive: true });
    writeFileSync(join(dir, baseFile), base.text);
    writeFileSync(join(dir, headFile), head.text);
    const result = await runtime.spawn.run(engine.path, ["changelog", baseFile, headFile, "-f", "json", "--flatten-allof"], {
      cwd: dir,
      timeoutMs: OASDIFF_TIMEOUT_MS,
      outputCapBytes: OASDIFF_OUTPUT_CAP_BYTES,
    });
    if (result.timedOut) throw new EngineFailed(`oasdiff ${engine.info.version} did not finish in ${OASDIFF_TIMEOUT_MS / 1000} s`, result.exit, tail(result.stderr));
    if (result.outputCapped) throw new EngineFailed(`oasdiff ${engine.info.version} wrote more than ${OASDIFF_OUTPUT_CAP_BYTES} bytes`, result.exit, tail(result.stderr));
    if (result.exit !== 0) throw new EngineFailed(`oasdiff ${engine.info.version} exited ${result.exit ?? `on signal ${result.signal}`}`, result.exit, tail(result.stderr));
    try {
      return parseOasdiffRows(result.stdout);
    } catch (error) {
      throw new EngineFailed(`oasdiff ${engine.info.version} output is not a changelog: ${error instanceof Error ? error.message : String(error)}`, result.exit, tail(result.stderr));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
