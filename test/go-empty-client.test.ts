// A kit whose Go SDK has no service (GraphQL: one operation is kept for Go) writes a Client struct with
// only what it always holds. The legacy emitter used to leave two blank lines in it, and gofmt (every Go we gate on, from
// 1.26.4 to 1.26.11) refused client.go: the go gate of `generate` failed on examples/linear in CI.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { REPO, lockstep, sandbox, type Sandbox } from "./fixtures/engine/cli.js";

const GO = spawnSync("go", ["version"], { encoding: "utf8" }).status === 0;
let box: Sandbox;
beforeAll(() => {
  box = sandbox("go-empty-client");
});
afterAll(() => box.remove());

describe("the Go client of a kit with no service", () => {
  it("is gofmt clean", async () => {
    const out = join(box.dir, "kit");
    const result = await lockstep(box, ["generate", join(REPO, "examples", "linear", "schema.graphql"), "--out", out]);
    const client = readFileSync(join(out, "go", "client.go"), "utf8");
    // The native Go client holds its runtime client and its construction error, and no service field here.
    expect(client).toMatch(/type Client struct \{\n\truntime \*runtime\.Client\n\terr +error\n\}/);
    expect(result.stdout + result.stderr).not.toMatch(/go gate FAILED/);
    if (GO) expect(spawnSync("gofmt", ["-l", join(out, "go")], { encoding: "utf8" }).stdout).toBe("");
  }, 180_000);
});
