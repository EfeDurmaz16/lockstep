import { describe, expect, it } from "vitest";
import { readSnippet } from "./helpers/read.js";

// A default import binds the class the module exports as default, whatever its local name
// (customerio-node: `import Request from "./request"` with `export default class CIORequest`).
describe("a class imported by its default export", () => {
  it("binds this.request.post to the class the module exports as default", async () => {
    const facts = await readSnippet("ts", {
      "lib/request.ts": `export default class CIORequest {
  constructor(private readonly key: string) {}
  async handler(options: { method: string; uri: string }): Promise<unknown> {
    return fetch(options.uri, { method: options.method, headers: { authorization: this.key } });
  }
  post(uri: string) {
    return this.handler({ method: "POST", uri });
  }
}
`,
      "lib/api.ts": `import Request from "./request";

export class APIClient {
  request: Request;
  constructor(key: string) {
    this.request = new Request(key);
  }
  sendEmail() {
    return this.request.post("https://api.example.test/v1/send/email");
  }
}
`,
    });
    expect(facts.map((fact) => `${fact.verb} ${fact.pathTemplate}`)).toEqual(["POST /v1/send/email"]);
  });
});
