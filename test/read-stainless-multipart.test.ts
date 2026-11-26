import { describe, expect, it } from "vitest";
import { readSnippetModel } from "./helpers/read.js";

// Stainless TypeScript file uploads hand their options to multipartFormRequestOptions(opts, client), which
// sends the body as multipart form fields under the same keys (eval/values.ts RUNTIME_HELPERS): the body is
// the method's own argument, not one the reader could not follow.
describe("Stainless multipart request options", () => {
  it("binds the body of a multipart upload to the method's body argument", async () => {
    const model = await readSnippetModel("ts", {
      ".stats.yml": "configured_endpoints: 1\n",
      "src/resources/files.ts": `import { multipartFormRequestOptions } from "../internal/uploads";

export class Files {
  constructor(private _client: any) {}

  create(body: { file: unknown; purpose: string }, options?: object): Promise<unknown> {
    return this._client.post("/files", multipartFormRequestOptions({ body, ...options }, this._client));
  }
}
`,
    });
    expect(model.generator?.name).toBe("stainless");
    const create = model.methods.find((method) => method.callPath.endsWith("create"));
    expect(create?.routes?.map((route) => [route.shape, route.body?.kind])).toEqual([["POST /files", "param"]]);
  });
});
