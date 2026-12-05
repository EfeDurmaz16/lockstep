import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { writeGenerated } from "../src/write.js";
import { generateSurfaces, parseOpenApi } from "./helpers/compat.js";
import { runAsync } from "./helpers/run-async.js";

const hasUv = spawnSync("uv", ["--version"]).status === 0;

// Inbox belongs to one resource (inboxes) and uses User, which two resources share; InboxEvent is a webhook
// payload no operation uses and refers back to Inbox. So shared imports inboxes and inboxes imports shared: an
// import cycle the kit writes as type-checker-only imports (the Resend shape that broke the corpus gate's probe).
// typing.get_type_hints (that probe, FastAPI, any tool that reads annotations) must still resolve every model.
const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const getJson = (operationId: string, tag: string, schema: string) => ({
  get: { operationId, tags: [tag], parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "ok", content: { "application/json": { schema: ref(schema) } } } } },
});
const CYCLE_SPEC = JSON.stringify({
  openapi: "3.1.0",
  info: { title: "Cycle", version: "1.0.0" },
  paths: { "/inboxes/{id}": getJson("getInbox", "inboxes", "Inbox"), "/users/{id}": getJson("getUser", "users", "User") },
  webhooks: { "inbox.updated": { post: { requestBody: { content: { "application/json": { schema: ref("InboxEvent") } } }, responses: { "200": { description: "ok" } } } } },
  components: {
    schemas: {
      User: { type: "object", required: ["id"], properties: { id: { type: "string" } } },
      Inbox: { type: "object", required: ["id"], properties: { id: { type: "string" }, owner: ref("User") } },
      InboxEvent: { type: "object", required: ["type"], properties: { type: { type: "string" }, inbox: ref("Inbox") } },
    },
  },
});

const PROBE = [
  "import importlib, os, sys, typing",
  "root = sys.argv[1]",
  "sys.path.insert(0, os.path.join(root, 'src'))",
  "package = sys.argv[2]",
  "bad = []",
  "for name in sorted(os.listdir(os.path.join(root, 'src', package, 'types'))):",
  "    if not name.endswith('.py') or name == '__init__.py':",
  "        continue",
  "    module = importlib.import_module(package + '.types.' + name[:-3])",
  "    for attr in getattr(module, '__all__', []):",
  "        obj = getattr(module, attr)",
  "        if isinstance(obj, type) and getattr(obj, '__annotations__', None):",
  "            try:",
  "                typing.get_type_hints(obj)",
  "            except NameError as error:",
  "                bad.append(attr + ': ' + str(error))",
  "print('\\n'.join(bad) or 'ok')",
].join("\n");

describe("Python type modules in an import cycle", () => {
  it("resolve every model's annotations with typing.get_type_hints at run time", async () => {
    if (!hasUv) return;
    const files = generateSurfaces(parseOpenApi("cycle", CYCLE_SPEC)).files;
    const dir = mkdtempSync(join(tmpdir(), "lockstep-py-hints-"));
    writeGenerated(dir, files);
    const pkg = readdirSync(join(dir, "src")).find((name) => !name.startsWith("."))!;
    const result = await runAsync("uv", ["run", "--offline", "--no-project", "--python", "3.9", "--with", "typing-extensions", "--with", "httpx", "--with", "pydantic>=2.11,<2.14", "python", "-c", PROBE, dir, pkg], { cwd: dir, timeoutMs: 110_000 });
    expect(result.stderr).toBe("");
    expect(result.stdout.trim()).toBe("ok");
  }, 120_000);
});
