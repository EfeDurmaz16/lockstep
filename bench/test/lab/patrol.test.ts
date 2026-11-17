import { createServer } from "node:http";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { diffPatrol, formatPatrolDiff, runPatrol } from "../../lab/patrol.js";

function startServer(handler: (url: string) => { status: number; body: unknown }): Promise<{ url: string; close: () => Promise<void> }> {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      const result = handler(req.url ?? "/");
      res.writeHead(result.status, { "content-type": "application/json" });
      res.end(JSON.stringify(result.body));
    });
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise((done, reject) => server.close((error) => (error ? reject(error) : done()))),
      });
    });
  });
}

describe("patrol", () => {
  it("writes two dated runs and renders new vs known field removals", async () => {
    let week = "one";
    const server = await startServer((url) => {
      if (url.startsWith("/v4/anime/1")) {
        return week === "one"
          ? { status: 200, body: { data: { mal_id: 1 }, retired: true } }
          : { status: 200, body: { data: { mal_id: 1 } } };
      }
      if (url.startsWith("/v4/retired")) {
        return week === "one" ? { status: 200, body: { ok: true } } : { status: 404, body: { error: "gone" } };
      }
      return { status: 404, body: {} };
    });
    const out = mkdtempSync(join(tmpdir(), "lockstep-patrol-"));
    const targets = [{ id: "jikan", baseUrl: server.url, gets: [
      { id: "anime-1", path: "/v4/anime/1" },
      { id: "retired", path: "/v4/retired" },
    ] }];
    const first = await runPatrol({ out, date: "2026-08-14", targets, pauseMs: 0 });
    week = "two";
    const second = await runPatrol({ out, date: "2026-08-21", targets, pauseMs: 0, token: "polar_oat_patrolsecret99" });
    await server.close();

    expect(existsSync(join(out, "2026-08-14", "run.json"))).toBe(true);
    expect(existsSync(join(out, "2026-08-21", "run.json"))).toBe(true);
    expect(existsSync(join(out, "2026-08-21", "diff.md"))).toBe(true);
    expect(first.run.findings).toEqual([]);
    expect(second.diff).toBeDefined();
    const rendered = formatPatrolDiff(second.diff ?? diffPatrol(first.run, second.run));
    expect(rendered).toContain("patrol 2026-08-21 vs 2026-08-14");
    expect(rendered).toContain("jikan/anime-1/field-removed/retired");
    expect(rendered).toContain("jikan/retired/http-error");
    expect(rendered).toContain("jikan/retired/status-change");
    expect(readFileSync(join(out, "2026-08-21", "run.json"), "utf8")).not.toContain("polar_oat_patrolsecret99");
    expect(readFileSync(join(out, "2026-08-21", "diff.md"), "utf8")).toBe(rendered);
    rmSync(out, { recursive: true, force: true });
  });
});
