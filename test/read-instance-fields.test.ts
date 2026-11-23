import { describe, expect, it } from "vitest";
import { readSnippetModel } from "./helpers/read.js";

// An instance carries what its constructor stored only where the reader can read it: a field the `new` site
// fills with something unreadable is read from the class, as a hole named after the field (sprites-js).
describe("constructor fields the new site leaves unreadable", () => {
  it("keeps the field a hole, so the request stays readable", async () => {
    const model = await readSnippetModel("ts", {
      "src/sprite.ts": `export class Sprite {
  constructor(readonly name: string, private readonly baseURL: string) {}
  policy(): Promise<Response> {
    return fetch(\`\${this.baseURL}/v1/sprites/\${encodeURIComponent(this.name)}/policy\`, { method: "GET" });
  }
}
`,
      "src/client.ts": `import { Sprite } from "./sprite";

export class SpritesClient {
  constructor(private readonly baseURL = "https://api.example.test") {}
  sprite(name: string): Sprite {
    return new Sprite(name, this.baseURL);
  }
}

export function demo(client: SpritesClient): Promise<Response> {
  return new Sprite(process.argv.slice(2).join("/"), "https://api.example.test").policy();
}
`,
    });
    expect(model.requests.map((fact) => `${fact.verb} ${fact.pathTemplate}`)).toContain("GET /v1/sprites/{name}/policy");
    expect(model.unread.filter((site) => site.reason === "dynamic-path")).toEqual([]);
  });
});

describe("constructor arguments of one class hierarchy", () => {
  it("binds a field to the class every site passes in common: a base and its subclass", async () => {
    // weaviate: one site passes a ConnectionREST, another a ConnectionGRPC (a subclass); both have delete.
    const model = await readSnippetModel("ts", {
      "src/http.ts": `export class ConnectionREST {
  delete(path: string): Promise<Response> {
    return fetch("https://api.example.test/v1" + path, { method: "DELETE" });
  }
}
export class ConnectionGRPC extends ConnectionREST {}
`,
      "src/deleter.ts": `export class Deleter {
  constructor(private readonly client: any) {}
  do(): Promise<Response> {
    return this.client.delete("/batch/objects");
  }
}
`,
      "src/index.ts": `import { ConnectionGRPC, ConnectionREST } from "./http";
import { Deleter } from "./deleter";

export const viaRest = () => new Deleter(new ConnectionREST());
export const viaGrpc = () => new Deleter(new ConnectionGRPC());
`,
    });
    expect(model.requests.map((fact) => `${fact.verb} ${fact.pathTemplate}`)).toContain("DELETE /v1/batch/objects");
  });
});
