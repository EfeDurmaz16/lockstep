import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseOpenApi } from "../src/parse.js";
import { generateSurfaces, validateValue } from "../src/generate.js";

const spec = readFileSync(resolve("examples/widget/openapi.yaml"), "utf8");

describe("parse widget OpenAPI", () => {
  const ir = parseOpenApi("examples/widget/openapi.yaml", spec);

  it("groups CRUD on users", () => {
    expect(ir.name).toBe("Widget");
    expect(ir.resources).toHaveLength(1);
    expect(ir.resources[0]?.operations.map((op) => op.kind).sort()).toEqual([
      "create",
      "delete",
      "get",
      "list",
      "update",
    ]);
  });

  it("keeps email as a required non-null string", () => {
    const user = ir.schemas.User;
    expect(user?.kind).toBe("object");
    if (user?.kind !== "object") throw new Error("User schema missing");
    const email = user.properties.email;
    expect(email).toEqual({ kind: "string", format: "email", nullable: false });
    expect(user.required).toContain("email");
  });
});

describe("generate", () => {
  const ir = parseOpenApi("examples/widget/openapi.yaml", spec);

  it("emits sdk, cli, mcp, docs, and a skill", () => {
    const files = generateSurfaces(ir).files;
    expect(files["sdk.ts"]).toContain("listUsers");
    expect(files["sdk.ts"]).toContain("async *listAllUsers");
    expect(files["sdk.ts"]).toContain("retry ? 2 : 1");
    expect(files["sdk.ts"]).toContain("class ApiError");
    expect(files["sdk.ts"]).toContain("this.users =");
    expect(files["sdk.ts"]).toContain("lastRequest");
    expect(files["sdk.ts"]).toContain("lockstep-generated/0.1");
    expect(files["sdk.py"]).toContain("lockstep-generated/0.1");
    expect(files["sdk.go"]).toContain("lockstep-generated/0.1");
    expect(files["sdk.py"]).toContain("def getUser");
    expect(files["sdk.py"]).toContain("def list_all_users");
    expect(files["sdk.py"]).toContain("class ApiError");
    expect(files["sdk.py"]).toContain("last_request");
    expect(files["sdk.go"]).toContain("func (c *WidgetClient)");
    expect(files["cli.ts"]).toContain("users");
    expect(files["cli.ts"]).toContain("--help");
    expect(files["adapter.ts"]).toContain("listUsers");
    expect(files["mcp.ts"]).toContain("getUser");
    expect(files["skills/users/SKILL.md"]).toContain("users.get");
  });

  it("sanitizes Polar colon operation ids into valid Python and TypeScript", () => {
    const polar = parseOpenApi("polar-slice", readFileSync(resolve("test/fixtures/polar-slice.yaml"), "utf8"));
    const files = generateSurfaces(polar).files;
    expect(files["sdk.py"]).toContain("def customers_list");
    expect(files["sdk.py"]).toContain("list=self.customers_list");
    expect(files["sdk.py"]).not.toContain("organizations:list");
    expect(files["sdk.ts"]).toContain("async customers_list");
    expect(files["sdk.ts"]).not.toMatch(/async customers:list/);
    const raw = generateSurfaces(polar, { sanitizeIds: false }).files;
    expect(raw["sdk.py"]).toContain("def customers:list");
  });

  it("python lie nulls email on get", () => {
    const files = generateSurfaces(ir, { pythonLie: true }).files;
    expect(files["sdk.py"]).toContain('data["email"] = None');
  });
});

describe("validateValue", () => {
  it("rejects null email", () => {
    expect(() =>
      validateValue(
        {
          kind: "object",
          properties: { email: { kind: "string", nullable: false } },
          required: ["email"],
          additional: false,
          nullable: false,
        },
        { email: null },
      ),
    ).toThrow(/email/);
  });
});
