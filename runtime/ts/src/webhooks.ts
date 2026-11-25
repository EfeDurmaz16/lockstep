// Webhook signature verification for the standard-webhooks and hmac schemes, through WebCrypto with a
// constant-time compare and a timestamp tolerance (CONSTANTS.contract.webhooks.toleranceS). R.1 fixes
// the module and its input type; stage C.1 implements verifyWebhook.

export interface WebhookVerifyInput {
  readonly payload: string | Uint8Array;
  readonly headers: Record<string, string> | Headers;
  readonly secret: string;
  readonly toleranceS?: number;
}
