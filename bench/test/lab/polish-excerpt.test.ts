import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { specView, viewKit } from "../../../test/helpers/kit-gen.js";
import { tsSdkSource } from "../../lab/sdk-source.js";
import { firstResourceName } from "../../lab/kit-panel.js";
import { polishExcerptFromIr } from "../../lab/polish-excerpt.js";

describe("polish excerpt recipe", () => {
  it("keeps constructor, first resource, and ApiError from Harbor", () => {
    const spec = resolve("examples/harbor/openapi.yaml");
    const ir = specView(spec, readFileSync(spec, "utf8"));
    const sdk = tsSdkSource(viewKit(ir).files);
    const excerpt = polishExcerptFromIr(sdk, ir);
    expect(firstResourceName(ir)).toBe("customers");
    // The client class and its constructor; the options are resolved by the vendored runtime's BaseClient.
    expect(excerpt).toContain("export class HarborClient extends BaseClient {");
    expect(excerpt).toContain("constructor(options?: ClientOptions)");
    expect(excerpt).toContain("export class CustomersResource");
    expect(excerpt).toContain("export class ApiError");
    expect(excerpt.split("\n").length).toBeLessThanOrEqual(80);
  });
});
