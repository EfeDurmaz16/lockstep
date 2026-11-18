import { HTTP_METHODS, type HttpMethod, type WebhookSignature } from "../../ir.js";
import { cursorAt } from "../../source/cursor.js";
import type { SourceDocument } from "../../source/document.js";
import { asString, isRecord, type JsonObject } from "../../source/json.js";
import { pointerChild, pointerOf, type JsonPointer } from "../../source/pointers.js";
import type { Doc, EventCatalog, EventDelivery, TypeTable, Use } from "../types.js";
import { followLocalRef } from "./refs.js";

/**
 * Inbound deliveries: the OpenAPI 3.1 root `webhooks` map and operation
 * `callbacks`. The customer receives these, so they are never operations
 * (AGENTS.md, DECISIONS 2026-08-24). The signature scheme comes only from the
 * project file through the lowering options; it is never guessed per vendor.
 *
 * A webhook is one delivery per name, the first method its path item declares
 * in `HTTP_METHODS` order, as v1 read it. A callback is a map of runtime
 * expressions to path items; every method of every expression is a delivery.
 *
 * Bodies are typed through the type table at the site owner `e:<name>`, step
 * `event`. The body is the `application/json` content, else the first content
 * the request body declares; a body with no schema, or no body, is `unknown`.
 */
export function lowerEvents(doc: SourceDocument, types: TypeTable, signature?: WebhookSignature): EventCatalog {
  const deliveries: EventDelivery[] = [];
  const root = doc.root;
  if (isRecord(root.webhooks)) {
    for (const [name, raw] of Object.entries(root.webhooks)) {
      const item = followLocalRef(doc, raw, pointerOf("webhooks", name));
      if (!isRecord(item.value)) continue;
      const method = HTTP_METHODS.find((candidate) => isRecord((item.value as JsonObject)[candidate]));
      if (!method) continue;
      deliveries.push(delivery(doc, types, { name, method, source: "webhooks", at: pointerChild(item.pointer, method) }));
    }
  }
  if (isRecord(root.paths)) {
    for (const [path, rawItem] of Object.entries(root.paths)) {
      const item = followLocalRef(doc, rawItem, pointerOf("paths", path));
      if (!isRecord(item.value)) continue;
      for (const method of HTTP_METHODS) {
        const op = (item.value as JsonObject)[method];
        if (!isRecord(op) || !isRecord(op.callbacks)) continue;
        const opRef = asString(op.operationId) || `${method.toUpperCase()} ${path}`;
        const opPointer = pointerChild(item.pointer, method);
        for (const [callbackName, rawCallback] of Object.entries(op.callbacks)) {
          const callback = followLocalRef(doc, rawCallback, pointerChild(opPointer, "callbacks", callbackName));
          if (!isRecord(callback.value)) continue;
          const found: { method: HttpMethod; expression: string; at: JsonPointer }[] = [];
          for (const [expression, rawPathItem] of Object.entries(callback.value)) {
            const target = followLocalRef(doc, rawPathItem, pointerChild(callback.pointer, expression));
            if (!isRecord(target.value)) continue;
            for (const candidate of HTTP_METHODS) {
              if (isRecord((target.value as JsonObject)[candidate])) found.push({ method: candidate, expression, at: pointerChild(target.pointer, candidate) });
            }
          }
          // One delivery keeps the callback's own name; several are told apart by method and expression.
          for (const entry of found) {
            const name = found.length === 1
              ? `${opRef}.${callbackName}`
              : `${opRef}.${callbackName} ${entry.method.toUpperCase()} ${entry.expression}`;
            deliveries.push(delivery(doc, types, { name, method: entry.method, source: "callback", at: entry.at }));
          }
        }
      }
    }
  }
  return { deliveries, ...(signature ? { signature } : {}) };
}

function delivery(
  doc: SourceDocument,
  types: TypeTable,
  entry: { name: string; method: HttpMethod; source: EventDelivery["source"]; at: JsonPointer },
): EventDelivery {
  const op = doc.get(entry.at);
  const operation = isRecord(op) ? op : {};
  const docText: Doc = {};
  const summary = asString(operation.summary);
  const description = asString(operation.description);
  if (summary) docText.summary = summary;
  if (description) docText.description = description;
  return {
    name: entry.name,
    method: entry.method,
    body: deliveryBody(doc, types, operation, entry),
    source: entry.source,
    ...(summary || description ? { doc: docText } : {}),
    pointer: entry.at,
  };
}

function deliveryBody(doc: SourceDocument, types: TypeTable, operation: JsonObject, entry: { name: string; at: JsonPointer }): Use {
  const requestBody = followLocalRef(doc, operation.requestBody, pointerChild(entry.at, "requestBody"));
  const content = isRecord(requestBody.value) && isRecord(requestBody.value.content) ? requestBody.value.content : undefined;
  const mediaType = content ? (Object.hasOwn(content, "application/json") ? "application/json" : Object.keys(content)[0]) : undefined;
  const media = content && mediaType !== undefined ? content[mediaType] : undefined;
  if (!content || mediaType === undefined || !isRecord(media) || media.schema === undefined) {
    const origin = content && mediaType !== undefined ? pointerChild(requestBody.pointer, "content", mediaType) : entry.at;
    return { scalar: { kind: "unknown", reason: "the delivery declares no body schema" }, nullable: false, origin };
  }
  const cursor = cursorAt(doc, pointerChild(requestBody.pointer, "content", mediaType, "schema"), "schema");
  return types.use(cursor, { owner: `e:${entry.name}`, steps: ["event"], role: "event", words: [entry.name] });
}
