import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { readSdk } from "../src/read/index.js";
import { readSdkIsolated } from "../src/read/isolate.js";
import { ANSWER_KEY_HIGH, GRAPH_SHARE_MIN, judge } from "../src/read/judge.js";
import type { AbstainCode, SdkModel } from "../src/read/model.js";
import { editedFixture, readSnippetModel } from "./helpers/read.js";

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
    // OLD "1 of 4 sites read ... client.get (2) and client.post (1)" from the old extractor. NEW the fixture's
    // this.client is untyped, so /ping is a name-guess-only site and the three calls whose path comes from a module
    // the reader does not have leave no site (the typed variant below keeps the four sites).
    ["call-style-unread", /^0 of 1 sites read, under the 0\.8 bar; most unread calls go through this\.client\.get \(1\)$/],
    ["no-http-sites", /^1 file read and nothing that sends a request was found$/],
  ];
  for (const [code, detail] of cases) {
    it(`abstains with ${code}`, async () => {
      const { model } = await readSdk(join(DIR, code));
      expect(model.abstain?.code).toBe(code);
      expect(model.abstain?.detail).toMatch(detail);
    });
  }

  it("abstains with call-style-unread on the same calls through a typed transport, naming the unread callees", async () => {
    const typed = editedFixture(join(DIR, "call-style-unread"), { "api.js": (text) => `const axios = require("axios");\n${text.replaceAll("this.client.", "axios.")}` });
    try {
      const { model } = await readSdk(typed.dir);
      expect(model.abstain?.code).toBe("call-style-unread");
      expect(model.abstain?.detail).toBe("1 of 4 sites read, under the 0.8 bar; most unread calls go through axios.get (2) and axios.post (1)");
    } finally {
      typed.remove();
    }
  });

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
    // OLD 9 sites (the old extractor alone); NEW 10: the Ruby frontend adds GET /form/{formID}/webhooks, which the code sends.
    expect(model.sites).toEqual({ graph: 10, package: 10, witnessedUnread: 0 });
    expect(model.graphShare).toBe(1);
  });
});

describe("judge: the graph share counts what a public method reaches", () => {
  // Design 4.1: once the client graph exists, sites.graph counts only the request facts a public method reaches.
  const files = {
    "package.json": '{"name":"notes","version":"1.0.0","main":"index.js"}',
    "index.js": 'const { Notes } = require("./notes");\nclass Client {\n  constructor() {\n    this.notes = new Notes();\n  }\n}\nmodule.exports = { Client };\n',
    "notes.js": 'const axios = require("axios");\nconst { pathOf } = require("./paths");\nclass Notes {\n  list() {\n    return axios.get("/notes");\n  }\n  get(id) {\n    return axios.get(pathOf(id));\n  }\n}\nmodule.exports = { Notes };\n',
    // Sends four requests, and no public method of the client calls it.
    "seed.js": 'const axios = require("axios");\nfunction seed() {\n  axios.post("/a");\n  axios.post("/b");\n  axios.post("/c");\n  return axios.post("/d");\n}\nmodule.exports = { seed };\n',
  };

  it("leaves the requests of code no public method calls out of the share, and says how many", async () => {
    const model = await readSnippetModel("js", files);
    expect(model.requests.map((fact) => fact.shape).sort()).toEqual(["GET /notes", "POST /a", "POST /b", "POST /c", "POST /d"]);
    expect(model.sites).toEqual({ graph: 1, package: 2, witnessedUnread: 0 });
    expect(model.abstain?.code).toBe("call-style-unread");
    expect(model.notes).toContain("js: 4 of 5 request(s) read are reached by no public method of the client (class Client) and are not counted in the graph share");
  });

  it("counts every request when the client graph reaches none of them (the entry is no surface), and for a CLI", async () => {
    const lone = await readSnippetModel("js", { "seed.js": files["seed.js"], "tool.js": 'const axios = require("axios");\nclass Tool {\n  run() {\n    return 1;\n  }\n  stop() {\n    return 2;\n  }\n}\nmodule.exports = { Tool };\n' });
    expect(lone.sites.graph).toBe(4);
    const cli = await readSnippetModel("js", files, { kind: "cli" });
    expect(cli.sites).toEqual({ graph: 5, package: 6, witnessedUnread: 0 });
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

  it("never judges on a count-only key, and names it as a ceiling next to the graph share", () => {
    const answerKey = { kind: "stats-file" as const, source: ".stats.yml", operations: 179, matched: 179, extra: 16, recall: 1, countOnly: true as const };
    const low = judge(base({ graphShare: 0.678, sites: { graph: 4, package: 6, witnessedUnread: 0 }, unread: unread(2), answerKey, answerKeyRecall: 1 }), { files, otherLanguages: {} });
    expect(low.abstain?.code).toBe("call-style-unread");
    const read = judge(base({ graphShare: 0.9, sites: { graph: 9, package: 10, witnessedUnread: 0 }, unread: unread(1), answerKey, answerKeyRecall: 1 }), { files, otherLanguages: {} });
    expect(read).toEqual({ judged: true, basis: "9 of 10 sites read; 195 distinct routes read, the stats-file .stats.yml states 179" });
  });

  it("does not call a transport class with read endpoints a generic client", () => {
    const signals = { graphql: [], dynamicDispatch: [], passThrough: [{ file: "client.ts", line: 3 }] };
    const model = base({ graphShare: 0.5, sites: { graph: 5, package: 10, witnessedUnread: 0 }, unread: unread(5) });
    expect(judge(model, { files, otherLanguages: {}, signals }).abstain?.code).toBe("call-style-unread");
    expect(judge(base({ graphShare: 0.5, sites: { graph: 1, package: 2, witnessedUnread: 0 }, unread: unread(1) }), { files, otherLanguages: {}, signals }).abstain?.code).toBe("generic-client");
  });

  it("calls a source with per-endpoint unread sites call-style-unread, whatever its URL-taking wrappers", () => {
    const signals = { graphql: [], dynamicDispatch: [], passThrough: [{ file: "client.ts", line: 3 }, { file: "client.ts", line: 7 }] };
    const routed = unread(3).map((site, index) => ({ ...site, reason: "name-guess-only" as const, pathPrefix: `/forms/${index}` }));
    expect(judge(base({ graphShare: 0, sites: { graph: 0, package: 3, witnessedUnread: 0 }, unread: routed }), { files, otherLanguages: {}, signals }).abstain?.code).toBe("call-style-unread");
    // Without a known route the wrappers are the surface.
    expect(judge(base({ graphShare: 0, sites: { graph: 0, package: 3, witnessedUnread: 0 }, unread: unread(3) }), { files, otherLanguages: {}, signals }).abstain?.code).toBe("generic-client");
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
