import { describe, expect, it } from "vitest";
import { docValueToJson, type DocValue } from "../src/docs/types.js";
import { DOCS_KINDS_WITHOUT_PR5_CODE, PR5_TO_DOCS_KIND, PR5_WITHOUT_DOCS_KIND, docsKindOf } from "../src/docs/judge/pr5-kinds.js";
import { judgeWireRequest, openDocsContract } from "../src/docs/judge/target.js";
import { CODES } from "../src/judge/codes.js";
import { blameKind } from "../src/triangulate/blame.js";
import { claimKeyOf } from "../src/triangulate/claims.js";
import type { WireRequest } from "../src/wirekit/exchange.js";

describe("docValueToJson", () => {
  const value: DocValue = {
    t: "obj",
    fields: [
      ["to", { t: "hole", hole: 0 }],
      ["tags", { t: "arr", items: [{ t: "lit", v: "a" }, { t: "lit", v: 2 }, { t: "lit", v: null }] }],
      ["__proto__", { t: "lit", v: true }],
    ],
  };

  it("fills holes and keeps literals, arrays and odd keys", () => {
    const json = docValueToJson(value, (hole) => (hole === 0 ? "a@b.test" : undefined)) as Record<string, unknown>;
    expect(json).toEqual(JSON.parse('{"to":"a@b.test","tags":["a",2,null],"__proto__":true}'));
    expect(Object.keys(json)).toEqual(["to", "tags", "__proto__"]);
    expect(Object.getPrototypeOf(json)).toBe(Object.prototype);
  });

  it("is undefined when a hole has no value, at any depth", () => {
    expect(docValueToJson(value, () => undefined)).toBeUndefined();
    expect(docValueToJson({ t: "arr", items: [{ t: "hole", hole: 3 }] }, () => undefined)).toBeUndefined();
    expect(docValueToJson({ t: "hole", hole: 1 }, () => ({ nested: [1] }))).toEqual({ nested: [1] });
  });
});

describe("claimKeyOf", () => {
  it("separates keys that a joined string would merge, and treats a missing name as empty", () => {
    const a = claimKeyOf({ operation: "GET /a|b", aspect: "query-param", name: "c" });
    const b = claimKeyOf({ operation: "GET /a", aspect: "query-param", name: "b|c" });
    expect(a).not.toBe(b);
    expect(claimKeyOf({ operation: "GET /x", aspect: "operation" })).toBe(claimKeyOf({ operation: "GET /x", aspect: "operation", name: "" }));
    expect(claimKeyOf({ operation: "GET /x", aspect: "method" })).not.toBe(claimKeyOf({ operation: "GET /x", aspect: "path" }));
  });
});

describe("blameKind", () => {
  it("maps each artifact to its kernel blame", () => {
    expect(blameKind("spec")).toBe("spec");
    expect(blameKind("docs")).toBe("docs");
    expect(blameKind("api")).toBe("api");
    expect(blameKind("sdk:python")).toBe("sdk");
    expect(blameKind("cli:gh")).toBe("cli");
    expect(blameKind("mcp:notion:local")).toBe("mcp");
  });
});

describe("PR 5 codes to docs kinds", () => {
  it("places every PR 5 code in exactly one table", () => {
    for (const code of Object.keys(CODES)) {
      const mapped = code in PR5_TO_DOCS_KIND;
      const unmapped = code in PR5_WITHOUT_DOCS_KIND;
      expect(mapped !== unmapped, code).toBe(true);
    }
    for (const code of [...Object.keys(PR5_TO_DOCS_KIND), ...Object.keys(PR5_WITHOUT_DOCS_KIND)]) expect(CODES[code], code).toBeDefined();
  });

  it("covers every v1 kind from a PR 5 code or names the judge that produces it", () => {
    const v1 = ["unknown-endpoint", "wrong-method", "unknown-param", "missing-required", "unknown-field", "invalid-enum", "invalid-type", "unknown-response-field", "required-mismatch", "unknown-sdk-method", "unknown-sdk-argument", "missing-sdk-argument", "invalid-sdk-value", "unknown-cli-command", "unknown-cli-flag", "execution-rejected"];
    const fromPr5 = new Set(Object.values(PR5_TO_DOCS_KIND).flatMap((row) => [row.kind, ...Object.values(row.byKeyword ?? {})]));
    for (const kind of v1) expect(fromPr5.has(kind as never) || kind in DOCS_KINDS_WITHOUT_PR5_CODE, kind).toBe(true);
  });

  it("refines a schema issue by its keyword anchor", () => {
    expect(docsKindOf({ code: "LS-REQ-BODY-SCHEMA", anchors: ["schema:/x", "keyword:enum"] })).toBe("invalid-enum");
    expect(docsKindOf({ code: "LS-REQ-BODY-SCHEMA", anchors: ["schema:/x", "keyword:additionalProperties"] })).toBe("unknown-field");
    expect(docsKindOf({ code: "LS-REQ-BODY-SCHEMA", anchors: ["schema:/x", "keyword:minimum"] })).toBe("invalid-type");
    expect(docsKindOf({ code: "LS-REQ-ROUTE" })).toBe("unknown-endpoint");
    expect(docsKindOf({ code: "LS-ATT-NO-RETRY" })).toBeUndefined();
  });
});

describe("judgeWireRequest", () => {
  const contract = openDocsContract("test/fixtures/standin/depot.yaml");
  const request = (method: string, path: string, query = "", body?: unknown): WireRequest => {
    const text = body === undefined ? "" : JSON.stringify(body);
    return {
      method,
      path,
      query,
      headers: body === undefined ? [] : [["content-type", "application/json"]],
      bodyBase64: Buffer.from(text).toString("base64"),
      bodyBytes: Buffer.byteLength(text),
      httpVersion: "1.1",
    };
  };

  it("finds an undeclared route and a wrong method without sending anything", () => {
    const route = judgeWireRequest(contract, request("GET", "/no-such-route"));
    expect(route.map((finding) => finding.code)).toEqual(["LS-REQ-ROUTE"]);
    expect(docsKindOf(route[0]!)).toBe("unknown-endpoint");
    const wrong = judgeWireRequest(contract, request("PUT", "/widgets/w1"));
    expect(wrong.map((finding) => finding.code)).toEqual(["LS-REQ-METHOD"]);
    expect(docsKindOf(wrong[0]!)).toBe("wrong-method");
    expect(wrong.every((finding) => finding.tool === "docs-check")).toBe(true);
  });
});
