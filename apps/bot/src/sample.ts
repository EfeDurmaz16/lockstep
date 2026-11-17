// Sends a signed sample delivery to a running dev server, the way GitHub
// would: raw JSON body, X-Hub-Signature-256 over those exact bytes, a fresh
// X-GitHub-Delivery GUID, and the event name header.
//
//   node apps/bot/dist/sample.js push-spec
//   node apps/bot/dist/sample.js pull-request-synchronize --url http://127.0.0.1:8787/webhook
//
// The fixture's signed timestamps (repository.pushed_at, pull_request.updated_at,
// release.published_at, workflow_run.updated_at) are moved to now first,
// because the App rejects events outside its freshness window.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { utf8 } from "./bytes.js";
import { DEV_WEBHOOK_SECRET } from "./dev-server.js";
import { signatureHeader } from "./signature.js";

export const FIXTURE_EVENTS: Record<string, string> = {
  "push-spec": "push",
  "push-unlisted-repo": "push",
  "pull-request-synchronize": "pull_request",
  "pull-request-fork": "pull_request",
  "release-published": "release",
  "workflow-run-completed": "workflow_run",
  "installation-created": "installation",
  "installation-deleted": "installation",
  ping: "ping",
};

export function fixturePath(name: string): string {
  return fileURLToPath(new URL(`../fixtures/${name}.json`, import.meta.url));
}

type Obj = Record<string, unknown>;

export function refreshTimestamps(payload: Obj, nowSeconds: number): Obj {
  const copy = JSON.parse(JSON.stringify(payload)) as Obj;
  const iso = new Date(nowSeconds * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
  const repository = copy.repository as Obj | undefined;
  if (repository !== undefined && typeof repository.pushed_at === "number") repository.pushed_at = nowSeconds;
  const pr = copy.pull_request as Obj | undefined;
  if (pr !== undefined) pr.updated_at = iso;
  const release = copy.release as Obj | undefined;
  if (release !== undefined) release.published_at = iso;
  const run = copy.workflow_run as Obj | undefined;
  if (run !== undefined) run.updated_at = iso;
  return copy;
}

export type SignedDelivery = { headers: Record<string, string>; body: Uint8Array };

export async function signDelivery(event: string, payload: unknown, secret: string, deliveryId: string): Promise<SignedDelivery> {
  const body = utf8(JSON.stringify(payload));
  return {
    body,
    headers: {
      "content-type": "application/json",
      "user-agent": "GitHub-Hookshot/lockstep-sample",
      "x-github-event": event,
      "x-github-delivery": deliveryId,
      "x-hub-signature-256": await signatureHeader(secret, body),
    },
  };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const name = args[0];
  if (name === undefined || FIXTURE_EVENTS[name] === undefined) {
    console.error(`usage: sample.js <${Object.keys(FIXTURE_EVENTS).join("|")}> [--url URL]`);
    process.exitCode = 2;
    return;
  }
  const urlIndex = args.indexOf("--url");
  const url = urlIndex >= 0 ? (args[urlIndex + 1] ?? "") : "http://127.0.0.1:8787/webhook";
  const secret = process.env.GITHUB_WEBHOOK_SECRET ?? DEV_WEBHOOK_SECRET;
  const payload = refreshTimestamps(JSON.parse(readFileSync(fixturePath(name), "utf8")) as Obj, Math.floor(Date.now() / 1000));
  const delivery = await signDelivery(FIXTURE_EVENTS[name] as string, payload, secret, crypto.randomUUID());
  const response = await fetch(url, { method: "POST", headers: delivery.headers, body: delivery.body });
  console.log(`${response.status} ${await response.text()}`);
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  void main();
}
