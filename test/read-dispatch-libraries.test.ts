import { describe, expect, it } from "vitest";
import { readSnippetModel } from "./helpers/read.js";

// A library that builds its request methods from a spec at run time is dynamic dispatch (claims/witness.ts):
// a source built on it is not judged, and never reported as having nothing that sends (FR-15).
describe("libraries that build their methods from a spec at run time", () => {
  it("abstains dynamic-dispatch, never no-http-sites, for a client built with openapi-client-axios", async () => {
    const model = await readSnippetModel("ts", {
      "client.ts": `import OpenAPIClientAxios from "openapi-client-axios";

export class HttpClient {
  private api = new OpenAPIClientAxios({ definition: {} });
  async call(operationId: string, params: unknown): Promise<unknown> {
    const client = await this.api.init();
    const operation = (client as any)[operationId];
    return operation(params);
  }
}
`,
    });
    expect(model.requests).toEqual([]);
    expect(model.abstain?.code).toBe("dynamic-dispatch");
  });
});
