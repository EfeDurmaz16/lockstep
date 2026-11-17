// Local dev server: the same fetch handler the Worker runs, behind node:http.
//
//   node apps/bot/dist/dev-server.js                  dry run on 127.0.0.1:8787
//   node apps/bot/dist/dev-server.js --port 9000
//   node apps/bot/dist/dev-server.js --config my-installations.json
//
// Dry run by default: GitHub calls go to DryRunGitHubApi and are printed, so
// the server needs no App credentials. With LOCKSTEP_DEV_LIVE=1 and the full
// set of Worker bindings in the environment it calls GitHub for real, which
// only makes sense after the App is registered (see README).

import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { fileURLToPath } from "node:url";
import { type AppSettings, type BotApp, createApp } from "./app.js";
import { parseInstallationsJson } from "./config.js";
import { DryRunGitHubApi } from "./dry-run.js";
import { FetchGitHubApi, type GitHubApi } from "./github.js";
import { AppJwtSigner } from "./jwt.js";
import { ConsoleLogger, type Logger } from "./log.js";
import { DEFAULT_CHECK_NAME, DEFAULT_MAX_BODY_BYTES, DEFAULT_MAX_EVENT_AGE_SECONDS, parseSettings } from "./settings.js";
import { BotStore, MemoryStore } from "./store.js";

// Only for the dry-run dev server. The Worker refuses to start without a real
// secret binding; this default exists so `send-sample` works out of the box.
export const DEV_WEBHOOK_SECRET = "lockstep-dev-webhook-secret-not-for-production";

export type DevServer = { url: string; server: Server; app: BotApp; github: GitHubApi; close(): Promise<void> };

export type DevServerOptions = {
  port?: number;
  host?: string;
  settings: AppSettings;
  github?: GitHubApi;
  logger?: Logger;
  nowSeconds?: () => number;
};

async function readBody(request: IncomingMessage, limit: number): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    size += buffer.length;
    if (size > limit) return null;
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

function toHeaders(request: IncomingMessage): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) for (const item of value) headers.append(name, item);
    else headers.set(name, value);
  }
  return headers;
}

async function send(response: Response, out: ServerResponse): Promise<void> {
  const headers: Record<string, string> = {};
  response.headers.forEach((value, name) => {
    headers[name] = value;
  });
  out.writeHead(response.status, headers);
  out.end(Buffer.from(await response.arrayBuffer()));
}

export async function startDevServer(options: DevServerOptions): Promise<DevServer> {
  const nowSeconds = options.nowSeconds ?? (() => Math.floor(Date.now() / 1000));
  const github = options.github ?? new DryRunGitHubApi(nowSeconds);
  const logger = options.logger ?? new ConsoleLogger();
  const app = createApp({ settings: options.settings, github, store: new BotStore(new MemoryStore(nowSeconds)), logger, nowSeconds });
  const host = options.host ?? "127.0.0.1";

  const server = createServer((request, out) => {
    void (async () => {
      try {
        // One byte over the cap is enough for the handler to answer 413.
        const body = await readBody(request, options.settings.maxBodyBytes);
        if (body === null) {
          out.writeHead(413, { "content-type": "application/json" });
          out.end(JSON.stringify({ status: "rejected", reason: "too_large" }));
          return;
        }
        const url = `http://${host}${request.url ?? "/"}`;
        const method = request.method ?? "GET";
        const init: RequestInit = { method, headers: toHeaders(request) };
        if (method !== "GET" && method !== "HEAD") init.body = body;
        await send(await app.fetch(new Request(url, init)), out);
      } catch {
        out.writeHead(500, { "content-type": "application/json" });
        out.end(JSON.stringify({ status: "error" }));
      }
    })();
  });
  await new Promise<void>((resolve) => server.listen(options.port ?? 8787, host, resolve));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : options.port ?? 8787;
  return {
    url: `http://${host}:${port}`,
    server,
    app,
    github,
    close: () => new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))),
  };
}

function argValue(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const port = Number(argValue(args, "--port") ?? process.env.PORT ?? 8787);
  const live = process.env.LOCKSTEP_DEV_LIVE === "1";

  if (live) {
    const parsed = parseSettings(process.env);
    if (!parsed.ok) {
      for (const error of parsed.errors) console.error(`config: ${error}`);
      process.exitCode = 1;
      return;
    }
    const nowSeconds = () => Math.floor(Date.now() / 1000);
    const signer = new AppJwtSigner(parsed.settings.issuer, parsed.settings.privateKeyPem, nowSeconds);
    const github = new FetchGitHubApi({ apiUrl: parsed.settings.apiUrl, fetch: (input, init) => fetch(input, init), appJwt: () => signer.token() });
    const dev = await startDevServer({ port, settings: parsed.settings, github });
    console.log(`lockstep app dev server (LIVE: calls GitHub) on ${dev.url}/webhook`);
    return;
  }

  const configPath = argValue(args, "--config") ?? fileURLToPath(new URL("../examples/installations.example.json", import.meta.url));
  const config = parseInstallationsJson(process.env.LOCKSTEP_INSTALLATIONS ?? readFileSync(configPath, "utf8"));
  if (!config.ok) {
    for (const error of config.errors) console.error(`config: ${error}`);
    process.exitCode = 1;
    return;
  }
  const secret = process.env.GITHUB_WEBHOOK_SECRET ?? DEV_WEBHOOK_SECRET;
  if (secret === DEV_WEBHOOK_SECRET) console.warn("using the built-in dev webhook secret; set GITHUB_WEBHOOK_SECRET to use your own");
  const github = new DryRunGitHubApi();
  const dev = await startDevServer({
    port,
    github,
    settings: {
      webhookSecrets: [secret],
      installations: config.config,
      maxEventAgeSeconds: DEFAULT_MAX_EVENT_AGE_SECONDS,
      maxBodyBytes: DEFAULT_MAX_BODY_BYTES,
      checkName: DEFAULT_CHECK_NAME,
    },
  });
  console.log(`lockstep app dev server (dry run, no GitHub calls) on ${dev.url}/webhook`);
  console.log(`installations: ${config.config.installations.map((item) => `${item.installationId} (${item.account})`).join(", ")}`);
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  void main();
}
