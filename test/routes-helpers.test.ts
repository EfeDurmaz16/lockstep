import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { judgedRequests, type SdkModel } from "../src/read/model.js";
import { extractRoutes } from "../src/routes/extract.js";
import { readSnippetModel } from "./helpers/read.js";

const DIR = resolve("test/fixtures/adapt-v2/helpers");

async function routes(file: string): Promise<string[]> {
  return (await extractRoutes(resolve(DIR, file))).callSites.map((site) => `${site.verb} ${site.path} ${site.method}`);
}

// The JavaScript cases read through readSnippet. resend-like.mjs keeps the resource classes of resend 6.38.1 and
// not its Resend client, so `this.resend.get(url)` calls a method of an object the reader cannot type: the verb
// is only a name. Each request is a name-guess-only unread site whose snippet carries the path the helpers built
// (OLD: the same paths with GET read from the name).
const RESEND_LIKE = { "resend-like.mjs": readFileSync(resolve(DIR, "resend-like.mjs"), "utf8") };
const read = (): Promise<SdkModel> => readSnippetModel("js", RESEND_LIKE);
const snippetsOf = (model: SdkModel, impl: (name: string) => boolean): string[] => model.unread.filter((site) => impl(site.impl)).map((site) => site.snippet);

// Each case is a call site the route reader got wrong on resend 6.38.1 (cold-start audit B10 truth,
// published-sdk-audit C1): 25 list methods were unparsed and the inbox routes lost their prefix.
describe("routes: path helpers and scoping", () => {
  it("OLD GET /api-keys ApiKeys.list; NEW the path through a helper that takes the base path as its first argument, on a name-guess-only site", async () => {
    const model = await read();
    expect(model.unread.find((site) => site.impl === "ApiKeys.list")).toMatchObject({ reason: "name-guess-only", pathPrefix: "/api-keys" });
    expect(snippetsOf(model, (name) => name === "ApiKeys.list")[0]).toContain("this.resend.get(/api-keys)");
  });

  it("OLD GET /inboxes/{idOrEmail}/drafts[/{draftId}]; NEW the same paths through the nested helper with an early return, on name-guess-only sites", async () => {
    const snippets = snippetsOf(await read(), (name) => name.startsWith("InboxDrafts."));
    expect(snippets.some((text) => text.includes("/inboxes/{inboxId}/drafts)"))).toBe(true);
    expect(snippets.some((text) => text.includes("/inboxes/{inboxId}/drafts/{draftId}"))).toBe(true);
    expect(snippets.some((text) => text.includes("(/drafts"))).toBe(false);
  });

  it("OLD GET /contacts and GET /segments/{segmentId}/contacts; NEW both paths of the variable declared twice, bound to the declaration in scope, on name-guess-only sites", async () => {
    const snippets = snippetsOf(await read(), (name) => name === "Contacts.list");
    expect(snippets.some((text) => text.includes("(/contacts)"))).toBe(true);
    expect(snippets.some((text) => text.includes("/segments/{segmentId}/contacts"))).toBe(true);
  });

  it("OLD nothing of the resend-like bundle unparsed; NEW no request read and one name-guess-only site per request, nothing else unread", async () => {
    const model = await read();
    expect(judgedRequests(model)).toEqual([]);
    expect(model.unread.map((site) => site.reason)).toEqual(Array(5).fill("name-guess-only"));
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
