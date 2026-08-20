import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadAuditConfig } from "../src/audit.js";

describe("audit headers", () => {
  it("reads api.headers from lockstep.yaml", () => {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-headers-"));
    writeFileSync(join(dir, "openapi.yaml"), "openapi: 3.0.3\ninfo: { title: T, version: '1' }\npaths: {}\n");
    writeFileSync(
      join(dir, "lockstep.yaml"),
      [
        "name: T",
        "mode: live",
        "api:",
        "  spec: ./openapi.yaml",
        "  baseUrl: https://example.test",
        "  headers:",
        '    Api-Version-Date: "2026-07-20"',
        "",
      ].join("\n"),
    );
    const config = loadAuditConfig(join(dir, "lockstep.yaml"));
    expect(config.headers).toEqual({ "Api-Version-Date": "2026-07-20" });
  });
});
