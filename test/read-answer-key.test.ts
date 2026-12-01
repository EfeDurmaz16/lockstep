import { describe, expect, it } from "vitest";
import { routeShape, type HttpVerb } from "../src/match/route.js";
import { answerKeyRecall } from "../src/read/answer-key.js";
import type { AnswerKey } from "../src/read/inputs.js";
import { requestId, type Provenance, type RequestFact } from "../src/read/model.js";

function fact(verb: HttpVerb, path: string, line = 1, provenance: Provenance = "dialect"): RequestFact {
  const site = { file: "src/api.ts", line };
  const shape = routeShape(verb, path);
  return {
    id: requestId({ site, verb, shape, impl: "Api.call" }),
    verb,
    pathTemplate: path,
    shape,
    segments: [],
    prefixUnknown: false,
    query: [],
    body: [],
    paramsOpen: true,
    impl: "Api.call",
    site,
    via: [{ at: site, rule: "test" }],
    provenance: { verb: provenance, path: "dialect" },
    alternatives: 1,
    language: "ts",
    region: "x",
  };
}

const KEY: AnswerKey = {
  kind: "embedded-spec",
  source: "generated/openapi.yaml",
  operations: [
    { verb: "GET", path: "/accounts/{id}" },
    { verb: "POST", path: "/accounts/{id}/funding-sources" },
    { verb: "POST", path: "/funding-sources/{id}/micro-deposits#initiate" },
    { verb: "POST", path: "/funding-sources/{id}/micro-deposits#verify" },
    { verb: "DELETE", path: "/labels/{id}" },
  ],
};

describe("answerKeyRecall", () => {
  it("counts rows matched exactly or with a hole for a literal, and requests that match no row", () => {
    const result = answerKeyRecall([fact("GET", "/accounts/{accountId}"), fact("POST", "/accounts/me/funding-sources"), fact("GET", "/not-in-key")], KEY);
    expect(result).toEqual({ kind: "embedded-spec", source: "generated/openapi.yaml", operations: 5, matched: 2, extra: 1, recall: 0.4 });
  });

  it("reads key rows without their URL fragment: one request covers both micro-deposits rows", () => {
    expect(answerKeyRecall([fact("POST", "/funding-sources/{id}/micro-deposits")], KEY).matched).toBe(2);
  });

  it("never counts a name-guessed request, and a wrong verb is no match", () => {
    const result = answerKeyRecall([fact("GET", "/accounts/{id}", 1, "name-guess"), fact("GET", "/labels/{id}")], KEY);
    expect(result.matched).toBe(0);
    expect(result.extra).toBe(1);
  });

  it("counts a route once when the sync and the async client both send it", () => {
    const result = answerKeyRecall([fact("DELETE", "/labels/{id}", 1), fact("DELETE", "/labels/{id}", 9)], KEY);
    expect(result).toMatchObject({ matched: 1, extra: 0 });
  });

  it("matches a key written with a base path the SDK leaves to its base URL", () => {
    const key: AnswerKey = { kind: "method-reference", source: "api.md", operations: [{ verb: "GET", path: "/v1/files" }] };
    expect(answerKeyRecall([fact("GET", "/files")], key).matched).toBe(0);
    expect(answerKeyRecall([fact("GET", "/files")], key, ["/v1"]).matched).toBe(1);
  });

  it("reads a stats-file key by count: distinct routes over the stated count, capped at 1", () => {
    const stats: AnswerKey = { kind: "stats-file", source: ".stats.yml", operations: [], count: 4 };
    const three = [fact("GET", "/a"), fact("GET", "/a", 7), fact("POST", "/a"), fact("GET", "/b/{id}")];
    expect(answerKeyRecall(three, stats)).toEqual({ kind: "stats-file", source: ".stats.yml", operations: 4, matched: 3, extra: 0, recall: 0.75, countOnly: true });
    const six = [...three, fact("GET", "/c"), fact("GET", "/d"), fact("GET", "/e", 1, "name-guess")];
    expect(answerKeyRecall(six, stats)).toMatchObject({ operations: 4, matched: 4, extra: 1, recall: 1, countOnly: true });
    // A key with rows is never count-only, even with no row matched.
    expect(answerKeyRecall(three, { kind: "endpoint-table", source: "README.md", operations: [{ verb: "GET", path: "/z" }] }).countOnly).toBeUndefined();
  });

  it("gives recall 0 for an empty key", () => {
    expect(answerKeyRecall([fact("GET", "/a")], { kind: "endpoint-table", source: "README.md", operations: [] })).toMatchObject({ operations: 0, matched: 0, recall: 0 });
  });
});
