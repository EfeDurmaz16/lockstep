import { describe, expect, test } from "vitest";
import { code, SourceFile } from "../src/codegen/file.js";
import { CodegenCollision, Scope } from "../src/codegen/scope.js";
import { external, sym } from "../src/codegen/sym.js";
import { pyWriter } from "../src/codegen/writers/py.js";
import { tsWriter } from "../src/codegen/writers/ts.js";

describe("Scope", () => {
  test("a second declaration of a name throws CodegenCollision and renames nothing", () => {
    const scope = new Scope("sdk/resources/orders.ts");
    const first = scope.declare("Orders", "sdk/resources/orders", "both", "resource orders");
    expect(first).toEqual({ id: "sdk/resources/orders#Orders", name: "Orders", module: "sdk/resources/orders", kind: "both" });
    let caught: unknown;
    try {
      scope.declare("Orders", "sdk/resources/orders", "type", "type Orders");
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(CodegenCollision);
    const collision = caught as CodegenCollision;
    expect([collision.scope, collision.name, collision.first, collision.second]).toEqual(["sdk/resources/orders.ts", "Orders", "resource orders", "type Orders"]);
    expect(scope.names()).toEqual(["Orders"]);
  });

  test("a reserved name throws, here and in nested scopes; shadowing a parent's declaration is allowed", () => {
    const file = new Scope("file", { reserved: ["withOptions"] });
    file.declare("list", "m", "value", "function list");
    const klass = new Scope("class Orders", { parent: file, reserved: ["request"] });
    expect(() => klass.declare("request", "m", "value", "method request")).toThrow(CodegenCollision);
    expect(() => klass.declare("withOptions", "m", "value", "method withOptions")).toThrow(/reserved name of file/);
    expect(klass.declare("list", "m", "value", "method list").name).toBe("list");
    expect(klass.has("withOptions")).toBe(true);
    expect(klass.has("missing")).toBe(false);
  });

  test("two different symbols a file spells the same way throw at render", () => {
    const file = new SourceFile({ path: "sdk/index.ts", module: "sdk/index", writer: tsWriter });
    file.add(code`export type A = ${sym("sdk/models/a", "Order", "type")} | ${sym("sdk/models/b", "Order", "type")};`);
    expect(() => file.render()).toThrow(CodegenCollision);
    const own = new SourceFile({ path: "pkg/x.py", module: "pkg/x", writer: pyWriter });
    own.declare(sym("pkg/x", "Client", "both"), code`class Client: ...`);
    own.add(code`\n_c: ${external("httpx", "Client", "type")}`);
    expect(() => own.render()).toThrow(CodegenCollision);
  });
});
