import { describe, expect, it } from "vitest";
import { resolveUse } from "../src/graph/resolve.js";
import { GRAPH_FORMAT, isTypeRef, type Shape, type TypeDecl, type TypeId, type Use } from "../src/graph/types.js";

const id = (value: string): TypeId => value as TypeId;

function decl(name: string, shape: Shape, nullable = false): TypeDecl {
  return {
    id: id(name),
    origin: "component",
    hint: { authored: name.slice(2), words: [name.slice(2)] },
    shape,
    nullable,
    pointer: `#/components/schemas/${name.slice(2)}`,
    structural: "sha256:0",
  };
}

const ref = (target: string, nullable = false): Use => ({ id: id(target), nullable, origin: "#/x" });

describe("graph types", () => {
  it("names the format and tells a ref from a scalar", () => {
    expect(GRAPH_FORMAT).toBe("lockstep.graph/2");
    expect(isTypeRef(ref("c:A"))).toBe(true);
    expect(isTypeRef({ scalar: { kind: "string" }, nullable: false, origin: "#/x" })).toBe(false);
  });

  it("follows alias decls to the decl or scalar they name, carrying nullability", () => {
    const table = new Map<TypeId, TypeDecl>([
      [id("c:Address"), decl("c:Address", { kind: "object", fields: [], extra: "closed" })],
      [id("c:Home"), decl("c:Home", { kind: "alias", target: ref("c:Address") })],
      [id("c:MaybeHome"), decl("c:MaybeHome", { kind: "alias", target: ref("c:Home") }, true)],
      [id("c:Email"), decl("c:Email", { kind: "scalar", scalar: { kind: "string", format: "email" } })],
      [id("c:Contact"), decl("c:Contact", { kind: "alias", target: { scalar: { kind: "boolean" }, nullable: true, origin: "#/y" } })],
      [id("c:Loop1"), decl("c:Loop1", { kind: "alias", target: ref("c:Loop2") })],
      [id("c:Loop2"), decl("c:Loop2", { kind: "alias", target: ref("c:Loop1") })],
    ]);
    const lookup = (key: TypeId) => table.get(key);
    expect(resolveUse(lookup, ref("c:Address"))).toEqual({ decl: table.get(id("c:Address")), nullable: false });
    expect(resolveUse(lookup, ref("c:MaybeHome"))).toEqual({ decl: table.get(id("c:Address")), nullable: true });
    expect(resolveUse(lookup, ref("c:Home", true))).toEqual({ decl: table.get(id("c:Address")), nullable: true });
    expect(resolveUse(lookup, ref("c:Email"))).toEqual({ decl: table.get(id("c:Email")), scalar: { kind: "string", format: "email" }, nullable: false });
    expect(resolveUse(lookup, ref("c:Contact"))).toEqual({ decl: table.get(id("c:Contact")), scalar: { kind: "boolean" }, nullable: true });
    expect(resolveUse(lookup, { scalar: { kind: "integer", format: "int64" }, nullable: false, origin: "#/z" }))
      .toEqual({ scalar: { kind: "integer", format: "int64" }, nullable: false });
    expect(resolveUse(lookup, ref("c:Missing"))).toEqual({ nullable: false });
    expect(resolveUse(lookup, ref("c:Loop1"))).toEqual({ nullable: false });
  });
});
