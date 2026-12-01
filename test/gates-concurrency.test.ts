// The order generate's kit gates run in (src/emit/gates.ts), with a recording Spawner: no toolchain runs. A command
// whose finding does not end the language (gofmt, go vet) runs beside the next command; a command whose failure
// ends it (go build) is waited for, and a red one still skips the rest.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { KitIdentity } from "../src/client/model.js";
import { runKitGates } from "../src/emit/gates.js";
import type { SpawnOptions, SpawnResult, Spawner } from "../src/runtime/spawn.js";

const kit = mkdtempSync(join(tmpdir(), "lockstep-gates-order-"));
mkdirSync(join(kit, "go"));
writeFileSync(join(kit, "go", "go.mod"), "module example.com/x\n\ngo 1.22\n");
afterAll(() => rmSync(kit, { recursive: true, force: true }));

/** A Spawner that answers each command after `ms` with the exit `exits` gives it, and records when each ran. */
function recording(exits: Record<string, number>, ms = 60) {
  const events: string[] = [];
  const options = new Map<string, SpawnOptions>();
  const spawn: Spawner = {
    which: (command) => `/usr/bin/${command}`,
    run(command, args, given) {
      const id = command === "gofmt" ? "gofmt" : command === "go" ? `go-${args[0]}` : "python";
      events.push(`start ${id}`);
      options.set(id, given);
      return new Promise<SpawnResult>((resolve) => setTimeout(() => {
        events.push(`end ${id}`);
        const exit = exits[id] ?? 0;
        resolve({ exit, signal: null, stdout: "", stderr: exit ? `${id} failed` : "", timedOut: false, outputCapped: false, ms, stdoutBytes: new Uint8Array(), aborted: false });
      }, ms));
    },
  };
  return { spawn, events, options };
}

const identity = {} as KitIdentity;

describe("the Go gate's command order", () => {
  it("runs gofmt and go vet beside go build, and reports them in the listed order", async () => {
    const { spawn, events } = recording({});
    const outcomes = await runKitGates(kit, identity, { level: "offline", spawn, targets: ["go"] });
    expect(outcomes.map((outcome) => [outcome.id, outcome.ok])).toEqual([["gofmt", true], ["go-vet", true], ["go-build", true]]);
    expect(events.slice(0, 3)).toEqual(["start gofmt", "start go-vet", "start go-build"]);
  });

  it("still builds after a red vet, and skips go test after a red build", async () => {
    const { spawn, events } = recording({ "go-vet": 1, "go-build": 1 });
    const outcomes = await runKitGates(kit, identity, { level: "full", spawn, targets: ["go"] });
    expect(outcomes.map((outcome) => [outcome.id, outcome.ok, outcome.skipped ?? ""])).toEqual([
      ["gofmt", true, ""], ["go-vet", false, ""], ["go-build", false, ""], ["go-test", true, "go-build failed"],
    ]);
    expect(events).not.toContain("start go-test");
  });

  it("runs every Go command below normal CPU priority, and Python's at normal priority", async () => {
    // The Go toolchain has about 0.1 s of slack on a small kit; at normal priority its compiles took CPU from the
    // checker processes while they loaded the compiler, and the typecheck is what ends last.
    const go = recording({});
    await runKitGates(kit, identity, { level: "full", spawn: go.spawn, targets: ["go"] });
    expect([...go.options.keys()]).toEqual(["gofmt", "go-vet", "go-build", "go-test"]);
    for (const [id, given] of go.options) expect([id, given.lowPriority]).toEqual([id, true]);

    const python = mkdtempSync(join(tmpdir(), "lockstep-gates-priority-py-"));
    mkdirSync(join(python, "src", "pkg"), { recursive: true });
    writeFileSync(join(python, "pyproject.toml"), "[project]\nname = \"pkg\"\n");
    writeFileSync(join(python, "src", "pkg", "__init__.py"), "thing = 1\n");
    try {
      const py = recording({});
      await runKitGates(python, { packages: { pyImport: "pkg" } } as KitIdentity, { level: "offline", spawn: py.spawn, targets: ["python"] });
      expect(py.options.get("python")?.lowPriority).toBeUndefined();
    } finally {
      rmSync(python, { recursive: true, force: true });
    }
  });

  it("waits for go build before go test", async () => {
    const { spawn, events } = recording({});
    await runKitGates(kit, identity, { level: "full", spawn, targets: ["go"] });
    expect(events.indexOf("start go-test")).toBeGreaterThan(events.indexOf("end go-build"));
  });
});

describe("the Python gate's command order", () => {
  const python = mkdtempSync(join(tmpdir(), "lockstep-gates-order-py-"));
  mkdirSync(join(python, "src", "pkg"), { recursive: true });
  writeFileSync(join(python, "pyproject.toml"), "[project]\nname = \"pkg\"\n");
  afterAll(() => rmSync(python, { recursive: true, force: true }));
  const pyIdentity = { packages: { pyImport: "pkg" } } as KitIdentity;

  it("starts py-compile beside the import check, and counts it only when the check is clean", async () => {
    writeFileSync(join(python, "src", "pkg", "__init__.py"), "from .missing import thing\n");
    const red = recording({});
    const outcomes = await runKitGates(python, pyIdentity, { level: "offline", spawn: red.spawn, targets: ["python"] });
    expect(outcomes.map((outcome) => [outcome.id, outcome.ok, outcome.skipped ?? ""])).toEqual([["py-links", false, ""], ["py-compile", true, "py-links failed"]]);
    expect(red.events[0]).toBe("start python");

    writeFileSync(join(python, "src", "pkg", "__init__.py"), "thing = 1\n");
    const clean = recording({ python: 1 });
    const again = await runKitGates(python, pyIdentity, { level: "offline", spawn: clean.spawn, targets: ["python"] });
    expect(again.map((outcome) => [outcome.id, outcome.ok])).toEqual([["py-links", true], ["py-compile", false]]);
  });
});
