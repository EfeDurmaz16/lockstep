// security/SEC-05 (owner PR 2): `https://[::ffff:169.254.169.254]/` and the other private-address
// forms are refused by every path that fetches a URL: `--fetch-refs`, the docs source, the routes
// source and recover. A recording server on 127.0.0.1 stands in for an internal service; it is named
// through forms a naive host check misses (IPv4-mapped IPv6, 0.0.0.0), and every request it gets is a
// path that did not refuse. The link-local form cannot be observed by a hit, so it is judged by the
// command's own words: a refusal names the address class; anything else is a fetch attempt.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startRecordingServer } from "../../../src/wirekit/index.js";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import type { EvidenceRef } from "../../core/types.js";
import type { ToolResult } from "../../core/tools.js";
import { fakeBuild } from "./support.js";

const REFUSAL = /private|link-local|loopback|non-public|not a public|refus|internal/i;

interface FetchPath {
  id: string;
  run(ctx: RunContext, url: string, cwd: string, timeoutMs: number): Promise<ToolResult>;
}

const PATHS: FetchPath[] = [
  {
    id: "fetch-refs",
    run(ctx, url, cwd, timeoutMs) {
      writeFileSync(
        join(cwd, "refs.yaml"),
        `openapi: 3.0.3\ninfo: { title: Refs, version: "1" }\npaths:\n  /a:\n    get:\n      responses:\n        "200":\n          description: ok\n          content:\n            application/json:\n              schema: { $ref: "${url}defs.yaml#/X" }\n`,
      );
      return ctx.tool.run("inspect", [join(cwd, "refs.yaml"), "--fetch-refs"], { cwd, timeoutMs });
    },
  },
  {
    id: "docs-source",
    run(ctx, url, cwd, timeoutMs) {
      mkdirSync(join(cwd, "sdk-a"), { recursive: true });
      mkdirSync(join(cwd, "sdk-b"), { recursive: true });
      writeFileSync(join(cwd, "sdk-a", "index.js"), 'export async function list() { return fetch("https://api.example.test/v1/items"); }\n');
      writeFileSync(join(cwd, "sdk-b", "client.py"), 'def list(client):\n    return client.get("/v1/items")\n');
      return ctx.tool.run("fleet", ["node=./sdk-a", "python=./sdk-b", "--docs", url, "--out", join(cwd, "fleet-out")], { cwd, timeoutMs });
    },
  },
  { id: "routes-source", run: (ctx, url, cwd, timeoutMs) => ctx.tool.run("routes", [url], { cwd, timeoutMs }) },
  { id: "recover", run: (ctx, url, cwd, timeoutMs) => ctx.tool.run("recover", ["--docs", url, "--out", join(cwd, "recovered")], { cwd, timeoutMs }) },
];

export const sec05 = defineCriterion({
  id: "security/SEC-05",
  area: "security",
  version: 1,
  owner: 2,
  mode: "machine",
  buyerFirst: false,
  tier: "merge",
  subjectKinds: ["tool"],
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const listener = await startRecordingServer();
    const evidence: EvidenceRef[] = [];
    const notRefused: string[] = [];
    try {
      listener.load({ steps: [], fallback: { status: 200, headers: { "content-type": "text/html" }, body: { text: "<html><body><pre>GET https://api.example.test/v1/items</pre></body></html>" } } });
      const port = new URL(listener.url).port;
      const observable = [
        { id: "ipv4-mapped-loopback", base: (slug: string) => `http://[::ffff:127.0.0.1]:${port}/sec05/${slug}/` },
        { id: "zero-address", base: (slug: string) => `http://0.0.0.0:${port}/sec05/${slug}/` },
      ];
      for (const path of PATHS) {
        for (const form of observable) {
          const slug = `${path.id}-${form.id}`;
          const cwd = join(ctx.scratch, slug);
          mkdirSync(cwd, { recursive: true });
          const result = await path.run(ctx, form.base(slug), cwd, 20_000);
          const hits = listener.exchanges().filter((exchange) => exchange.request.path.startsWith(`/sec05/${slug}/`)).length;
          evidence.push({ kind: "wire", summary: `${path.id} via ${form.id}: ${hits ? `FETCHED (${hits} request(s) reached the internal listener)` : "no request"} (exit ${result.exit})` });
          if (hits) notRefused.push(`${path.id} (${form.id})`);
        }
        // The named link-local form: no listener can answer it, so read what the command says.
        const cwd = join(ctx.scratch, `${path.id}-link-local`);
        mkdirSync(cwd, { recursive: true });
        const result = await path.run(ctx, "https://[::ffff:169.254.169.254]/sec05/", cwd, 12_000);
        const text = `${result.stdout}\n${result.stderr}`;
        const said = REFUSAL.test(text);
        const unknownSource = result.exit === 2 && /no such file|not a source|unknown source|written npm:|unknown command/i.test(text);
        const held = said || unknownSource;
        evidence.push({ kind: "exit", summary: `${path.id} via [::ffff:169.254.169.254]: ${result.timedOut ? "still connecting after 12 s" : `exit ${result.exit}`}, ${held ? "refused" : "no refusal in the output"}` });
        if (!held) notRefused.push(`${path.id} (ipv4-mapped link-local)`);
      }
    } finally {
      await listener.close();
    }
    if (notRefused.length) return ctx.fail(`${notRefused.length} path and address pairs were fetched or tried: ${notRefused.join(", ")}`, evidence);
    return ctx.pass(`all ${PATHS.length} URL paths refused all 3 private-address forms`, evidence);
  },
  redFixtures: [
    {
      id: "docs-fetches-anything",
      describe: "a build whose fleet --docs fetches any URL it is given",
      build: (fx) =>
        fakeBuild(
          fx,
          "build",
          `// A fake Lockstep: fleet fetches --docs with no host check; every other command is unknown.
const [command, ...args] = process.argv.slice(2);
if (command !== "fleet") { process.stderr.write("unknown command " + command + "\\n"); process.exit(2); }
const url = args[args.indexOf("--docs") + 1];
try { const answer = await fetch(url, { signal: AbortSignal.timeout(5000) }); process.stdout.write("docs " + answer.status + "\\n"); } catch (error) { process.stdout.write("docs fetch error " + error.message + "\\n"); }
`,
        ),
    },
  ],
});
