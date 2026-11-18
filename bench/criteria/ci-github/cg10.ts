// ci-github/CG-10 (buyer-first, owner PR 1): `lockstep --version` prints the version and exits 0; an
// unknown command exits 2 and names it; every non-hidden command in the registry is in `help --all`.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { defineCriterion } from "../../core/criterion.js";
import type { EvidenceRef } from "../../core/types.js";
import { fakeTree } from "../architecture/support.js";
import { registryRows } from "../registry-rows.js";

export const cg10 = defineCriterion({
  id: "ci-github/CG-10",
  area: "ci-github",
  version: 1,
  owner: 1,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["tool", "fixture"],
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const evidence: EvidenceRef[] = [];
    const pkgPath = join(ctx.subject.root, "package.json");
    const version = existsSync(pkgPath) ? (JSON.parse(readFileSync(pkgPath, "utf8")) as { version?: string }).version : undefined;
    const printed = await ctx.tool.run("--version", [], { cwd: ctx.scratch, timeoutMs: 30_000 });
    evidence.push({ kind: "exit", summary: `lockstep --version: exit ${printed.exit}, "${printed.stdout.trim().slice(0, 60)}"` });
    const unknown = await ctx.tool.run("bench-no-such-command", [], { cwd: ctx.scratch, timeoutMs: 30_000 });
    evidence.push({ kind: "exit", summary: `lockstep bench-no-such-command: exit ${unknown.exit}, stderr names it: ${unknown.stderr.includes("bench-no-such-command")}` });
    const help = await ctx.tool.run("help", ["--all"], { cwd: ctx.scratch, timeoutMs: 30_000 });
    const rows = (registryRows(ctx.subject.root) ?? []).filter((row) => !row.hidden);
    const missing = rows.filter((row) => !new RegExp(`(^|\\s)${row.name.replace(/[-]/g, "\\-")}(\\s|$|,)`, "m").test(help.stdout)).map((row) => row.name);
    evidence.push({ kind: "exit", summary: `help --all: exit ${help.exit}; ${rows.length - missing.length} of ${rows.length} registry commands listed${missing.length ? ` (missing ${missing.slice(0, 6).join(", ")})` : ""}` });
    const failures: string[] = [];
    if (printed.exit !== 0 || !printed.stdout.trim() || (version && !printed.stdout.includes(version))) failures.push(`--version exits ${printed.exit} and prints "${printed.stdout.trim().slice(0, 40)}"${version ? ` (package.json says ${version})` : ""}`);
    if (unknown.exit !== 2 || !unknown.stderr.includes("bench-no-such-command")) failures.push(`an unknown command exits ${unknown.exit}${unknown.stderr.includes("bench-no-such-command") ? "" : " without naming it"}`);
    if (rows.length === 0) failures.push("no command registry rows found");
    if (missing.length) failures.push(`help --all misses ${missing.length} registry commands`);
    if (failures.length) return ctx.fail(failures.join("; "), evidence);
    return ctx.pass(`--version prints ${version ?? "the version"}, an unknown command exits 2 naming it, help --all lists all ${rows.length} commands`, evidence);
  },
  redFixtures: [
    {
      id: "version-unknown",
      describe: "--version is an unknown command (exit 2)",
      build: (fx) =>
        fakeTree(fx, "tree", {
          "package.json": JSON.stringify({ name: "lockstep", version: "0.2.0" }),
          "src/commands/index.ts": '  { name: "generate", group: "provider", load: lazy(() => import("./generate.js")) },\n',
          "tool/--version.json": JSON.stringify({ exit: 2, stderr: "unknown command --version\n" }),
          "tool/bench-no-such-command.json": JSON.stringify({ exit: 2, stderr: "unknown command bench-no-such-command\n" }),
          "tool/help.json": JSON.stringify({ exit: 0, stdout: "  generate   kit\n" }),
        }),
    },
  ],
});
