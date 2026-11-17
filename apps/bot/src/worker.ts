// Cloudflare Worker entry. Bindings (see wrangler.example.toml and README):
// secrets GITHUB_APP_PRIVATE_KEY and GITHUB_WEBHOOK_SECRET, vars
// GITHUB_APP_CLIENT_ID and LOCKSTEP_INSTALLATIONS, KV namespace LOCKSTEP_KV.
//
// This file imports nothing from Node. Everything it needs (fetch, WebCrypto,
// TextEncoder) is a Workers global.

import { type BotApp, createApp } from "./app.js";
import { FetchGitHubApi } from "./github.js";
import { AppJwtSigner } from "./jwt.js";
import { ConsoleLogger } from "./log.js";
import { type BotEnv, parseSettings } from "./settings.js";
import { BotStore } from "./store.js";

type ExecutionContext = { waitUntil(promise: Promise<unknown>): void };
type ScheduledController = { scheduledTime: number; cron: string };

const nowSeconds = (): number => Math.floor(Date.now() / 1000);
const logger = new ConsoleLogger();

// One app per isolate, keyed by the env object Workers passes in, so the JWT
// and installation token caches survive between requests in the same isolate.
let cached: { env: BotEnv; app: BotApp | null } | null = null;

function appFor(env: BotEnv): BotApp | null {
  if (cached !== null && cached.env === env) return cached.app;
  const parsed = parseSettings(env);
  if (!parsed.ok) {
    for (const error of parsed.errors) logger.log("error", "configuration error; every request is refused", { detail: error });
    cached = { env, app: null };
    return null;
  }
  const { settings } = parsed;
  // Without a shared store, replay claims and dispatch records would live in
  // one isolate's memory only. Refuse instead of running with weaker replay
  // protection. The in-memory store is for tests and the dev server.
  if (env.LOCKSTEP_KV === undefined) {
    logger.log("error", "configuration error; every request is refused", { detail: "LOCKSTEP_KV: KV namespace binding required" });
    cached = { env, app: null };
    return null;
  }
  const signer = new AppJwtSigner(settings.issuer, settings.privateKeyPem, nowSeconds);
  const github = new FetchGitHubApi({ apiUrl: settings.apiUrl, fetch: (input, init) => fetch(input, init), appJwt: () => signer.token() });
  const app = createApp({
    settings,
    github,
    store: new BotStore(env.LOCKSTEP_KV),
    logger,
    nowSeconds,
  });
  cached = { env, app };
  return app;
}

function misconfigured(): Response {
  return new Response(JSON.stringify({ status: "error", reason: "misconfigured" }), {
    status: 500,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

export default {
  async fetch(request: Request, env: BotEnv, context: ExecutionContext): Promise<Response> {
    const app = appFor(env);
    if (app === null) return misconfigured();
    return app.fetch(request, context);
  },

  async scheduled(controller: ScheduledController, env: BotEnv, context: ExecutionContext): Promise<void> {
    const app = appFor(env);
    if (app === null) return;
    context.waitUntil(app.scheduled(controller.scheduledTime));
  },
};
