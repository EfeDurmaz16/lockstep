import { createServer } from "node:http";
import { describe, expect, it } from "vitest";
import { liveHostReachable } from "./helpers/live-host.js";

describe("live host gate", () => {
  it("treats a closed local name as unreachable", async () => {
    expect(await liveHostReachable("no-such-host.invalid", 400)).toBe(false);
  });

  it("treats a resolvable name as reachable without fetching a page", async () => {
    const server = createServer((_req, res) => res.end("ok"));
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    try {
      expect(await liveHostReachable("localhost", 400)).toBe(true);
    } finally {
      await new Promise<void>((ok) => server.close(() => ok()));
    }
  });
});
