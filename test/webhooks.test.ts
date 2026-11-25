import { createHmac } from "node:crypto";
import { createServer, type Server } from "node:http";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { afterAll, describe, expect, it } from "vitest";
import { parseOpenApi, generateSurfaces } from "./helpers/compat.js";
import { operationsOf, webhookSignatureFrom } from "../src/ir.js";
import { writeGenerated } from "../src/write.js";
import { loadProjectFile } from "../src/project.js";
import { spawnPython } from "../src/python-floor.js";

const SECRET = "whsec_lockstep_test_secret";
const SECRET_ENV = "HARBOR_WEBHOOK_SECRET";

const spec = JSON.stringify({
  openapi: "3.1.0",
  info: { title: "Harbor Hooks", version: "1.0.0" },
  servers: [{ url: "http://127.0.0.1" }],
  paths: {
    "/orders": {
      get: {
        operationId: "listOrders",
        tags: ["orders"],
        responses: {
          "200": {
            description: "ok",
            content: {
              "application/json": {
                schema: { type: "array", items: { $ref: "#/components/schemas/Order" } },
              },
            },
          },
        },
      },
    },
  },
  webhooks: {
    "order.created": {
      post: {
        summary: "An order was created.",
        requestBody: {
          content: { "application/json": { schema: { $ref: "#/components/schemas/Order" } } },
        },
        responses: { "204": { description: "ack" } },
      },
    },
    "order.refunded": {
      post: {
        summary: "An order was refunded.",
        requestBody: {
          content: { "application/json": { schema: { $ref: "#/components/schemas/Refund" } } },
        },
        responses: { "204": { description: "ack" } },
      },
    },
  },
  components: {
    schemas: {
      Order: {
        type: "object",
        properties: { id: { type: "string" }, total: { type: "integer" } },
        required: ["id", "total"],
      },
      Refund: {
        type: "object",
        properties: { id: { type: "string" }, reason: { type: "string" } },
        required: ["id"],
      },
    },
  },
});

const signature = webhookSignatureFrom({
  header: "X-Harbor-Signature",
  timestampHeader: "X-Harbor-Timestamp",
  prefix: "sha256=",
  secretEnv: SECRET_ENV,
});

const ir = parseOpenApi("harbor-hooks.json", spec, undefined, signature);

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

function sign(body: string, timestamp: number, secret = SECRET): string {
  return createHmac("sha256", secret).update(`${timestamp}.${body}`, "utf8").digest("hex");
}

interface Delivery {
  name: string;
  body: string;
  headers: Record<string, string>;
  expect: number;
}

/** One request per rejection reason plus the accept case. Both languages must agree. */
function deliveries(): Delivery[] {
  const body = JSON.stringify({ id: "ord_1", total: 42 });
  const stamp = nowSeconds();
  const good = sign(body, stamp);
  const stale = stamp - 3600;
  const future = stamp + 3600;
  return [
    {
      name: "valid signature",
      body,
      headers: { "X-Harbor-Signature": `sha256=${good}`, "X-Harbor-Timestamp": String(stamp) },
      expect: 200,
    },
    {
      name: "missing signature header",
      body,
      headers: { "X-Harbor-Timestamp": String(stamp) },
      expect: 400,
    },
    {
      name: "missing timestamp header",
      body,
      headers: { "X-Harbor-Signature": `sha256=${good}` },
      expect: 400,
    },
    {
      name: "unknown algorithm prefix",
      body,
      headers: {
        "X-Harbor-Signature": `sha1=${createHmac("sha1", SECRET).update(`${stamp}.${body}`).digest("hex")}`,
        "X-Harbor-Timestamp": String(stamp),
      },
      expect: 400,
    },
    {
      name: "stale timestamp",
      body,
      headers: {
        "X-Harbor-Signature": `sha256=${sign(body, stale)}`,
        "X-Harbor-Timestamp": String(stale),
      },
      expect: 400,
    },
    {
      name: "timestamp from the future",
      body,
      headers: {
        "X-Harbor-Signature": `sha256=${sign(body, future)}`,
        "X-Harbor-Timestamp": String(future),
      },
      expect: 400,
    },
    {
      name: "non numeric timestamp",
      body,
      headers: { "X-Harbor-Signature": `sha256=${good}`, "X-Harbor-Timestamp": "not-a-number" },
      expect: 400,
    },
    {
      name: "tampered body",
      body: JSON.stringify({ id: "ord_1", total: 4200 }),
      headers: { "X-Harbor-Signature": `sha256=${good}`, "X-Harbor-Timestamp": String(stamp) },
      expect: 400,
    },
    {
      name: "wrong secret",
      body,
      headers: {
        "X-Harbor-Signature": `sha256=${sign(body, stamp, "whsec_wrong")}`,
        "X-Harbor-Timestamp": String(stamp),
      },
      expect: 400,
    },
    {
      name: "signature that is not hex",
      body,
      headers: {
        "X-Harbor-Signature": `sha256=${"z".repeat(64)}`,
        "X-Harbor-Timestamp": String(stamp),
      },
      expect: 400,
    },
    {
      name: "truncated signature",
      body,
      headers: {
        "X-Harbor-Signature": `sha256=${good.slice(0, 32)}`,
        "X-Harbor-Timestamp": String(stamp),
      },
      expect: 400,
    },
    {
      name: "empty signature",
      body,
      headers: { "X-Harbor-Signature": "sha256=", "X-Harbor-Timestamp": String(stamp) },
      expect: 400,
    },
  ];
}

function writeKit(): string {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-webhooks-"));
  const files = generateSurfaces(ir, { specText: spec }).files;
  writeGenerated(dir, files);
  for (const name of ["sdk", "webhooks"] as const) {
    const js = ts.transpileModule(readFileSync(join(dir, `${name}.ts`), "utf8"), {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      fileName: `${name}.ts`,
    }).outputText;
    writeFileSync(join(dir, `.${name}.js`), js.replace('from "./sdk.ts"', 'from "./.sdk.js"'));
  }
  return dir;
}

const kit = writeKit();

interface Listener {
  url: string;
  close: () => Promise<void>;
}

/** A real server that runs the generated verifier as its request handler. */
async function tsListener(secret: string | undefined): Promise<Listener> {
  const mod = (await import(pathToFileURL(join(kit, ".webhooks.js")).href)) as {
    verifyWebhook: (body: string, headers: unknown, options?: { secret?: string }) => unknown;
    WebhookVerificationError: new (reason: string) => Error;
  };
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      try {
        const event = mod.verifyWebhook(raw, req.headers, secret === undefined ? {} : { secret });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(event));
      } catch (error) {
        const rejected = error instanceof mod.WebhookVerificationError;
        res.writeHead(rejected ? 400 : 500, { "content-type": "text/plain" });
        res.end(error instanceof Error ? error.message : "error");
      }
    });
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((ok) => server.close(() => ok())),
  };
}

const PY_SERVER = `import json, sys
from http.server import BaseHTTPRequestHandler, HTTPServer

sys.path.insert(0, sys.argv[1])
from webhooks import WebhookVerificationError, verify_webhook


class Handler(BaseHTTPRequestHandler):
    def do_POST(self):
        size = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(size)
        try:
            event = verify_webhook(raw, self.headers)
        except WebhookVerificationError as error:
            payload = str(error).encode()
            self.send_response(400)
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)
            return
        payload = json.dumps(event).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def log_message(self, *args):
        pass


server = HTTPServer(("127.0.0.1", 0), Handler)
print(server.server_port, flush=True)
server.serve_forever()
`;

async function pyListener(secret: string | undefined): Promise<Listener> {
  const file = join(kit, `.server-${secret ? "keyed" : "bare"}.py`);
  writeFileSync(file, PY_SERVER);
  const env = { ...process.env };
  if (secret === undefined) delete env[SECRET_ENV];
  else env[SECRET_ENV] = secret;
  // uv runs python as its own child: start a process group so close() stops both, not only uv.
  const child = spawnPython([file, kit], { env, detached: true });
  let stderr = "";
  child.stderr?.on("data", (chunk) => {
    stderr += String(chunk);
  });
  const port = await new Promise<string>((ok, fail) => {
    let out = "";
    const timer = setTimeout(() => fail(new Error(`python server never listened: ${stderr}`)), 60_000);
    child.stdout?.on("data", (chunk) => {
      out += String(chunk);
      const line = out.split("\n")[0];
      if (out.includes("\n") && line) {
        clearTimeout(timer);
        ok(line.trim());
      }
    });
    child.on("close", () => {
      clearTimeout(timer);
      fail(new Error(`python server exited: ${stderr}`));
    });
  });
  return {
    url: `http://127.0.0.1:${port}`,
    close: async () => {
      try {
        if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    },
  };
}

async function deliver(listener: Listener, delivery: Delivery): Promise<number> {
  const response = await fetch(listener.url, {
    method: "POST",
    headers: { "content-type": "application/json", ...delivery.headers },
    body: delivery.body,
  });
  await response.text();
  return response.status;
}

const listeners: Listener[] = [];

afterAll(async () => {
  for (const listener of listeners) await listener.close();
});

describe("webhooks in the IR", () => {
  it("keeps inbound events off the outbound operation list", () => {
    expect(operationsOf(ir).map((op) => op.id)).toEqual(["listOrders"]);
    expect(ir.source.operationCount).toBe(1);
    expect(ir.webhooks?.events.map((event) => event.name)).toEqual(["order.created", "order.refunded"]);
    expect(ir.webhooks?.events[0]?.method).toBe("post");
    const body = ir.webhooks?.events[0]?.body;
    expect(body?.kind).toBe("object");
    expect(body?.kind === "object" ? body.name : undefined).toBe("Order");
  });

  it("carries the declared signature scheme, not a guessed one", () => {
    expect(ir.webhooks?.signature).toEqual({
      algorithm: "hmac-sha256",
      header: "X-Harbor-Signature",
      timestampHeader: "X-Harbor-Timestamp",
      prefix: "sha256=",
      signedPayload: "{timestamp}.{body}",
      toleranceSeconds: 300,
      secretEnv: SECRET_ENV,
    });
  });

  it("refuses a scheme it cannot verify", () => {
    expect(() => webhookSignatureFrom({ header: "X-Sig", timestampHeader: "X-Ts" })).toThrow(/secretEnv/);
    expect(() =>
      webhookSignatureFrom({ header: "X-Sig", timestampHeader: "X-Ts", secretEnv: "S", algorithm: "md5" }),
    ).toThrow(/algorithm/);
    expect(() => webhookSignatureFrom({ timestampHeader: "X-Ts", secretEnv: "S" })).toThrow(/header/);
    expect(() => webhookSignatureFrom({ header: "X-Sig", secretEnv: "S" })).toThrow(/timestampHeader/);
    expect(() =>
      webhookSignatureFrom({ header: "X-Sig", timestampHeader: "X-Ts", secretEnv: "S", signedPayload: "{body}" }),
    ).toThrow(/timestamp/);
    expect(webhookSignatureFrom(undefined)).toBeUndefined();
  });
});

describe("the project file is the scheme source", () => {
  it("reads lockstep.yaml and writes the same scheme back into the kit", () => {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-webhook-project-"));
    const path = join(dir, "lockstep.yaml");
    writeFileSync(
      path,
      `name: Harbor Hooks
api:
  spec: ./openapi.yaml
webhooks:
  signature:
    header: X-Harbor-Signature
    timestampHeader: X-Harbor-Timestamp
    prefix: "sha256="
    secretEnv: ${SECRET_ENV}
`,
    );
    expect(loadProjectFile(path).webhookSignature).toEqual(signature);
    const roundTrip = join(dir, "kit.yaml");
    writeFileSync(roundTrip, generateSurfaces(ir, { specText: spec }).files["lockstep.yaml"] ?? "");
    expect(loadProjectFile(roundTrip).webhookSignature).toEqual(signature);
  });
});

describe("generated webhook verifier", () => {
  it("emits a verifier for the two languages the harness runs; Go's root package generates none", () => {
    const files = generateSurfaces(ir, { specText: spec }).files;
    expect(files["webhooks.ts"]).toBeTruthy();
    expect(files["webhooks.py"]).toBeTruthy();
    // The vendored Go runtime carries the shared verifier (design-pr6 4.12); the kit's own Go code adds no HMAC.
    const go = Object.entries(files).filter(([name]) => name.startsWith("go/") && !name.startsWith("go/internal/")).map(([, text]) => text).join("\n");
    expect(go).toContain("package ");
    expect(go).not.toMatch(/hmac/i);
    expect(JSON.parse(files["package.json"] ?? "{}").exports["./webhooks"]).toEqual({
      types: "./dist/webhooks.d.mts",
      import: "./dist/webhooks.mjs",
    });
    expect(Object.keys(files)).toContain("src/harbor_hooks/webhooks.py");
    expect(files["pyproject.toml"]).toContain('packages = ["src/harbor_hooks"]');
  });

  it("ships payload types and no verifier when no scheme is declared", () => {
    const bare = parseOpenApi("harbor-hooks.json", spec);
    const files = generateSurfaces(bare, { specText: spec }).files;
    expect(files["webhooks.ts"]).toContain("export type WebhookEvent");
    expect(files["webhooks.ts"]).not.toContain("createHmac");
    expect(files["webhooks.py"]).not.toContain("hmac");
    expect(files["webhooks.ts"]).toContain("does not guess a vendor scheme");
    expect(files["lockstep.yaml"]).not.toContain("webhooks:");
  });

  it("never writes the secret or the signature anywhere", () => {
    const files = generateSurfaces(ir, { specText: spec }).files;
    for (const name of ["webhooks.ts", "webhooks.py"] as const) {
      const source = files[name] ?? "";
      expect(source).toContain(SECRET_ENV);
      expect(source).not.toMatch(/console\.(log|error|warn)/);
      expect(source).not.toMatch(/^\s*print\(/m);
    }
  });
});

describe("verifier over a real HTTP server", () => {
  it("accepts one real delivery and rejects every bad one, TypeScript", async () => {
    const listener = await tsListener(SECRET);
    listeners.push(listener);
    const seen: Record<string, number> = {};
    for (const delivery of deliveries()) seen[delivery.name] = await deliver(listener, delivery);
    expect(seen).toEqual(Object.fromEntries(deliveries().map((row) => [row.name, row.expect])));
  });

  it("rejects a valid delivery when the secret is missing, TypeScript", async () => {
    const saved = process.env[SECRET_ENV];
    delete process.env[SECRET_ENV];
    const listener = await tsListener(undefined);
    listeners.push(listener);
    const [valid] = deliveries();
    if (!valid) throw new Error("no delivery");
    const status = await deliver(listener, valid);
    if (saved !== undefined) process.env[SECRET_ENV] = saved;
    expect(status).toBe(400);
  });

  it("accepts one real delivery and rejects every bad one, Python", async () => {
    const listener = await pyListener(SECRET);
    listeners.push(listener);
    const seen: Record<string, number> = {};
    for (const delivery of deliveries()) seen[delivery.name] = await deliver(listener, delivery);
    expect(seen).toEqual(Object.fromEntries(deliveries().map((row) => [row.name, row.expect])));
  }, 120_000);

  it("rejects a valid delivery when the secret is missing, Python", async () => {
    const listener = await pyListener(undefined);
    listeners.push(listener);
    const [valid] = deliveries();
    if (!valid) throw new Error("no delivery");
    expect(await deliver(listener, valid)).toBe(400);
  }, 120_000);
});
