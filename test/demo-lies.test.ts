// `lockstep demo-lies` through its command function: a clean Widget kit passes check, and the kit
// generated with --python-lie is failed by check with a finding against the Python SDK. Real
// workers, real sockets; needs a built dist (the Node host) and uv (the Python host).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { run } from "../src/commands/demo-lies.js";
import { createRuntimeContext, type RuntimeContext } from "../src/runtime/context.js";
import type { Verdict } from "../src/verdict/types.js";
import { tempDir } from "./fixtures/targets/harness.js";

class Exit extends Error {
  constructor(readonly code: number) {
    super(`exit ${code}`);
  }
}

describe("lockstep demo-lies", () => {
  let temp: ReturnType<typeof tempDir>;
  let runtime: RuntimeContext;
  let out = "";
  beforeEach(() => {
    temp = tempDir("demo-lies");
    // The process environment, so the Python host finds uv; the cache is the temp dir.
    runtime = createRuntimeContext({ cwd: temp.dir, processEnv: process.env, cacheDir: join(temp.dir, "cache") });
    out = "";
    vi.spyOn(process, "cwd").mockReturnValue(temp.dir);
    vi.spyOn(process, "exit").mockImplementation((code) => {
      throw new Exit(Number(code ?? 0));
    });
    vi.spyOn(process.stdout, "write").mockImplementation(((chunk: string | Uint8Array, ...rest: unknown[]) => {
      out += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
      const done = rest.find((entry) => typeof entry === "function") as (() => void) | undefined;
      done?.();
      return true;
    }) as typeof process.stdout.write);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    temp.remove();
  });

  it("exits 0: the clean kit passes and the planted Python lie is a gating finding against sdk:python", async () => {
    const exit = await run({ command: "demo-lies", argv: [], stdout: process.stdout, stderr: process.stderr, runtime }).then(() => undefined, (error: unknown) => error);
    expect(exit, out).toBeInstanceOf(Exit);
    expect((exit as Exit).code, out).toBe(0);
    expect(out).toMatch(/clean run\n/);
    expect(out).toMatch(/python lie\n/);
    expect(out).toMatch(/detected the lie: LS-DEC-/);

    const report = JSON.parse(readFileSync(join(temp.dir, "generated/widget-lie/report.json"), "utf8")) as { clean: Verdict; dirty: Verdict };
    expect(report.clean.result).toBe("pass");
    expect(report.clean.gating).toEqual([]);
    expect(report.clean.run.subjects.map((subject) => subject.id).sort()).toEqual(["control", "python", "ts"]);
    expect(report.dirty.result).toBe("fail");
    const gating = report.dirty.findings.filter((finding) => report.dirty.gating.includes(finding.fingerprint));
    expect(gating.length).toBeGreaterThan(0);
    // The lie is in the Python client only: nothing gates against the TypeScript client of the same kit.
    expect(new Set(gating.map((finding) => finding.subject))).toEqual(new Set(["sdk:python"]));
    expect(gating.some((finding) => finding.operationKey === "GET /users/{id}" && /email/.test(finding.claim))).toBe(true);
    expect(existsSync(join(temp.dir, "generated/widget-good/sdk.py"))).toBe(true);
  }, 240_000);
});
