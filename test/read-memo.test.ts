// The evaluator's scoped memo (summaries.ts, commit 6f756dee) keeps body results that used a summary of the
// component being iterated (touched). Two invariants keep it exact, and a read changes when either is broken:
// the memo is emptied whenever a summary is set, and a hit marks its caller touched, so the caller is never
// kept in the permanent memo with a result from an earlier round of the fixpoint.
import { describe, expect, it } from "vitest";
import { readSnippet } from "./helpers/read.js";

// a and _b are one component (each calls the other). The lambda handed to run() reaches _b only at run time,
// so run and fetch are outside the component but their results depend on _b's summary of the round.
const CLIENT = [
  "import requests",
  "",
  "def run(cb):",
  "    return cb()",
  "",
  "def fetch(cb, tag):",
  "    p = run(cb)",
  "    return requests.get('https://api.example.com' + p + tag)",
  "",
  "class Client:",
  "    def a(self, n):",
  "        self._b(0)",
  "        cb = lambda: self._b(n)",
  "        fetch(cb, '/one')",
  "        fetch(cb, '/two')",
  "        return None",
  "",
  "    def _b(self, n):",
  "        if n:",
  "            self.a(n - 1)",
  "        return '/v1/things'",
  "",
].join("\n");

describe("the scoped memo inside a recursive component", () => {
  it("reads the path _b returns in its final summary at both fetch calls", async () => {
    // Without emptying the memo when a summary is set, both fetch calls keep round one's unknown path; without
    // restoring touched on a hit, the second fetch call is kept for good with it (GET /v1/things/two is lost).
    const facts = await readSnippet("python", { "pkg/__init__.py": "from .client import Client\n", "pkg/client.py": CLIENT });
    const routes = new Set(facts.map((fact) => `${fact.verb} ${fact.pathTemplate}`));
    expect(routes.has("GET /v1/things/one")).toBe(true);
    expect(routes.has("GET /v1/things/two")).toBe(true);
  });
});
