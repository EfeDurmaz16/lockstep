// The command table: every row loads, help names every command, and the built CLI keeps the
// dispatch rules (version, unknown command, spec shortcut, flag checks) as real child processes.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { COMMANDS } from "../src/commands/index.js";
import { findCommand } from "../src/commands/registry.js";
import { formatHelp } from "../src/help.js";

const CLI = resolve("dist/src/cli.js");
const VERSION = (JSON.parse(readFileSync(resolve("package.json"), "utf8")) as { version: string }).version;

function lockstep(args: string[], cwd = process.cwd()) {
  return spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: "utf8", env: { ...process.env, NO_COLOR: "1" } });
}

describe("command table", () => {
  it("has one row per name, and every row's module loads and exports run", async () => {
    const names = COMMANDS.flatMap((command) => [command.name, ...(command.aliases ?? [])]);
    expect(new Set(names).size).toBe(names.length);
    for (const command of COMMANDS) {
      const module = await command.load();
      expect(typeof module.run, command.name).toBe("function");
    }
  });

  it("help --all names every command that is not hidden, and every product command exists", () => {
    const all = formatHelp(undefined, true);
    for (const command of COMMANDS.filter((row) => !row.hidden)) {
      expect(all, command.name).toMatch(new RegExp(`\\n  ${command.name.replace(/[-]/g, "\\-")}( |\\n)`));
    }
    const product = formatHelp();
    const listed = [...product.matchAll(/\n  ([a-z][a-z-]+)(?= |\n)/g)].map((match) => match[1]!).filter((name) => name !== "lockstep");
    expect(listed.length).toBeGreaterThan(25);
    for (const name of listed) expect(findCommand(name), name).toBeDefined();
  });

  it("keeps lab instruments out of the shipped CLI", () => {
    for (const name of ["campaign", "dx-score", "compare-b", "polar-read", "patrol", "live", "bakeoff", "mcp-eval"]) {
      expect(findCommand(name), name).toBeUndefined();
    }
  });
});

describe("dispatch through the built CLI", () => {
  it("--version, -V and version print the package version and exit 0", () => {
    for (const flag of ["--version", "-V", "version"]) {
      const result = lockstep([flag]);
      expect(result.status, flag).toBe(0);
      expect(result.stdout).toBe(`lockstep ${VERSION}\n`);
    }
  });

  it("an unknown command exits 2 with help on stderr", () => {
    const result = lockstep(["nope"]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("unknown command nope");
    expect(result.stderr).toContain("lockstep <command>");
    expect(result.stdout).toBe("");
  });

  it("an unknown command with --help still exits 2 and names it on stderr", () => {
    const result = lockstep(["nope", "--help"]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("unknown command nope");
    expect(result.stdout).toBe("");
  });

  it("--version loads only the entry, the registry, the table and the package root", () => {
    const hook = join(mkdtempSync(join(tmpdir(), "lockstep-version-")), "count.mjs");
    writeFileSync(
      hook,
      [
        'import { registerHooks } from "node:module";',
        "const seen = new Set();",
        'registerHooks({ load(url, ctx, next) { if (url.includes("/dist/src/")) seen.add(url); return next(url, ctx); } });',
        'process.on("exit", () => process.stderr.write(`modules ${seen.size}\\n`));',
      ].join("\n"),
    );
    try {
      const result = spawnSync(process.execPath, ["--import", hook, CLI, "--version"], { encoding: "utf8" });
      expect(result.status).toBe(0);
      const count = Number(/modules (\d+)/.exec(result.stderr)?.[1]);
      expect(count).toBeGreaterThan(0);
      expect(count).toBeLessThanOrEqual(12);
    } finally {
      rmSync(join(hook, ".."), { recursive: true, force: true });
    }
  });

  it("a moved lab command is an unknown command", () => {
    const result = lockstep(["dx-score", "."]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("unknown command dx-score");
  });

  it("an unknown flag exits 2 on a legacy command and on a command with its own flag list", () => {
    const legacy = lockstep(["inspect", "examples/harbor/openapi.yaml", "--ot", "x"]);
    expect(legacy.status).toBe(2);
    expect(legacy.stderr).toContain("unknown flag --ot for inspect");
    const own = lockstep(["surface-manifest", "examples/harbor/openapi.yaml", "--skip-go-gate"]);
    expect(own.status).toBe(2);
    expect(own.stderr).toContain("unknown flag --skip-go-gate for surface-manifest");
  });

  it("a command runs through its row and keeps its exit code", () => {
    const inspect = lockstep(["inspect", "examples/harbor/openapi.yaml"]);
    expect(inspect.status).toBe(0);
    expect(inspect.stdout).toContain("12 operations");
    const manifest = lockstep(["surface-manifest", "examples/harbor/openapi.yaml"]);
    expect(manifest.status).toBe(0);
    expect((JSON.parse(manifest.stdout) as { schema: string }).schema).toBe("lockstep.surface/v2");
  });

  it("<command> --help prints that command's help and runs nothing", () => {
    const result = lockstep(["check", "--help"]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("lockstep check [spec]");
    expect(result.stdout).toContain("lockstep.check/v3");
  });

  // F1 kernel review: publish, artifact-proof, stats, ingest and the corpus-* commands had no help
  // page, so `<cmd> --help` and `help <cmd>` printed "unknown command" for a command that exists.
  it("every command in the table answers --help and help <cmd> with its own help, exit 0", () => {
    for (const command of COMMANDS) {
      if (command.flags === "own") continue;
      for (const args of [[command.name, "--help"], ["help", command.name]]) {
        const result = lockstep(args);
        expect(result.status, args.join(" ")).toBe(0);
        expect(result.stdout, args.join(" ")).not.toMatch(/^unknown command/);
        expect(result.stdout.length, args.join(" ")).toBeGreaterThan(0);
      }
    }
  }, 120_000);

  it("the spec shortcut runs `run` on a file argument", () => {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-shortcut-"));
    try {
      const result = lockstep([resolve("examples/widget/openapi.yaml")], dir);
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("API analyzed");
      expect(result.stdout).toMatch(/wrote \d+ files to .*lockstep-out\n$/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
