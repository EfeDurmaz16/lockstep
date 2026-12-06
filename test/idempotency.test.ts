import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { specView, viewKit } from "./helpers/kit-gen.js";
import { spawnPython } from "../src/python-floor.js";
import { writeGenerated } from "../src/write.js";

// The spec declares the header the way a payments API declares it: required, and capitalized.
const BANK_SPEC = `openapi: 3.1.0
info: { title: Bank, version: "1" }
servers:
  - url: http://127.0.0.1
paths:
  /payments:
    post:
      operationId: createPayment
      summary: Create a payment
      parameters:
        - name: Idempotency-Key
          in: header
          required: true
          schema: { type: string }
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              required: [amount]
              properties:
                amount: { type: integer }
      responses:
        "200":
          description: created
          content:
            application/json:
              schema:
                type: object
                required: [id, replayed]
                properties:
                  id: { type: string }
                  replayed: { type: boolean }
`;

const ir = specView("bank", BANK_SPEC);

interface Created {
  id: string;
  key?: string;
}

interface Bank {
  url: string;
  created: Created[];
  hits: () => number;
  close: () => Promise<void>;
}

function listen(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer(handler);
  return new Promise((done, fail) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        fail(new Error("need a TCP port"));
        return;
      }
      done({
        url: `http://127.0.0.1:${address.port}`,
        close: () => new Promise((finish) => server.close(() => finish())),
      });
    });
  });
}

/** listen, plus a hook that sees each request before the handler. */
async function listenWatched(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<{ url: string; close: () => Promise<void>; onRequest?: (req: IncomingMessage) => void }> {
  const box: { url: string; close: () => Promise<void>; onRequest?: (req: IncomingMessage) => void } = { url: "", close: async () => {} };
  const server = await listen((req, res) => {
    box.onRequest?.(req);
    handler(req, res);
  });
  box.url = server.url;
  box.close = server.close;
  return box;
}

/** A real payments server: it dedupes on the key it is given and moves money when it is not. */
async function startBank(): Promise<Bank> {
  const seen = new Map<string, string>();
  const created: Created[] = [];
  let hits = 0;
  let counter = 0;
  const server = await listen(async (req, res) => {
    hits += 1;
    for await (const _chunk of req) void _chunk;
    const key = req.headers["idempotency-key"];
    res.setHeader("content-type", "application/json");
    if (typeof key === "string" && seen.has(key)) {
      res.end(JSON.stringify({ id: seen.get(key), replayed: true }));
      return;
    }
    counter += 1;
    const id = `pay_${counter}`;
    if (typeof key === "string") seen.set(key, id);
    created.push({ id, key: typeof key === "string" ? key : undefined });
    res.end(JSON.stringify({ id, replayed: false }));
  });
  return { url: server.url, created, hits: () => hits, close: server.close };
}

function generateKit(): string {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-idem-"));
  writeGenerated(dir, viewKit(ir, { sanitizeIds: true }).files);
  return dir;
}

type BankClient = {
  payments: {
    create: (
      params: { amount: number; "Idempotency-Key"?: string },
      options?: { maxRetries?: number; idempotencyKey?: string },
    ) => Promise<{ id: string; replayed: boolean }>;
  };
};

/** The kit's compiled TypeScript client (design-pr6 1.3); native clients take apiKey, not token. */
async function loadTsClient(dir: string): Promise<new (opts: { baseUrl: string; apiKey?: string; maxRetries?: number }) => BankClient> {
  const mod = (await import(pathToFileURL(join(dir, "dist/sdk/index.mjs")).href)) as Record<string, unknown>;
  return mod.BankClient as new (opts: { baseUrl: string; apiKey?: string; maxRetries?: number }) => BankClient;
}

function runPy(
  dir: string,
  code: string,
  env: Record<string, string> = {},
): Promise<{ status: number | null; stdout: string; stderr: string }> {
  const script = join(dir, "_idem.py");
  writeFileSync(script, `import asyncio, json, sys\nsys.path.insert(0, ${JSON.stringify(join(dir, "src"))})\nsys.path.insert(0, ${JSON.stringify(dir)})\nimport sdk\n${code}\n`);
  return new Promise((done, fail) => {
    const child = spawnPython([script], { env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1", ...env } });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      fail(new Error("python timed out"));
    }, 60_000);
    child.stdout?.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr?.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      fail(error);
    });
    child.on("close", (status) => {
      clearTimeout(timer);
      done({ status, stdout, stderr });
    });
  });
}

describe("a retried write carries the caller's idempotency key", () => {
  it("TypeScript replays instead of paying twice", async () => {
    const dir = generateKit();
    const Client = await loadTsClient(dir);
    const bank = await startBank();
    try {
      const results = [];
      for (const _attempt of [1, 2]) {
        // A fresh client every time: a real retry follows a crash, so nothing is carried in memory.
        const client = new Client({ baseUrl: bank.url, apiKey: "t" });
        results.push(await client.payments.create({ amount: 10_00, "Idempotency-Key": "order-42" }));
      }
      expect(results[1]?.replayed).toBe(true);
      expect(results[1]?.id).toBe(results[0]?.id);
      expect(bank.created).toEqual([{ id: "pay_1", key: "order-42" }]);
    } finally {
      await bank.close();
    }
  }, 60_000);

  it("both Python clients replay instead of paying twice", async () => {
    const dir = generateKit();
    const bank = await startBank();
    try {
      const result = await runPy(
        dir,
        `out = []
for key, cls in (("order-sync", sdk.BankClient), ("order-async", sdk.AsyncBankClient)):
    for _attempt in (1, 2):
        client = cls(base_url=${JSON.stringify(bank.url)}, api_key="t")
        call = client.payments.create(amount=1000, idempotency_key=key)
        out.append((asyncio.run(call) if cls is sdk.AsyncBankClient else call).to_dict())
print(json.dumps(out))`,
      );
      expect(result.stderr).toBe("");
      expect(result.status).toBe(0);
      const rows = JSON.parse(result.stdout.trim()) as { id: string; replayed: boolean }[];
      expect(rows.map((row) => row.replayed)).toEqual([false, true, false, true]);
      expect(bank.created).toEqual([
        { id: "pay_1", key: "order-sync" },
        { id: "pay_2", key: "order-async" },
      ]);
    } finally {
      await bank.close();
    }
  }, 120_000);

  it("sends no key and does not replay a write when the caller supplied none", async () => {
    const dir = generateKit();
    const Client = await loadTsClient(dir);
    // A 500 is the ambiguous answer: the payment may already have happened. Without a key
    // there is nothing to dedupe on, so the client must hand the failure back, not resend.
    let hits = 0;
    const server = await listenWatched((_req, res) => {
      hits += 1;
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "boom" }));
    });
    try {
      let keyHeader: string | string[] | undefined = "unset";
      server.onRequest = (req) => { keyHeader = req.headers["idempotency-key"]; };
      const client = new Client({ baseUrl: server.url, apiKey: "t" });
      await expect(client.payments.create({ amount: 10_00 })).rejects.toMatchObject({ status: 500 });
      expect(hits).toBe(1);
      // What went on the wire, not the client's bookkeeping (native clients keep no lastRequest).
      expect(keyHeader).toBeUndefined();
    } finally {
      await server.close();
    }
  }, 60_000);

  it("refuses an explicit retry budget on a keyless write", async () => {
    const dir = generateKit();
    const Client = await loadTsClient(dir);
    // A caller who sets maxRetries is asking for resilience, not for a second payment. The
    // key decides whether a replay is safe, so it is a ceiling on the budget, not a default
    // the caller can raise past it.
    let hits = 0;
    const server = await listen((_req, res) => {
      hits += 1;
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "boom" }));
    });
    try {
      const perRequest = new Client({ baseUrl: server.url, apiKey: "t" });
      await expect(perRequest.payments.create({ amount: 10_00 }, { maxRetries: 3 }))
        .rejects.toMatchObject({ status: 500 });
      expect(hits, "per request budget on a keyless write").toBe(1);

      hits = 0;
      const clientWide = new Client({ baseUrl: server.url, apiKey: "t", maxRetries: 3 });
      await expect(clientWide.payments.create({ amount: 10_00 })).rejects.toMatchObject({ status: 500 });
      expect(hits, "client wide budget on a keyless write").toBe(1);

      hits = 0;
      const keyed = new Client({ baseUrl: server.url, apiKey: "t", maxRetries: 3 });
      await expect(keyed.payments.create({ amount: 10_00, "Idempotency-Key": "order-1" }))
        .rejects.toMatchObject({ status: 500 });
      expect(hits, "a keyed write keeps its budget").toBe(4);
    } finally {
      await server.close();
    }
  }, 60_000);

  it("refuses an explicit retry budget on a keyless write in both Python clients", async () => {
    const dir = generateKit();
    // Same rule as the TypeScript ceiling, and the Python transport is a separate emitter,
    // so it needs its own proof rather than an argument by symmetry.
    let hits = 0;
    const server = await listen((_req, res) => {
      hits += 1;
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "boom" }));
    });
    try {
      const result = await runPy(
        dir,
        `out = []
for cls in (sdk.BankClient, sdk.AsyncBankClient):
    for headers in (None, {"Idempotency-Key": "order-1"}):
        client = cls(base_url=${JSON.stringify(server.url)}, api_key="t", max_retries=3)
        try:
            idempotency_key = headers.get("Idempotency-Key") if headers else None
            if cls is sdk.AsyncBankClient:
                asyncio.run(client.payments.create(amount=1000, idempotency_key=idempotency_key))
            else:
                client.payments.create(amount=1000, idempotency_key=idempotency_key)
        except Exception as err:
            out.append(type(err).__name__)
print(json.dumps(out))`,
      );
      expect(result.stderr).toBe("");
      expect(result.status).toBe(0);
      // Four calls: sync keyless, sync keyed, async keyless, async keyed.
      // 1 + 4 + 1 + 4. The keyless pair ignores the budget, the keyed pair keeps it.
      expect(JSON.parse(result.stdout.trim()), "every call must surface the 500").toHaveLength(4);
      expect(hits, "keyless writes ignore the budget, keyed writes keep it").toBe(10);
    } finally {
      await server.close();
    }
  }, 120_000);

  it("never mints a key in either language, and documents the call that carries one", () => {
    const files = viewKit(ir, { sanitizeIds: true }).files;
    // design-pr6 6.8: "never mints" is wire behavior, proven by the vectors idempotency/unkeyed-post-sent-once and
    // idempotency/undeclared-post-never-minted (a). The contract README (campaign 2 PR 7) admits no untested fence,
    // so it says how each surface passes the key in prose, and the reference page's TS example carries it (b).
    const readme = files["README.md"] ?? "";
    expect(readme).toContain("### Idempotency");
    expect(readme).toContain("`Idempotency-Key` is required on 1 of the 1 write operations");
    expect(readme).toContain("never makes one up");
    expect(readme).toContain('Pass it as `"Idempotency-Key"` in TypeScript, `idempotency_key=` in Python, `IdempotencyKey` in Go, `--idempotency-key` on the command line and the `Idempotency-Key` argument of the MCP tool.');
    expect(readme).not.toContain('headers={"Idempotency-Key"');
    expect(files["reference/payments.md"]).toContain('await client.payments.create({ "Idempotency-Key": "example", amount: 1 });');
  });

  it("executes the Python spelling the README documents", async () => {
    const files = viewKit(ir, { sanitizeIds: true }).files;
    const readme = files["README.md"] ?? "";
    const section = readme.slice(readme.indexOf("### Idempotency"));
    // The keyword the README tells a Python caller to pass, run the way a reader would write the call.
    const keyword = /`(\w+)=` in Python/.exec(section)?.[1];
    expect(keyword).toBeDefined();
    const dir = mkdtempSync(join(tmpdir(), "lockstep-idem-docs-"));
    writeGenerated(dir, files);
    const bank = await startBank();
    try {
      const result = await runPy(
        dir,
        `from bank import BankClient
client = BankClient()
order_id = "order-1001"
payment = client.payments.create(amount=2000, ${keyword}=order_id)
print(json.dumps(payment.to_dict() if hasattr(payment, "to_dict") else payment))`,
        { BANK_BASE_URL: bank.url },
      );
      expect(result.status, result.stderr).toBe(0);
      expect(result.stderr).toBe("");
      expect(JSON.parse(result.stdout.trim())).toMatchObject({ id: "pay_1", replayed: false });
      expect(bank.created).toEqual([{ id: "pay_1", key: "order-1001" }]);
    } finally {
      await bank.close();
    }
  }, 60_000);
});
