import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { specView, kitInputs, viewKit } from "./helpers/kit-gen.js";
import { legacyNames } from "../src/legacy-emit/adapter.js";
import { clientClassName } from "../src/legacy-emit/plan.js";
import { VERBATIM_END, VERBATIM_START } from "../src/subjects/docs.js";
import { tsDocExamples } from "./helpers/ts-doc-examples.js";
import { strictTypeErrors } from "../src/typecheck.js";
import { writeGenerated } from "../src/write.js";
import { buildDocCall, type DocCall } from "../src/doc-calls.js";
import { graphOfView, viewExampleHints } from "../src/graph/legacy.js";
import { validateExample } from "../src/example-synth.js";
import { constraintViolations, fromPattern } from "../src/graph/values.js";
import type { ApiIR, Operation } from "../src/ir.js";
import { planClient } from "../src/client/plan.js";
import type { ClientModel } from "../src/client/model.js";
import { examplePages } from "../src/examples/catalog.js";
import { emitContextOf } from "../src/emit/registry.js";
import { tsPack } from "../src/emit/ts/index.js";
import { indexGraph } from "../src/graph/index.js";

/** The native TypeScript pack's example call for every operation (LanguagePack.example), what the docs show. */
function packExamples(name: string, text: string, options: { sanitizeIds?: boolean } = {}): string[] {
  // The same inputs generateSurfaces builds, so the examples name the methods of the kit they are checked against.
  const api = specView(name, text);
  const graph = graphOfView(api);
  const inputs = kitInputs(api, { ...options, specText: text }, graph);
  const model = planClient(graph, inputs.client, inputs.lock);
  const ctx = emitContextOf(model, graph, indexGraph(graph), inputs, "ts");
  return [...model.operations.values()].map((op) => tsPack.example(ctx, op.key));
}

/** A module that runs each example once, inside an async function, against the kit's sdk.ts. */
function examplesModule(examples: readonly string[], client: string): string {
  return `import { ${client} } from "./sdk.ts";\nconst client = new ${client}({ apiKey: "k" });\nexport async function examples(): Promise<void> {\n${examples.map((example) => `  { ${example} }`).join("\n")}\n}\n`;
}

const fixture = (name: string) => readFileSync(resolve("test/fixtures/docs-review", name), "utf8");

/** The documented call for every operation, the way the README and reference build it. */
function docCalls(api: ApiIR, text: string): Array<{ op: Operation; call: DocCall }> {
  const hints = viewExampleHints(api, text);
  const plan = legacyNames(api).surface;
  return api.resources.flatMap((resource) => resource.operations.map((op) => {
    const row = plan.operations.find((item) => item.operationId === op.id && item.method === op.method.toUpperCase() && item.path === op.path)!;
    return { op, call: buildDocCall(api, resource, op, { ts: row.semantic.ts, py: row.semantic.py, cli: row.cli }, { hints }) };
  }));
}

function typecheck(files: Record<string, string>, names: string[]): string[] {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-docs-hardening-"));
  try {
    writeGenerated(dir, files);
    const errors = strictTypeErrors(dir, names);
    if (!errors) throw new Error("node ambient types did not resolve");
    return errors.map((row) => `${row.file}:${row.line} ${row.message}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("doc comments carry spec values as text, never as code", () => {
  it("keeps a spec value containing the comment terminator inside the @example", () => {
    const text = fixture("comment-close.yaml");
    const files = viewKit(specView("comment-close", text), { sanitizeIds: true, specText: text }).files;
    // The CLI and the MCP server carry no per-operation code since stage x1 (the kit table is JSON), so the SDK and
    // the two entry files are what can break.
    expect(typecheck(files, ["sdk.ts", "agent/cli.ts", "agent/mcp-server.ts"])).toEqual([]);
    // The documented call still shows the value a reader sends, as a string literal.
    expect(packExamples("comment-close", text, { sanitizeIds: true }).some((example) => example.includes('client.widgets.list({ filter: "*/ ;(globalThis as any).pwned2 = 1; /*" })'))).toBe(true);
  }, 60_000);
});

describe("install lines name a registry only when the project owns the name", () => {
  // The lines themselves are installPlan's (src/surfaces/mcp/install.ts), checked in surfaces-install.test.ts
  // (D9: no install line names a package the project did not set). Here the shipped docs print them. llms.txt no
  // longer repeats an install line; it links the README's Install section, which the link check above resolves.
  const harborText = readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8");
  const harbor = specView("harbor", harborText);

  it("installs from the folder when lockstep.yaml declares no publish target", () => {
    // `harbor` is derived from the spec title and already belongs to someone else on npm and PyPI.
    const files = viewKit(harbor).files;
    for (const path of ["README.md", "llms.txt", "llms-full.txt", "AGENTS.md"]) {
      expect(files[path], path).not.toMatch(/(npm|pip) install harbor\b/);
    }
    // installPlan's fromSource lines.
    expect(files["README.md"]).toContain("```bash\nnpm install\nnpm run build\n```");
  });

  it("installs from the registry by the declared name", () => {
    const files = viewKit(harbor, { publish: { npm: { name: "@acme/harbor" }, pypi: { distribution: "acme-harbor" } } }).files;
    // installPlan's packages lines.
    expect(files["README.md"]).toContain("```bash\nnpm install @acme/harbor\npip install acme-harbor\n```");
    expect(files["README.md"]).not.toMatch(/not published/);
  });

  it("names only the registry that is declared", () => {
    const files = viewKit(harbor, { publish: { npm: { name: "@acme/harbor" } } }).files;
    expect(files["README.md"]).toContain("```bash\nnpm install @acme/harbor\n```");
    expect(files["README.md"]).not.toMatch(/pip install (acme-)?harbor\b/);
  });
});

describe("a discriminator tag is the value the API accepts, not the schema name", () => {
  // OpenAI declares `discriminator: { propertyName: role }` with no mapping. The implicit
  // mapping key is the schema name; the API accepts only the variant's own enum value.
  const text = fixture("openai-chat-slice.yaml");
  const api = specView("openai-chat-slice", text);
  const calls = docCalls(api, text);
  const body = (id: string) => calls.find(({ op }) => op.id === id)!.call.args.body as Record<string, Array<Record<string, unknown>>>;

  it("documents a chat message with role developer", () => {
    expect(body("createChatCompletion").messages?.[0]?.role).toBe("developer");
  });

  it("documents a conversation item with type message", () => {
    expect(body("createConversationItems").items?.[0]?.type).toBe("message");
  });

  it("rejects a schema-name tag when the variant declares its own value", () => {
    const messages = (api.schemas.CreateChatCompletionRequest as Extract<ApiIR["schemas"][string], { kind: "object" }>).properties.messages!;
    const bad = [{ role: "ChatCompletionRequestDeveloperMessage", content: "Hi" }];
    expect(validateExample(messages, bad, api.schemas).join("\n")).toMatch(/schema name/);
    expect(validateExample(messages, [{ role: "developer", content: "Hi" }], api.schemas)).toEqual([]);
  });
});

/** Every violation of the spec's own schemas (IR types plus raw pattern, bounds, lengths, enums) by a documented call. */
function specViolations(api: ApiIR, text: string): string[] {
  const hints = viewExampleHints(api, text)!;
  const spec = hints.constraints!;
  const out: string[] = [];
  for (const { op, call } of docCalls(api, text)) {
    const where = `${op.method.toUpperCase()} ${op.path}`;
    const route = spec.routes.get(where)!;
    if (op.body && call.args.body !== undefined) {
      out.push(...validateExample(op.body, call.args.body, api.schemas).map((row) => `${where} ${row}`));
      out.push(...constraintViolations(spec, route.body, call.args.body, "body").map((row) => `${where} ${row}`));
    }
    for (const param of op.pathParams) {
      const value = call.args.path.find((row) => row.name === param.name)?.value;
      out.push(...validateExample(param.schema, value, api.schemas).map((row) => `${where} path ${param.name} ${row}`));
      out.push(...constraintViolations(spec, route.params.get(`path:${param.name}`), value, `path.${param.name}`).map((row) => `${where} ${row}`));
    }
    for (const [bag, values] of [["query", call.args.query], ["header", call.args.headers]] as const) {
      for (const [name, value] of Object.entries(values)) {
        out.push(...constraintViolations(spec, route.params.get(`${bag}:${name}`), value, `${bag}.${name}`).map((row) => `${where} ${row}`));
      }
    }
  }
  return out;
}

describe("documented requests pass the spec's own constraints, not only the IR's", () => {
  it("ElevenLabs: enum and pattern path params, a minimum, a name pattern, a map with minProperties", () => {
    const text = fixture("elevenlabs-constraints.json");
    const api = specView("elevenlabs-constraints", text);
    expect(specViolations(api, text)).toEqual([]);
    const format = docCalls(api, text).find(({ op }) => op.path.endsWith("{format_type}"))!;
    expect(format.call.args.path.at(-1)?.value).toBe("srt");
  });

  it("Vercel: a price pattern, a sandbox name pattern, an id prefix, enum path params, required-only anyOf bodies", () => {
    const text = fixture("vercel-constraints.json");
    const api = specView("vercel-constraints", text);
    expect(specViolations(api, text)).toEqual([]);
    // The body is an object with the spec's required fields, never a bare string. #80 now
    // models this inline body, so its fields are synthesized; inline property examples are
    // not hints (hints come from named schemas), which the integration report records.
    const env = docCalls(api, text).find(({ op }) => op.path === "/v1/env")!;
    expect(env.call.args.body).toMatchObject({ evs: [{ key: expect.any(String), value: expect.any(String) }] });
  });

  it("builds a string from a simple pattern and refuses one it cannot read", () => {
    expect(fromPattern("^[a-zA-Z0-9_-]{1,64}$")).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
    expect(fromPattern("^prodorder_[a-z0-9]{26}$")).toMatch(/^prodorder_[a-z0-9]{26}$/);
    expect(fromPattern("^[0-9]+(\\.[0-9]+)?$")).toBe("1");
    expect(fromPattern("^(?=.*[A-Z]).+$")).toBeUndefined();
  });

  // Adyen's ShopperIdPaymentMethod.type is "payTo|upi_collect": no value was built, so the example sent
  // "example type", which the CLI and the MCP server refuse before sending.
  it("builds the first alternative of a pattern that is alternatives at the top", () => {
    expect(fromPattern("payTo|upi_collect")).toBe("payTo");
    expect(fromPattern("^ab|cd$")).toBe("ab");
  });
});

describe("spec examples never put a credential or prose into a documented call", () => {
  it("drops examples and defaults on secret-named fields and params", () => {
    const text = fixture("secret-examples.yaml");
    const api = specView("secret-examples", text);
    const files = viewKit(api, { specText: text }).files;
    for (const path of ["README.md", "AGENTS.md", "llms-full.txt", "reference/connections.md", "sdk.ts"]) {
      expect(files[path], path).toBeDefined();
      expect(files[path], path).not.toMatch(/sk_live_|hunter2|whsec_/);
    }
    // The non-secret example still wins.
    expect(files["reference/connections.md"]).toContain('name: "Production warehouse"');
  });

  it("sends a file, not the example's prose, to a binary field", () => {
    const text = fixture("secret-examples.yaml");
    const api = specView("secret-examples", text);
    const upload = docCalls(api, text).find(({ op }) => op.id === "uploadImage")!;
    expect(upload.call.usesUpload).toBe(true);
    expect(upload.call.ts).not.toContain("<binary image file>");
  });
});

describe("every example call compiles against the SDK it documents", () => {
  // The native kit's method docs carry no @example blocks; the calls the README and api.md show are the pack's own.
  const cases: Array<{ name: string; text: string }> = [
    { name: "harbor", text: readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8") },
    // Several pageable lists in one namespace: no plain `paginate` member exists.
    { name: "vercel-pagers", text: fixture("vercel-pagers.json") },
    // A raw resource name (`audit_logs`) that is not the client accessor (`auditLogs`).
    { name: "openai-pagers", text: fixture("openai-pagers.json") },
  ];
  for (const { name, text } of cases) {
    it(name, () => {
      const api = specView(name, text);
      const files = viewKit(api, { sanitizeIds: true, specText: text }).files;
      const examples = packExamples(name, text, { sanitizeIds: true });
      // One example per operation the kit ships.
      const shipped = (JSON.parse(files["surface-manifest.v2.json"] ?? "{}") as { operations: { ts?: unknown }[] }).operations.filter((row) => row.ts);
      expect(examples.length).toBe(shipped.length);
      expect(examples.some((example) => example.includes('"..."'))).toBe(false);
      const errors = typecheck({ ...files, "examples.ts": examplesModule(examples, clientClassName(api)) }, ["examples.ts"]);
      expect(errors.filter((row) => row.startsWith("examples.ts"))).toEqual([]);
    }, 60_000);
  }

  it("shows the same values as the reference page, spec examples included", () => {
    const text = fixture("openai-chat-slice.yaml");
    const files = viewKit(specView("openai-chat-slice", text), { specText: text }).files;
    const call = packExamples("openai-chat-slice", text).find((example) => /\.create\(/.test(example) && example.includes("model"));
    expect(call).toContain('model: "gpt-4o"');
    expect(files["reference/chat-completions.md"]).toContain('model: "gpt-4o"');
  });

  it("reads multi-line examples whole and restores the escaped terminator", () => {
    const sdk = ["  /**", "   * @example", "   * await client.a.b({", "   *   x: \"*\\/\",", "   * })", "   */"].join("\n");
    expect(tsDocExamples(sdk)).toEqual(['await client.a.b({\n  x: "*/",\n})']);
  });
});

/**
 * Anchors a file's headings get on GitHub, duplicates numbered the way GitHub numbers them, and the explicit
 * `<a id="...">` anchors the contract reference pages put above each method (row.docs.anchor).
 */
function anchorsOf(markdown: string): Set<string> {
  const seen = new Map<string, number>();
  const out = new Set<string>();
  const prose = markdown.replace(/```[\s\S]*?```/g, "");
  for (const [, id] of prose.matchAll(/<a (?:id|name)="([^"]+)"><\/a>/g)) out.add(id!);
  for (const line of prose.split("\n")) {
    const heading = /^#{1,6}\s+(.*?)\s*#*\s*$/.exec(line)?.[1];
    if (heading === undefined) continue;
    const base = heading.replace(/`/g, "").trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s/g, "-");
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    out.add(count ? `${base}-${count}` : base);
  }
  return out;
}

/** Relative links in the docs a kit ships that do not resolve to a shipped file and heading. */
function brokenLinks(files: Record<string, string>): string[] {
  const broken: string[] = [];
  for (const [path, body] of Object.entries(files)) {
    if (!/\.(md|txt)$/.test(path)) continue;
    // The spec's own prose is the provider's; its links point at their site.
    const ours = body.split(VERBATIM_START).map((part, index) => (index === 0 ? part : part.split(VERBATIM_END)[1] ?? "")).join("");
    const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/") + 1) : "";
    for (const [, target] of ours.matchAll(/\]\(([^)\s]+)\)/g)) {
      if (!target || /^([a-z]+:|\/|#)/i.test(target)) continue;
      const [file = "", anchor] = target.split("#");
      if (!/\.(md|txt)$/.test(file)) continue;
      const resolved = new URL(file, `file:///${dir}`).pathname.slice(1);
      if (files[resolved] === undefined) broken.push(`${path} -> ${target} (no file)`);
      else if (anchor && !anchorsOf(files[resolved]!).has(anchor)) broken.push(`${path} -> ${target} (no anchor)`);
    }
  }
  return broken;
}

describe("every relative link and anchor in the shipped docs resolves", () => {
  const cases: Array<{ name: string; text: string }> = [
    { name: "harbor", text: readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8") },
    { name: "openai-pagers", text: fixture("openai-pagers.json") },
    { name: "vercel-constraints", text: fixture("vercel-constraints.json") },
    { name: "polar-slice", text: readFileSync(resolve("test/fixtures/polar-slice.yaml"), "utf8") },
    // text_to_speech and textToSpeech slug to one file name; each needs its own page.
    { name: "elevenlabs-tts", text: fixture("elevenlabs-tts.json") },
  ];
  for (const { name, text } of cases) {
    it(name, () => {
      const files = viewKit(specView(name, text), { specText: text }).files;
      expect(brokenLinks(files)).toEqual([]);
      // The index links every method, so a heading that moved would show here.
      expect(files["api.md"]).toMatch(/\]\(reference\/[a-z0-9-]+\.md#[a-z0-9_-]+\)/);
    });
  }
});

describe("smaller claims the docs make about themselves", () => {
  const spec = (getErrors: Record<string, unknown>) => JSON.stringify({
    openapi: "3.0.3",
    info: { title: "Groups", version: "1" },
    servers: [{ url: "https://api.groups.test" }],
    paths: {
      "/groups/{id}": { get: { operationId: "getGroup", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: { 200: { description: "ok", content: { "application/json": { schema: { type: "object", required: ["id"], properties: { id: { type: "string" } } } } } }, ...getErrors } } },
    },
  });

  it("prints no lookup-miss output it did not record, whatever errors the API declares", () => {
    // Design-pr7 5.10: no output is ever synthesized. The legacy README printed a made-up 404 body where the API declared
    // 404 (and must not where it declared only 400); an output block is now only a recording, checked by the fence lint.
    for (const errors of [{ 400: { description: "bad" } }, { 400: { description: "bad" }, 404: { description: "missing" } }]) {
      const files = viewKit(specView("groups", spec(errors))).files;
      for (const [path, body] of Object.entries(files)) {
        if (!/\.md$|^llms/.test(path)) continue;
        expect(body, path).not.toContain("A lookup for an id that does not exist");
        expect(body, path).not.toMatch(/"error":"(?:NotFound|BadRequest)Error"/);
      }
    }
  });

  it("counts the operations it generates, not the ones it omits", () => {
    const text = fixture("openai-chat-slice.yaml");
    const api = specView("openai-chat-slice", text);
    const modeled = api.resources.reduce((total, resource) => total + resource.operations.length, 0);
    const files = viewKit({ ...api, source: { ...api.source, operationCount: modeled + 14 } }, { specText: text }).files;
    expect(files["README.md"]).toContain(`for agents: ${modeled} operations.`);
    expect(files["llms.txt"]).toContain(`for agents: ${modeled} operations.`);
    expect(files["README.md"]).not.toContain(`${modeled + 14} operations`);
  });

  it("names no code-mode skill once code mode is gone", () => {
    // Design-pr7 section 1 item 12 deletes code mode, so its skill goes too. The pin on the execute example went with it;
    // every example a skill shows is an include the fence lint checks (5.11).
    const many = specView("many", JSON.stringify({
      openapi: "3.0.3",
      info: { title: "Many", version: "1" },
      paths: Object.fromEntries(Array.from({ length: 17 }, (_, index) => [`/r${index}`, { get: { operationId: `listR${index}`, responses: { 200: { description: "ok", content: { "application/json": { schema: { type: "array", items: { type: "object", properties: { id: { type: "string" } } } } } } } } } }])),
    }));
    const files = viewKit(many).files;
    expect(Object.keys(files).filter((path) => /code-mode/.test(path))).toEqual([]);
    expect(files["AGENTS.md"]).not.toContain("code-mode");
    expect(files["AGENTS.md"]).not.toContain("a skill in `skills/`");
  });

  it("says the CLI with an article that reads, and points at the Go client", () => {
    const files = viewKit(specView("openai-chat-slice", fixture("openai-chat-slice.yaml"))).files;
    expect(files["llms.txt"]).not.toMatch(/\ba `?openai/);
    expect(files["README.md"]).not.toMatch(/\ba `?openai/);
    // #91: the Go client is the gated go/ module.
    expect(files["README.md"]).toMatch(/The Go module `[^`]+` is in `go\/`/);
  });
});

describe("a write with nothing required still documents one field", () => {
  const text = JSON.stringify({
    openapi: "3.0.3",
    info: { title: "Threads", version: "1" },
    servers: [{ url: "https://api.threads.test" }],
    paths: {
      // OpenAI's thread create: only arrays and objects, nothing required.
      "/threads": { post: { operationId: "createThread", requestBody: { content: { "application/json": { schema: { type: "object", properties: { metadata: { type: "object", additionalProperties: { type: "string" } }, messages: { type: "array", items: { type: "object", required: ["role", "content"], properties: { role: { type: "string", enum: ["user", "assistant"] }, content: { type: "string" } } } } } } } } }, responses: { 200: { description: "ok" } } } },
      // A top-level union body whose variants require nothing.
      "/agents/{id}": { patch: { operationId: "updateAgent", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], requestBody: { content: { "application/json": { schema: { oneOf: [{ type: "object", properties: { name: { type: "string" } } }, { type: "object", properties: { prompt: { type: "string" } } }] } } } }, responses: { 200: { description: "ok" } } } },
    },
  });
  const api = specView("threads", text);

  it("documents messages for a thread create, never `{}`", () => {
    const calls = docCalls(api, text);
    const thread = calls.find(({ op }) => op.id === "createThread")!.call.args.body;
    expect(thread).toEqual({ messages: [{ role: "user", content: "Hello, world!" }] });
    const agent = calls.find(({ op }) => op.id === "updateAgent")!.call.args.body;
    expect(Object.keys(agent as Record<string, unknown>)).toEqual(["name"]);
  });
});

describe("two namespaces that slug alike keep separate reference pages", () => {
  it("writes text_to_speech and textToSpeech to different files", () => {
    // Two pages whose names slug alike get two files, where the slugs are assigned (src/examples/catalog.ts).
    const alike = { operations: new Map([["a", { key: "a", docs: { page: ["text_to_speech"] } }], ["b", { key: "b", docs: { page: ["textToSpeech"] } }]]) } as unknown as ClientModel;
    expect([...examplePages(alike).values()]).toEqual(["text-to-speech", "text-to-speech-2"]);
    // #84 groups the ElevenLabs fixture's two raw resources into one namespace: one page.
    const text = fixture("elevenlabs-tts.json");
    const files = viewKit(specView("elevenlabs-tts", text), { specText: text }).files;
    const pages = Object.keys(files).filter((path) => path.startsWith("reference/"));
    expect(pages).toEqual(["reference/text-to-speech.md"]);
    expect(files["reference/text-to-speech.md"]).toContain("# textToSpeech");
  });
});
