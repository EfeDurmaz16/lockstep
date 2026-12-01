// Tab consistency (design PR 9 section 4.5, stage E1): one planted group with one disagreeing tab per rule.
import { describe, expect, it } from "vitest";
import { lexicalKeys, tabsJudge } from "../src/docs/judge/tabs.js";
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
      ["Go: body field html", "medium"],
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

describe("lexical key scan", () => {
  it("reads quoted keys before :, => and =, not comparisons", () => {
    expect(lexicalKeys(`m = %{"to" => 1}; let x = json!({"from": 2}); h["subject"] = 3; if a == "b" {}`)).toEqual(["to", "from"]);
  });
});
