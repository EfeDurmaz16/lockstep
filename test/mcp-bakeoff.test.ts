import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { generateSurfaces } from "../src/generate.js";
import { parseOpenApi } from "../src/parse.js";
import { readFileSync } from "node:fs";
import { runMcpBakeoff } from "../src/mcp-bakeoff.js";

describe("harbor code-mode mcp session", () => {
  it("keeps two tools and completes the 20 bakeoff tasks", async () => {
    const ir = parseOpenApi("harbor", readFileSync("examples/harbor/openapi.yaml", "utf8"));
    const mcp = generateSurfaces(ir, { sanitizeIds: true }).files["mcp.ts"] ?? "";
    expect(mcp).toContain('"name": "search"');
    expect(mcp).toContain('"name": "execute"');
    expect(mcp).toContain("Client:");
    expect(mcp.match(/"name": "/g)?.length).toBe(2);
    const report = await runMcpBakeoff({ out: mkdtempSync(join(tmpdir(), "lockstep-mcp-")) });
    expect(report.tools).toEqual(["search", "execute"]);
    expect(report.completed).toBe(20);
    expect(report.tasks).toBe(20);
  }, 60_000);
});
