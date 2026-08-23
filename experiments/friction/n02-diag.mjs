import { readFileSync } from "node:fs";
import { parseOpenApi } from "../../dist/src/parse.js";
import { shapeSuccess, startReferenceServer } from "../../dist/src/serve.js";

const ir = parseOpenApi(
  "grain",
  readFileSync(new URL("../../test/fixtures/grain-commerce.openapi.json", import.meta.url), "utf8"),
);

const ops = ir.resources.flatMap((resource) =>
  resource.operations.map((op) => ({
    resource: resource.name,
    id: op.id,
    kind: op.kind,
    method: op.method,
    path: op.path,
    successKind: op.success?.kind,
    required: op.success?.kind === "object" ? op.success.required : [],
    propertyKeys: op.success?.kind === "object" ? Object.keys(op.success.properties) : [],
    synthesized: shapeSuccess(op.success, ir.schemas, { index: 1 }),
  })),
);

const targets = ops.filter((op) => op.id === "Checkout.start" || op.id === "ProductCatalog.addToCart");
const server = await startReferenceServer(ir);
const wire = {};
try {
  for (const op of targets) {
    const body =
      op.id === "ProductCatalog.addToCart" ? { productId: "p1", quantity: 1 } : {};
    const response = await fetch(`${server.url}${op.path}`, {
      method: op.method,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    wire[op.id] = { status: response.status, body: await response.json() };
  }
} finally {
  await server.close();
}

process.stdout.write(
  JSON.stringify(
    {
      all: ops.map(({ synthesized, ...row }) => row),
      targets: targets.map((op) => ({
        ...op,
        wire: wire[op.id],
      })),
    },
    null,
    2,
  ) + "\n",
);
