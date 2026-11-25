import { tsSdkSource, pySdkSource } from "./helpers/kit-source.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { generateSurfaces, parseOpenApi } from "./helpers/compat.js";

function nestedAliases(ts: string, resource: string): string[] {
  // The namespace is a resource class now: read its class name off the client, then its methods.
  const classId = ts.match(new RegExp(`^  readonly ${resource}: (\\w+);$`, "m"))?.[1] ?? "";
  const block = ts.match(new RegExp(`^export class ${classId} \\{[\\s\\S]*?\\n\\}\\n`, "m"))?.[0] ?? "";
  return [...block.matchAll(/^  (?:async \*?)?([A-Za-z_][A-Za-z0-9_]*)\(/gm)].map((row) => row[1] ?? "").filter((name) => name !== "constructor");
}

describe("resource alias collisions", () => {
  it("disambiguates PUT/PATCH and sibling GETs without integer suffixes", () => {
    const ir = parseOpenApi("collision-widgets", readFileSync(resolve("test/fixtures/collision-widgets.yaml"), "utf8"));
    const files = generateSurfaces(ir).files;
    const ts = tsSdkSource(files) ?? "";
    const py = pySdkSource(files) ?? "";
    const aliases = nestedAliases(ts, "widgets");

    // PATCH is the update. The PUT beside it keeps the author's verb: replaceWidget is replace.
    expect(aliases).toContain("update");
    expect(aliases).toContain("replace");
    expect(aliases).not.toContain("patch");
    expect(aliases).not.toContain("put");
    expect(aliases).toContain("get");
    expect(aliases.some((name) => name === "getWidgetAlgorithm" || name === "getAlgorithm" || name === "algorithm")).toBe(true);
    expect(aliases.every((name) => !/_\d+$/.test(name))).toBe(true);
    expect(ts).not.toMatch(/widgets_update_\d/);
    expect(ts).not.toMatch(/widgets_get_\d/);
    expect(py).not.toMatch(/widgets_update_\d/);
    expect(py).not.toMatch(/=\s*self\.\w+_\d+/);
  });

  it("binds namespace aliases when an operation id has the namespace name", () => {
    const ir = parseOpenApi(
      "resource-op-collision",
      readFileSync(resolve("test/fixtures/resource-op-collision.yaml"), "utf8"),
    );
    const files = generateSurfaces(ir, { sanitizeIds: true }).files;
    const py = pySdkSource(files) ?? "";
    const cli = files["cli.ts"] ?? "";

    // Operation methods live on client.raw; the exchanges resource binds list to the renamed one.
    expect(py).toContain("list=self.raw.exchanges_2");
    expect(py).toContain("_data = self._client.raw.exchanges_2(");
    expect(cli).toContain("client.exchanges_2(");
    expect(cli).not.toContain("client.exchanges(");
  });
});

// Delta-review F4: the authored id supplies the words, each surface keeps its
// own house style. The py member stays snake_case.
const AUTHORED_STYLE = JSON.stringify({
  openapi: "3.0.3", info: { title: "S", version: "1" }, servers: [{ url: "https://s.example" }],
  paths: {
    "/#Action=DescribeAlpha": { post: { operationId: "describe_alpha", parameters: [{ name: "Action", in: "query", required: true, schema: { type: "string", enum: ["DescribeAlpha"] } }], responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object" } } } } } } },
    "/#Action=DescribeBeta": { post: { operationId: "describe_beta", parameters: [{ name: "Action", in: "query", required: true, schema: { type: "string", enum: ["DescribeBeta"] } }], responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object" } } } } } } },
  },
});

describe("authored aliases keep each surface's house style", () => {
  it("camelizes on js and snake_cases on py", () => {
    const ir = parseOpenApi("s", AUTHORED_STYLE);
    const files = generateSurfaces(ir, { sanitizeIds: true }).files;
    expect(tsSdkSource(files)).toMatch(/^  describe(Alpha|Beta)\(/m);
    expect(pySdkSource(files)).toMatch(/describe_(alpha|beta)=/);
    expect(pySdkSource(files)).not.toMatch(/describe(Alpha|Beta)=/);
  });
});
