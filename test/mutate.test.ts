import { describe, expect, it } from "vitest";
import { mutatePy, mutateTs } from "../src/mutate.js";

describe("client mutations", () => {
  it("nulls email in TypeScript", () => {
    const out = mutateTs("return response.json();", "null_email");
    expect(out).toContain("data.email = null");
  });

  it("nulls email in Python", () => {
    const out = mutatePy("                return json.loads(raw.decode())", "null_email");
    expect(out).toContain('data["email"] = None');
  });
});
