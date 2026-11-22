import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { readSdk } from "../src/read/index.js";
import { readSdkIsolated } from "../src/read/isolate.js";
import { ANSWER_KEY_HIGH, GRAPH_SHARE_MIN, judge } from "../src/read/judge.js";
import type { AbstainCode, SdkModel } from "../src/read/model.js";

const DIR = resolve("test/fixtures/read/core/judge");

describe("judge: every source ends judged or with a typed reason", () => {
  const cases: Array<[AbstainCode, RegExp]> = [
    // The evaluator lists the sends of these two as unread transport calls, so the detail leads with the share.
    ["generic-client", /^public methods take a URL from the caller and send it \(client\.js:3, client\.js:4\); the SDK has no per-endpoint surface$/],
    ["graphql", /^0 of 3 sites read; requests go to a GraphQL endpoint \(index\.js:3, index\.js:4, index\.js:5\)/],
    ["binary-distribution", /^the package ships 1 compiled artifact, 1 type declaration file and no source to read$/],
    ["no-source-in-repo", /^no source file in a language Lockstep reads$/],
    ["dynamic-dispatch", /^routes are built at run time \(client\.rb:3, client\.rb:7\)$/],
    ["build-time-generated", /^build\.gradle:2 generates the code at build time/],
    ["unsupported-language", /^written in Swift \(1 file\); Lockstep has no reader for it$/],
    ["call-style-unread", /^1 of 4 sites read, under the 0\.8 bar; most unread calls go through client\.get \(2\) and client\.post \(1\)$/],
    ["no-http-sites", /^1 file read and nothing that sends a request was found$/],
  ];
  for (const [code, detail] of cases) {
    it(`abstains with ${code}`, async () => {
      const { model } = await readSdk(join(DIR, code));
      expect(model.abstain?.code).toBe(code);
      expect(model.abstain?.detail).toMatch(detail);
    });
  }

  it("abstains with reader-failed when the reader throws", async () => {
    const { model } = await readSdkIsolated(join(tmpdir(), "lockstep-judge-missing-source"));
    expect(model.abstain?.code).toBe("reader-failed");
  });

  it("abstains with timeout when the deadline passes", async () => {
    const { model } = await readSdkIsolated(join(DIR, "call-style-unread"), { deadlineMs: 1 });
    expect(model.abstain).toEqual({ code: "timeout", detail: "the read did not finish within 1 ms", evidence: [] });
  });

  it("judges a source whose request sites were read, and says how many", async () => {
    const { model } = await readSdk(resolve("test/fixtures/fleet/ruby"));
    expect(model.abstain).toBeUndefined();
    expect(model.sites).toEqual({ graph: 9, package: 9, witnessedUnread: 0 });
    expect(model.graphShare).toBe(1);
  });
});

describe("judge: the two thresholds", () => {
  const base = (over: Partial<SdkModel>): Omit<SdkModel, "abstain"> => ({
    schema: "lockstep.sdk-model/v1", source: "x", label: "x", kind: "sdk", languages: ["ts"], requests: [], methods: [], unread: [], skipped: [], regions: [],
    graphShare: 0, sites: { graph: 0, package: 0, witnessedUnread: 0 }, producers: ["legacy-extractor"], stats: { files: 1, bytes: 1, ms: 0 }, notes: [], ...over,
  });
  const files = [{ path: "/x/a.ts", rel: "a.ts", language: "ts" as const, bytes: 1, built: false, generatedHeader: false }];
  const unread = (count: number): SdkModel["unread"] => Array.from({ length: count }, (_, index) => ({ site: { file: "a.ts", line: index + 1 }, callee: "core.fetcher", impl: "A.b", reason: "dynamic-path" as const, snippet: "", language: "ts" as const, region: "file:a.ts" }));

  it("judges at a graph share of exactly GRAPH_SHARE_MIN and not just under it", () => {
    expect(GRAPH_SHARE_MIN).toBe(0.8);
    expect(judge(base({ graphShare: 0.8, sites: { graph: 8, package: 10, witnessedUnread: 0 }, unread: unread(2) }), { files, otherLanguages: {} })).toEqual({ judged: true, basis: "8 of 10 sites read" });
    expect(judge(base({ graphShare: 0.7999, sites: { graph: 7999, package: 10000, witnessedUnread: 0 }, unread: unread(2001) }), { files, otherLanguages: {} }).abstain?.code).toBe("call-style-unread");
  });

  it("judges on an answer key read at ANSWER_KEY_HIGH whatever the graph share", () => {
    expect(ANSWER_KEY_HIGH).toBe(0.9);
    const answerKey = { kind: "endpoint-table" as const, source: "README.md", operations: 292, matched: 291, extra: 0, recall: 0.9966 };
    expect(judge(base({ graphShare: 0.1, sites: { graph: 1, package: 10, witnessedUnread: 0 }, unread: unread(9), answerKey, answerKeyRecall: 0.9966 }), { files, otherLanguages: {} })).toEqual({ judged: true, basis: "answer key: 291 of 292 rows read (endpoint-table README.md)" });
    expect(judge(base({ graphShare: 0.1, sites: { graph: 1, package: 10, witnessedUnread: 0 }, unread: unread(9), answerKey: { ...answerKey, matched: 262, recall: 0.8973 }, answerKeyRecall: 0.8973 }), { files, otherLanguages: {} }).abstain?.code).toBe("call-style-unread");
  });

  it("does not call a transport class with read endpoints a generic client", () => {
    const signals = { graphql: [], dynamicDispatch: [], passThrough: [{ file: "client.ts", line: 3 }] };
    const model = base({ graphShare: 0.5, sites: { graph: 5, package: 10, witnessedUnread: 0 }, unread: unread(5) });
    expect(judge(model, { files, otherLanguages: {}, signals }).abstain?.code).toBe("call-style-unread");
    expect(judge(base({ graphShare: 0.5, sites: { graph: 1, package: 2, witnessedUnread: 0 }, unread: unread(1) }), { files, otherLanguages: {}, signals }).abstain?.code).toBe("generic-client");
  });

  it("counts a pass-through method once when two producers name it", () => {
    const twice = { graphql: [], dynamicDispatch: [], passThrough: [{ file: "client.ts", line: 3 }, { file: "client.ts", line: 3 }] };
    const model = base({ graphShare: 0.5, sites: { graph: 2, package: 4, witnessedUnread: 0 }, unread: unread(2) });
    expect(judge(model, { files, otherLanguages: {}, signals: twice }).abstain?.code).toBe("call-style-unread");
    const nothingRead = judge(base({ graphShare: 0, sites: { graph: 0, package: 0, witnessedUnread: 0 } }), { files, otherLanguages: {}, signals: twice }).abstain;
    expect(nothingRead).toMatchObject({ code: "generic-client", evidence: [{ file: "client.ts", line: 3 }] });
    expect(nothingRead?.detail).toContain("(client.ts:3);");
  });
});
