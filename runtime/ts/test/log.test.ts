import assert from "node:assert/strict";
import { test } from "node:test";
import { CONSTANTS } from "../src/constants.ts";
import { LevelLogger, logLevelOf, type Logger } from "../src/log.ts";
import { WebhookVerificationError, verifyWebhook } from "../src/webhooks.ts";

test("log level: the option, else <PREFIX>_LOG, else warn; lines below the level are dropped", () => {
  assert.equal(logLevelOf(CONSTANTS, undefined), "warn");
  process.env.HARBOR_LOG = "DEBUG";
  assert.equal(logLevelOf(CONSTANTS, undefined), "debug");
  assert.equal(logLevelOf(CONSTANTS, "off"), "off");
  process.env.HARBOR_LOG = "loud";
  assert.equal(logLevelOf(CONSTANTS, undefined), "warn");
  delete process.env.HARBOR_LOG;
  const lines: string[] = [];
  const sink: Logger = { error: (line) => lines.push(`e ${line}`), warn: (line) => lines.push(`w ${line}`), info: (line) => lines.push(`i ${line}`), debug: (line) => lines.push(`d ${line}`) };
  const logger = new LevelLogger("info", sink, "Harbor");
  logger.log("debug", "hidden");
  logger.log("info", "shown");
  logger.log("error", "bad");
  assert.deepEqual(lines, ["i [Harbor] shown", "e [Harbor] bad"]);
  new LevelLogger("off", sink, "Harbor").log("error", "never");
  assert.equal(lines.length, 2);
});

test("webhooks: Svix header names are read too, and the verified payload is returned parsed", async () => {
  const secret = "whsec_dmVjdG9yLXdlYmhvb2sta2V5LTAxMjM0NTY3ODlhYg==";
  const body = '{"type":"invoice.paid","data":{"id":"in_1","amount":1200}}';
  const headers = { "svix-id": "msg_1", "svix-timestamp": "1767225600", "svix-signature": "v1,M7ewuEhD1BDuycIwqAywHseGPfxY2abpD8fGxcsceEw=" };
  assert.deepEqual(await verifyWebhook({ payload: new TextEncoder().encode(body), headers: new Headers(headers), secret, nowS: 1767225600 }), { type: "invoice.paid", data: { id: "in_1", amount: 1200 } });
  await assert.rejects(verifyWebhook({ payload: body, headers, secret, nowS: 1767225600 + 301 }), (error: unknown) => error instanceof WebhookVerificationError && error.reason === "timestamp");
});
