// Which host is the API: a browser HAR also holds telemetry, and request count
// alone picked an error tracker over the real API.
import { describe, expect, it } from "vitest";
import { recover } from "../src/recover/build.js";
import type { Exchange } from "../src/recover/types.js";

const sources = [{ id: "har:t", kind: "traffic" as const, label: "t.har", location: "t.har", items: 14, notes: [] }];

function call(method: string, url: string, auth = true): Exchange {
  return {
    source: "har:t",
    method,
    url,
    requestHeaders: auth ? { authorization: "Bearer [REDACTED]" } : {},
    ...(method === "POST" ? { requestBody: { mediaType: "application/json", text: "{\"event_id\":\"e1\"}" } } : {}),
    status: 200,
    responseHeaders: {},
    responseBody: { mediaType: "application/json", text: "{\"id\":\"x_1\"}" },
    where: `t.har#${url}`,
  };
}

const servers = (report: ReturnType<typeof recover>): string => ((report.document as { servers: Array<{ url: string }> }).servers[0]!.url);

describe("recover: picking the API host", () => {
  it("prefers the API over an error tracker that sent more requests", () => {
    const exchanges = [
      ...["/v1/users", "/v1/users/u_1", "/v1/orders", "/v1/orders/o_1", "/v1/items", "/v1/me"].map((path) => call("GET", `https://api.acme.test${path}`)),
      ...Array.from({ length: 8 }, () => call("POST", "https://o1.ingest.sentry.test/api/1/envelope/", false)),
    ];
    const report = recover({ sources, sdks: [], docs: [], exchanges });
    expect(servers(report)).toBe("https://api.acme.test");
    expect(report.summary.operations).toBeGreaterThan(3);
  });

  it("asks when two hosts look equally like the API", () => {
    const exchanges = [
      ...["/v1/users", "/v1/orders", "/v1/items"].map((path) => call("GET", `https://api.acme.test${path}`)),
      ...["/v2/boards", "/v2/cards", "/v2/lists", "/v2/members"].map((path) => call("GET", `https://api.other.test${path}`)),
    ];
    const report = recover({ sources, sdks: [], docs: [], exchanges });
    const item = report.review.find((entry) => entry.kind === "base-url");
    expect(item).toMatchObject({ severity: "high" });
    expect(item!.detail).toContain("https://api.acme.test");
    expect(item!.detail).toContain("https://api.other.test");
  });

  it("takes the host the docs name", () => {
    const exchanges = [
      ...["/v1/users", "/v1/orders"].map((path) => call("GET", `https://api.acme.test${path}`)),
      ...["/v2/boards", "/v2/cards", "/v2/lists", "/v2/members"].map((path) => call("GET", `https://api.other.test${path}`)),
    ];
    const docs = { source: "docs", filesRead: 1, endpoints: [], hosts: ["api.acme.test"], notes: [] };
    const report = recover({ sources: [...sources, { id: "docs", kind: "docs", label: "docs", location: "d", items: 0, notes: [] }], sdks: [], docs: [{ id: "docs", docs }], exchanges });
    expect(servers(report)).toBe("https://api.acme.test");
    expect(report.review.find((entry) => entry.kind === "base-url")).toBeUndefined();
  });
});
