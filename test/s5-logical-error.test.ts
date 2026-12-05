import { describe, expect, it } from "vitest";
import { parseOpenApi, generateSurfaces } from "./helpers/compat.js";
import { pyKit, recorder, tsKit } from "./helpers/kit-wire.js";

// A 200 response whose schema is the Slack-style ok/error envelope: required boolean `ok`.
const SPEC = JSON.stringify({
  openapi: "3.0.3",
  info: { title: "Chat", version: "1" },
  servers: [{ url: "https://chat.example" }],
  paths: {
    "/post": {
      post: {
        operationId: "postMessage",
        responses: {
          "200": {
            description: "ok",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["ok"],
                  properties: { ok: { type: "boolean" }, error: { type: "string" } },
                },
              },
            },
          },
        },
      },
    },
  },
});

describe("S5: a 200 logical-error envelope throws instead of returning", () => {
  it("returns the body on ok:true and throws on ok:false", async () => {
    const files = generateSurfaces(parseOpenApi("chat.json", SPEC)).files;
    let reply = '{"ok":true,"channel":"c1"}';
    const server = await recorder(() => ({ type: "application/json", body: reply }));
    try {
      const Client = await tsKit(files);
      const client = new Client({ baseUrl: server.url, maxRetries: 0 }) as unknown as { post: { create: () => Promise<unknown> } };

      // ok:true comes back as the body.
      expect(await client.post.create()).toEqual({ ok: true, channel: "c1" });
      const okPython = await pyKit(files, server.url, ["assert client.post.create().to_dict() == {'ok': True, 'channel': 'c1'}"]);
      expect(okPython.status, okPython.output).toBe(0);

      // ok:false is a logical failure: it must throw, not return.
      reply = '{"ok":false,"error":"channel_not_found"}';
      await expect(client.post.create()).rejects.toMatchObject({
        name: "LogicalError",
        body: { ok: false, error: "channel_not_found" },
      });
      const failedPython = await pyKit(files, server.url, [
        "from sdk import LogicalError",
        "try:",
        "    client.post.create()",
        "except LogicalError as error:",
        "    assert error.body == {'ok': False, 'error': 'channel_not_found'}, error.body",
        "    assert error.code == 'channel_not_found'",
        "else:",
        "    raise AssertionError('ok:false returned instead of raising')",
      ]);
      expect(failedPython.status, failedPython.output).toBe(0);
    } finally {
      await server.close();
    }
  }, 60_000);
});
