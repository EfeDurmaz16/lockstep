// What an MCP failure tells the model to do next (design-pr7 5.9): a validation failure repeats the value it was
// given and where valid ids come from, so the model can repair the call instead of guessing again.
import { describe, expect, it } from "vitest";
import type { Failure } from "../src/kit-runtime/core/result.js";
import type { OperationRow } from "../src/kit-runtime/core/row.js";
import { reasonStep } from "../src/kit-runtime/mcp/results.js";

const INTEGER = { scalar: { k: "integer" as const } };
const STRING = { scalar: { k: "string" as const } };
const get: OperationRow = {
  key: "GET /servers/{id}", method: "get", path: "/servers/{id}", kind: "get",
  sdk: { descriptor: {} as OperationRow["sdk"]["descriptor"] },
  inputs: [
    { id: "path:id", in: "path", wire: "id", type: INTEGER, required: true, role: "identity", arg: "id" },
    { id: "header:X-Token", in: "header", wire: "X-Token", type: INTEGER, required: false, arg: "X-Token" },
    { id: "body:name", in: "body", wire: "name", type: STRING, required: false, bodyPath: ["name"], arg: "body" },
  ],
  response: { kind: "json" }, safety: { class: "read", reason: "", confirm: "none" },
  retry: { class: "never", statuses: [], respectRetryAfter: false }, idempotency: { mint: "never" }, auth: { required: true }, errors: [],
  cli: { path: ["servers", "get"] }, mcp: { tool: "acme_servers_get", title: "", toolset: "servers" }, docs: { anchor: "", page: [] }, prose: {}, examples: [],
  links: { feeds: [{ input: "path:id", from: "GET /servers", itemPath: ["id"] }] },
};
const failure = (fields: Failure["fields"]): Failure => ({ reason: "validation", message: "The input is not valid. Nothing was sent.", retryable: false, sent: "none", next: [], ...(fields ? { fields } : {}) });
const toolOf = (key: string) => (key === "GET /servers" ? "acme_servers_list" : undefined);

describe("a validation failure's next step", () => {
  it("names the value given and the tool that lists valid ids", () => {
    const step = reasonStep(get, failure([{ path: "id", message: "id should be integer, got string", code: "type" }]), { values: { "path:id": "srv-missing" } }, toolOf);
    expect(step?.text).toBe('You passed id = "srv-missing". Valid id values come from acme_servers_list. Fix the arguments the message names to match the input schema, then call again.');
  });

  it("names a body value by its path and never repeats a header", () => {
    const step = reasonStep(get, failure([{ path: "X-Token", message: "X-Token should be integer, got string" }, { path: "body.name", message: "body.name should be string, got number" }]), { values: { "header:X-Token": "secret-ish" }, body: { name: 5 } }, toolOf);
    expect(step?.text).toContain("You passed body.name = 5.");
    expect(step?.text).not.toContain("secret-ish");
    expect(step?.text).toMatch(/Fix the arguments/);
  });
});
