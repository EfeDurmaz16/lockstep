import { describe, expect, it } from "vitest";
import {
  decodePointerPart,
  escapePointerPart,
  pointerChild,
  pointerGet,
  pointerOf,
  pointerParent,
  pointerParts,
} from "../src/source/pointers.js";

// RFC 6901 section 5, the example document and its fragment pointers.
const RFC_DOC = {
  foo: ["bar", "baz"],
  "": 0,
  "a/b": 1,
  "c%d": 2,
  "e^f": 3,
  "g|h": 4,
  "i\\j": 5,
  "k\"l": 6,
  " ": 7,
  "m~n": 8,
};

describe("source pointers", () => {
  it("reads every pointer of the RFC 6901 example", () => {
    expect(pointerGet(RFC_DOC, "#")).toBe(RFC_DOC);
    expect(pointerGet(RFC_DOC, "")).toBe(RFC_DOC);
    expect(pointerGet(RFC_DOC, "#/foo")).toEqual(["bar", "baz"]);
    expect(pointerGet(RFC_DOC, "#/foo/0")).toBe("bar");
    expect(pointerGet(RFC_DOC, "#/")).toBe(0);
    expect(pointerGet(RFC_DOC, "#/a~1b")).toBe(1);
    expect(pointerGet(RFC_DOC, "#/c%d")).toBe(2);
    expect(pointerGet(RFC_DOC, "#/e^f")).toBe(3);
    expect(pointerGet(RFC_DOC, "#/g|h")).toBe(4);
    expect(pointerGet(RFC_DOC, "#/i\\j")).toBe(5);
    expect(pointerGet(RFC_DOC, "#/k\"l")).toBe(6);
    expect(pointerGet(RFC_DOC, "#/ ")).toBe(7);
    expect(pointerGet(RFC_DOC, "#/m~0n")).toBe(8);
    // The plain (non-fragment) form reads the same.
    expect(pointerGet(RFC_DOC, "/foo/1")).toBe("baz");
  });

  it("reads absent for a missing key, a bad index, an inherited key and text that is not a pointer", () => {
    expect(pointerGet(RFC_DOC, "#/nope")).toBeUndefined();
    expect(pointerGet(RFC_DOC, "#/foo/2")).toBeUndefined();
    expect(pointerGet(RFC_DOC, "#/foo/-")).toBeUndefined();
    expect(pointerGet(RFC_DOC, "#/foo/01")).toBeUndefined();
    expect(pointerGet(RFC_DOC, "#/foo/0/x")).toBeUndefined();
    expect(pointerGet({}, "#/constructor")).toBeUndefined();
    expect(pointerGet(RFC_DOC, "#foo")).toBeUndefined();
    // No percent-decoding of the fragment (see the module comment).
    expect(pointerGet({ "{id}": 1 }, "#/%7Bid%7D")).toBeUndefined();
  });

  it("does not step into an array when the v1 parser asks it not to", () => {
    const doc = { components: { schemas: { Tag: { allOf: [{ type: "object" }] } } } };
    expect(pointerGet(doc, "#/components/schemas/Tag/allOf/0")).toEqual({ type: "object" });
    expect(pointerGet(doc, "#/components/schemas/Tag/allOf/0", { intoArrays: false })).toBeUndefined();
    expect(pointerGet(doc, "#/components/schemas/Tag", { intoArrays: false })).toEqual({ allOf: [{ type: "object" }] });
  });

  it("builds escaped pointers and walks back up", () => {
    const pointer = pointerOf("paths", "/v1/orders/{id}", "get", 0);
    expect(pointer).toBe("#/paths/~1v1~1orders~1{id}/get/0");
    expect(pointerOf()).toBe("#");
    expect(pointerParts(pointer)).toEqual(["paths", "/v1/orders/{id}", "get", "0"]);
    expect(pointerParts("#")).toEqual([]);
    expect(pointerParts("#/")).toEqual([""]);
    expect(pointerParent(pointer)).toBe("#/paths/~1v1~1orders~1{id}/get");
    expect(pointerParent("#/paths")).toBe("#");
    expect(pointerParent("#")).toBe("#");
    expect(pointerChild("#", "a/b")).toBe("#/a~1b");
    expect(pointerChild("#/x", "m~n", 3)).toBe("#/x/m~0n/3");
    expect(pointerChild("#/x")).toBe("#/x");
  });

  it("escapes and decodes in the order RFC 6901 fixes", () => {
    expect(escapePointerPart("~/")).toBe("~0~1");
    expect(decodePointerPart("~01")).toBe("~1");
    expect(decodePointerPart(escapePointerPart("a~1/b~0"))).toBe("a~1/b~0");
    const awkward = { "a/b": { "~": { "": ["x"] } } };
    const at = pointerOf("a/b", "~", "", 0);
    expect(pointerGet(awkward, at)).toBe("x");
  });
});
