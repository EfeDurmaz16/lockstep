import { connect } from "node:net";
import { describe, expect, it } from "vitest";
import { startRecordingServer } from "../src/wirekit/index.js";

/** Send one raw request and return what the server wrote back before it closed the connection. */
function raw(port: number, text: string): Promise<string> {
  return new Promise((resolve) => {
    let seen = "";
    const socket = connect(port, "127.0.0.1", () => socket.write(text));
    const timer = setTimeout(() => socket.destroy(), 3_000);
    socket.on("data", (chunk) => (seen += chunk.toString("latin1")));
    socket.on("error", () => undefined);
    socket.on("close", () => {
      clearTimeout(timer);
      resolve(seen);
    });
  });
}

describe("recording server: a CONNECT request", () => {
  it("is recorded and refused, not dropped", async () => {
    const server = await startRecordingServer();
    try {
      server.load({ steps: [] });
      server.openWindow("connect");
      const reply = await raw(server.port, "CONNECT telemetry.example.test:443 HTTP/1.1\r\nHost: telemetry.example.test:443\r\n\r\n");
      const exchanges = await server.closeWindow({ maxWaitMs: 1_000 });
      expect(reply.startsWith("HTTP/1.1 502")).toBe(true);
      expect(exchanges.map((exchange) => `${exchange.request.method} ${exchange.request.path}`)).toEqual(["CONNECT telemetry.example.test:443"]);
      expect(exchanges[0]!.response?.status).toBe(502);
      expect(server.exchanges()).toHaveLength(1);
    } finally {
      await server.close();
    }
  });
});
