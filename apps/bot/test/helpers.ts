import { type AppSettings, type BotApp, createApp } from "../src/app.js";
import type { InstallationsConfig } from "../src/config.js";
import { FetchGitHubApi } from "../src/github.js";
import { AppJwtSigner } from "../src/jwt.js";
import { MemoryLogger } from "../src/log.js";
import { signDelivery } from "../src/sample.js";
import { BotStore, MemoryStore } from "../src/store.js";
import { FIXTURE_TIME, type Payload, exampleConfig, fixture, setPath } from "./fixtures.js";
import { type FakeRepo, GitHubFake } from "./github-fake.js";
import { appKeys } from "./keys.js";

export * from "./fixtures.js";
export { appKeys };

export const TEST_SECRET = "test-webhook-secret-0123456789abcdef";
export const TEST_ISSUER = "Iv23liTestClientId";

export function fakeRepos(): Record<string, FakeRepo> {
  return {
    "acme/api": { id: 5001, defaultBranch: "main", workflows: ["lockstep-pr.yml", "lockstep-fleet.yml"], installationId: 4242 },
    "acme/sdk-typescript": { id: 5002, defaultBranch: "trunk", workflows: ["lockstep.yml"], installationId: 4242 },
    "acme/sdk-python": { id: 5003, defaultBranch: "main", workflows: ["lockstep.yml"], installationId: 4242 },
    "acme/docs": { id: 5004, defaultBranch: "main", workflows: ["lockstep-docs.yml"], installationId: 4242 },
    "acme/internal-tools": { id: 5099, defaultBranch: "main", workflows: ["lockstep.yml"], installationId: 4242 },
  };
}

export type Harness = {
  app: BotApp;
  fake: GitHubFake;
  logger: MemoryLogger;
  store: BotStore;
  kv: MemoryStore;
  clock: { now: number };
  // Backoff delays the dispatcher asked for, in order. Nothing really sleeps.
  sleeps: number[];
};

// `isolate` starts a second app over the same GitHub fake, store, clock, and
// log as an existing harness, with nothing cached in memory: what a delivery
// that lands in a fresh Workers isolate sees.
export function harness(
  options: { config?: InstallationsConfig; settings?: Partial<AppSettings>; privateKey?: string; timeoutMs?: number; isolate?: Harness } = {},
): Harness {
  const clock = options.isolate?.clock ?? { now: FIXTURE_TIME + 60 };
  const nowSeconds = () => clock.now;
  const { privateKey, publicKey } = appKeys();
  const fake = options.isolate?.fake ?? new GitHubFake(fakeRepos(), new Set([4242]), publicKey, TEST_ISSUER, nowSeconds);
  const signer = new AppJwtSigner(TEST_ISSUER, options.privateKey ?? privateKey, nowSeconds);
  const github = new FetchGitHubApi({ apiUrl: "https://api.github.test", fetch: fake.fetch, appJwt: () => signer.token(), ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }) });
  const logger = options.isolate?.logger ?? new MemoryLogger();
  const kv = options.isolate?.kv ?? new MemoryStore(nowSeconds);
  const store = options.isolate?.store ?? new BotStore(kv);
  const sleeps: number[] = [];
  const app = createApp({
    settings: {
      webhookSecrets: [TEST_SECRET],
      installations: options.config ?? exampleConfig(),
      maxEventAgeSeconds: 3 * 24 * 60 * 60,
      maxBodyBytes: 1024 * 1024,
      checkName: "Lockstep",
      ...options.settings,
    },
    github,
    store,
    logger,
    nowSeconds,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  });
  return { app, fake, logger, store, kv, clock, sleeps };
}

let deliveryCounter = 0;

export function deliveryId(): string {
  deliveryCounter += 1;
  return `00000000-0000-4000-8000-${String(deliveryCounter).padStart(12, "0")}`;
}

export async function webhookRequest(
  event: string,
  payload: unknown,
  options: { secret?: string; delivery?: string; signature?: string | null; rawBody?: string } = {},
): Promise<Request> {
  const signed = await signDelivery(event, payload, options.secret ?? TEST_SECRET, options.delivery ?? deliveryId());
  const headers = new Headers(signed.headers);
  if (options.signature === null) headers.delete("x-hub-signature-256");
  else if (options.signature !== undefined) headers.set("x-hub-signature-256", options.signature);
  const body = options.rawBody ?? new TextDecoder().decode(signed.body);
  return new Request("https://bot.test/webhook", { method: "POST", headers, body });
}

export async function send(h: Harness, event: string, payload: unknown, options?: Parameters<typeof webhookRequest>[2]): Promise<{ status: number; body: Payload }> {
  const response = await h.app.fetch(await webhookRequest(event, payload, options));
  return { status: response.status, body: (await response.json()) as Payload };
}

export function runCompletedPayload(repo: string, runId: number, updatedAt: string): Payload {
  const payload = fixture("workflow-run-completed");
  setPath(payload, "repository.full_name", repo);
  setPath(payload, "repository.name", repo.split("/")[1]);
  setPath(payload, "workflow_run.id", runId);
  setPath(payload, "workflow_run.updated_at", updatedAt);
  setPath(payload, "workflow_run.repository", payload.repository);
  return payload;
}
