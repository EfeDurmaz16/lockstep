import { describe, expect, it } from "vitest";
import { groupingTags, groupResources, type GroupingRow } from "../src/shape.js";

describe("resource grouping", () => {
  it("names resources by usable first tag, falls back to the path, and lists them by name", () => {
    const rows: GroupingRow[] = [
      { method: "get", path: "/v1/widgets", tags: ["Widgets"] },
      { method: "post", path: "/v1/widgets", tags: ["Widgets"] },
      { method: "get", path: "/v1/gadgets/{id}", tags: ["default"] },
      { method: "get", path: "/v1/orders?beta=true", tags: [] },
    ];
    expect(groupResources(rows)).toEqual({
      names: ["widgets", "widgets", "gadgets", "orders"],
      order: ["gadgets", "orders", "widgets"],
    });
  });

  it("does not let one tag swallow a large API", () => {
    // 31 operations, 13 tagged "everything" (42 percent): the tag is a dump, the paths name the resources.
    const rows: GroupingRow[] = Array.from({ length: 31 }, (_, index) => ({
      method: "get",
      path: `/things${index % 2}/{id}`,
      tags: index < 13 ? ["everything"] : [`tag${index}`],
    }));
    const { names } = groupResources(rows);
    expect(names.slice(0, 13).every((name) => name.startsWith("things"))).toBe(true);
    expect(names[13]).toBe("tag13");
  });

  it("reads an authored resource_verb operationId when the path names the same entity", () => {
    const { names } = groupResources([{ method: "get", path: "/userProfiles", tags: [], operationId: "userProfiles_list" }]);
    expect(names).toEqual(["userProfiles"]);
  });

  it("reads tags only when the first one is a string", () => {
    expect(groupingTags(["a", 2, "b"])).toEqual(["a", "b"]);
    expect(groupingTags([2, "b"])).toEqual([]);
    expect(groupingTags("a")).toEqual([]);
    expect(groupingTags(undefined)).toEqual([]);
  });
});
