import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { createCachedFetcher } from "../bench/lab/cached-fetch.js";
import { parseOpenApi } from "./helpers/compat.js";
import { specWireFindings } from "../src/spec-wire.js";

const CACHE = resolve("experiments/outside/cache/github");
const ORG_URL = "https://api.github.com/orgs/github";
const EXCERPT = resolve("experiments/outside/excerpts/organization-full.json");

describe("O2 GitHub MLIE refute", () => {
  it("reproduces orgs/get null company and email from the committed cache with no network", async () => {
    const fetcher = createCachedFetcher({
      cacheDir: CACHE,
      ceiling: 0,
      fetchImpl: async () => {
        throw new Error("network is forbidden in O2");
      },
    });
    const response = await fetcher.get(ORG_URL);
    expect(response.cached).toBe(true);
    expect(response.status).toBe(200);
    expect(fetcher.networkRequests()).toBe(0);

    const body = JSON.parse(response.bodyText) as { company: unknown; email: unknown; twitter_username: unknown };
    expect(body.company).toBeNull();
    expect(body.email).toBeNull();
    expect(body.twitter_username).toBeNull();

    const ir = parseOpenApi("org-excerpt", readFileSync(EXCERPT, "utf8"));
    const op = ir.resources.flatMap((resource) => resource.operations).find((row) => row.id === "orgs/get");
    expect(op).toBeDefined();
    const findings = specWireFindings(op!.success, body, ir.schemas);
    const types = findings.filter((row) => row.kind === "type").map((row) => `${row.path}:${row.detail}`);
    expect(types).toContain("$.company:expected string, observed null");
    expect(types).toContain("$.email:expected string, observed null");
    expect(types.some((row) => row.startsWith("$.twitter_username"))).toBe(false);
  });
});
