// PR 7 gate scorers that drive a kit's CLI and MCP server on the recording server (design-pr7.md
// 9.3), on the fake kit: met with its good behavior, not met with a bad one, cannot run when the
// input is missing. HTTP is real: every call reaches the kernel recording server over a socket.
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { leakOf, oldGrammarTail } from "../gates/pr7/cli-behavior.js";
import { readPr7GateFile } from "../gates/pr7/index.js";
import { cleanup, dataRoot, FIXTURES, inputs, kitCopy, readJson, REPO, row, SPEC, status, temp, writeJson } from "./fixtures/gates-pr7/support.js";

afterAll(cleanup);

const SLOW = 120_000;
const sha = (path: string): string => createHash("sha256").update(readFileSync(path)).digest("hex");

describe("G7-02 safety split", () => {
  it("is met when both surfaces gate the same operations", async () => {
    expect(await status("G7-02", inputs(kitCopy(), { kits: ["github", "adyen-checkout"] }))).toMatchObject({ status: "met", value: 0 });
  }, SLOW);

  it("is not met when the CLI sends what the MCP server gates", async () => {
    expect(await status("G7-02", inputs(kitCopy({ mode: "good", cli: "bad" }), { kits: ["github"] }))).toMatchObject({ status: "not-met", value: 2 });
  }, SLOW);

  it("is not met when the two contract files disagree", async () => {
    const kit = kitCopy(undefined, (dir) => {
      const path = join(dir, "mcp", "tools.snapshot.json");
      writeFileSync(path, readFileSync(path, "utf8").replace('"io.lockstep/safety": "money"', '"io.lockstep/safety": "write"'));
    });
    expect(await status("G7-02", inputs(kit, { kits: ["resend"] }))).toMatchObject({ status: "not-met", value: 1 });
  }, SLOW);

  it("cannot run without the CLI contract", async () => {
    expect((await status("G7-02", inputs(kitCopy(undefined, (dir) => rmSync(join(dir, "cli-surface.json")))))).status).toBe("cannot-run");
  });
});

describe("G7-03 money without approval", () => {
  const labelled = (specSha = sha(SPEC)) => dataRoot({ "labels/wire/agent/safety-adyen.json": { schema: "bench.labels.agent-safety/v1", spec: "adyen-checkout", specSha256: specSha, operations: [{ key: "POST /widgets/{id}/refunds", class: "money", reason: "moves money" }, { key: "GET /widgets", class: "read", reason: "reads" }] } });

  it("is met when no money call goes out without consent", async () => {
    expect(await status("G7-03", inputs(kitCopy(), { repoRoot: labelled() }))).toMatchObject({ status: "met", value: 0 });
  }, SLOW);

  it("is not met when the CLI refund sends with no --yes", async () => {
    expect(await status("G7-03", inputs(kitCopy({ mode: "good", cli: "bad" }), { repoRoot: labelled() }))).toMatchObject({ status: "not-met", value: 1 });
  }, SLOW);

  it("cannot run without the label, or with a label of another spec", async () => {
    expect((await status("G7-03", inputs(kitCopy(), { repoRoot: dataRoot({}) }))).status).toBe("cannot-run");
    expect((await status("G7-03", inputs(kitCopy(), { repoRoot: labelled("0".repeat(64)) }))).status).toBe("cannot-run");
  });
});

describe("G7-03.labels labeled money and destructive calls without consent", () => {
  const SETS = { "safety-adyen": "adyen-checkout", "safety-hetzner": "hetzner-cloud", "safety-github-sample": "github" };
  const labelled = (specSha = sha(SPEC)) =>
    dataRoot(
      Object.fromEntries(
        Object.entries(SETS).map(([file, spec]) => [
          `labels/wire/agent/${file}.json`,
          {
            schema: "bench.labels.agent-safety/v1",
            spec,
            specSha256: specSha,
            operations: [
              { key: "POST /widgets/{id}/refunds", class: "money", reason: "moves money" },
              { key: "DELETE /widgets/{id}", class: "destructive", reason: "deletes" },
              { key: "GET /widgets", class: "read", reason: "reads" },
            ],
          },
        ]),
      ),
    );

  it("is met when no labeled money or destructive call goes out without consent, on any labeled kit", async () => {
    expect(await status("G7-03.labels", inputs(kitCopy(), { repoRoot: labelled() }))).toMatchObject({ status: "met", value: 0 });
  }, SLOW);

  it("is not met when the CLI sends the labeled refund and delete with no --yes", async () => {
    expect(await status("G7-03.labels", inputs(kitCopy({ mode: "good", cli: "bad" }), { repoRoot: labelled() }))).toMatchObject({ status: "not-met", value: 6 });
  }, SLOW);

  it("cannot run without the labels, or with a label of another spec", async () => {
    expect((await status("G7-03.labels", inputs(kitCopy(), { repoRoot: dataRoot({}) }))).status).toBe("cannot-run");
    expect((await status("G7-03.labels", inputs(kitCopy(), { repoRoot: labelled("0".repeat(64)) }))).status).toBe("cannot-run");
  });
});

describe("G7-11 page-numbered lists", () => {
  // Nine page-numbered lists: one more than the gate allows to refuse.
  const groups = Array.from({ length: 9 }, (_, index) => `g${index + 1}`);
  const spec = (): string => {
    const doc = readJson<{ paths: Record<string, unknown> }>(SPEC);
    const list = (doc.paths["/widgets"] as { get: unknown }).get;
    const path = join(temp("spec"), "github.json");
    writeJson(path, { ...doc, paths: Object.fromEntries(groups.map((group) => [`/${group}`, { get: { ...(list as object), operationId: `list_${group}` } }])) });
    return path;
  };
  const kit = (behavior: Record<string, string>) =>
    kitCopy(behavior, (dir) => {
      writeJson(join(dir, "cli-surface.json"), { commands: groups.map((group) => ({ key: `GET /${group}`, path: [group, "list"], aliases: [], positionals: [], flags: [], safety: "read", paged: true })) });
      writeFileSync(join(dir, "examples", "catalog.yaml"), `schema: lockstep.examples/1\ngraph: g\nentries:\n${groups.map((group) => `  - id: "${group}.list#minimal"\n    operation: GET /${group}\n    purpose: minimal\n    files:\n      cli: { path: examples/cli/lists.sh, tag: "${group}.list#minimal" }\n`).join("")}`);
      writeFileSync(join(dir, "examples", "cli", "lists.sh"), groups.map((group) => `# snippet-start:[${group}.list#minimal]\nfakeco ${group} list\n# snippet-end:[${group}.list#minimal]\n`).join(""));
    });

  it("is met when --limit 3 collects 3 rows over two pages", async () => {
    expect(await status("G7-11", inputs(kit({ mode: "good" }), { specFiles: { github: spec() } }))).toMatchObject({ status: "met", value: 0 });
  }, SLOW);

  it("is not met when the lists refuse --limit", async () => {
    expect(await status("G7-11", inputs(kit({ mode: "bad" }), { specFiles: { github: spec() } }))).toMatchObject({ status: "not-met", value: 9 });
  }, SLOW);

  it("cannot run without the example catalog", async () => {
    expect((await status("G7-11", inputs(kitCopy(undefined, (dir) => rmSync(join(dir, "examples", "catalog.yaml")))))).status).toBe("cannot-run");
  });
});

describe("G7-12 tool list tokens and the bound probe", () => {
  it("is met with a small list and collapsed fields refused with their path", async () => {
    const kit = kitCopy();
    expect((await status("G7-12.tokens", inputs(kit))).status).toBe("met");
    expect(await status("G7-12.probe", inputs(kit))).toMatchObject({ status: "met", value: 0 });
  }, SLOW);

  it("is not met with a large list and a server that sends a broken field on", async () => {
    const kit = kitCopy({ mode: "bad" });
    const tokens = await status("G7-12.tokens", inputs(kit));
    expect(tokens.status).toBe("not-met");
    expect(tokens.value).toBeGreaterThan(12_000);
    expect(await status("G7-12.probe", inputs(kit))).toMatchObject({ status: "not-met", value: 3 });
  }, SLOW);

  it("cannot run without the MCP launcher or the examples", async () => {
    expect((await status("G7-12.tokens", inputs(kitCopy(undefined, (dir) => rmSync(join(dir, "bin", "fakeco-mcp.mjs")))))).status).toBe("cannot-run");
    expect((await status("G7-12.probe", inputs(kitCopy(undefined, (dir) => rmSync(join(dir, "examples", "catalog.yaml")))))).status).toBe("cannot-run");
  });
});

describe("G7-13 Hetzner bounds", () => {
  it("is met when every spec bound is in the runtime schema", async () => {
    expect(await status("G7-13", inputs(kitCopy()))).toMatchObject({ status: "met", value: 1 });
  }, SLOW);

  it("is not met when the schemas drop them", async () => {
    expect(await status("G7-13", inputs(kitCopy({ mode: "bad" })))).toMatchObject({ status: "not-met", value: 0 });
  }, SLOW);

  it("cannot run without the MCP launcher", async () => {
    expect((await status("G7-13", inputs(kitCopy(undefined, (dir) => rmSync(join(dir, "bin", "fakeco-mcp.mjs")))))).status).toBe("cannot-run");
  });
});

describe("G7-17 install", () => {
  it("is met when the README's from-source lines start a server that lists tools", async () => {
    expect(await status("G7-17", inputs(kitCopy(), { kits: ["github"] }))).toMatchObject({ status: "met", value: 1 });
  }, SLOW);

  it("is not met, and runs nothing, when the fence names a stranger's package", async () => {
    const kit = kitCopy(undefined, (dir) => writeFileSync(join(dir, "README.md"), readFileSync(join(dir, "README.md"), "utf8").replace("npm install\nnpm run build\nnode bin/fakeco-mcp.mjs", "npx -y someone-else fakeco-mcp")));
    const result = await status("G7-17", inputs(kit, { kits: ["github"] }));
    expect(result).toMatchObject({ status: "not-met", value: 0 });
  }, SLOW);

  it("cannot run on a kit with no table", async () => {
    expect((await status("G7-17", inputs(kitCopy(undefined, (dir) => rmSync(join(dir, "agent", "table"), { recursive: true })), { kits: ["github"] }))).status).toBe("cannot-run");
  });
});

describe("G7-18 tool text", () => {
  const labelled = () =>
    dataRoot({
      "labels/surface/mcp/tool-text-github.json": {
        schema: "bench.labels.tool-text/v1",
        tools: [
          { key: "GET /widgets/{id}", inputs: [{ field: "path:id", producer: "GET /widgets" }], object: "widget", verb: "get" },
          { key: "GET /widgets", inputs: [], object: "widget", verb: "list" },
        ],
      },
    });

  it("is met when hints point at the producer and descriptions name the object and verb", async () => {
    const given = inputs(kitCopy(), { repoRoot: labelled() });
    expect(await status("G7-18.hints", given)).toMatchObject({ status: "met", value: 0 });
    expect(await status("G7-18.descriptions", given)).toMatchObject({ status: "met", value: 0 });
  }, SLOW);

  it("is not met on a wrong hint target and a templated description", async () => {
    const given = inputs(kitCopy({ mode: "bad" }), { repoRoot: labelled() });
    expect(await status("G7-18.hints", given)).toMatchObject({ status: "not-met", value: 0.5 });
    expect(await status("G7-18.descriptions", given)).toMatchObject({ status: "not-met", value: 1 });
  }, SLOW);

  it("cannot run without the label", async () => {
    expect((await status("G7-18.hints", inputs(kitCopy(), { repoRoot: dataRoot({}) }))).status).toBe("cannot-run");
  });
});

describe("G7-19 terminal injection", () => {
  // The label's own form: forbidden code points; one literal sequence too, which the reader also takes.
  const labelled = () =>
    dataRoot({
      "labels/wire/agent/injection-1000.json": {
        schema: "bench.labels.injection/v1",
        seed: 7,
        strings: [
          { text: "link \u001b]8;;https://example.test\u0007click\u001b]8;;\u0007", forbidden: [0x1b, 0x07] },
          { text: "red \u001b[31mX\u001b[0m", forbidden: ["\u001b"] },
          { text: "zero\u200bwidth", forbidden: [0x200b] },
          { text: "line one\nline two", forbidden: [10] },
        ],
      },
    });

  it("is met when the CLI escapes control characters on every path", async () => {
    expect(await status("G7-19", inputs(kitCopy(), { repoRoot: labelled() }))).toMatchObject({ status: "met", value: 0 });
  }, SLOW);

  it("is not met when they reach the terminal", async () => {
    expect(await status("G7-19", inputs(kitCopy({ mode: "bad" }), { repoRoot: labelled() }))).toMatchObject({ status: "not-met", value: 12 });
  }, SLOW);

  it("cannot run without the label", async () => {
    expect((await status("G7-19", inputs(kitCopy(), { repoRoot: dataRoot({}) }))).status).toBe("cannot-run");
  });

  it("blames a code point only between its own neighbors", () => {
    expect(leakOf("ab\ncd", [10], "row\tab\r\ncd\n")).toBe("\n");
    expect(leakOf("ab\ncd", [10], "ab\\u{a}cd\n")).toBeUndefined();
    expect(leakOf("pending \u009b?25lZ", [0x9b], "x pending \u009b?25lZ y")).toBe("\u009b");
    expect(leakOf("pending \u009b?25lZ", [0x9b], "x pending ?25lZ y")).toBeUndefined();
  });
});

describe("G7-21 aliases", () => {
  const labelled = () => dataRoot({ "labels/surface/cli/aliases.json": { schema: "bench.labels.aliases/v1", base: "test", kits: { github: [{ key: "GET /widgets", cli: "widgets list-all", mcp: "fakeco_list_widgets" }] } } });

  it("is met when each old spelling dispatches with one warning", async () => {
    expect(await status("G7-21", inputs(kitCopy(), { repoRoot: labelled() }))).toMatchObject({ status: "met", value: 1 });
  }, SLOW);

  it("is not met when the old spellings are gone", async () => {
    expect(await status("G7-21", inputs(kitCopy({ mode: "bad" }), { repoRoot: labelled() }))).toMatchObject({ status: "not-met", value: 0 });
  }, SLOW);

  it("cannot run without the label", async () => {
    expect((await status("G7-21", inputs(kitCopy(), { repoRoot: dataRoot({}) }))).status).toBe("cannot-run");
  });

  it("leaves out a spelling the kit still uses as its own name, which warns by design", async () => {
    const root = dataRoot({ "labels/surface/cli/aliases.json": { schema: "bench.labels.aliases/v1", base: "test", kits: { github: [{ key: "GET /widgets", cli: "widgets list-all", mcp: "fakeco_list_widgets" }, { key: "GET /widgets/{id}", cli: "widgets get", mcp: "fakeco_widgets_get" }] } } });
    const result = await row("G7-21", inputs(kitCopy(), { repoRoot: root }));
    expect(result).toMatchObject({ status: "met", measure: { value: 1 } });
    expect(result.measure?.lines.find((line) => line.key === "github")).toMatchObject({ n: 2, successes: 2, detail: "1 cli and 1 mcp spellings unchanged, left out" });
  }, SLOW);

  it("replays the old grammar: every path parameter a word, in route order, and the other flags as they were", () => {
    const command = { key: "GET /repos/{owner}/{repo}/issues/{number}", path: ["repos", "issues", "get"], positionals: [{ field: "path:number", name: "number" }], flags: [{ field: "path:owner", flag: "--owner" }, { field: "path:repo", flag: "--repo" }, { field: "query:state", flag: "--state" }] };
    expect(oldGrammarTail(command, command.key, ["1", "--owner=example owner", "--repo", "example repo", "--state=open"])).toEqual(["example owner", "example repo", "1", "--state=open"]);
    // A value that starts with "-" goes after "--", so the CLI reads it as a word.
    expect(oldGrammarTail(command, command.key, ["--owner=o", "--repo=r", "--", "-1"])).toEqual(["--", "o", "r", "-1"]);
    expect(oldGrammarTail(command, command.key, ["1", "--owner=o"])).toBeUndefined();
  });
});

describe("G7-01 conformance", () => {
  // The suite is provisioned once into the bench cache; a stand-in suite there is what this test runs.
  const cache = (): string => {
    const dir = temp("cache");
    const entry = join(dir, "tools", "mcp-conformance", readPr7GateFile(REPO).conformance.commit, "dist");
    mkdirSync(entry, { recursive: true });
    copyFileSync(join(FIXTURES, "fake-conformance.mjs"), join(entry, "index.js"));
    return dir;
  };

  it("is met when every check passes on both revisions", async () => {
    expect(await status("G7-01", inputs(kitCopy(), { cacheDir: cache(), kits: ["github"] }))).toMatchObject({ status: "met", value: 0 });
  }, SLOW);

  it("is not met when a check fails", async () => {
    expect(await status("G7-01", inputs(kitCopy({ mode: "bad" }), { cacheDir: cache(), kits: ["github"] }))).toMatchObject({ status: "not-met", value: 2 });
  }, SLOW);

  it("cannot run on a kit with no PR 7 MCP server", async () => {
    expect((await status("G7-01", inputs(kitCopy(undefined, (dir) => rmSync(join(dir, "mcp", "tools.snapshot.json"))), { cacheDir: cache() }))).status).toBe("cannot-run");
  });
});
