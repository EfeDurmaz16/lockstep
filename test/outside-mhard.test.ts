import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { scoreMhard } from "../src/outside-mhard.js";
import { parseOpenApi } from "../src/parse.js";

const TINY = `{
  "openapi": "3.0.3",
  "info": { "title": "tiny", "version": "0" },
  "paths": {
    "/pets/{id}": {
      "get": {
        "operationId": "pets.get",
        "parameters": [{ "name": "id", "in": "path", "required": true, "schema": { "type": "string" } }],
        "responses": { "200": { "description": "ok" } }
      }
    }
  }
}`;

const NO_IDS = `{
  "openapi": "3.0.3",
  "info": { "title": "no-ids", "version": "0" },
  "paths": {
    "/pets": {
      "get": {
        "responses": { "200": { "description": "ok" } }
      }
    }
  }
}`;

describe("O3 MHARD scorer", () => {
  it("uses namesAgree against the authored operationId the same way MN does", () => {
    const report = scoreMhard(parseOpenApi("tiny", TINY));
    expect(report.measured).toBe(true);
    expect(report.mhard.total).toBe(1);
    expect(report.rows[0]?.ours).toBe("pets.get");
    expect(report.rows[0]?.human).toBe("pets.get");
    expect(report.rows[0]?.agree).toBe(true);
  });

  it("is NOT MEASURED when the spec has no authored operationIds", () => {
    const report = scoreMhard(parseOpenApi("no-ids", NO_IDS));
    expect(report.measured).toBe(false);
    expect(report.reason).toBe("no authored operationIds");
    expect(report.mhard).toEqual({ agree: 0, total: 0 });
    expect(report.totalOps).toBe(1);
    expect(report.authored).toBe(0);
  });

  it.skipIf(!existsSync(resolve("experiments/corpus/snapshots/httpbin.json")))(
    "does not score httpbin against parser fallbacks",
    () => {
      const ir = parseOpenApi("httpbin", readFileSync("experiments/corpus/snapshots/httpbin.json", "utf8"));
      const report = scoreMhard(ir);
      expect(report.measured).toBe(false);
      expect(report.authored).toBe(0);
      expect(report.totalOps).toBeGreaterThanOrEqual(50);
    },
  );

  it.skipIf(!existsSync(resolve("experiments/corpus/snapshots/pagerduty.json")))(
    "scores the declared pagerduty snapshot",
    () => {
      const ir = parseOpenApi("pagerduty", readFileSync("experiments/corpus/snapshots/pagerduty.json", "utf8"));
      const report = scoreMhard(ir);
      expect(report.measured).toBe(true);
      expect(report.mhard.total).toBeGreaterThanOrEqual(50);
      expect(report.authored).toBe(report.totalOps);
    },
  );
});
