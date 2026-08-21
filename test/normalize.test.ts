import { describe, expect, it } from "vitest";
import { envelopeUnwrapKey, jsonEqual, meaningfulBodyEncodingDiff, meaningfulHeaderDiff, meaningfulResponseHeaderDiff, meaningfulUrlDiff, normalizeHeaders } from "../src/normalize.js";

describe("normalize", () => {
  it("treats key order as irrelevant and keeps null", () => {
    expect(jsonEqual({ b: 1, a: null }, { a: null, b: 1 })).toBe(true);
    expect(jsonEqual({ email: "a@x.com" }, { email: null })).toBe(false);
  });

  it("treats 1 and 1.0 as equal", () => {
    expect(jsonEqual({ n: 1 }, { n: 1.0 })).toBe(true);
  });

  it("treats Accept */* and application/json as the same", () => {
    expect(normalizeHeaders({ Accept: "*/*" }).accept).toBe("json");
    expect(normalizeHeaders({ accept: "application/json" }).accept).toBe("json");
    expect(meaningfulHeaderDiff({ accept: "*/*" }, { accept: "application/json" })).toBeUndefined();
  });

  it("fails when authorization is missing on one side", () => {
    expect(
      meaningfulHeaderDiff({ authorization: "Bearer a" }, { accept: "application/json" }),
    ).toMatch(/authorization/);
  });

  it("treats query order as irrelevant and path encoding as a lie", () => {
    expect(
      meaningfulUrlDiff(
        "https://api.example.com/simple/price?ids=bitcoin&vs_currencies=usd",
        "https://api.example.com/simple/price?vs_currencies=usd&ids=bitcoin",
      ),
    ).toBeUndefined();
    expect(
      meaningfulUrlDiff(
        "https://api.example.com/accounts/abc/ai/run/@cf/meta/llama",
        "https://api.example.com/accounts/abc/ai/run/@cf%2Fmeta%2Fllama",
      ),
    ).toMatch(/path encoding/);
    expect(
      meaningfulUrlDiff(
        "https://api.example.com/v1/orders?cursor=c2",
        "https://api.example.com/v1/orders",
      ),
    ).toMatch(/query: missing cursor/);
    expect(
      meaningfulUrlDiff(
        "https://api.example.com/v1/items?tag=a&tag=b",
        "https://api.example.com/v1/items?tag=a,b",
      ),
    ).toMatch(/query encoding: tag expected 2 values, observed 1/);
  });

  it("compares recorded response content-type and rate-limit headers", () => {
    expect(
      meaningfulResponseHeaderDiff(
        { "content-type": "application/json; charset=utf-8" },
        { "Content-Type": "application/json" },
      ),
    ).toBeUndefined();
    expect(
      meaningfulResponseHeaderDiff(
        { "content-type": "application/json", "x-ratelimit-remaining": "12" },
        { "content-type": "application/json" },
      ),
    ).toMatch(/x-ratelimit-remaining: expected 12, observed absent/);
    expect(meaningfulResponseHeaderDiff({ "content-type": "application/json" }, {})).toBeUndefined();
  });

  it("names an HTTP envelope when the client returns only the inner object", () => {
    expect(
      envelopeUnwrapKey(
        { code: "1", status: 1, product: { code: "1", name: "Nutella" } },
        { code: "1", name: "Nutella" },
      ),
    ).toBe("product");
    expect(envelopeUnwrapKey({ id: "1" }, { id: "1" })).toBeUndefined();
  });

  it("treats a JSON object vs a form string as a body-encoding lie", () => {
    expect(meaningfulBodyEncodingDiff({ sender_id: "X" }, { sender_id: "X" })).toBeUndefined();
    expect(meaningfulBodyEncodingDiff({ sender_id: "X" }, "sender_id=X")).toMatch(/body encoding: expected json, observed form/);
  });
});
