import { describe, expect, it } from "vitest";
import { operationKey, parseOperationKey } from "../src/match/key.js";

describe("operation key", () => {
  it("upper-cases the method and keeps the path template as written", () => {
    expect(operationKey("get", "/v1/orders/{id}")).toBe("GET /v1/orders/{id}");
    expect(operationKey(" post ", " /v1/Orders ")).toBe("POST /v1/Orders");
  });

  it("parses what it builds and nothing else", () => {
    expect(parseOperationKey(operationKey("delete", "/v1/a/{b}/c"))).toEqual({ method: "DELETE", path: "/v1/a/{b}/c" });
    expect(parseOperationKey("get /v1/orders")).toBeUndefined();
    expect(parseOperationKey("GET")).toBeUndefined();
    expect(parseOperationKey("GET ")).toBeUndefined();
    expect(parseOperationKey(" /v1/orders")).toBeUndefined();
    expect(parseOperationKey("GET /v1/a b")).toBeUndefined();
  });

  it("refuses a method that is not a token or a path with whitespace", () => {
    expect(() => operationKey("GE T", "/x")).toThrow(/method/);
    expect(() => operationKey("", "/x")).toThrow(/method/);
    expect(() => operationKey("GET", "")).toThrow(/path/);
    expect(() => operationKey("GET", "/a b")).toThrow(/path/);
  });
});
