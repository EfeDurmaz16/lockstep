// A helper pair that calls itself (a token getter and its refresh fallback) sits under every request of an
// SDK. A result that used a summary is never kept by the evaluator's memo, so every caller read the pair's
// bodies again; openai-node read 95,139 bodies for 1,825 functions. summaries.ts now keeps such a result
// when its cycles closed inside its own reading. This proves on a source with the pattern that the kept
// result is what reading again gives, and that the bodies read no longer grow with the callers.
import { afterEach, describe, expect, it } from "vitest";
import { auditReuse, type ReuseAudit } from "../src/read/eval/summaries.js";
import { readSnippetModel } from "./helpers/read.js";

const METHODS = 24;

/** A client whose every request goes through auth.token(), which falls back to auth.refresh(), which calls token() again. */
function sdk(): Record<string, string> {
  const resources = Array.from({ length: METHODS }, (_, at) => `  item${at}(id: string) {\n    return this.client.request("GET", "/v1/items${at}/" + id);\n  }`).join("\n");
  return {
    "src/auth.ts": [
      "export class Auth {",
      "  private cached: string | undefined;",
      "  token(scope: string): string {",
      "    if (this.cached) return this.cached;",
      "    return this.refresh(scope);",
      "  }",
      "  refresh(scope: string): string {",
      "    this.cached = undefined;",
      "    return this.token(scope + \"/refresh\");",
      "  }",
      "}",
    ].join("\n"),
    "src/client.ts": [
      'import { Auth } from "./auth";',
      "export class Client {",
      "  private auth = new Auth();",
      "  headers(scope: string) {",
      "    return { authorization: this.auth.token(scope) };",
      "  }",
      "  request(method: string, path: string) {",
      '    return fetch("https://api.example.test" + path, { method, headers: this.headers("api") });',
      "  }",
      "}",
    ].join("\n"),
    "src/items.ts": ['import { Client } from "./client";', "export class Items {", "  constructor(private client: Client) {}", resources, "}"].join("\n"),
  };
}

async function audited(again: boolean, read: () => Promise<unknown>): Promise<ReuseAudit> {
  const audit: ReuseAudit = { again, bodies: 0, reuses: 0, differences: [] };
  auditReuse(audit);
  try {
    await read();
  } finally {
    auditReuse(undefined);
  }
  return audit;
}

afterEach(() => auditReuse(undefined));

describe("a result whose cycles closed inside its own reading is kept", () => {
  it("reads the bodies under a self-calling helper once, and the requests are the same", async () => {
    let kept: string[] = [];
    let again: string[] = [];
    const shapes = (model: { requests: Array<{ shape: string; impl: string }> }): string[] => model.requests.map((fact) => `${fact.shape} ${fact.impl}`).sort();
    const reused = await audited(false, async () => (kept = shapes(await readSnippetModel("ts", sdk()))));
    const reread = await audited(true, async () => (again = shapes(await readSnippetModel("ts", sdk()))));
    expect(kept).toEqual(again);
    expect(kept).toHaveLength(METHODS);
    expect(reread.reuses).toBeGreaterThan(0);
    expect(reread.differences).toEqual([]);
    // Reading again reads the helper pair for every method; kept, the bodies do not grow with the methods.
    expect(reread.bodies).toBeGreaterThan(METHODS * 2);
    expect(reused.bodies * 2).toBeLessThan(reread.bodies);
  });
});
