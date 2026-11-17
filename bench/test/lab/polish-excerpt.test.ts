import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseOpenApi } from "../../../src/parse.js";
import { generateSurfaces } from "../../../src/generate.js";
import { firstResourceName } from "../../lab/kit-panel.js";
import { polishExcerptFromIr } from "../../lab/polish-excerpt.js";

describe("polish excerpt recipe", () => {
  it("keeps constructor, first resource, and ApiError from Harbor", () => {
    const spec = resolve("examples/harbor/openapi.yaml");
    const ir = parseOpenApi(spec, readFileSync(spec, "utf8"));
    const sdk = generateSurfaces(ir).files["sdk.ts"] ?? "";
    const excerpt = polishExcerptFromIr(sdk, ir);
    expect(firstResourceName(ir)).toBe("customers");
    expect(excerpt).toContain("constructor(options:");
    expect(excerpt).toContain("this.options = { ...options, ");
    expect(excerpt).toContain("baseUrl: options.baseUrl ?? defaultBaseUrl()");
    expect(excerpt).toContain("export class CustomersResource");
    expect(excerpt).toContain("export class ApiError");
    expect(excerpt.split("\n").length).toBeLessThanOrEqual(80);
  });
});
