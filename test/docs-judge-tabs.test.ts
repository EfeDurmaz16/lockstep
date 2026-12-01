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
