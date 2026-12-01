// What oasdiff may read (review fix, PR 8). oasdiff follows every $ref it sees, over HTTP and from absolute
// local paths, outside the runtime's network policy. A head spec is written by whoever opened the pull
// request, so oasdiff only ever gets a document whose refs stay inside it: a split spec is handed over
// bundled, and a ref the loader did not follow sends the pair to the native differ (reduced coverage).
// The listener is a real socket; the engine is a real child process (a capturing fake, and the pinned
// binary too when it is in the local cache).
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildChangeSet, type ChangeInput } from "../src/change/changeset.js";
import { DEFAULT_POLICY } from "../src/change/model.js";
import { runPrCheck } from "../src/commands/pr-check.js";
import { externalRefs, oasdiffInput, onlyLocalRefsInText } from "../src/change/wire/oasdiff.js";
import { inputsOf } from "../src/kit/inputs.js";
import { createRuntimeContext, type RuntimeContext } from "../src/runtime/context.js";

const root = mkdtempSync(join(tmpdir(), "lockstep-refs-"));
const capture = join(root, "capture");

/** A fake oasdiff: reports 1.38.0, copies what it was handed into capture/, answers an empty changelog. */
function fakeOasdiff(): string {
  const path = join(root, "fake-oasdiff.mjs");
  writeFileSync(
    path,
    `#!/usr/bin/env node
import { appendFileSync, copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
const args = process.argv.slice(2);
if (args[0] === "--version") { process.stdout.write("oasdiff version 1.38.0\\n"); process.exit(0); }
mkdirSync(${JSON.stringify(capture)}, { recursive: true });
appendFileSync(join(${JSON.stringify(capture)}, "calls"), args.join(" ") + "\\n");
copyFileSync(args[1], join(${JSON.stringify(capture)}, "base"));
copyFileSync(args[2], join(${JSON.stringify(capture)}, "head"));
process.stdout.write("[]");
`,
  );
  chmodSync(path, 0o755);
  return path;
}

function runtimeWith(oasdiff: string): RuntimeContext {
  const dir = mkdtempSync(join(root, "rt-"));
  return createRuntimeContext({ cwd: dir, processEnv: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", LOCKSTEP_OASDIFF: oasdiff }, cacheDir: join(dir, "cache"), now: () => new Date("2026-12-01T00:00:00Z") });
}

function sideAt(file: string): ChangeInput["base"] {
  return inputsOf({}, { cwd: join(file, ".."), project: null, specOverride: file, specText: readFileSync(file, "utf8") });
}

function write(path: string, text: string): string {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
  return path;
}

const spec = (schema: string): string => `openapi: 3.0.3
info: { title: Refs, version: 1.0.0 }
paths:
  /me:
    get:
      operationId: getMe
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema:
${schema}
`;
const LOCAL = spec(`                type: object\n                properties:\n                  id: { type: string }`);

let server: Server;
let port = 0;
const hits: string[] = [];

beforeAll(async () => {
  server = createServer((request, response) => {
    hits.push(`${request.method} ${request.url}`);
    response.setHeader("content-type", "application/yaml");
    response.end("S:\n  type: object\n  properties:\n    LEAKED_OVER_HTTP: { type: string }\n");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  port = (server.address() as { port: number }).port;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

describe("the text guard", () => {
  it("passes a document whose every $ref is a quoted local pointer", () => {
    expect(onlyLocalRefsInText(LOCAL)).toBe(true);
    expect(onlyLocalRefsInText(`a:\n  $ref: '#/components/schemas/A'\nb: { "$ref": "#/x" }`)).toBe(true);
  });

  it.each([
    ["a sibling file", `$ref: './schemas.yaml#/A'`],
    ["a URL", `$ref: "http://127.0.0.1/leak.yaml#/S"`],
    ["an absolute path", `$ref: /etc/secret.yaml`],
    ["a YAML comment hiding the next line", `$ref: #/c\n  http://127.0.0.1/x`],
    ["a JSON escape spelling the key", `{ "\\u0024ref": "http://127.0.0.1/x" }`],
    ["a YAML escape spelling a letter", `"$re\\x66": http://127.0.0.1/x`],
    ["a YAML line join inside the key", `"$re\\\nf": http://127.0.0.1/x`],
    ["an anchor on the key", `x: &k $ref\ny: { *k : http://127.0.0.1/x }`],
  ])("refuses %s", (_name, text) => {
    expect(onlyLocalRefsInText(text)).toBe(false);
  });

  it("finds every non-local $ref in a parsed tree, and hands over the bundled tree only when there is none", () => {
    expect(externalRefs({ a: { $ref: "#/x" }, b: [{ $ref: "http://h/x" }], c: { $ref: 3 } })).toEqual(['"http://h/x"', "3"]);
    expect(oasdiffInput({ text: "$ref: './a.yaml'", root: { a: { $ref: "#/components/schemas/A" } } })).toEqual({ text: '{"a":{"$ref":"#/components/schemas/A"}}\n' });
    expect(oasdiffInput({ text: "$ref: './a.yaml'", root: { a: { $ref: "./a.yaml" } } })).toMatchObject({ refused: expect.stringContaining('"./a.yaml"') });
  });
});

describe("buildChangeSet never lets oasdiff follow a ref", () => {
  it("hands oasdiff a split spec bundled by Lockstep's loader, so the sibling file's change is read", async () => {
    const fake = fakeOasdiff();
    const dir = join(root, "split");
    const schemaRef = `                $ref: './schemas.yaml#/Me'`;
    const a = write(join(dir, "a", "openapi.yaml"), spec(schemaRef));
    write(join(dir, "a", "schemas.yaml"), "Me:\n  type: object\n  required: [name]\n  properties:\n    name: { type: string }\n");
    const b = write(join(dir, "b", "openapi.yaml"), spec(schemaRef));
    write(join(dir, "b", "schemas.yaml"), "Me:\n  type: object\n  properties:\n    id: { type: string }\n");
    const set = await buildChangeSet({ base: sideAt(a), head: sideAt(b), policy: DEFAULT_POLICY }, runtimeWith(fake));
    expect(set.engine).toMatchObject({ name: "oasdiff" });
    const head = readFileSync(join(capture, "head"), "utf8");
    const base = readFileSync(join(capture, "base"), "utf8");
    expect(head).not.toContain("schemas.yaml");
    expect(base).not.toContain("schemas.yaml");
    expect(base).toContain('"name"');
    expect(head).toContain('"id"');
  });

  it("runs a spec with a URL ref or an absolute-path ref on the native differ, with reduced coverage, and nothing is fetched or read", async () => {
    const fake = fakeOasdiff();
    const dir = join(root, "ssrf");
    const secret = write(join(root, "outside", "secret.yaml"), "S:\n  type: object\n  properties:\n    TOPSECRET_VALUE_123: { type: string }\n");
    const a = write(join(dir, "a.yaml"), LOCAL);
    const viaUrl = write(join(dir, "url.yaml"), spec(`                $ref: 'http://127.0.0.1:${port}/leak.yaml#/S'`));
    const viaPath = write(join(dir, "path.yaml"), spec(`                $ref: '${secret}#/S'`));
    for (const head of [viaUrl, viaPath]) {
      const set = await buildChangeSet({ base: sideAt(a), head: sideAt(head), policy: DEFAULT_POLICY }, runtimeWith(fake));
      expect(set.engine).toMatchObject({ name: "native", why: "external-refs", coverage: "reduced" });
      expect(set.verdict.reducedCoverage).toBe(true);
      expect(set.verdict.conclusion).not.toBe("success");
      expect(JSON.stringify(set)).not.toContain("TOPSECRET_VALUE_123");
      expect(JSON.stringify(set)).not.toContain("LEAKED_OVER_HTTP");
    }
    expect(hits).toEqual([]);
    expect(existsSync(join(capture, "calls")) ? readFileSync(join(capture, "calls"), "utf8") : "").not.toContain("url.yaml");
  });

  const pinned = join(homedir(), ".cache", "lockstep", "tools", "oasdiff", "1.38.0", process.platform === "darwin" ? `darwin-${process.arch}` : `linux-${process.arch === "arm64" ? "arm64" : "x64"}`, "oasdiff");
  it.skipIf(!existsSync(pinned))("with the real pinned oasdiff, the URL ref is never requested", async () => {
    const dir = join(root, "real");
    const a = write(join(dir, "a.yaml"), LOCAL);
    const b = write(join(dir, "b.yaml"), spec(`                $ref: 'http://127.0.0.1:${port}/leak.yaml#/S'`));
    const set = await buildChangeSet({ base: sideAt(a), head: sideAt(b), policy: DEFAULT_POLICY }, runtimeWith(pinned));
    expect(set.engine).toMatchObject({ name: "native", why: "external-refs" });
    expect(hits).toEqual([]);
  });

  // Main read a split spec and failed pr-check on a break in the sibling file. Through the loader's bundle
  // the pinned oasdiff sees the break; a sibling outside the spec's folder is not read and goes native.
  it.skipIf(!existsSync(pinned))("with the real pinned oasdiff, a break in a sibling file fails pr-check; a ref out of the folder is reduced", async () => {
    const dir = join(root, "split-real");
    const ref = (path: string) => `                $ref: '${path}#/Me'`;
    const a = write(join(dir, "a", "openapi.yaml"), spec(ref("./schemas.yaml")));
    write(join(dir, "a", "schemas.yaml"), "Me:\n  type: object\n  required: [name]\n  properties:\n    name: { type: string }\n    id: { type: string }\n");
    const b = write(join(dir, "b", "openapi.yaml"), spec(ref("./schemas.yaml")));
    write(join(dir, "b", "schemas.yaml"), "Me:\n  type: object\n  properties:\n    id: { type: string }\n");
    const set = await buildChangeSet({ base: sideAt(a), head: sideAt(b), policy: DEFAULT_POLICY }, runtimeWith(pinned));
    expect(set.engine).toMatchObject({ name: "oasdiff" });
    expect(set.verdict).toMatchObject({ conclusion: "failure", reducedCoverage: false });
    expect(set.causes.some((cause) => cause.severity === "high" && /required-property-removed/.test(cause.rule))).toBe(true);
    let out = "";
    const io = { out: async (text: string) => void (out += text), err: () => undefined };
    expect(await runPrCheck([b, "--base-spec", a], io, runtimeWith(pinned), { cwd: dir, env: {} }), out).toBe(1);
    const c = write(join(dir, "c", "openapi.yaml"), spec(ref("../a/schemas.yaml")));
    const outside = await buildChangeSet({ base: sideAt(a), head: sideAt(c), policy: DEFAULT_POLICY }, runtimeWith(pinned));
    expect(outside.engine).toMatchObject({ name: "native", why: "external-refs", coverage: "reduced" });
  }, 60_000);
});

describe("a dialect oasdiff does not read is reduced coverage, never full", () => {
  it("runs a Swagger 2.0 pair on the native differ as reduced: neutral, never 'No API change'", async () => {
    const file = join(process.cwd(), "test/fixtures/swagger2-notes.yaml");
    const set = await buildChangeSet({ base: sideAt(file), head: sideAt(file), policy: DEFAULT_POLICY }, runtimeWith(fakeOasdiff()));
    expect(set.engine).toMatchObject({ name: "native", why: "dialect", coverage: "reduced" });
    expect(set.verdict).toMatchObject({ conclusion: "neutral", noChange: false, reducedCoverage: true });
    expect(set.verdict.title).not.toMatch(/No API/);
  });

  // Ported from the deleted test/impact-graph.test.ts: a GraphQL pair still diffs (it has no oasdiff route).
  it("diffs a GraphQL SDL pair on the native differ as reduced, and names the added field", async () => {
    const path = join(process.cwd(), "examples/linear/schema.graphql");
    const text = readFileSync(path, "utf8");
    const name = /^type (\w+) \{/m.exec(text)![1]!;
    // The product name of a GraphQL SDL without a project is its folder's: keep it, so only the field changes.
    const dir = join(mkdtempSync(join(root, "graphql-")), "linear");
    mkdirSync(dir);
    const head = join(dir, "schema.graphql");
    writeFileSync(head, text.replace(new RegExp(`^type ${name} \\{`, "m"), `type ${name} {\n  lockstepProbe: String`));
    const set = await buildChangeSet({ base: sideAt(path), head: sideAt(head), policy: DEFAULT_POLICY }, runtimeWith(fakeOasdiff()));
    expect(set.engine).toMatchObject({ name: "native", why: "dialect", coverage: "reduced" });
    expect(set.verdict).toMatchObject({ noChange: false, reducedCoverage: true });
    expect(set.wire.map((row) => [row.rule, row.operationKey])).toEqual([["lockstep/operation.endpoint-added", "POST /graphql#lockstepProbe"]]);
    // An addition: every package a minor, nothing breaks, and the reduced run is neutral.
    expect(Object.values(set.decisions).map((decision) => decision.required)).toEqual(Object.values(set.decisions).map(() => "minor"));
    expect(set.verdict.conclusion).toBe("neutral");
  }, 60_000);

  it("accepts the native differ without exit 3 when the user asks for it", async () => {
    const file = join(process.cwd(), "test/fixtures/swagger2-notes.yaml");
    const set = await buildChangeSet({ base: sideAt(file), head: sideAt(file), policy: DEFAULT_POLICY }, runtimeWith(fakeOasdiff()), { engine: "native" });
    expect(set.verdict).toMatchObject({ conclusion: "success", noChange: true, reducedCoverage: false });
  });
});
