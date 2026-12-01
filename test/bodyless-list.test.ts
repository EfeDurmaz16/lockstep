// A list operation whose success answer declares no body (Braze's /campaigns/list, page in the query): the
// stand-in answers 200 with no body, and the kit's pager read that page as one it could not find rows in and
// threw, so the corpus smoke gate went red on Braze (check pass to fail). A page with no field holds no rows.
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Verdict } from "../src/verdict/types.js";
import { REPO, lockstep, sandbox, type Sandbox } from "./fixtures/engine/cli.js";

const SPEC = join(REPO, "test", "fixtures", "subjects", "bodyless-list.yaml");
let box: Sandbox;
beforeAll(() => {
  box = sandbox("bodyless-list");
});
afterAll(() => box.remove());

describe("a paged list with no response body", () => {
  it("is an empty page to the TypeScript and Python kits, not a page they cannot read", async () => {
    const result = await lockstep(box, ["check", SPEC, "--subject", "ts", "--subject", "python", "--json"]);
    const verdict = JSON.parse(result.stdout) as Verdict;
    expect(verdict.findings.map((finding) => `${finding.code} ${finding.subject}`)).toEqual([]);
    expect(result.status).toBe(0);
  }, 180_000);
});
