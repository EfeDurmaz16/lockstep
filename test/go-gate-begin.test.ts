// generate begins the Go gate before it typechecks the kit and reads it after (src/go/gate.ts beginGoGate), so
// the Go toolchain runs in its own processes while this one is busy. The gate was 0.85 s of a 1.9 s generate
// on petstore, run after the typecheck. The result must be the one runGoGate gives.
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { beginGoGate, goToolchain, runGoGate } from "../src/go/gate.js";

const GO_MOD = "module example.com/gate\n\ngo 1.21\n";
const CLEAN = 'package gate\n\n// Double returns twice n.\nfunc Double(n int) int {\n\treturn 2 * n\n}\n';
/** A test that takes a while, so the gate's time is the test's and not the noise around it. */
const SLOW_TEST = 'package gate\n\nimport (\n\t"testing"\n\t"time"\n)\n\nfunc TestDouble(t *testing.T) {\n\ttime.Sleep(700 * time.Millisecond)\n\tif Double(2) != 4 {\n\t\tt.Fatal("Double(2) is not 4")\n\t}\n}\n';

function moduleOf(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-go-gate-"));
  mkdirSync(dir, { recursive: true });
  for (const [name, text] of Object.entries({ "go.mod": GO_MOD, ...files })) writeFileSync(join(dir, name), text);
  return dir;
}

/** Holds this thread without returning to the event loop, as the kit's typecheck does. */
function block(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

const hasGo = goToolchain() !== null;

describe.skipIf(!hasGo)("a Go gate begun early", () => {
  it("gives the result runGoGate gives: clean, not gofmt clean, a red vet, a red build", async () => {
    const modules = {
      clean: moduleOf({ "gate.go": CLEAN, "gate_test.go": SLOW_TEST.replace("700", "1") }),
      unformatted: moduleOf({ "gate.go": CLEAN.replace("\treturn", "      return") }),
      // vet reports it and the gate goes on: build is clean, and go test runs the same vet check and is red.
      vet: moduleOf({ "gate.go": `${CLEAN}\n// Say formats nothing.\nfunc Say() string {\n\treturn fmt.Sprintf("%d", "text")\n}\n`.replace("package gate\n", 'package gate\n\nimport "fmt"\n') }),
      // A red build ends the gate: the test step is not reported.
      build: moduleOf({ "gate.go": CLEAN.replace("2 * n", "2 * missing"), "gate_test.go": SLOW_TEST.replace("700", "1") }),
    };
    for (const [name, dir] of Object.entries(modules)) {
      const sequential = runGoGate(dir);
      expect(await beginGoGate(dir).finish(), name).toEqual(sequential);
      expect(await beginGoGate(dir, { concurrentBytes: 0 }).finish(), name).toEqual(sequential);
    }
    const names = (dir: string) => { const result = runGoGate(dir); return result.status === "skipped" ? [] : result.steps.map((step) => `${step.name}:${step.ok}`); };
    expect(names(modules.clean)).toEqual(["gofmt:true", "vet:true", "build:true", "test:true"]);
    expect(names(modules.unformatted).slice(0, 1)).toEqual(["gofmt:false"]);
    expect(names(modules.vet)).toEqual(["gofmt:true", "vet:false", "build:true", "test:false"]);
    expect(names(modules.build)).toEqual(["gofmt:true", "vet:false", "build:false"]);
    expect(await beginGoGate(join(modules.clean, "none")).finish()).toEqual(runGoGate(join(modules.clean, "none")));
  }, 240_000);

  it("runs every command while the caller holds the thread, and a large module only when it is read", async () => {
    const dir = moduleOf({ "gate.go": CLEAN, "gate_test.go": SLOW_TEST });
    runGoGate(dir); // fill Go's build cache, so the timings below are the commands and not a first compile
    let start = performance.now();
    expect(runGoGate(dir).status).toBe("clean");
    const sequential = performance.now() - start;
    expect(sequential).toBeGreaterThan(700);

    // Begun, then the thread is held for three times the gate's time (room for a busy machine): all four
    // commands ran in that time, though none of them could report back to this thread, so reading the gate
    // afterwards costs almost nothing.
    const early = beginGoGate(dir);
    block(sequential * 3);
    start = performance.now();
    expect((await early.finish()).status).toBe("clean");
    expect(performance.now() - start).toBeLessThan(sequential / 2);

    // A module over the size limit is not begun early: its commands run when the gate is read.
    const late = beginGoGate(dir, { concurrentBytes: 0 });
    block(sequential);
    start = performance.now();
    expect((await late.finish()).status).toBe("clean");
    expect(performance.now() - start).toBeGreaterThan(sequential / 2);
  }, 240_000);
});
