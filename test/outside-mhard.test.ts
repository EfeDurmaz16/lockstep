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

describe("O3 MHARD scorer", () => {
  it("uses namesAgree against the operationId the same way MN does", () => {
    const report = scoreMhard(parseOpenApi("tiny", TINY));
    expect(report.mhard.total).toBe(1);
    expect(report.rows[0]?.ours).toBe("pets.get");
    expect(report.rows[0]?.human).toBe("pets.get");
    expect(report.rows[0]?.agree).toBe(true);
  });

  it.skipIf(!existsSync(resolve("experiments/corpus/snapshots/httpbin.json")))(
    "scores the declared httpbin snapshot",
    () => {
      const ir = parseOpenApi("httpbin", readFileSync("experiments/corpus/snapshots/httpbin.json", "utf8"));
      const report = scoreMhard(ir);
      expect(report.mhard.total).toBeGreaterThanOrEqual(50);
    },
  );
});
