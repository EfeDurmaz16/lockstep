// Tab consistency (design PR 9 section 4.5, stage E1): one planted group with one disagreeing tab per rule.
import { describe, expect, it } from "vitest";
import { lexicalKeys, pathsAgree, tabsJudge } from "../src/docs/judge/tabs.js";
import { createRuntimeContext } from "../src/runtime/context.js";
import { loadModel } from "./fixtures/docs/models/e1/model.js";

describe("tab consistency on a planted group", async () => {
  const observation = await tabsJudge.run({ model: loadModel("tabs.json"), sdks: [], ctx: createRuntimeContext(), set: {} });
  const byTab = (block: string) => observation.issues.filter((issue) => issue.blocks[1] === block).map((issue) => [issue.found, issue.severity]);

  it("the curl tab is canonical and every mismatch is blamed on the docs", () => {
    expect(observation.issues.every((issue) => issue.kind === "tab-mismatch" && issue.blame === "docs" && issue.blocks[0]!.endsWith("-curl"))).toBe(true);
  });

  it("an SDK tab whose keys fold to the request's names agrees", () => {
    expect(byTab("send-node")).toEqual([]);
    expect(byTab("get-node")).toEqual([]);
  });

  it("an SDK tab with a key the request lacks is a mismatch", () => {
    expect(byTab("send-python")).toEqual([["Python: argument subjct", "medium"]]);
  });

  it("a reader-lowered tab: method, body names and a literal value compared", () => {
    expect(byTab("send-go")).toEqual([
      ["Go: method PUT", "medium"],
      // A name on one side only is low since fix-review: on real Fern pages Ruby and PHP tabs set stream:false that
      // the curl tab leaves out, and that is not a contradiction. A misspelt name (subjct) stays medium.
      ["Go: body field html", "low"],
      ["Go: to = \"someone@else.z\"", "medium"],
    ]);
  });

  it("paths compare equal after hole normalization", () => {
    expect(byTab("get-http")).toEqual([]);
  });

  it("an out-of-scope language is scanned lexically and yields at most low", () => {
    expect(byTab("send-rust")).toEqual([["Rust: key subjekt", "low"]]);
    expect(byTab("send-elixir-clean")).toEqual([]);
    expect(observation.issues.filter((issue) => issue.evidence.some((evidence) => evidence.class === "static-lexical")).every((issue) => issue.severity === "low")).toBe(true);
  });

  it("names the two tabs", () => {
    expect(observation.issues.find((issue) => issue.blocks[1] === "send-python")).toMatchObject({ expected: "cURL: no subjct in the request", operation: "POST /emails" });
  });
});

describe("tab consistency on real page shapes (fix-review regressions)", async () => {
  const observation = await tabsJudge.run({ model: loadModel("tabs-real.json"), sdks: [], ctx: createRuntimeContext(), set: {} });
  const byTab = (block: string) => observation.issues.filter((issue) => issue.blocks[1] === block).map((issue) => [issue.found, issue.severity]);

  it("an SDK id argument matches the concrete id in the curl path (Resend delete-api-key)", () => {
    expect(byTab("del-python")).toEqual([]);
  });

  it("an SDK argument is not matched against a bare array body, which names no fields; a literal one still is (Resend update-contact-topics)", () => {
    expect(byTab("topics-node")).toEqual([["Node.js: argument mode", "low"]]);
  });

  it("SDK arguments named after the bound operation's template parameters are path ids", () => {
    expect(byTab("cancel-node")).toEqual([]);
  });

  it("a query literal compares as text, and a dict passed whole as params is not a field", () => {
    expect(byTab("list-python")).toEqual([]);
    expect(byTab("list-node")).toEqual([["Node.js: limit = 20", "medium"]]);
  });

  it("several variants of one language in a group are not compared; nested keys count for the lexical scan", () => {
    expect(byTab("chat-ts-1")).toEqual([]);
    expect(byTab("chat-ts-2")).toEqual([]);
    expect(byTab("chat-swift")).toEqual([]);
    expect(observation.notJudged.map((entry) => entry.block).filter((id) => id.startsWith("chat-")).sort()).toEqual(["chat-ts-1", "chat-ts-2"]);
  });

  it("a percent-encoded :id is a hole; a tab whose first request goes to another host is not compared (Cohere)", () => {
    expect(byTab("job-go")).toEqual([]);
    expect(byTab("job-ruby")).toEqual([["ruby: path /v1/embed-jobs/%3Aid:cancel", "medium"]]);
    expect(byTab("job-image")).toEqual([]);
  });

  it("an SDK argument the curl tab sends as a header is in the request; another extra argument is still found (Cohere)", () => {
    expect(byTab("stream-python")).toEqual([["python: argument streamm", "low"]]);
  });

  it("an unbound group gives low only", () => {
    expect(byTab("loose-go")).toEqual([["Go: method PUT", "low"]]);
  });
});

describe("lexical key scan", () => {
  it("reads quoted keys before :, => and =, not comparisons", () => {
    expect(lexicalKeys(`m = %{"to" => 1}; let x = json!({"from": 2}); h["subject"] = 3; if a == "b" {}`)).toEqual(["to", "from"]);
  });
});

describe("paths with holes (precision harness: Cohere batches pages, 2026-12-01)", () => {
  it("a hole on either side stands for the value the other side writes, the rest of the segment compared", () => {
    expect(pathsAgree("/v2/batches/<batch_job_id>:cancel", "/v2/batches/id:cancel")).toBe(true);
    expect(pathsAgree("/v2/batches/<batch_job_id>", "/v2/batches/id")).toBe(true);
    expect(pathsAgree("/v2/batches/{id}", "/v2/batches/:id")).toBe(true);
  });

  it("a different route still differs: another literal, another custom method, another length", () => {
    expect(pathsAgree("/v2/batches/<id>", "/v2/batches/v2/batches")).toBe(false);
    expect(pathsAgree("/v1/embed-jobs/:id", "/v1/embed-jobs/%3Aid:cancel")).toBe(false);
    expect(pathsAgree("/v1/embed-jobs/:id", "/v1/embed-jobs/id:cancel")).toBe(false);
    expect(pathsAgree("/v1/embed-jobs/<id>:cancel", "/v1/embed-jobs/<id>:pause")).toBe(false);
  });
});

describe("adjacent fences on a Mintlify .md page (Resend: PHP, Ruby, Java and CLI tabs never bind)", async () => {
  const { expandModel, E1_DIR: dir } = await import("./fixtures/docs/models/e1/model.js");
  const { loadSpecView } = await import("../src/read/spec-view.js");
  const { join } = await import("node:path");
  const view = loadSpecView([join(dir, "shop.yaml")]);
  const sdk = (id: string, label: string, named: Record<string, unknown>) => ({
    id, tab: { group: "g", label }, lang: "python", language: "python", syntax: "code", code: "client.orders.create(...)",
    lowered: [{ kind: "sdk", language: "python", package: "shop", chain: ["orders", "create"], args: [], named: Object.fromEntries(Object.entries(named).map(([key, value]) => [key, { t: "lit", v: value }])), resolved: { callPath: "orders.create", operation: "POST /orders" }, span: { start: 0, end: 1 } }],
  });
  const run = async (blocks: unknown[]) => {
    const model = expandModel({ blocks, groups: [{ id: "g", requests: (blocks as Array<{ id: string }>).map((block) => block.id) }] } as Parameters<typeof expandModel>[0]);
    for (const group of model.groups) (group as { source?: string }).source = "adjacent-fences";
    return tabsJudge.run({ model, spec: { view, graphs: [] }, sdks: [], ctx: createRuntimeContext(), set: {} });
  };
  const curl = (id: string, label: string, status: string) => ({ id, tab: { group: "g", label }, code: "curl -X POST https://api.shop.test/v2/orders", lowered: [{ wire: "POST /v2/orders", json: { id: "o_1", status } }] });
  const php = { id: "php", tab: { group: "g", label: "PHP" }, lang: "php", language: "php", syntax: "code", code: "$shop->orders->create([...]);", lowered: [{ kind: "none", reason: "no-reader-matched" }] };

  it("compares the members that bind to one operation, and leaves out a neighbour that binds to nothing", async () => {
    const observation = await run([curl("c", "cURL", "open"), sdk("py", "Python", { status: "paid" }), php]);
    expect(observation.issues.map((issue) => issue.found)).toEqual(['Python: status = "paid"']);
    expect(observation.judged).not.toContain("php");
  });

  it("two curl examples are variants whatever their titles, so the SDK tab is not compared against either", async () => {
    const observation = await run([curl("c", "cURL", "open"), curl("c2", "Restore an order", "paid"), sdk("py", "Python", { status: "paid" })]);
    expect(observation.issues).toEqual([]);
  });
});

describe("a CLI tab bound through --cli-source (Resend: 59 of 67 CLI calls resolve through resend-cli to resend-node)", async () => {
  const { expandModel } = await import("./fixtures/docs/models/e1/model.js");
  const { loadSpecView } = await import("../src/read/spec-view.js");
  const { join } = await import("node:path");
  const view = loadSpecView([join(import.meta.dirname, "fixtures", "docs", "models", "e1", "shop.yaml")]);
  const lit = (v: string) => ({ t: "lit", v });
  const cli = (flags: Array<[string, string]>) => ({ id: "cli", tab: { group: "g", label: "CLI" }, syntax: "shell", code: "shop orders create", lowered: [{ kind: "cli", bin: "shop", command: ["orders", "create"], flags: flags.map(([name, value]) => [name, lit(value)]), positionals: [], resolved: { entry: "orders create", operation: "POST /orders" }, span: { start: 0, end: 1 } }] });
  const run = async (flags: Array<[string, string]>) => {
    const blocks = [{ id: "c", tab: { group: "g", label: "cURL" }, code: "curl -X POST https://api.shop.test/v2/orders", lowered: [{ wire: "POST /v2/orders", json: { id: "o_1", status: "open", note: "{}" } }] }, cli(flags)];
    const model = expandModel({ blocks, groups: [{ id: "g", requests: ["c", "cli"] }] } as Parameters<typeof expandModel>[0]);
    for (const group of model.groups) (group as { source?: string }).source = "adjacent-fences";
    return tabsJudge.run({ model, spec: { view, graphs: [] }, sdks: [], ctx: createRuntimeContext(), set: {} });
  };
  it("compares a flag that names a request field by value, and reports no flag the request lacks", async () => {
    const observation = await run([["--status", "paid"], ["--json", "true"], ["--id", "o_1"]]);
    expect(observation.issues.map((issue) => issue.found)).toEqual(['CLI: --status "paid"']);
  });
  it("does not compare a JSON value, which the CLI hands to its own code", async () => {
    const observation = await run([["--note", '{"firstName":"A"}']]);
    expect(observation.issues).toEqual([]);
  });
});
