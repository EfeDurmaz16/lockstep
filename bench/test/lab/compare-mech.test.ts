import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  classifyFailure,
  compareMechIssues,
  formatCompareMech,
  mechSpecId,
  proofFor,
  runCompareMech,
} from "../../lab/compare-mech.js";
import { VENDOR_NOT_COMPARABLE } from "../../lab/compare-b.js";
import { COMPARE_OPPONENTS } from "../../lab/compare-spec.js";
import { recordedOpenApiGeneratorCommand } from "../../lab/compare-generator.js";

const hasPrivateBenchmarkSpecs = existsSync(resolve("experiments/benchmark/specs/stripe.spec"));

describe("compare mechanical axes", () => {
  it("pairs specs mechanically and marks vendor proof as absent", () => {
    expect(mechSpecId("lockstep")).toBe("harbor");
    expect(mechSpecId("raw-fetch")).toBe("harbor");
    expect(mechSpecId("openapi-generator-ts")).toBe("harbor");
    expect(mechSpecId("stripe")).toBe("stripe");
    expect(mechSpecId("openai")).toBeUndefined();
    expect(proofFor("lockstep").sdkHttp).toBe("present");
    expect(proofFor("stripe").sdkHttp).toBe("absent");
    expect(proofFor("stripe").note).toMatch(/not a failed grade/);
    expect(recordedOpenApiGeneratorCommand("typescript-fetch")).toContain("7.19.0.jar");
    expect(recordedOpenApiGeneratorCommand("typescript-fetch")).not.toContain("docker");
  });

  it("classifies typed errors, statuses, and raw throws", () => {
    expect(classifyFailure({ name: "NotFoundError", status: 404 })).toBe("typed NotFoundError 404");
    expect(classifyFailure({ name: "RateLimitError", status: 429, retryAfter: 0 })).toBe("typed RateLimitError 429 retry-after");
    expect(classifyFailure(undefined, { status: 401 })).toBe("status 401");
    expect(classifyFailure(new Error("boom"))).toBe("raw throw Error");
  });

  it.skipIf(!hasPrivateBenchmarkSpecs)("runs D F G H I for lockstep and raw-fetch on Harbor", async () => {
    const report = await runCompareMech({
      opponents: ["lockstep", "raw-fetch", "stripe"],
      generator: false,
      install: false,
    });
    expect(report.d.map((row) => row.opponent)).toEqual(["lockstep", "raw-fetch", "stripe"]);
    expect(report.f).toHaveLength(3);
    expect(report.g).toHaveLength(3);
    expect(report.h).toHaveLength(3);
    expect(report.i).toHaveLength(3);
    const lockstepD = report.d.find((row) => row.opponent === "lockstep");
    expect(lockstepD?.covered).toBe(lockstepD?.total);
    expect(report.f.find((row) => row.opponent === "lockstep")?.docs).toBe("present");
    expect(report.g.find((row) => row.opponent === "stripe")?.note).toBe(VENDOR_NOT_COMPARABLE);
    expect(report.h.find((row) => row.opponent === "stripe")?.probes["401"]).toBe("NOT COMPARABLE");
    expect(report.h.find((row) => row.opponent === "lockstep")?.probes["401"]).toMatch(/AuthenticationError|401/);
    expect(report.h.find((row) => row.opponent === "lockstep")?.probes["404"]).toMatch(/NotFoundError|404/);
    expect(report.h.find((row) => row.opponent === "raw-fetch")?.probes["401"]).toMatch(/status 401/);
    const text = formatCompareMech(report);
    expect(text).toContain("## D coverage");
    expect(text).toContain("## F proof");
    expect(text).toContain("## G type truth");
    expect(text).toContain("## H failure quality");
    expect(text).toContain("## I weight");
    expect(text).toContain("NOT COMPARABLE");
  }, 60_000);

  it.skipIf(!hasPrivateBenchmarkSpecs)("covers every frozen opponent when the full matrix is requested", async () => {
    const report = await runCompareMech({
      generator: false,
      install: false,
    });
    expect(compareMechIssues(report)).toEqual([]);
    expect(report.d).toHaveLength(COMPARE_OPPONENTS.length);
    expect(report.f).toHaveLength(COMPARE_OPPONENTS.length);
    expect(report.g).toHaveLength(COMPARE_OPPONENTS.length);
    expect(report.h).toHaveLength(COMPARE_OPPONENTS.length);
    expect(report.i).toHaveLength(COMPARE_OPPONENTS.length);
  }, 60_000);
});
