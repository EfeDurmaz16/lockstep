import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { extractRoutes } from "../src/routes/extract.js";

const DIR = resolve("test/fixtures/adapt-v2/helpers");

async function routes(file: string): Promise<string[]> {
  return (await extractRoutes(resolve(DIR, file))).callSites.map((site) => `${site.verb} ${site.path} ${site.method}`);
}

// Each case is a call site the route reader got wrong on resend 6.38.1 (cold-start audit B10 truth,
// published-sdk-audit C1): 25 list methods were unparsed and the inbox routes lost their prefix.
describe("routes: path helpers and scoping", () => {
  it("reads a path helper that takes the base path as its first argument", async () => {
    expect(await routes("resend-like.mjs")).toContain("GET /api-keys ApiKeys.list");
  });

  it("reads a multi-statement helper with an early return, nested inside another helper", async () => {
    const found = await routes("resend-like.mjs");
    expect(found).toContain("GET /inboxes/{idOrEmail}/drafts InboxDrafts.list");
    expect(found).toContain("GET /inboxes/{idOrEmail}/drafts/{draftId} InboxDrafts.get");
    expect(found.some((row) => row.startsWith("GET /drafts"))).toBe(false);
  });

  it("binds a variable declared twice in one function to the declaration in scope", async () => {
    const found = await routes("resend-like.mjs");
    expect(found).toContain("GET /contacts Contacts.list");
    expect(found).toContain("GET /segments/{segmentId}/contacts Contacts.list");
  });

  it("leaves nothing of the resend-like bundle unparsed", async () => {
    expect((await extractRoutes(resolve(DIR, "resend-like.mjs"))).unparsed).toEqual([]);
  });

  it("reads a Python Request[T](path=..., verb=\"post\") call and a path builder", async () => {
    expect(await routes("py/resend_like.py")).toEqual([
      "POST /emails Emails.send",
      "GET /emails/{email_id} Emails.get",
      "GET /emails Emails.list",
    ]);
  });

  it("follows a Python path helper defined in another file into an f-string", async () => {
    const found = await extractRoutes(resolve("test/fixtures/adapt-v2/py-module/mailish"), { languages: ["python"] });
    expect(found.callSites.map((site) => `${site.verb} ${site.path}`)).toContain("GET /inboxes/{inbox_id}/threads/{thread_id}/emails");
    expect(found.unparsed).toEqual([]);
  });
});
