import { spawn, spawnSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { createServer, type Server } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { parseOpenApi, generateSurfaces } from "./helpers/compat.js";
import { operationsOf, webhookSignatureFrom, type ApiIR } from "../src/ir.js";
import { writeGenerated } from "../src/write.js";
import { loadProjectFile } from "../src/project.js";
import { spawnPython } from "../src/python-floor.js";

/** The Go toolchain offline and local, as the kit gates run it (src/emit/gates.ts). */
const GO_ENV: NodeJS.ProcessEnv = { ...process.env, GOTOOLCHAIN: "local", GOPROXY: "off", GOWORK: "off", GOSUMDB: "off", GOFLAGS: "-mod=mod", CGO_ENABLED: "0" };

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

/** The second kit: hmac-sha512, a `v1=` prefix and a declared 120 s tolerance, all through the runtime verifier. */
const signature512 = webhookSignatureFrom({
  algorithm: "hmac-sha512",
  header: "X-Harbor-Signature",
  timestampHeader: "X-Harbor-Timestamp",
  prefix: "v1=",
  toleranceSeconds: 120,
  secretEnv: SECRET_ENV,
});

const ir512 = parseOpenApi("harbor-hooks.json", spec, undefined, signature512);

interface Scheme {
  hash: "sha256" | "sha512";
  prefix: string;
  toleranceS: number;
}

const SHA256: Scheme = { hash: "sha256", prefix: "sha256=", toleranceS: 300 };
const SHA512: Scheme = { hash: "sha512", prefix: "v1=", toleranceS: 120 };

function sign(scheme: Scheme, body: string, timestamp: number | string, secret = SECRET, hash = scheme.hash): string {
  return createHmac(hash, secret).update(`${timestamp}.${body}`, "utf8").digest("hex");
}

interface Delivery {
  name: string;
  body: string;
  headers: Record<string, string>;
  expect: number;
}

/** One request per rejection reason plus the accept cases. Every language must agree. */
function deliveries(scheme: Scheme): Delivery[] {
  const body = JSON.stringify({ id: "ord_1", total: 42 });
  const stamp = nowSeconds();
  const good = sign(scheme, body, stamp);
  const stale = stamp - 3600;
  const future = stamp + 3600;
  const inside = stamp - (scheme.toleranceS - 20);
  const outside = stamp - (scheme.toleranceS + 20);
  const sig = (value: string, timestamp: number | string = stamp) => ({ "X-Harbor-Signature": value, "X-Harbor-Timestamp": String(timestamp) });
  return [
    { name: "valid signature", body, headers: sig(`${scheme.prefix}${good}`), expect: 200 },
    { name: "inside the declared tolerance", body, headers: sig(`${scheme.prefix}${sign(scheme, body, inside)}`, inside), expect: 200 },
    { name: "outside the declared tolerance", body, headers: sig(`${scheme.prefix}${sign(scheme, body, outside)}`, outside), expect: 400 },
    { name: "missing signature header", body, headers: { "X-Harbor-Timestamp": String(stamp) }, expect: 400 },
    { name: "missing timestamp header", body, headers: { "X-Harbor-Signature": `${scheme.prefix}${good}` }, expect: 400 },
    { name: "unknown algorithm prefix", body, headers: sig(`sha1=${sign(scheme, body, stamp, SECRET, "sha1" as Scheme["hash"])}`), expect: 400 },
    { name: "signature without the declared prefix", body, headers: sig(good), expect: 400 },
    {
      name: "digest of the other algorithm",
      body,
      headers: sig(`${scheme.prefix}${sign(scheme, body, stamp, SECRET, scheme.hash === "sha256" ? "sha512" : "sha256")}`),
      expect: 400,
    },
    { name: "stale timestamp", body, headers: sig(`${scheme.prefix}${sign(scheme, body, stale)}`, stale), expect: 400 },
    { name: "timestamp from the future", body, headers: sig(`${scheme.prefix}${sign(scheme, body, future)}`, future), expect: 400 },
    { name: "non numeric timestamp", body, headers: sig(`${scheme.prefix}${good}`, "not-a-number"), expect: 400 },
    { name: "timestamp with a sign", body, headers: sig(`${scheme.prefix}${sign(scheme, body, `+${stamp}`)}`, `+${stamp}`), expect: 400 },
    { name: "tampered body", body: JSON.stringify({ id: "ord_1", total: 4200 }), headers: sig(`${scheme.prefix}${good}`), expect: 400 },
    { name: "wrong secret", body, headers: sig(`${scheme.prefix}${sign(scheme, body, stamp, "whsec_wrong")}`), expect: 400 },
    { name: "signature that is not hex", body, headers: sig(`${scheme.prefix}${"z".repeat(good.length)}`), expect: 400 },
    { name: "truncated signature", body, headers: sig(`${scheme.prefix}${good.slice(0, 32)}`), expect: 400 },
    { name: "empty signature", body, headers: sig(scheme.prefix), expect: 400 },
  ];
}

/** The kit as generate writes it, compiled dist included: the tests load what ships. */
function writeKit(api: ApiIR): string {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-webhooks-"));
  writeGenerated(dir, generateSurfaces(api, { specText: spec }).files);
  return dir;
}

const kit = writeKit(ir);
const kit512 = writeKit(ir512);

interface Listener {
  url: string;
  close: () => Promise<void>;
}

/** A real server whose request handler is the kit's shipped verifier (dist/webhooks.mjs, the "./webhooks" export). */
async function tsListener(dir: string, secret: string | undefined): Promise<Listener> {
  const mod = (await import(pathToFileURL(join(dir, "dist", "webhooks.mjs")).href)) as {
    verifyWebhook: (body: string, headers: unknown, options?: { secret?: string }) => unknown;
    WebhookVerificationError: new (...args: never[]) => Error;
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

/** Wait for the first stdout line (the port) of a server process; close() kills its process group. */
async function listenerOf(child: ReturnType<typeof spawn>, what: string): Promise<Listener> {
  let stderr = "";
  child.stderr?.on("data", (chunk) => {
    stderr += String(chunk);
  });
  const port = await new Promise<string>((ok, fail) => {
    let out = "";
    const timer = setTimeout(() => fail(new Error(`${what} server never listened: ${stderr}`)), 60_000);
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
      fail(new Error(`${what} server exited: ${stderr}`));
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

/** The kit-root webhooks.py, which re-exports src/<package>/webhooks.py, run by a real Python HTTP server. */
async function pyListener(dir: string, secret: string | undefined): Promise<Listener> {
  const file = join(dir, `.server-${secret ? "keyed" : "bare"}.py`);
  writeFileSync(file, PY_SERVER);
  const env = { ...process.env };
  if (secret === undefined) delete env[SECRET_ENV];
  else env[SECRET_ENV] = secret;
  // uv runs python as its own child: start a process group so close() stops both, not only uv.
  return listenerOf(spawnPython([file, dir], { env, detached: true }), "python");
}

/** A Go server built in the kit's module, whose handler is the root package's VerifyWebhook. */
async function goListener(dir: string): Promise<Listener> {
  const goDir = join(dir, "go");
  const modulePath = /^module (\S+)/m.exec(readFileSync(join(goDir, "go.mod"), "utf8"))?.[1];
  const pkg = /^package (\w+)/m.exec(readFileSync(join(goDir, "errors.go"), "utf8"))?.[1];
  if (!modulePath || !pkg) throw new Error("the Go kit has no module path or package");
  mkdirSync(join(goDir, "cmd", "hookserver"), { recursive: true });
  writeFileSync(join(goDir, "cmd", "hookserver", "main.go"), `package main

import (

	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"

	sdk "${modulePath}"
	"${modulePath}/internal/runtime"
)

func main() {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		panic(err)
	}
	fmt.Println(listener.Addr().(*net.TCPAddr).Port)
	secret := os.Getenv("${SECRET_ENV}")
	panic(http.Serve(listener, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		err := sdk.VerifyWebhook(body, r.Header, secret, 0)
		var webhookErr *runtime.WebhookError
		switch {
		case err == nil:
			w.WriteHeader(200)
		case errors.As(err, &webhookErr):
			w.WriteHeader(400)
		default:
			w.WriteHeader(500)
		}
	})))
}
`);
  const binary = join(goDir, "hookserver.bin");
  const built = spawnSync("go", ["build", "-o", binary, "./cmd/hookserver"], { cwd: goDir, env: GO_ENV, encoding: "utf8" });
  if (built.status !== 0) throw new Error(`go build failed: ${built.stderr}`);
  return listenerOf(spawn(binary, [], { env: { ...process.env, [SECRET_ENV]: SECRET }, detached: true, stdio: ["ignore", "pipe", "pipe"] }), "go");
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

async function outcomes(listener: Listener, scheme: Scheme): Promise<Record<string, number>> {
  listeners.push(listener);
  const seen: Record<string, number> = {};
  for (const delivery of deliveries(scheme)) seen[delivery.name] = await deliver(listener, delivery);
  return seen;
}

const expected = (scheme: Scheme) => Object.fromEntries(deliveries(scheme).map((row) => [row.name, row.expect]));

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

describe("generated webhook modules", () => {
  it("ships event types and a thin verifier over the runtime in TypeScript, Python and Go", () => {
    const files = generateSurfaces(ir, { specText: spec }).files;
    // TypeScript: the runtime's verifyWebhookSync, configured with the declared scheme; no HMAC of its own.
    const ts = files["webhooks.ts"] ?? "";
    expect(ts).toContain('from "./sdk/core/index.ts"');
    expect(ts).toContain("verifyWebhookSync(");
    expect(ts).toContain('kind: "hmac-sha256"');
    expect(ts).toContain('prefix: "sha256="');
    expect(ts).toContain("export type OrderCreatedEvent");
    expect(ts).not.toMatch(/node:crypto|createHmac|timingSafeEqual/);
    expect(files["dist/webhooks.mjs"]).toContain('from "./sdk/core/index.mjs"');
    // Python: the package module calls the vendored runtime; the kit-root file re-exports it.
    const py = files["src/harbor_hooks/webhooks.py"] ?? "";
    expect(py).toContain("from ._runtime import WebhookVerificationError, verify_hmac_webhook");
    expect(py).toContain('algorithm="hmac-sha256"');
    expect(py).toContain('prefix="sha256="');
    expect(py).not.toMatch(/import hmac|import hashlib/);
    expect(files["webhooks.py"]).toContain("from harbor_hooks.webhooks import *");
    // Go: the root package names the scheme; the vendored runtime does the HMAC.
    const go = Object.entries(files).filter(([name]) => name.startsWith("go/") && !name.startsWith("go/internal/")).map(([, text]) => text).join("\n");
    expect(go).toContain('runtime.HMACWebhook{Algorithm: "hmac-sha256", SignatureHeader: "X-Harbor-Signature", TimestampHeader: "X-Harbor-Timestamp", Prefix: "sha256="');
    expect(go).not.toMatch(/"crypto\//);
    expect(JSON.parse(files["package.json"] ?? "{}").exports["./webhooks"]).toEqual({
      types: "./dist/webhooks.d.mts",
      import: "./dist/webhooks.mjs",
    });
    expect(files["pyproject.toml"]).toContain('packages = ["src/harbor_hooks"]');
  });

  it("configures the verifier with hmac-sha512, a v1= prefix and the declared tolerance", () => {
    const files = generateSurfaces(ir512, { specText: spec }).files;
    expect(files["webhooks.ts"]).toContain('kind: "hmac-sha512"');
    expect(files["webhooks.ts"]).toContain('prefix: "v1="');
    expect(files["webhooks.ts"]).toContain("const TOLERANCE_SECONDS = 120;");
    expect(files["src/harbor_hooks/webhooks.py"]).toContain('algorithm="hmac-sha512"');
    expect(files["src/harbor_hooks/webhooks.py"]).toContain("tolerance_s=120,");
    expect(files["go/errors.go"]).toContain('Algorithm: "hmac-sha512"');
    expect(files["go/errors.go"]).toContain("tolerance = 120 * time.Second");
  });

  it("ships payload types and no verifier when no scheme is declared", () => {
    const bare = parseOpenApi("harbor-hooks.json", spec);
    const files = generateSurfaces(bare, { specText: spec }).files;
    expect(files["webhooks.ts"]).toContain("export type WebhookEvent");
    expect(files["webhooks.ts"]).not.toMatch(/verifyWebhook|createHmac/);
    expect(files["src/harbor_hooks/webhooks.py"]).toContain("WebhookEvent = ");
    expect(files["src/harbor_hooks/webhooks.py"]).not.toMatch(/verify_|hmac/);
    expect(files["webhooks.ts"]).toContain("does not guess a vendor scheme");
    expect(files["lockstep.yaml"]).not.toContain("webhooks:");
    expect(files["go/errors.go"]).not.toContain("VerifyWebhook");
  });

  it("never writes the secret or the signature anywhere", () => {
    const files = generateSurfaces(ir, { specText: spec }).files;
    for (const name of ["webhooks.ts", "src/harbor_hooks/webhooks.py"] as const) {
      const source = files[name] ?? "";
      expect(source).toContain(SECRET_ENV);
      expect(source).not.toMatch(/console\.(log|error|warn)/);
      expect(source).not.toMatch(/^\s*print\(/m);
    }
  });
});

describe("verifier over a real HTTP server", () => {
  it("accepts real deliveries and rejects every bad one, TypeScript, sha256 and sha512", async () => {
    expect(await outcomes(await tsListener(kit, SECRET), SHA256)).toEqual(expected(SHA256));
    expect(await outcomes(await tsListener(kit512, SECRET), SHA512)).toEqual(expected(SHA512));
  });

  it("rejects a valid delivery when the secret is missing, TypeScript", async () => {
    const saved = process.env[SECRET_ENV];
    delete process.env[SECRET_ENV];
    const listener = await tsListener(kit, undefined);
    listeners.push(listener);
    const [valid] = deliveries(SHA256);
    if (!valid) throw new Error("no delivery");
    const status = await deliver(listener, valid);
    if (saved !== undefined) process.env[SECRET_ENV] = saved;
    expect(status).toBe(400);
  });

  it("accepts real deliveries and rejects every bad one, Python, sha256 and sha512", async () => {
    expect(await outcomes(await pyListener(kit, SECRET), SHA256)).toEqual(expected(SHA256));
    expect(await outcomes(await pyListener(kit512, SECRET), SHA512)).toEqual(expected(SHA512));
  }, 180_000);

  it("rejects a valid delivery when the secret is missing, Python", async () => {
    const listener = await pyListener(kit, undefined);
    listeners.push(listener);
    const [valid] = deliveries(SHA256);
    if (!valid) throw new Error("no delivery");
    expect(await deliver(listener, valid)).toBe(400);
  }, 120_000);

  it("accepts real deliveries and rejects every bad one, Go, sha256 and sha512", async () => {
    expect(await outcomes(await goListener(kit), SHA256)).toEqual(expected(SHA256));
    expect(await outcomes(await goListener(kit512), SHA512)).toEqual(expected(SHA512));
  }, 180_000);
});
