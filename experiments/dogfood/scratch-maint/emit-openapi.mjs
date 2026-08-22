// Synthesize Playground OpenAPI 3.1 in lockstep scratch.
// Copied document builder: pay-kit typescript/packages/pay-kit/src/openapi.ts
// Routes read from typescript/examples/playground-api/index.ts (priced gates only).
// Does not import or write inside ~/oss/pay-kit.

function buildOpenApiDocument(config) {
  const paths = {};
  for (const route of config.routes) {
    const method = route.method.toLowerCase();
    const operation = {
      responses: {
        ...(route.offers ? { "402": { description: "Payment Required" } } : {}),
        "200": { description: "Successful response" },
      },
    };
    if (route.offers) operation["x-payment-info"] = { offers: route.offers };
    if (route.summary) operation.summary = route.summary;
    if (route.requestBody) operation.requestBody = route.requestBody;
    if (route.parameters) operation.parameters = route.parameters;
    (paths[route.path] ??= {})[method] = operation;
  }
  const doc = {
    info: { title: config.info?.title ?? "API", version: config.info?.version ?? "1.0.0" },
    openapi: "3.1.0",
    paths,
  };
  if (config.serviceInfo) doc["x-service-info"] = config.serviceInfo;
  return doc;
}

const chargeX402 = {
  amount: "10000",
  currency: "USDC",
  description: "0.01 USDC",
  intent: "charge",
  method: "x402",
  network: "solana:localnet",
  scheme: "exact",
};
const chargeMpp = {
  amount: "10000",
  currency: "USDC",
  description: "0.01 USDC",
  intent: "charge",
  method: "mpp",
  network: "solana:localnet",
  scheme: "charge",
};

const doc = buildOpenApiDocument({
  info: { title: "PayKit Playground", version: "1.0.0" },
  routes: [
    {
      method: "GET",
      path: "/api/v1/fortune",
      summary: "A fortune cookie",
      offers: [chargeX402, chargeMpp],
    },
    {
      method: "GET",
      path: "/api/v1/quote/{symbol}",
      summary: "Stock quote",
      parameters: [{ name: "symbol", in: "path", required: true, schema: { type: "string" } }],
      offers: [chargeX402, chargeMpp],
    },
    {
      method: "GET",
      path: "/api/v1/joke",
      summary: "A programmer joke",
      offers: [
        {
          amount: "10000",
          currency: "USDC",
          description: "0.01 USDC",
          intent: "charge",
          method: "mpp",
          network: "solana:localnet",
          scheme: "charge",
        },
      ],
    },
    {
      method: "POST",
      path: "/api/v1/summarize",
      summary: "Summarize text, billed per token",
      offers: [
        {
          amount: "100000",
          currency: "USDC",
          description: "up to 0.1 USDC",
          intent: "usage",
          method: "x402",
          network: "solana:localnet",
          scheme: "upto",
        },
      ],
    },
    {
      method: "GET",
      path: "/api/v1/stream",
      summary: "Metered token stream",
      offers: [
        {
          amount: "1000000",
          currency: "USDC",
          description: "up to 1.00 USDC",
          intent: "session",
          method: "mpp",
          network: "solana:localnet",
          scheme: "session",
          unitPrice: "100",
        },
      ],
    },
  ],
});

import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const out = join(dirname(fileURLToPath(import.meta.url)), "openapi.json");
writeFileSync(out, `${JSON.stringify(doc, null, 2)}\n`);
process.stdout.write(`wrote ${out}\n`);
process.stdout.write(`paths ${Object.keys(doc.paths).join(" ")}\n`);
process.stdout.write(`ops ${Object.values(doc.paths).reduce((n, item) => n + Object.keys(item).length, 0)}\n`);
