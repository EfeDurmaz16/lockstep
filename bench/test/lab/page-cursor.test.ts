import { describe, expect, it } from "vitest";
import { cursorFromPage } from "../../lab/page-cursor.js";

describe("cursor field names", () => {
  it("reads a camelCase cursor the spec did not declare", () => {
    expect(cursorFromPage({ data: [], nextCursor: "abc" })).toBe("abc");
    expect(cursorFromPage({ data: [], nextPageToken: "tok" })).toBe("tok");
    expect(cursorFromPage({ data: [], pagination: { nextCursor: "nested" } })).toBe("nested");
  });

  it("still prefers the path the spec names", () => {
    expect(cursorFromPage({ nextCursor: "guessed", after: "named" }, "$.after")).toBe("named");
  });

  it("treats a terminal declared cursor as final instead of guessing", () => {
    expect(cursorFromPage({ after: null, nextCursor: "guessed" }, "$.after")).toBeUndefined();
    expect(cursorFromPage({ after: "", nextCursor: "guessed" }, "$.after")).toBeUndefined();
  });

  it("keeps reading the snake_case envelopes it always read", () => {
    expect(cursorFromPage({ next_cursor: "snake" })).toBe("snake");
    expect(cursorFromPage({ cursor: "bare" })).toBe("bare");
    expect(cursorFromPage({ pagination: { next: "link" } })).toBe("link");
  });
});
