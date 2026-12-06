// lockstep fleet: the command over the fleet door (design PR 10 section 3.11), and the modules of the old fleet that
// stay: the docs reader (src/routes/docs.ts), the registry reads (src/routes/registry.ts) and the fetched-source caps
// (src/routes/source.ts). The cases that asserted a finding kind on routes/fleet.ts buildFleet moved to
// test/fleet-view.test.ts, where they run the fleet door on source folders.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { runFleet } from "../src/commands/fleet.js";
import { distinctLabels } from "../src/org/judged/explicit.js";
import { judgedExit } from "../src/org/report/fleet-view.js";
import type { JudgedReport } from "../src/org/report/model.js";
import { extractDocsText } from "../src/routes/docs.js";
import { escapeGoModule, fetchRelease, registryUrl, type FetchLike } from "../src/routes/registry.js";
import { resolveSource } from "../src/routes/source.js";
import { createRuntimeContext } from "../src/runtime/index.js";
import { typedClaimsFleetFixtures, typedFleetFixtures } from "./helpers/read.js";

// The fleet fixtures with the node client's transport typed as jotform-api-nodejs types it (AxiosInstance): with
// the fixture's `inner: any` every node verb is only a method name, which the reader never takes for a request
// (test/routes.test.ts reads both). Everything else is the fixture as committed.
const TYPED = typedFleetFixtures();
afterAll(() => TYPED.remove());
const F = TYPED.dir;
const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});
const temp = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  scratch.push(dir);
  return dir;
};

function fakeFetch(bodies: Record<string, unknown>): FetchLike {
  return async (url) => {
    const body = bodies[url];
    return { ok: body !== undefined, status: body === undefined ? 404 : 200, json: async () => body, arrayBuffer: async () => new ArrayBuffer(0) };
  };
}

/** `lockstep fleet` in this process, with no ambient environment and a fixed clock. */
async function fleet(argv: string[], cwd = F): Promise<{ code: number; out: string; err: string }> {
  let out = "";
  let err = "";
  const runtime = createRuntimeContext({ processEnv: {}, cwd, cacheDir: temp("lockstep-fleet-cache-"), now: () => new Date("2026-12-06T12:00:00Z") });
  const code = await runFleet(argv, runtime, { out: (text) => (out += text), err: (text) => (err += text) });
  return { code, out, err };
}

const readReport = (dir: string): JudgedReport => JSON.parse(readFileSync(join(dir, "report.json"), "utf8")) as JudgedReport;

describe("fleet: verdicts and exit codes", () => {
  it("exits 0 when two SDKs agree, and --out writes fleet.json, report.json and report.html", async () => {
    const dir = temp("fleet-agree-");
    mkdirSync(join(dir, "js"));
    mkdirSync(join(dir, "py"));
    writeFileSync(join(dir, "js/a.js"), "const axios = require('axios');\nclass A { list() { return axios.get('/notes'); } get(id) { return axios.get(`/notes/${id}`); } }");
    writeFileSync(join(dir, "py/b.py"), "class B:\n    def list(self):\n        return self.session.get('/notes')\n    def get(self, note_id):\n        return self.session.get('/notes/' + note_id)\n");
    const result = await fleet(["js=js", "py=py", "--no-registry", "--out", "out"], dir);
    expect(result.code).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, "out/fleet.json"), "utf8")).schema).toBe("lockstep.fleet/v1");
    expect(readReport(join(dir, "out")).schema).toBe("lockstep.org-report/v2");
    expect(existsSync(join(dir, "out/report.html"))).toBe(true);
    expect(existsSync(join(dir, "out/fleet.md"))).toBe(false);
  });

  it("exits as the judged report says on drift: 2 (cannot judge) while the ledger holds the reader kinds back, with the drift in report.json", async () => {
    const out = temp("fleet-drift-");
    const drift = await fleet(["node=node", "python=python", "go=go", "--no-registry", "--out", out]);
    const report = readReport(out);
    expect(drift.code).toBe(judgedExit(report));
    expect(drift.code).toBe(2);
    // src/data/precision.json has no labels for the reader kinds yet: the verb drift is a candidate, held back.
    expect(report.findings.find((row) => row.kind === "verb-or-path-differs" && row.surface === "local/node")).toMatchObject({ disposition: "hidden", hiddenBecause: "kind-not-reliable" });
  });

  it("exits 2 when a source yields no requests to compare, and with one source", async () => {
    const blind = await fleet(["node=node", "docs=docs", "--no-registry"]);
    expect(blind.code).toBe(2);
    const one = await fleet(["node", "--no-registry"]);
    expect(one.code).toBe(2);
  });

  it("prints not judged with the reason in the text report and exits 2 when only one source can be compared", async () => {
    const claims = typedClaimsFleetFixtures();
    try {
      const result = await fleet(["notes=notes-js", "opaque=opaque-js", "--no-registry"], claims.dir);
      expect(result.code).toBe(2);
      expect(result.out).toMatch(/opaque sends requests in a way our reader resolves too rarely to judge it\. \(0 of 4 sites read, under the 0\.8 bar/);
    } finally {
      claims.remove();
    }
  });

  it("prints the lockstep.fleet/v1 view with --json, and refuses a bad command line with exit 2 before reading", async () => {
    const json = await fleet(["node=node", "python=python", "--no-registry", "--json"]);
    expect(JSON.parse(json.out)).toMatchObject({ schema: "lockstep.fleet/v1", surfaces: [expect.objectContaining({ id: "sdk:node" }), expect.objectContaining({ id: "sdk:python" })] });
    for (const argv of [[], ["node=node", "--stale-days", "30"], ["node=node", "--prove-on", "host"], ["node=node", "--spec", "missing.yaml"]]) {
      const bad = await fleet(argv);
      expect(bad.code, argv.join(" ")).toBe(2);
      expect(bad.out).toBe("");
    }
  });

  it("passes --min-severity and the sandbox flags to the judged run, and refuses a wrong value with exit 2", async () => {
    for (const [argv, message] of [
      [["--min-severity", "urgent"], /--min-severity is high, medium or low/],
      [["--sandbox-token-env", "SANDBOX_KEY"], /give the URL too/],
      [["--sandbox-base-url", "ftp://sandbox.example.test"], /http or https/],
    ] as Array<[string[], RegExp]>) {
      const bad = await fleet(["node=node", "python=python", "--no-registry", ...argv]);
      expect(bad.code, argv.join(" ")).toBe(2);
      expect(bad.err).toMatch(message);
    }
    const plain = temp("fleet-plain-");
    await fleet(["node=node", "python=python", "--no-registry", "--out", plain]);
    expect(readReport(plain).notJudged.find((row) => row.probe === "sandbox-evidence")).toMatchObject({ code: "needs-sandbox" });
    // Given a sandbox, the evidence probe runs: with no --spec file it says so instead of asking for a sandbox. No request is sent.
    const out = temp("fleet-sandbox-");
    const run = await fleet(["node=node", "python=python", "--no-registry", "--min-severity", "high", "--sandbox-base-url", "http://127.0.0.1:9", "--out", out]);
    const report = readReport(out);
    expect(run.code).toBe(judgedExit(report));
    expect(report.notJudged.find((row) => row.probe === "sandbox-evidence")).toMatchObject({ code: "no-reference", detail: expect.stringMatching(/no --spec file/) });
  });

  it("writes one self-contained HTML report", async () => {
    const out = temp("fleet-html-");
    await fleet(["node=node", "python=python", "go=go", "php=php", "--docs", "docs", "--no-registry", "--out", out]);
    const html = readFileSync(join(out, "report.html"), "utf8");
    expect(html).not.toMatch(/<script|<link|<img|src=|url\(/i);
    expect(html).toContain('<meta name="viewport"');
    expect(html).not.toContain("\u2014");
  });
});

describe("fleet: releases", () => {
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

  it("names the nearest heading or id in minified HTML instead of a line number", () => {
    const html = '<!doctype html><html><body><h2 id="create-user">Create user</h2><p><code>POST /users</code></p><h2>Delete user</h2><div>DELETE /users/{id}</div><p>Old clients called GET /legacy/users here.</p></body></html>';
    const endpoints = extractDocsText(html, "api.html");
    expect(endpoints.map((endpoint) => `${endpoint.shape} ${endpoint.context} ${endpoint.anchor}`)).toEqual([
      'DELETE /users/{} block "Delete user"',
      'GET /legacy/users prose "Delete user"',
      "POST /users code #create-user",
    ]);
  });

  it("never carries a credential from a docs sample into the report", () => {
    const [endpoint] = extractDocsText(`curl -u key_ab12cd:pass99 -H 'Authorization: Bearer sk_live_51Habcdefgh' "https://api.x.test/things?api_key=abc123&limit=2"`, "a.md");
    expect(endpoint!.shape).toBe("GET /things");
    expect(endpoint!.snippet).not.toMatch(/sk_live_51Habcdefgh|abc123|key_ab12cd|pass99/);
    expect(endpoint!.snippet).toContain("REDACTED");
  });
});

describe("fleet: labels are checked facts", () => {
  it("suffixes every colliding SDK label with its language, and with its source when that is not enough", () => {
    const labels = distinctLabels([
      { label: "jotform", languages: ["ts"], source: "npm:jotform" },
      { label: "jotform", languages: ["python"], source: "pypi:jotform" },
      { label: "acme", languages: ["go"], source: "github:acme/a" },
      { label: "acme", languages: ["go"], source: "github:acme/b" },
      { label: "solo", languages: ["php"], source: "solo" },
    ]);
    expect(labels).toEqual(["jotform (ts)", "jotform (python)", "acme (github:acme/a)", "acme (github:acme/b)", "solo"]);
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
