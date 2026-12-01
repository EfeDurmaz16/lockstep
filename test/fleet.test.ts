import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { distinctLabels, fleetReport, runFleet } from "../src/routes/command.js";
import { extractDocsText } from "../src/routes/docs.js";
import { buildFleet, evidenceLocation, type SurfaceInput, type SurfaceRoute } from "../src/routes/fleet.js";
import { escapeGoModule, fetchRelease, registryUrl, type FetchLike } from "../src/routes/registry.js";
import { renderHtml, renderMarkdown } from "../src/routes/render.js";
import { resolveSource } from "../src/routes/source.js";
import { typedFleetFixtures } from "./helpers/read.js";

// The fleet fixtures with the node client's transport typed as jotform-api-nodejs types it (AxiosInstance): with
// the fixture's `inner: any` every node verb is only a method name, which the reader never takes for a request
// (test/routes.test.ts reads both). Everything else is the fixture as committed.
const TYPED = typedFleetFixtures();
afterAll(() => TYPED.remove());
const F = TYPED.dir;
const SDKS = ["node", "python", "go", "php", "ruby", "java"].map((name) => `${name}=${join(F, name)}`);
const NOW = new Date("2026-11-17T00:00:00Z");

function route(verb: SurfaceRoute["verb"], path: string, extra: Partial<SurfaceRoute> = {}): SurfaceRoute {
  return { verb, path, query: [], body: [], paramsKnown: false, file: "src.x", line: 1, ...extra };
}

function sdk(id: string, routes: SurfaceRoute[], extra: Partial<SurfaceInput> = {}): SurfaceInput {
  return { id: `sdk:${id}`, kind: "sdk", label: id, source: id, routes, ...extra };
}

function fakeFetch(bodies: Record<string, unknown>): FetchLike {
  return async (url) => {
    const body = bodies[url];
    return { ok: body !== undefined, status: body === undefined ? 404 : 200, json: async () => body, arrayBuffer: async () => new ArrayBuffer(0) };
  };
}

describe("fleet: injected drift across six SDKs and docs", async () => {
  const { report } = await fleetReport({ sources: SDKS, json: false, docs: join(F, "docs"), registry: false, now: NOW });
  const find = (kind: string): typeof report.findings => report.findings.filter((finding) => finding.kind === kind);

  it("reports the verb disagreement with evidence on both sides", () => {
    const [finding] = find("verb-drift");
    expect(finding!.title).toBe("/user/history: python, go, php, ruby, java and docs send GET, node sends POST");
    expect(finding!.severity).toBe("high");
    expect(finding!.surfaces).toEqual(["sdk:node"]);
    expect(finding!.evidence).toContainEqual({ surface: "sdk:node", file: "lib/user.ts", line: 20, where: "User.getHistory" });
    expect(finding!.evidence).toContainEqual({ surface: "sdk:python", file: "formo.py", line: 29, where: "FormoClient.get_history" });
  });

  it("reports the stray /v1 prefix once, not also as a missing route", () => {
    const [finding] = find("prefix-drift");
    expect(finding!.title).toBe("node uses GET /v1/user/logout; python, go, php, ruby, java and docs use /user/logout");
    expect(report.findings.filter((entry) => entry.operations.includes("GET /user/logout"))).toHaveLength(1);
  });

  it("groups documented routes no SDK implements and ranks them high", () => {
    const missing = find("missing-in-sdk").filter((finding) => finding.severity === "high");
    expect(missing.map((finding) => finding.title).sort()).toEqual(["/label: 3 operations in the docs, missing in every SDK", "GET /user/labels in the docs, missing in every SDK"]);
    expect(missing.flatMap((finding) => finding.operations).sort()).toEqual(["DELETE /label/{}", "GET /user/labels", "POST /label", "PUT /label/{}"]);
  });

  it("names the one SDK that lacks a documented route", () => {
    const finding = find("missing-in-sdk").find((entry) => entry.severity === "medium")!;
    expect(finding.title).toBe("DELETE /form/{formId} in the docs, missing in php");
    expect(finding.surfaces).toEqual(["sdk:php"]);
  });

  it("separates undocumented routes in several SDKs from a route only one SDK has", () => {
    expect(find("undocumented").map((finding) => finding.title)).toEqual(["PUT /form/{formID}/title called by php and ruby, not in the docs"]);
    // OLD two SDK-only routes. NEW the Ruby frontend reads GET /form/{formID}/webhooks, which the ruby fixture sends
    // (Net::HTTP.get_response in every wrapper), next to the old extractor's POST from the wrapper's name.
    expect(find("sdk-only").map((finding) => finding.title)).toEqual(["GET /form/{formID}/webhooks only in ruby", "GET /status only in java", "GET /user/report/{reportID} only in go"]);
  });

  // OLD node's query list (offset, limit, orderby, direction) was read from the PaginationParameters interface
  // its spread names, so "direction (not in python, go, php and java)" was reported. NEW the TypeScript frontend
  // does not read the fields of an interface: node's list is open and is left out of the comparison, like ruby's.
  it("reports parameter name differences only between SDKs whose lists were fully read", () => {
    const [finding] = find("param-drift");
    expect(finding!.operations).toEqual(["GET /user/forms"]);
    expect(finding!.detail).toContain("orderby (not in go, php and java)");
    expect(finding!.detail).not.toContain("direction");
    expect(finding!.surfaces).not.toContain("sdk:ruby");
    expect(finding!.surfaces).not.toContain("sdk:node");
  });

  it("joins a docs example value with the SDK parameter in the same position", () => {
    const row = report.matrix.find((entry) => entry.shape === "DELETE /form/{}")!;
    expect(row.presentIn).toContain("docs");
    expect(report.matrix.some((entry) => entry.shape.includes("231456789012"))).toBe(false);
  });

  it("orders findings high first and says the verdict", () => {
    const order = report.findings.map((finding) => finding.severity);
    expect(order).toEqual([...order].sort((a, b) => ["high", "medium", "low", "info"].indexOf(a) - ["high", "medium", "low", "info"].indexOf(b)));
    // OLD 17 operations; then 18 with ruby's GET /form/{formID}/webhooks; NEW 17 with 6 in every surface: node's
    // GET /v1/user/logout and everyone else's /user/logout are one operation (the prefix-drift pair is one row).
    expect(report.summary).toMatchObject({ verdict: "drift", operations: 17, inEverySurface: 6 });
    expect(report.reference).toBe("docs");
  });

  it("renders Markdown and one self-contained HTML file", () => {
    const html = renderHtml(report);
    expect(html).not.toMatch(/<script|<link|<img|src=|url\(/i);
    expect(html).toContain("missing in every SDK");
    expect(html).toContain('<meta name="viewport"');
    expect(html).not.toContain("\u2014");
    const markdown = renderMarkdown(report);
    expect(markdown).toContain("| `DELETE /form/{formId}` | yes | yes | yes | **missing** | yes | yes | yes |");
  });
});

describe("fleet: verdicts and exit codes", () => {
  it("exits 0 when two SDKs agree", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fleet-agree-"));
    try {
      writeFileSync(join(dir, "a.js"), "const axios = require('axios');\nclass A { list() { return axios.get('/notes'); } get(id) { return axios.get(`/notes/${id}`); } }");
      writeFileSync(join(dir, "b.py"), "class B:\n    def list(self):\n        return self.session.get('/notes')\n    def get(self, note_id):\n        return self.session.get('/notes/' + note_id)\n");
      const result = await runFleet({ sources: [`js=${join(dir, "a.js")}`, `py=${join(dir, "b.py")}`], json: false, registry: false, out: join(dir, "out") });
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain("no drift");
      expect(JSON.parse(readFileSync(join(dir, "out/fleet.json"), "utf8")).schema).toBe("lockstep.fleet/v1");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("exits 1 on drift and 2 when a source yields no routes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fleet-exit-"));
    try {
      const drift = await runFleet({ sources: [`node=${join(F, "node")}`, `python=${join(F, "python")}`], json: false, registry: false, out: join(dir, "a") });
      expect(drift.exitCode).toBe(1);
      const blind = await runFleet({ sources: [`node=${join(F, "node")}`, `docs=${join(F, "docs")}`], json: false, registry: false, out: join(dir, "b") });
      expect(blind.exitCode).toBe(2);
      expect(blind.stdout).toContain("cannot judge");
      const one = await runFleet({ sources: [join(F, "node")], json: false, registry: false, out: join(dir, "c") });
      expect(one.exitCode).toBe(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("uses the majority as reference when there is no spec or docs", () => {
    const shared = [route("GET", "/a"), route("GET", "/b")];
    const report = buildFleet([sdk("one", shared), sdk("two", shared), sdk("three", [route("GET", "/a")])], { now: NOW });
    expect(report.reference).toBe("majority");
    expect(report.findings.map((finding) => `${finding.kind}: ${finding.title}`)).toEqual(["missing-in-sdk: GET /b in other SDKs, missing in three"]);
  });

  it("treats a /v1 prefix shared by a whole surface as its base path", () => {
    const report = buildFleet([sdk("one", [route("GET", "/v1/a"), route("GET", "/v1/b"), route("GET", "/v1/c")]), sdk("two", [route("GET", "/a"), route("GET", "/b"), route("GET", "/c")])], { now: NOW });
    expect(report.summary.verdict).toBe("no-drift");
    expect(report.surfaces[0]!.basePath).toBe("/v1");
  });

  it("does not call an extra verb on one side verb drift", () => {
    const report = buildFleet([sdk("one", [route("GET", "/a"), route("POST", "/a")]), sdk("two", [route("GET", "/a")])], { now: NOW });
    expect(report.findings.map((finding) => finding.kind)).toEqual(["missing-in-sdk"]);
  });
});

describe("fleet: releases", () => {
  const release = (name: string, releasedAt: string) => ({ registry: "npm" as const, name, status: "ok" as const, latestVersion: "1.0.0", releasedAt, url: `https://registry.npmjs.org/${name}` });

  it("computes release lag against the newest release and flags unreleased commits", () => {
    const routes = [route("GET", "/a")];
    const report = buildFleet(
      [
        sdk("fresh", routes, { release: release("fresh", "2026-10-01T00:00:00Z") }),
        sdk("old", routes, { release: release("old", "2023-10-02T00:00:00Z"), lastCommit: "2025-10-01T00:00:00Z" }),
      ],
      { now: NOW },
    );
    const old = report.surfaces[1]!;
    expect(old).toMatchObject({ releaseLagDays: 1095, releaseAgeDays: 1142, unreleasedDays: 730 });
    expect(report.findings.map((finding) => `${finding.kind} ${finding.severity}`)).toEqual(["unreleased-changes medium", "stale-release medium"]);
    expect(report.summary.verdict).toBe("drift");
  });

  it("reads version and date from each registry's response shape", async () => {
    const fetch = fakeFetch({
      "https://registry.npmjs.org/@acme%2fsdk": { "dist-tags": { latest: "2.0.0" }, time: { "2.0.0": "2026-01-02T00:00:00.000Z" } },
      "https://pypi.org/pypi/acme/json": { info: { version: "1.2" }, urls: [{ upload_time_iso_8601: "2022-08-05T12:55:32.704353Z" }] },
      "https://repo.packagist.org/p2/acme/sdk.json": { packages: { "acme/sdk": [{ version: "8.5.0", time: "2026-11-13T03:12:32+00:00" }] } },
      "https://rubygems.org/api/v1/gems/acme.json": { version: "21.0.0", version_created_at: "2026-11-11T19:57:06.584Z" },
      // Maven reads repo1 maven-metadata.xml now (search.maven.org answered 0 for packages repo1 lists); lastUpdated is the date.
      "https://repo1.maven.org/maven2/com/acme/acme-java/maven-metadata.xml": "<metadata><versioning><release>29.3.0</release><versions><version>29.3.0</version></versions><lastUpdated>20231114221320</lastUpdated></versioning></metadata>",
      "https://proxy.golang.org/github.com/!acme/sdk-go/@latest": { Version: "v2.0.0", Time: "2022-02-16T08:47:19Z" },
    });
    const read = async (registry: Parameters<typeof fetchRelease>[0]["registry"], name: string): Promise<string> => {
      const info = await fetchRelease({ registry, name }, fetch);
      return `${info.status} ${info.latestVersion} ${info.releasedAt}`;
    };
    expect(await read("npm", "@acme/sdk")).toBe("ok 2.0.0 2026-01-02T00:00:00.000Z");
    expect(await read("pypi", "acme")).toBe("ok 1.2 2022-08-05T12:55:32.704Z");
    expect(await read("packagist", "acme/sdk")).toBe("ok 8.5.0 2026-11-13T03:12:32.000Z");
    expect(await read("rubygems", "acme")).toBe("ok 21.0.0 2026-11-11T19:57:06.584Z");
    expect(await read("maven", "com.acme:acme-java")).toBe("ok 29.3.0 2023-11-14T22:13:20.000Z");
    expect(await read("go", "github.com/Acme/sdk-go")).toBe("ok v2.0.0 2022-02-16T08:47:19.000Z");
  });

  it("reports a missing package and a network failure as statuses, never a throw", async () => {
    expect((await fetchRelease({ registry: "rubygems", name: "nope" }, fakeFetch({}))).status).toBe("not-found");
    const failing: FetchLike = async () => {
      throw new Error("offline");
    };
    expect(await fetchRelease({ registry: "npm", name: "x" }, failing)).toMatchObject({ status: "error", detail: "offline" });
    expect(escapeGoModule("github.com/Azure/SDK")).toBe("github.com/!azure/!s!d!k");
    expect(registryUrl({ registry: "packagist", name: "Acme/SDK" })).toBe("https://repo.packagist.org/p2/acme/sdk.json");
  });
});

describe("fleet: docs reader", () => {
  it("reads verb and path from prose, tables and headings in Markdown", () => {
    const endpoints = extractDocsText(readFileSync(join(F, "docs/api.md"), "utf8"), "api.md");
    expect(endpoints.filter((endpoint) => endpoint.notation === "verb-path").map((endpoint) => `${endpoint.shape} @${endpoint.line}`)).toEqual([
      "GET /user @7",
      "GET /user/forms @11",
      "GET /user/history @12",
      "GET /user/logout @13",
      "GET /form/{} @17",
      "GET /form/{}/questions @19",
    ]);
  });

  it("reads curl samples: explicit verb, data implies POST, multi-line, example ids become holes", () => {
    const endpoints = extractDocsText(readFileSync(join(F, "docs/api.md"), "utf8"), "api.md").filter((endpoint) => endpoint.notation === "curl");
    expect(endpoints.map((endpoint) => endpoint.shape)).toEqual(["POST /form/{}/webhooks", "DELETE /form/{}", "GET /user/labels", "POST /label"]);
    expect(endpoints[0]).toMatchObject({ body: ["webhookURL"], query: [], host: "api.formo.test" });
    expect(endpoints[3]!.body).toEqual(["name"]);
  });

  it("reads a curl sample inside a script template and decodes entities in HTML", () => {
    const endpoints = extractDocsText(readFileSync(join(F, "docs/labels.html"), "utf8"), "labels.html");
    expect(endpoints.map((endpoint) => `${endpoint.shape} ${endpoint.notation}`)).toEqual(["DELETE /label/{} curl", "PUT /label/{} verb-path"]);
  });

  it("does not take the URL inside a data flag as the request target", () => {
    const [endpoint] = extractDocsText('curl -X POST -d "webhookURL=http://my.domain.tld/connect-to-DB.ext" "https://api.x.test/form/{id}/webhooks"', "a.md");
    expect(endpoint!.shape).toBe("POST /form/{}/webhooks");
  });
});

describe("fleet: verb drift needs a real disagreement", () => {
  it("does not report verb drift between two partial SDKs when a third has both verbs on that path", () => {
    const report = buildFleet(
      [sdk("full", [route("GET", "/s/{id}"), route("DELETE", "/s/{id}")]), sdk("reads", [route("GET", "/s/{id}")]), sdk("writes", [route("DELETE", "/s/{id}")])],
      { now: NOW },
    );
    expect(report.findings.map((finding) => finding.kind)).not.toContain("verb-drift");
    expect(report.findings.map((finding) => finding.kind).sort()).toEqual(["missing-in-sdk", "missing-in-sdk"]);
  });
});

describe("fleet: a surface the reader could not read is not judged", () => {
  const many = (prefix: string, count: number): SurfaceRoute[] => Array.from({ length: count }, (_, index) => route("GET", `/${prefix}/${index}`));
  const high = { ratio: 1, level: "high" as const, extracted: 20, unparsed: 0 };

  it("does not turn a low-confidence SDK's gaps into drift (resend-js against resend-ruby read with 1 site)", () => {
    const report = buildFleet(
      [
        sdk("resend (js)", many("emails", 12), { confidence: high }),
        sdk("resend (ruby)", [route("POST", "/rails/action_mailbox/resend/inbound_emails")], { confidence: { ratio: 0.01, level: "low", extracted: 1, unparsed: 0, basis: "1 of 70 public methods reach a call site this reader could see" } }),
      ],
      { now: NOW },
    );
    expect(report.surfaces.map((surface) => `${surface.label} ${surface.judged}`)).toEqual(["resend (js) true", "resend (ruby) false"]);
    expect(report.findings.map((finding) => finding.kind)).toEqual(["not-judged"]);
    expect(report.summary.verdict).toBe("cannot-judge");
    expect(report.summary.reason).toContain("1 of 70 public methods");
  });

  it("does not judge an SDK that reads under 30% of the fleet median, even at high confidence", () => {
    const report = buildFleet([sdk("a", many("x", 20), { confidence: high }), sdk("b", many("x", 20), { confidence: high }), sdk("c", many("x", 3), { confidence: high })], { now: NOW });
    expect(report.surfaces.find((surface) => surface.id === "sdk:c")).toMatchObject({ judged: false });
    expect(report.surfaces.find((surface) => surface.id === "sdk:c")!.notJudged).toContain("3 operation(s) against a fleet median of 20");
    expect(report.findings.filter((finding) => finding.surfaces.includes("sdk:c")).map((finding) => finding.kind)).toEqual(["not-judged"]);
  });

  it("still reports drift between the judged surfaces, and never says no drift while one is unjudged", () => {
    const drifting = buildFleet(
      [sdk("a", [...many("x", 10), route("GET", "/only-a")], { confidence: high }), sdk("b", many("x", 10), { confidence: high }), sdk("c", [route("GET", "/x/1")], { confidence: high })],
      { now: NOW },
    );
    expect(drifting.summary.verdict).toBe("drift");
    expect(drifting.findings.map((finding) => finding.title)).toContain("GET /only-a in other SDKs, missing in b");
    const quiet = buildFleet([sdk("a", many("x", 10), { confidence: high }), sdk("b", many("x", 10), { confidence: high }), sdk("c", [route("GET", "/x/1")], { confidence: high })], { now: NOW });
    expect(quiet.summary.verdict).toBe("cannot-judge");
    expect(quiet.summary.reason).toContain("No drift between the 2 judged surfaces");
  });

  it("exits 2 and says not judged when one SDK uses a call style the reader does not know", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fleet-blind-"));
    try {
      const methods = ["send", "get", "list", "cancel", "update", "remove"].map((name) => `      def ${name}(params) Mailer.deliver_now(:emails, params, :${name}) end`);
      writeFileSync(join(dir, "emails.rb"), ["module Acme", "  module Emails", "    class << self", ...methods, '      def ping() connection.get("/user") end', "    end", "  end", "end"].join("\n"));
      const result = await runFleet({ sources: [`node=${join(F, "node")}`, `ruby=${dir}`], json: false, registry: false, out: join(dir, "out") });
      expect(result.exitCode).toBe(2);
      expect(result.stdout).toContain("not judged");
      expect(result.stdout).not.toContain("only in node");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("fleet: the docs reader weighs where an endpoint was written", () => {
  it("treats any number in a docs path as an example id, but not a version after api", () => {
    const [deleted] = extractDocsText("curl https://api.x.test/v1/users/123 -X DELETE", "a.md");
    expect(deleted!.shape).toBe("DELETE /v1/users/{}");
    const [issue] = extractDocsText("GET /rest/api/2/issue", "a.md");
    expect(issue!.shape).toBe("GET /rest/api/2/issue");
  });

  it("marks an endpoint in the middle of a sentence as prose, and samples, headings, tables and list items as not", () => {
    const text = [
      "## GET /teams",
      "",
      "We removed GET /legacy/users in March.",
      "",
      "- GET /users/{id}: one user",
      "",
      "Send `POST /users` to create one.",
      "",
      "| GET | /reports |",
      "",
      "```",
      "PUT /users/{id}",
      "```",
      "",
      "PATCH /users/{id}",
    ].join("\n");
    expect(extractDocsText(text, "a.md").map((endpoint) => `${endpoint.shape} ${endpoint.context}`)).toEqual([
      "GET /teams heading",
      "GET /legacy/users prose",
      "GET /users/{} list",
      "POST /users code",
      "GET /reports table",
      "PUT /users/{} code",
      "PATCH /users/{} block",
    ]);
  });

  it("reports a documented route that only appears in prose at low severity, a sample at high", () => {
    const dir = mkdtempSync(join(tmpdir(), "fleet-prose-"));
    try {
      writeFileSync(join(dir, "changelog.md"), "## Changes\n\nWe removed GET /legacy/users in March.\n\n```\nGET /teams\n```\n\n- GET /a\n");
      const report = buildFleet(
        [
          sdk("one", [route("GET", "/a")]),
          sdk("two", [route("GET", "/a")]),
          { id: "docs", kind: "docs", label: "docs", source: dir, routes: extractDocsText(readFileSync(join(dir, "changelog.md"), "utf8"), "changelog.md").map((endpoint) => route(endpoint.verb, endpoint.path, { file: endpoint.file, line: endpoint.line, ...(endpoint.context === "prose" ? { prose: true } : {}) })) },
        ],
        { now: NOW },
      );
      const severity = (op: string): string | undefined => report.findings.find((finding) => finding.operations.includes(op))?.severity;
      expect(severity("GET /legacy/users")).toBe("low");
      expect(severity("GET /teams")).toBe("high");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("names the nearest heading or id in minified HTML instead of a line number", () => {
    const html = '<!doctype html><html><body><h2 id="create-user">Create user</h2><p><code>POST /users</code></p><h2>Delete user</h2><div>DELETE /users/{id}</div><p>Old clients called GET /legacy/users here.</p></body></html>';
    const endpoints = extractDocsText(html, "api.html");
    expect(endpoints.map((endpoint) => `${endpoint.shape} ${endpoint.context} ${endpoint.anchor}`)).toEqual([
      'DELETE /users/{} block "Delete user"',
      'GET /legacy/users prose "Delete user"',
      "POST /users code #create-user",
    ]);
    expect(evidenceLocation({ file: "api.html", line: 1, anchor: "#create-user" })).toBe("api.html #create-user");
  });

  it("never carries a credential from a docs sample into the report", () => {
    const [endpoint] = extractDocsText(`curl -u key_ab12cd:pass99 -H 'Authorization: Bearer sk_live_51Habcdefgh' "https://api.x.test/things?api_key=abc123&limit=2"`, "a.md");
    expect(endpoint!.shape).toBe("GET /things");
    expect(endpoint!.snippet).not.toMatch(/sk_live_51Habcdefgh|abc123|key_ab12cd|pass99/);
    expect(endpoint!.snippet).toContain("REDACTED");
  });
});

describe("fleet: labels and finding text are checked facts", () => {
  it("suffixes every colliding SDK label with its language, and with its source when that is not enough", () => {
    const labels = distinctLabels([
      { label: "jotform", languages: ["ts"], source: "npm:jotform" },
      { label: "jotform", languages: ["python"], source: "pypi:jotform" },
      { label: "acme", languages: ["go"], source: "github:acme/a" },
      { label: "acme", languages: ["go"], source: "github:acme/b" },
      { label: "solo", languages: ["php"], source: "solo" },
    ]).map((entry) => entry.label);
    expect(labels).toEqual(["jotform (ts)", "jotform (python)", "acme (github:acme/a)", "acme (github:acme/b)", "solo"]);
  });

  it("counts how many routes of the offender carry the prefix instead of asserting there are none", () => {
    const report = buildFleet(
      [
        sdk("one", [route("GET", "/user/logout"), route("GET", "/a"), route("GET", "/b")]),
        sdk("two", [route("GET", "/user/logout"), route("GET", "/a"), route("GET", "/b")]),
        { id: "docs", kind: "docs", label: "docs", source: "docs", routes: [route("GET", "/v1/user/logout"), route("POST", "/v1/webhooks"), route("GET", "/a"), route("GET", "/b")] },
      ],
      { now: NOW },
    );
    const finding = report.findings.find((entry) => entry.kind === "prefix-drift")!;
    expect(finding.detail).toContain("docs carries it on 2 route(s)");
    expect(finding.detail).not.toContain("No other route");
  });

  // Jotform: the docs write /v1/user/logout on that one operation only, the SDK sends /v1/... everywhere and its
  // /v1 base is stripped. The two rows were one operation that no surface covered on both sides.
  it("counts a docs /v1/x row and an SDK /x row with a stripped base as one covered operation", () => {
    const report = buildFleet(
      [
        sdk("python", [route("GET", "/v1/user/logout"), route("GET", "/v1/a"), route("GET", "/v1/b"), route("GET", "/v1/c")]),
        { id: "docs", kind: "docs", label: "docs", source: "docs", routes: [route("GET", "/v1/user/logout"), route("GET", "/a"), route("GET", "/b"), route("GET", "/c"), route("GET", "/d")] },
      ],
      { now: NOW },
    );
    expect(report.findings.filter((entry) => entry.kind === "prefix-drift")).toHaveLength(1);
    const logout = report.matrix.filter((row) => row.shape.endsWith("/user/logout"));
    expect(logout).toHaveLength(1);
    expect(logout[0]!.presentIn.sort()).toEqual(["docs", "sdk:python"]);
    expect(logout[0]!.cells.docs!.path).toBe("/v1/user/logout");
    expect(report.matrix.filter((row) => row.presentIn.includes("docs") && row.presentIn.includes("sdk:python"))).toHaveLength(4);
  });
});

describe("fleet: fetched sources", () => {
  const meta = { "dist-tags": { latest: "1.0.0" }, versions: { "1.0.0": { dist: { tarball: "https://registry.npmjs.org/big/-/big-1.0.0.tgz" } } } };
  const fetchWith = (archive: Partial<Awaited<ReturnType<FetchLike>>>): FetchLike => async (url) =>
    url.endsWith("/big")
      ? { ok: true, status: 200, json: async () => meta, arrayBuffer: async () => new ArrayBuffer(0) }
      : { ok: true, status: 200, json: async () => ({}), arrayBuffer: async () => new ArrayBuffer(0), ...archive };

  it("refuses an archive whose declared size is over the cap before reading it", async () => {
    const fetchImpl = fetchWith({ headers: { get: (name: string) => (name === "content-length" ? String(5_000) : null) }, arrayBuffer: async () => { throw new Error("must not read the body"); } });
    await expect(resolveSource("npm:big", { fetch: fetchImpl, maxBytes: 1_000 })).rejects.toThrow(/larger than/);
  });

  it("stops reading a stream that passes the cap when no size was declared", async () => {
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({ pull(controller) { pulled += 1; controller.enqueue(new Uint8Array(400)); if (pulled > 50) controller.close(); } });
    await expect(resolveSource("npm:big", { fetch: fetchWith({ headers: { get: () => null }, body }), maxBytes: 1_000 })).rejects.toThrow(/larger than/);
    expect(pulled).toBeLessThan(10);
  });
});
