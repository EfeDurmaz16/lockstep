// PR 7 gate scorers that read files and the fake build's output (design-pr7.md 9.3): each scorer is
// met on one fake, not met on another, and cannot run when its input is missing.
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { cliValues, codeValues, curlValues } from "../gates/pr7/examples.js";
import { fencesOf } from "../gates/pr7/docs.js";
import { shellWords, snippetOf } from "../gates/pr7/kit.js";
import { exclusionProblem, readExclusions } from "../gates/pr7/parity.js";
import { isPathActionVerb } from "../gates/pr7/surface.js";
import { kitCopyFilter } from "../gates/pr7/agent.js";
import { shownMarker } from "../gates/pr7/cli-behavior.js";
import { argumentPath } from "../gates/pr7/mcp.js";
import { cleanup, dataRoot, FIXTURES, inputs, kitCopy, readJson, REPO, SPEC, status, temp, writeJson } from "./fixtures/gates-pr7/support.js";

afterAll(cleanup);

const HEAD = execFileSync("git", ["rev-parse", "HEAD"], { cwd: REPO, encoding: "utf8" }).trim();
const GATE_KITS = ["github", "adyen-checkout", "hetzner-cloud", "resend"];

describe("G7-20 runtime in strings", () => {
  const literal = (lines: number, body: string): string => `export const RUNTIME = String.raw\`\n${Array.from({ length: lines }, (_, index) => (index === 0 ? body : `// line ${index}`)).join("\n")}\n\`;\n`;

  it("counts only long literals that hold CLI or MCP runtime", async () => {
    const root = dataRoot({}, (dir) => {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "cli.ts"), literal(250, "const args = process.argv.slice(2); process.exitCode = 1;"));
      writeFileSync(join(dir, "src", "mcp.ts"), literal(220, 'if (message.method === "tools/list") reply();'));
      writeFileSync(join(dir, "src", "host.py.ts"), literal(400, "import sys; sys.argv"));
      writeFileSync(join(dir, "src", "short.ts"), literal(150, "process.argv; process.exit(0)"));
    });
    const result = await status("G7-20", inputs(undefined, { repoRoot: root }));
    expect(result).toMatchObject({ status: "not-met", value: 470 });
  });

  it("is met when no such literal is left", async () => {
    const root = dataRoot({}, (dir) => {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "cli.ts"), "export function main(argv: string[]): number {\n  return argv.length;\n}\n");
    });
    expect(await status("G7-20", inputs(undefined, { repoRoot: root }))).toMatchObject({ status: "met", value: 0 });
  });

  it("cannot run without a src dir", async () => {
    expect((await status("G7-20", inputs(undefined, { repoRoot: dataRoot({}) }))).status).toBe("cannot-run");
  });
});

describe("G7-R1 to G7-R4 owned rubric rows", () => {
  const owned = (area: string): Array<{ id: string; buyerFirst: boolean }> => readJson<{ rows: Array<{ id: string; owner: number; buyerFirst: boolean }> }>(join(REPO, "bench", "data", "rubrics", `${area}.json`)).rows.filter((entry) => entry.owner === 7);
  const runFile = (status: (id: string, kit: string) => string, kits = GATE_KITS, commit = HEAD): string => {
    const path = join(temp("run"), "run.json");
    const verdicts = kits.flatMap((kit) => ["cli", "mcp", "docs"].flatMap((area) => owned(area).map((entry) => ({ criterion: entry.id, subject: `kit:${kit}`, status: status(entry.id, kit) }))));
    writeJson(path, { commit, dirty: false, tier: "merge", verdicts, subjects: kits.map((kit) => ({ id: `kit:${kit}`, specId: kit, kind: "kit" })) });
    return path;
  };

  it("is met when every owned row passes on every gate kit", async () => {
    const run = runFile(() => "pass");
    for (const id of ["G7-R1", "G7-R2", "G7-R3", "G7-R4"]) expect((await status(id, inputs(undefined, { runFile: run }))).status).toBe("met");
  });

  it("takes the worst kit, and a buyer-first row that fails there is not met", async () => {
    const cli = owned("cli");
    const failing = new Set(cli.slice(0, 5).map((entry) => entry.id));
    const buyer = cli.find((entry) => entry.buyerFirst)!.id;
    const run = runFile((id, kit) => (kit === "hetzner-cloud" && (failing.has(id) || id === buyer) ? "partial" : "pass"));
    const r1 = await status("G7-R1", inputs(undefined, { runFile: run }));
    expect(r1.status).toBe("not-met");
    expect(r1.value).toBeLessThan(40);
    expect((await status("G7-R2", inputs(undefined, { runFile: run }))).status).toBe("met");
    expect((await status("G7-R4", inputs(undefined, { runFile: run }))).status).toBe("not-met");
  });

  it("cannot run with no run file, a missing kit or another commit", async () => {
    expect((await status("G7-R1", inputs(undefined, { runFile: join(temp("none"), "run.json") }))).status).toBe("cannot-run");
    expect((await status("G7-R2", inputs(undefined, { runFile: runFile(() => "pass", ["github", "resend"]) }))).status).toBe("cannot-run");
    expect((await status("G7-R3", inputs(undefined, { runFile: runFile(() => "pass", GATE_KITS, "0".repeat(40)) }))).status).toBe("cannot-run");
  });
});

describe("G7-16 perf budgets due at PR 7", () => {
  const cache = (ratio: number | undefined, commit = HEAD): string => {
    const dir = temp("perf");
    if (ratio !== undefined) writeJson(join(dir, "last-perf.json"), [{ budget: "generate-github", commit, headVsAnchor: { ratio, low: ratio - 0.05, high: ratio + 0.05, within: ratio <= 1.15, due: true }, note: "test" }]);
    return dir;
  };

  it("is met within 1.15 times the anchor and not met above it", async () => {
    expect(await status("G7-16", inputs(undefined, { cacheDir: cache(1.1) }))).toMatchObject({ status: "met", value: 1.1 });
    expect(await status("G7-16", inputs(undefined, { cacheDir: cache(1.4) }))).toMatchObject({ status: "not-met", value: 1.4 });
  });

  it("cannot run without a recorded run of this head", async () => {
    expect((await status("G7-16", inputs(undefined, { cacheDir: cache(undefined) }))).status).toBe("cannot-run");
    expect((await status("G7-16", inputs(undefined, { cacheDir: cache(1.0, "f".repeat(40)) }))).status).toBe("cannot-run");
  });
});

describe("G7-15 Stripe generate", () => {
  const spec = (extra: Record<string, unknown>): string => {
    const path = join(temp("spec"), "stripe.json");
    writeJson(path, { ...readJson<Record<string, unknown>>(SPEC), ...extra });
    return path;
  };
  const withSpec = (path: string) => inputs(undefined, { specFiles: { stripe: path } });

  it("is met when the generate is small and writes each MCP file once", async () => {
    const given = withSpec(spec({}));
    expect((await status("G7-15.rss", given)).status).toBe("met");
    expect(await status("G7-15.twice", given)).toMatchObject({ status: "met", value: 0 });
  });

  it("is not met when an MCP file is written twice or the generate fails", async () => {
    expect(await status("G7-15.twice", withSpec(spec({ "x-fake-big": true })))).toMatchObject({ status: "not-met", value: 1 });
    expect((await status("G7-15.rss", withSpec(spec({ "x-fake-fail": true })))).status).toBe("not-met");
  });

  it("cannot run without a build", async () => {
    expect((await status("G7-15.rss", inputs(undefined, { lockstepCli: join(temp("nobuild"), "cli.js") }))).status).toBe("cannot-run");
  });
});

describe("G7-09 and G7-10 GitHub CLI verbs", () => {
  const withCommands = (commands: Array<{ key: string; path: string[] }>) =>
    kitCopy(undefined, (dir) => writeJson(join(dir, "cli-surface.json"), { commands: commands.map((command) => ({ ...command, aliases: [], positionals: [], flags: [], safety: "read" })) }));

  it("is met on standard verbs and one-word path actions", async () => {
    const kit = kitCopy();
    expect(await status("G7-09", inputs(kit))).toMatchObject({ status: "met", value: 1 });
    expect(await status("G7-10", inputs(kit))).toMatchObject({ status: "met", value: 0 });
  });

  it("is not met on long verbs", async () => {
    const long = Array.from({ length: 21 }, (_, index) => ({ key: `POST /orgs/{org}/things${index}`, path: ["orgs", `create-or-update-thing-${index}-for-org`] }));
    const kit = withCommands([{ key: "GET /widgets", path: ["widgets", "list"] }, ...long]);
    expect((await status("G7-09", inputs(kit))).status).toBe("not-met");
    expect(await status("G7-10", inputs(kit))).toMatchObject({ status: "not-met", value: 21 });
  });

  it("cannot run without cli-surface.json", async () => {
    const kit = kitCopy(undefined, (dir) => rmSync(join(dir, "cli-surface.json")));
    expect((await status("G7-09", inputs(kit))).status).toBe("cannot-run");
    expect((await status("G7-10", inputs(kit))).status).toBe("cannot-run");
  });

  it("reads a path action from the route", () => {
    expect(isPathActionVerb("cancel", "POST /payments/{id}/cancels")).toBe(true);
    expect(isPathActionVerb("lock", "PUT /repos/{owner}/{repo}/issues/{issue_number}/lock")).toBe(true);
    expect(isPathActionVerb("cancel", "POST /payments/cancels")).toBe(false);
    expect(isPathActionVerb("lock-reason", "PUT /x/{id}/lock_reason")).toBe(false);
  });
});

describe("G7-14 GitHub MCP size", () => {
  it("is met under 3 MB and not met above", async () => {
    expect((await status("G7-14", inputs(kitCopy()))).status).toBe("met");
    const big = kitCopy(undefined, (dir) => writeFileSync(join(dir, "agent", "table", "repos.json"), JSON.stringify({ operations: [], pad: "x".repeat(3_200_000) })));
    expect((await status("G7-14", inputs(big))).status).toBe("not-met");
  });

  it("cannot run without the table", async () => {
    expect((await status("G7-14", inputs(kitCopy(undefined, (dir) => rmSync(join(dir, "agent", "table"), { recursive: true }))))).status).toBe("cannot-run");
  });
});

describe("G7-04 example values", () => {
  it("is met when every surface prints the same values", async () => {
    expect(await status("G7-04", inputs(kitCopy()))).toMatchObject({ status: "met", value: 0 });
  });

  it("counts the operation whose CLI line prints another value", async () => {
    const kit = kitCopy(undefined, (dir) => {
      const path = join(dir, "examples", "cli", "widgets.sh");
      writeFileSync(path, readFileSync(path, "utf8").replace("--per-page 25", "--per-page 30"));
    });
    expect(await status("G7-04", inputs(kit, { kits: ["github"] }))).toMatchObject({ status: "not-met", value: 1 });
  });

  it("cannot run without the catalog", async () => {
    expect((await status("G7-04", inputs(kitCopy(undefined, (dir) => rmSync(join(dir, "examples", "catalog.yaml")))))).status).toBe("cannot-run");
  });

  it("reads values and leaves keys, flags and auth out", () => {
    expect(codeValues('client.x.create({ "content-type": "a/b", amount: 250, name: "Ada" }) // 99', "ts").sort()).toEqual(["250", "Ada", "a/b"].sort());
    expect(codeValues("client.x.create(amount=250, meta={'k': 'v'})  # 7", "python").sort()).toEqual(["250", "v"]);
    expect(cliValues(["widgets", "refund", "wid_1", "--amount", "250", "--yes", "--data", '{"note":{"text":"hi"}}'], { key: "POST /widgets/{id}/refunds", path: ["widgets", "refund"] }).sort()).toEqual(["250", "hi", "wid_1"]);
    expect(curlValues(shellWords(`curl -X POST "$BASE/v1/widgets/wid_1/refunds?x=2" -H "Authorization: Bearer $K" -H "Idempotency-Key: k1" -d '{"amount":250}'`)!, "POST /v1/widgets/{id}/refunds").sort()).toEqual(["2", "250", "k1", "wid_1"]);
  });
});

describe("G7-05 fences", () => {
  it("is met when every fence is an include or a checked static kind", async () => {
    expect(await status("G7-05", inputs(kitCopy()))).toMatchObject({ status: "met", value: 1 });
  });

  it("is not met on a fence with no marker or a stale include", async () => {
    const bare = kitCopy(undefined, (dir) => writeFileSync(join(dir, "README.md"), `${readFileSync(join(dir, "README.md"), "utf8")}\n\`\`\`sh\nfakeco widgets list\n\`\`\`\n`));
    expect((await status("G7-05", inputs(bare))).status).toBe("not-met");
    const stale = kitCopy(undefined, (dir) => writeFileSync(join(dir, "README.md"), readFileSync(join(dir, "README.md"), "utf8").replace('get("wid_123");\n```', 'get("wid_999");\n```')));
    expect((await status("G7-05", inputs(stale))).status).toBe("not-met");
    const stranger = kitCopy(undefined, (dir) => writeFileSync(join(dir, "README.md"), readFileSync(join(dir, "README.md"), "utf8").replace("npm install\nnpm run build", "npx -y someone-else fakeco-mcp\nnpm run build")));
    expect((await status("G7-05", inputs(stranger))).status).toBe("not-met");
  });

  it("cannot run without the catalog", async () => {
    expect((await status("G7-05", inputs(kitCopy(undefined, (dir) => rmSync(join(dir, "examples", "catalog.yaml")))))).status).toBe("cannot-run");
  });

  it("parses fences and their markers", () => {
    const fences = fencesOf("a.md", "<!-- static: env -->\n\n```sh\nA=1\n```\ntext\n~~~\nbare\n~~~\n");
    expect(fences).toEqual([
      { file: "a.md", line: 3, lang: "sh", body: "A=1", marker: "<!-- static: env -->" },
      { file: "a.md", line: 7, lang: "", body: "bare", marker: "text" },
    ]);
    expect(snippetOf("x\n  // snippet-start:[a#b]\n    one\n      two\n  // snippet-end:[a#b]\n", "a#b")).toBe("one\n  two");
  });
});

describe("G7-07 pager claims", () => {
  it("is met when the paging sentence names a method the SDK has", async () => {
    expect(await status("G7-07", inputs(kitCopy()))).toMatchObject({ status: "met", value: 0 });
  });

  it("is not met when it names a method the SDK lacks", async () => {
    const kit = kitCopy(undefined, (dir) => writeFileSync(join(dir, "reference", "widgets.md"), readFileSync(join(dir, "reference", "widgets.md"), "utf8").replace("client.widgets.paginate()", "client.widgets.listAll()")));
    expect(await status("G7-07", inputs(kit, { kits: ["github"] }))).toMatchObject({ status: "not-met", value: 1 });
  });

  it("cannot run without reference pages", async () => {
    expect((await status("G7-07", inputs(kitCopy(undefined, (dir) => rmSync(join(dir, "reference"), { recursive: true }))))).status).toBe("cannot-run");
  });
});

describe("G7-06, G7-08 and G7-22 parity", () => {
  const cell = (surface: string, status: string, example = "widgets.get#minimal") => ({ example, operation: "GET /widgets/{id}", surface, status, findings: [], ms: 1 });
  const withReport = (report: unknown) => kitCopy(undefined, (dir) => writeFileSync(join(dir, "parity-report.json"), typeof report === "string" ? report : JSON.stringify(report)));
  const good = { schema: "lockstep.parity/1", graph: "g", surfaces: ["http", "cli", "mcp"], cells: [cell("http", "match"), cell("cli", "match"), cell("mcp", "match"), cell("ts", "match")], totals: {}, excluded: [], wallMs: 5 };

  it("is met when every cell matches", async () => {
    const kit = withReport(good);
    for (const id of ["G7-06.cells", "G7-06.excluded", "G7-08", "G7-22"]) expect((await status(id, inputs(kit))).status).toBe(`met`);
  });

  it("is not met on a difference, an unallowed exclusion or a run with no report", async () => {
    const kit = withReport({ ...good, cells: [cell("http", "match"), cell("cli", "wire-diff"), cell("mcp", "match"), cell("go", "excluded")], excluded: [{ example: "widgets.get#minimal", surface: "go", reason: "the go toolchain is not installed" }] });
    expect(await status("G7-06.cells", inputs(kit))).toMatchObject({ status: "not-met", value: 8 });
    expect(await status("G7-06.excluded", inputs(kit))).toMatchObject({ status: "not-met", value: 0.25 });
    expect(await status("G7-08", inputs(kit))).toMatchObject({ status: "not-met", value: 4 });
    expect((await status("G7-22", inputs(withReport("no json here")))).status).toBe("not-met");
  });

  it("cannot run when the build has no parity command", async () => {
    for (const id of ["G7-06.cells", "G7-08", "G7-22"]) expect((await status(id, inputs(kitCopy()))).status).toBe("cannot-run");
  });

  it("allows only the named exclusion reasons", () => {
    const file = readExclusions(REPO);
    expect(exclusionProblem(cell("cli", "excluded"), "streams are not shown as a CLI example", file, undefined)).toEqual({});
    expect(exclusionProblem(cell("mcp", "excluded"), "streams are not shown as a CLI example", file, undefined).problem).toBeTruthy();
    expect(exclusionProblem(cell("go", "excluded"), "the ledger omits multipart bodies on go", file, undefined)).toEqual({ textOnly: true });
    expect(exclusionProblem(cell("go", "excluded"), "the ledger omits multipart bodies on go", file, new Set(["GET /widgets/{}\0go"]))).toEqual({});
    expect(exclusionProblem(cell("go", "excluded"), "the ledger omits it", file, new Set())).toMatchObject({ problem: expect.any(String) });
    expect(exclusionProblem(cell("python", "excluded"), "python interpreter not found on PATH", file, undefined).problem).toMatch(/cannot-run/);
  });
});

it("keeps the fixture kit's example files in step with its catalog", () => {
  const copy = join(temp("fixture"), "kit");
  cpSync(join(FIXTURES, "kit"), copy, { recursive: true });
  expect(readFileSync(join(copy, "examples", "cli", "widgets.sh"), "utf8")).toContain("snippet-start:[widgets.refund#minimal]");
});

describe("scorer helpers", () => {
  it("G7-12.probe: a body field under a whole-body argument keeps its full path", () => {
    const op = { key: "POST /donations", method: "POST", path: "/donations", params: [] } as never;
    const table = { identity: {}, context: [], operations: [{ key: "POST /donations", inputs: [{ id: "body", in: "body", wire: "accountInfo", arg: "body" }] }] } as never;
    const field = { path: ["accountInfo", "accountAgeIndicator"], where: "body" as const, schema: {} };
    expect(argumentPath(field, op, table, { properties: { body: {} } })).toEqual(["body", "accountInfo", "accountAgeIndicator"]);
    const flat = { identity: {}, context: [], operations: [{ key: "POST /donations", inputs: [{ id: "a", in: "body", wire: "accountInfo", arg: "account_info" }] }] } as never;
    expect(argumentPath(field, op, flat, { properties: { account_info: {} } })).toEqual(["account_info", "accountAgeIndicator"]);
  });

  it("G7-19: the marker is a word a terminal-safe surface shows, never one read from inside an escape sequence", () => {
    expect(shownMarker("été\u001b[31mhello")).toBe("hello");
    expect(shownMarker("ok\u001b_payload\u001b\\ world")).toBe("world");
    expect(shownMarker("ok\u001b]8;;https://evil.test\u0007click\u001b]8;;\u0007")).toBe("click");
    expect(shownMarker("ab\u0007cdef")).toBe("cdef");
    expect(shownMarker("\u009b2Jzz")).toBeUndefined();
  });

  it("G7-17: a copy of the kit leaves out the root node_modules and keeps a vendored one", () => {
    const keep = kitCopyFilter("/k");
    expect(keep("/k/node_modules")).toBe(false);
    expect(keep("/k/.bench-cache")).toBe(false);
    expect(keep("/k/agent/runtime/node_modules")).toBe(true);
    expect(keep("/k/agent/runtime/node_modules/zod")).toBe(true);
  });
});
