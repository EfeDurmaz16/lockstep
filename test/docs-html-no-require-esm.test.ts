// parse5 is an ES module only. Node 22.0 to 22.11 (package.json allows node >= 22) cannot require() an ES
// module, so no docs path may load parse5 through require. These tests run the built CLI and the routes view
// in a child Node with require(esm) turned off (--no-experimental-require-module), the closest stand-in for
// those versions on a newer Node, and check that HTML pages are still read.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const REPO = join(import.meta.dirname, "..");
const CLI = join(REPO, "dist", "src", "cli.js");
const ROUTES = join(REPO, "dist", "src", "routes", "docs.js");
const NO_REQUIRE_ESM = "--no-experimental-require-module";

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "lockstep-html-esm-"));
  writeFileSync(join(dir, "openapi.yaml"), SPEC);
  writeFileSync(join(dir, "things.html"), '<html><body><h2>List things</h2><pre><code class="language-bash">curl https://api.example.com/v1/things</code></pre><p>POST /v1/things creates one.</p></body></html>\n');
});
const SPEC = "openapi: 3.0.3\ninfo: { title: things, version: '1' }\nservers: [{ url: https://api.example.com }]\npaths:\n  /v1/things:\n    get:\n      operationId: listThings\n      responses: { '200': { description: ok } }\n";
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const node = (args: string[]) => spawnSync(process.execPath, [NO_REQUIRE_ESM, ...args], { cwd: dir, encoding: "utf8", env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", TMPDIR: dir } });

describe("HTML docs without require(esm)", () => {
  it("the child really cannot require an ES module (control)", () => {
    const load = `try { require("node:module").createRequire(${JSON.stringify(join(REPO, "package.json"))})("parse5"); console.log("loaded") } catch (error) { console.log(error.code) }`;
    const result = node(["-e", load]);
    expect(result.stdout.trim()).toBe("ERR_REQUIRE_ESM");
  });

  it("docs-check reads the code example of an HTML page", () => {
    const result = node([CLI, "docs-check", join(dir, "things.html"), "--spec", join(dir, "openapi.yaml"), "--format", "json"]);
    expect(result.stderr).not.toMatch(/HTML reader is not loaded|ERR_REQUIRE_ESM/);
    const report = JSON.parse(result.stdout) as { counts: { pages: number; examples: number } };
    expect(report.counts.pages).toBe(1);
    expect(report.counts.examples).toBe(1);
  });

  it("the routes view (fleet, routes, recover, org probe) reads the endpoints of an HTML page", () => {
    const script = `import { extractDocs } from ${JSON.stringify(ROUTES)}; const docs = await extractDocs(${JSON.stringify(dir)}); console.log(JSON.stringify(docs.endpoints.map((endpoint) => endpoint.path)));`;
    const result = node(["--input-type=module", "-e", script]);
    expect(result.stderr).toBe("");
    expect(JSON.parse(result.stdout)).toContain("/v1/things");
  });
});
