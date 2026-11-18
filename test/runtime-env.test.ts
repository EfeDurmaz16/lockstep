import { describe, expect, it } from "vitest";
import { ENV_ALLOW, ENV_HARDENING, ENV_NEVER, buildEnvView, isNeverEnvName, parseEnvFile } from "../src/runtime/env.js";

describe("runtime env view", () => {
  it("keeps allowlisted names and prefixes and drops the rest", () => {
    const view = buildEnvView({
      processEnv: { PATH: "/usr/bin", HOME: "/home/a", LC_ALL: "C", LOCKSTEP_TOKEN: "t0", AWS_SECRET_ACCESS_KEY: "aws", RANDOM_THING: "x", UNSET: undefined },
    });
    expect(view.names()).toEqual(["HOME", "LC_ALL", "LOCKSTEP_TOKEN", "PATH"]);
    expect(view.get("AWS_SECRET_ACCESS_KEY")).toBeUndefined();
    expect(view.has("RANDOM_THING")).toBe(false);
    expect(view.dropped()).toEqual(["AWS_SECRET_ACCESS_KEY", "RANDOM_THING"]);
    expect(view.source("PATH")).toBe("process");
  });

  it("lets ENV_NEVER win over --pass-env, project names and the env file", () => {
    const view = buildEnvView({
      processEnv: { NODE_OPTIONS: "--require /tmp/evil.js", DYLD_INSERT_LIBRARIES: "/tmp/x.dylib", PYTHONPATH: "/tmp/py" },
      envFile: { NODE_OPTIONS: "--inspect", GIT_CONFIG_GLOBAL: "/tmp/cfg" },
      passEnv: ["NODE_OPTIONS", "PYTHONPATH"],
      projectNames: ["DYLD_INSERT_LIBRARIES"],
    });
    for (const name of ["NODE_OPTIONS", "DYLD_INSERT_LIBRARIES", "PYTHONPATH", "GIT_CONFIG_GLOBAL"]) {
      expect(view.get(name)).toBeUndefined();
      expect(view.dropped()).toContain(name);
    }
    expect(view.names()).toEqual([]);
  });

  it("lets a process value win over a file value and names where each value came from", () => {
    const view = buildEnvView({
      processEnv: { LOCKSTEP_TOKEN: "from-process", MY_KEY: "proc-key" },
      envFile: { LOCKSTEP_TOKEN: "from-file", LOCKSTEP_BASE: "file-base", OTHER_KEY: "nope" },
      passEnv: ["MY_KEY"],
      projectNames: ["PROJECT_TOKEN"],
    });
    expect(view.get("LOCKSTEP_TOKEN")).toBe("from-process");
    expect(view.source("LOCKSTEP_TOKEN")).toBe("process");
    expect(view.get("LOCKSTEP_BASE")).toBe("file-base");
    expect(view.source("LOCKSTEP_BASE")).toBe("env-file");
    expect(view.get("MY_KEY")).toBe("proc-key");
    expect(view.source("MY_KEY")).toBe("pass-env");
    expect(view.get("OTHER_KEY")).toBeUndefined();
    expect(view.dropped()).toEqual(["OTHER_KEY"]);
    const withProject = buildEnvView({ processEnv: {}, envFile: { PROJECT_TOKEN: "p" }, projectNames: ["PROJECT_TOKEN"] });
    expect(withProject.get("PROJECT_TOKEN")).toBe("p");
    expect(withProject.source("PROJECT_TOKEN")).toBe("project");
  });

  it("gives a child only the base set plus the names it asks for", () => {
    const processEnv: Record<string, string> = { GOPATH: "/go", GITHUB_TOKEN: "ghp_x", LC_CTYPE: "UTF-8", NODE_OPTIONS: "--require x", SECRET: "s" };
    for (const name of ENV_ALLOW) processEnv[name] ??= `v-${name}`;
    const view = buildEnvView({ processEnv });
    const child = view.forChild(["GOPATH"]);
    const base = new Set(["PATH", "HOME", "TMPDIR", "LANG", "GOPATH"]);
    for (const name of Object.keys(child)) expect(base.has(name) || name.startsWith("LC_")).toBe(true);
    expect(child.GOPATH).toBe("/go");
    expect(child.LC_CTYPE).toBe("UTF-8");
    expect(child.GITHUB_TOKEN).toBeUndefined();
    expect(child.NODE_OPTIONS).toBeUndefined();
    const extra = view.forChild([], { HOME: "/scratch", GIT_TERMINAL_PROMPT: "0", LANG: null });
    expect(extra.HOME).toBe("/scratch");
    expect(extra.GIT_TERMINAL_PROMPT).toBe("0");
    expect("LANG" in extra).toBe(false);
  });

  it("throws when a caller asks a child to carry an ENV_NEVER name", () => {
    const view = buildEnvView({ processEnv: { PATH: "/bin" } });
    expect(() => view.forChild(["NODE_OPTIONS"])).toThrow(/^refused: NODE_OPTIONS/);
    expect(() => view.forChild([], { PYTHONPATH: "/tmp" })).toThrow(/^refused: PYTHONPATH/);
    expect(() => view.forChild([], { GIT_CONFIG_GLOBAL: "/tmp/evil" })).toThrow(/refused/);
    // The fixed hardening values Lockstep sets itself are the one exception, with exactly their value.
    expect(view.forChild([], { ...ENV_HARDENING })).toMatchObject(ENV_HARDENING);
    expect(view.forChild([], { NODE_OPTIONS: null })).toEqual({ PATH: "/bin" });
  });

  it("parses an env file without promoting a bare token and refuses the injection names", () => {
    const result = parseEnvFile([
      "# a comment",
      "",
      "LOCKSTEP_TOKEN=abc123",
      "export LOCKSTEP_BASE = \"https://api.example.com\" # trailing",
      "QUOTED='single quoted # not a comment'",
      "PLAIN=value # comment",
      "polar_oat_baretokenvalue1234",
      "NODE_OPTIONS=--require /tmp/evil.js",
      "DYLD_INSERT_LIBRARIES=/tmp/x",
      "1BAD=x",
    ].join("\n"));
    expect(result.values).toEqual({
      LOCKSTEP_TOKEN: "abc123",
      LOCKSTEP_BASE: "https://api.example.com",
      QUOTED: "single quoted # not a comment",
      PLAIN: "value",
    });
    expect(result.refused).toEqual([
      { name: "line 7", why: "malformed" },
      { name: "NODE_OPTIONS", why: "never" },
      { name: "DYLD_INSERT_LIBRARIES", why: "never" },
      { name: "line 10", why: "malformed" },
    ]);
    expect(JSON.stringify(result)).not.toContain("polar_oat_baretokenvalue1234");
  });

  it("matches ENV_NEVER entries by exact name and by prefix", () => {
    expect(ENV_NEVER).toContain("NODE_OPTIONS");
    expect(isNeverEnvName("GIT_CONFIG_COUNT")).toBe(true);
    expect(isNeverEnvName("npm_config_registry")).toBe(true);
    expect(isNeverEnvName("UV_INDEX_URL")).toBe(true);
    expect(isNeverEnvName("GIT_TERMINAL_PROMPT")).toBe(false);
    expect(isNeverEnvName("UV_CACHE_DIR")).toBe(false);
  });
});
