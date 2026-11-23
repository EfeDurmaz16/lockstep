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
