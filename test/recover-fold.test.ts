// Human-readable ids (logins, slugs) do not look like ids, so traffic alone
// gave one operation per user. Siblings that differ in one segment, answer the
// same shape and number three or more are one route with a parameter.
import { describe, expect, it } from "vitest";
import { recover } from "../src/recover/build.js";
import type { Exchange, Provenance } from "../src/recover/types.js";

const sources = [{ id: "har:t", kind: "traffic" as const, label: "t.har", location: "t.har", items: 6, notes: [] }];
const get = (path: string, body: unknown): Exchange => ({
  source: "har:t",
  method: "GET",
  url: `https://api.acme.test${path}`,
  requestHeaders: {},
  status: 200,
  responseHeaders: {},
  responseBody: { mediaType: "application/json", text: JSON.stringify(body) },
  where: `t.har#${path}`,
});
type Doc = { paths: Record<string, Record<string, { parameters?: Array<{ name: string; "x-lockstep-source": Provenance }> }>> };

describe("recover: folding literal siblings", () => {
  const users = ["octocat", "torvalds", "ada-lovelace", "grace"].map((login) => get(`/v1/users/${login}`, { login, name: login, plan: "free" }));
  const repos = [get("/v1/repos/octocat/hello-world", { name: "hello-world", full_name: "octocat/hello-world", private: false }), get("/v1/repos/torvalds/linux", { name: "linux", full_name: "torvalds/linux", private: false })];

  it("folds four user logins into one templated route at low confidence and says which values", () => {
    const report = recover({ sources, sdks: [], docs: [], exchanges: [...users, ...repos] });
    const doc = report.document as unknown as Doc;
    expect(Object.keys(doc.paths).filter((path) => path.startsWith("/v1/users"))).toEqual(["/v1/users/{user}"]);
    const param = doc.paths["/v1/users/{user}"]!.get!.parameters!.find((entry) => entry.name === "user")!;
    expect(param["x-lockstep-source"].confidence).toBe("low");
    const item = report.review.find((entry) => entry.kind === "folded")!;
    expect(item.detail).toContain("octocat");
    expect(item.detail).toContain("ada-lovelace");
  });

  it("keeps two siblings apart and asks about them", () => {
    const report = recover({ sources, sdks: [], docs: [], exchanges: users.slice(0, 2) });
    const doc = report.document as unknown as Doc;
    expect(Object.keys(doc.paths).sort()).toEqual(["/v1/users/octocat", "/v1/users/torvalds"]);
    expect(report.review.find((entry) => entry.kind === "folded")).toMatchObject({ severity: "low" });
  });

  it("never folds collections that share a list wrapper", () => {
    const lists = ["/v1/users", "/v1/orders", "/v1/items"].map((path) => get(path, { data: [], has_more: false }));
    const report = recover({ sources, sdks: [], docs: [], exchanges: lists });
    expect(Object.keys((report.document as unknown as Doc).paths).sort()).toEqual(["/v1/items", "/v1/orders", "/v1/users"]);
  });

  it("never folds siblings that answer different shapes", () => {
    const mixed = [get("/v1/users/me", { login: "a", name: "a", plan: "pro", email: "a@x" }), ...users.slice(0, 2)];
    const report = recover({ sources, sdks: [], docs: [], exchanges: mixed });
    expect(Object.keys((report.document as unknown as Doc).paths)).toContain("/v1/users/me");
  });
});
