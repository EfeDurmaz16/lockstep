// check --report <file.html>: the access report of the run, as one static page.
// Toolchain test: a generated Harbor kit and the built wirekit hosts (dist).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as check from "../src/commands/check.js";
import { CHECK_FLAGS } from "../src/commands/index.js";
import { PLANTED_OPERATION, makeProjects, runCommand, type Projects, type Ran } from "./fixtures/selftest/command.js";

let projects: Projects;
let failing: Ran;
let html: string;

beforeAll(async () => {
  projects = await makeProjects("report");
  failing = await runCommand("check", check, ["--kit", "kit", "--subject", "ts", "--record", "run", "--report", "out/report.html"], projects.lying, projects.cache);
  html = readFileSync(join(projects.lying, "out", "report.html"), "utf8");
}, 300_000);

afterAll(() => projects?.remove());

describe("check --report", () => {
  it("is a flag of check that takes a file", () => {
    expect(CHECK_FLAGS.find((flag) => flag.name === "--report")).toMatchObject({ kind: "value" });
  });

  it("writes one HTML file, creating its folder, and says where; the exit code is the verdict's", () => {
    expect(failing.code).toBe(1);
    expect(failing.stdout).toMatch(/report written to .*out\/report\.html/);
    expect(html.startsWith("<!doctype html>")).toBe(true);
  });

  it("the page is static: no script, no link, no image, no handler, nothing loaded from anywhere", () => {
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/<(link|img|iframe|object|embed|video|audio|source|form|a)\b/i);
    expect(html).not.toMatch(/<[^>]*\s(src|href|srcset|action)\s*=/i);
    expect(html).not.toMatch(/@import|url\(/i);
    expect(html).not.toMatch(/\son[a-z]+\s*=\s*["']/i);
  });

  it("holds no remote URL outside quoted evidence", () => {
    const withoutQuoted = html.replace(/<pre class="q">[\s\S]*?<\/pre>/g, "");
    expect(withoutQuoted).not.toMatch(/https?:\/\//);
  });

  it("shows the run's failing finding, the spec as the user named it, and the exported test of the finding", () => {
    expect(html).toContain("LS-REQ-ROUTE");
    expect(html).toContain(PLANTED_OPERATION);
    expect(html).toContain("openapi.yaml");
    expect(html).toMatch(/\.test\.ts/);
    expect(html).not.toContain(String.fromCharCode(0x2014));
  });

  it("a passing run writes a report too, and exits 0", async () => {
    const passing = await runCommand("check", check, ["--kit", "kit", "--subject", "ts", "--report", "report.html", "--json"], projects.truth, projects.cache);
    expect(passing.code, passing.stderr).toBe(0);
    const page = readFileSync(join(projects.truth, "report.html"), "utf8");
    expect(page).not.toContain("LS-REQ-ROUTE");
    expect(page).not.toMatch(/<script/i);
    // --json prints the verdict alone on stdout: the report line would break a JSON reader.
    expect(() => passing.json()).not.toThrow();
  }, 120_000);

  it("--report with --plan writes nothing (nothing was run)", async () => {
    const planned = await runCommand("check", check, ["--kit", "kit", "--subject", "ts", "--plan", "--report", "plan.html"], projects.truth, projects.cache);
    expect(planned.code).toBe(0);
    expect(existsSync(join(projects.truth, "plan.html"))).toBe(false);
  }, 120_000);
});
