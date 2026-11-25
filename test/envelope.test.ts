import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { engineCheck } from "./helpers/engine-check.js";
import { parseOpenApi } from "./helpers/compat.js";
import { listItemsPath } from "../src/schema.js";

const spec = readFileSync(resolve("test/fixtures/envelope-create.yaml"), "utf8");
const ir = parseOpenApi("envelope", spec);

describe("reference envelope", () => {
  it("finds a result array when the page is not items/data/results", () => {
    const page = ir.schemas.AccountPage;
    expect(page).toBeTruthy();
    expect(listItemsPath(page!, ir.schemas)).toBe("$.result");
  });

  it("passes check on the envelope fixture", async () => {
    const report = await engineCheck(resolve("test/fixtures/envelope-create.yaml"));
    expect(report.ok, report.failures.join("\n") || report.text).toBe(true);
  }, 120_000);
});
