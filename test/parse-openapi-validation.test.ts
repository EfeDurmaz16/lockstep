import { describe, expect, it } from "vitest";
import { parseOpenApi } from "./helpers/compat.js";

// One stray "-" turns paths into a YAML list. Coercing it to {} used to produce
// "0 operations, 0 omitted", which check then read as a spec that declares
// nothing and reported PASS. Every command loads a spec through parseOpenApi,
// so refusing it here is the whole guard.
const MALFORMED_PATHS = `openapi: 3.1.0
info:
  title: Malformed paths
  version: 1.0.0
paths:
  - /widgets
`;

describe("OpenAPI document validation", () => {
  it("rejects a declared paths value that is not an object", () => {
    expect(() => parseOpenApi("malformed-paths.yaml", MALFORMED_PATHS)).toThrow(
      "malformed-paths.yaml is not an OpenAPI document: paths must be an object.",
    );
  });

  it("still accepts a webhooks-only document, which declares no paths at all", () => {
    const ir = parseOpenApi(
      "webhooks-only.yaml",
      `openapi: 3.1.0
info:
  title: Webhooks only
  version: 1.0.0
webhooks:
  widgetCreated:
    post:
      operationId: widgetCreated
      responses:
        "200": { description: ok }
`,
    );

    expect(ir.resources).toHaveLength(0);
    expect(ir.webhooks?.events).toHaveLength(1);
  });
});
